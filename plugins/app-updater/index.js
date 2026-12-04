'use strict';

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const {
  readUpdateState,
  writeUpdateState,
  getLocalDesktopVersion,
  findAgyCliPath,
  getLocalCliVersion,
  checkAppUpdates,
  updateAgyCli,
  downloadDesktopDmg,
  installDesktopDmg
} = require('./updater');

function spawnAppUpdateWorker(log) {
  const worker = path.join(__dirname, 'auto-update-worker.js');
  const child = spawn(process.execPath, ['--no-warnings', worker], {
    detached: true,
    stdio: 'ignore',
    env: { ...process.env }
  });
  child.unref();
  log('INFO', `已触发后台反重力版本检查与预下载 (PID=${child.pid})`);
}

module.exports = {
  async beforeLaunch(ctx, { appPath }) {
    if (ctx.pluginConfig.autoInstallPendingDesktopOnLaunch === false) return;
    if (ctx.macos.isAntigravityRunning(appPath)) return;

    const locked = await ctx.lock.withLock('app-updater', { staleMs: 15 * 60 * 1000 }, () => {
      const state = readUpdateState();
      const pending = state.pendingDesktopUpdate;
      if (!pending || !pending.dmgPath || !fs.existsSync(pending.dmgPath)) return;

      const localVer = getLocalDesktopVersion(appPath);
      if (localVer && ctx.macos.compareVersions(pending.version, localVer) <= 0) {
        delete state.pendingDesktopUpdate;
        writeUpdateState(state);
        return;
      }

      ctx.log('INFO', `冷启动前发现已预下载的官方安装包 v${pending.version}，开始校验签名并原子安装...`);
      const res = installDesktopDmg(pending.dmgPath, appPath);
      delete state.pendingDesktopUpdate;
      state.lastInstalledDesktopVersion = res.installedVersion || pending.version;
      state.lastInstalledAt = Date.now();
      writeUpdateState(state);

      ctx.log('INFO', `Antigravity 桌面端已自动更新至 v${res.installedVersion}`);
      ctx.macos.showMacNotification(
        `Antigravity 桌面端已自动更新至 v${res.installedVersion}`,
        '反重力更新完成'
      );
    });

    if (locked.kind === 'busy') {
      ctx.log('INFO', `已有更新进程在运行 (PID=${locked.holder?.pid || '?'})，跳过本次冷启动安装`);
    }
  },

  afterLaunch(ctx) {
    if (ctx.pluginConfig.autoCheckOnLaunch !== false) {
      spawnAppUpdateWorker(ctx.log);
    }
  },

  onCheck(ctx) {
    const appPath = ctx.config.appPath || '/Applications/Antigravity.app';
    const agyPath = findAgyCliPath();
    const state = readUpdateState();
    return {
      autoCheckOnLaunch: ctx.pluginConfig.autoCheckOnLaunch !== false,
      autoUpdateCli: ctx.pluginConfig.autoUpdateCli !== false,
      autoDownloadDesktop: ctx.pluginConfig.autoDownloadDesktop !== false,
      autoInstallPendingDesktopOnLaunch:
        ctx.pluginConfig.autoInstallPendingDesktopOnLaunch !== false,
      checkIntervalHours: Number(ctx.pluginConfig.checkIntervalHours ?? 6),
      localDesktopVersion: getLocalDesktopVersion(appPath),
      localCliVersion: getLocalCliVersion(agyPath),
      agyCliPath: agyPath,
      pendingDesktopUpdate: state.pendingDesktopUpdate || null
    };
  },

  async onCommand(ctx, cmd, argv = []) {
    if (cmd !== 'update-app') return;
    const applyFlag = argv.includes('--apply');
    const jsonFlag = argv.includes('--json');
    const proxySvc = ctx.service('proxy');
    const proxyInfo = proxySvc ? proxySvc.info : null;
    const appPath = ctx.config.appPath || '/Applications/Antigravity.app';

    const info = checkAppUpdates({
      appPath,
      downloadsDir: ctx.pluginConfig.downloadsDir,
      proxyInfo
    });

    if (!applyFlag) {
      if (jsonFlag) {
        console.log(JSON.stringify(info, null, 2));
      } else {
        console.log('=== 反重力 (Antigravity) 版本检查 ===\n');
        console.log(
          `• 桌面端 App: 本地 v${info.desktop.localVersion || '未知'} -> 官方最新 v${info.desktop.remoteVersion || '未知'} ${info.desktop.hasUpdate ? '(有新版本)' : '(已是最新)'}`
        );
        console.log(
          `• CLI (agy) : 本地 v${info.cli.localVersion || '未安装'} -> 官方最新 v${info.cli.remoteVersion || '未知'} ${info.cli.hasUpdate ? '(有新版本)' : '(已是最新)'}`
        );
        if (info.desktop.downloadedDmgPath) {
          console.log(`• 已预下载安装包: ${info.desktop.downloadedDmgPath}`);
        }
      }
      return info;
    }

    const locked = await ctx.lock.withLock('app-updater', { staleMs: 15 * 60 * 1000 }, async () => {
      const summary = { cliUpdated: false, desktopUpdated: false };

      if (info.cli.hasUpdate) {
        console.log(`正在更新 agy CLI: v${info.cli.localVersion} -> v${info.cli.remoteVersion} ...`);
        const cliRes = updateAgyCli(info.cli.path, proxyInfo);
        console.log(`✅ agy CLI 已更新至 v${cliRes.newVersion}`);
        summary.cliUpdated = true;
      } else {
        console.log(`ℹ️ agy CLI 已是最新 (v${info.cli.localVersion || '未安装'})`);
      }

      if (info.desktop.hasUpdate && info.desktop.dmgUrl) {
        console.log(`正在下载官方签名安装包 Antigravity v${info.desktop.remoteVersion} ...`);
        const dmgPath = downloadDesktopDmg(
          info.desktop.dmgUrl,
          info.desktop.remoteVersion,
          ctx.pluginConfig.downloadsDir,
          proxyInfo
        );
        console.log(`✅ 下载完成: ${dmgPath}`);

        if (ctx.macos.isAntigravityRunning(appPath)) {
          console.log('检测到 Antigravity 正在运行，正在优雅退出后安装...');
          const exited = await ctx.macos.quitAntigravityGracefully(appPath, 15000);
          if (!exited) {
            const state = readUpdateState();
            writeUpdateState({
              ...state,
              pendingDesktopUpdate: {
                version: info.desktop.remoteVersion,
                dmgPath,
                downloadedAt: Date.now()
              }
            });
            console.log(
              '⚠️ 当前 Antigravity 未能在 15 秒内退出，已保存安装包，下次重启启动器时将自动完成更新。'
            );
            return summary;
          }
        }

        console.log('正在校验 Google 代码签名并原子安装至 /Applications/Antigravity.app ...');
        const inst = installDesktopDmg(dmgPath, appPath);
        const state = readUpdateState();
        delete state.pendingDesktopUpdate;
        state.lastInstalledDesktopVersion = inst.installedVersion;
        state.lastInstalledAt = Date.now();
        writeUpdateState(state);
        console.log(`✅ Antigravity 桌面端已更新至 v${inst.installedVersion}（官方签名完整）`);
        summary.desktopUpdated = true;
      } else {
        console.log(`ℹ️ Antigravity 桌面端已是最新 (v${info.desktop.localVersion})`);
      }

      return summary;
    });

    if (locked.kind === 'busy') {
      throw new Error(`另一个更新任务正在进行 (PID=${locked.holder?.pid || '?'})，请稍后重试`);
    }
    return locked.value;
  }
};
