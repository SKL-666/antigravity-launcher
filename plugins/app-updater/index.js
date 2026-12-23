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
  formatUpdateStatus,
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
    if (ctx.pluginConfig.autoInstallPendingDesktopOnLaunch !== true) return;
    if (ctx.macos.isAntigravityRunning(appPath)) return;

    const locked = await ctx.lock.withLock('app-updater', { staleMs: 15 * 60 * 1000 }, async () => {
      const state = readUpdateState();
      const pending = state.pendingDesktopUpdate;
      if (!pending || !pending.dmgPath || !fs.existsSync(pending.dmgPath)) return;

      const localVer = getLocalDesktopVersion(appPath);
      if (localVer && ctx.macos.compareVersions(pending.version, localVer) <= 0) {
        delete state.pendingDesktopUpdate;
        writeUpdateState(state);
        return;
      }

      ctx.log('INFO', `冷启动前发现已预下载的官方安装包 v${pending.version}，开始校验签名和版本并安装...`);
      const res = await installDesktopDmg(
        pending.dmgPath, appPath, pending.version, () => !ctx.macos.isAntigravityRunning(appPath)
      );
      if (res.pending) return;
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
      autoDownloadDesktop: ctx.pluginConfig.autoDownloadDesktop === true,
      autoInstallPendingDesktopOnLaunch:
        ctx.pluginConfig.autoInstallPendingDesktopOnLaunch === true,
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
        console.log(`• 桌面端 App  ${formatUpdateStatus(info.desktop)}`);
        console.log(`• CLI (agy)  ${formatUpdateStatus(info.cli)}`);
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
        const cliRes = updateAgyCli(info.cli.path, proxyInfo, info.cli.remoteVersion);
        console.log(cliRes.skipped
          ? `agy CLI 当前已是 v${cliRes.newVersion}，跳过更新`
          : `✅ agy CLI 已更新至 v${cliRes.newVersion}`);
        summary.cliUpdated = !cliRes.skipped;
      } else {
        console.log(`ℹ️ agy CLI  ${formatUpdateStatus(info.cli)}`);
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

        console.log('正在校验 Google 签名、应用标识及版本...');
        const inst = await installDesktopDmg(dmgPath, appPath, info.desktop.remoteVersion, async () => {
          if (!ctx.macos.isAntigravityRunning(appPath)) return true;
          console.log('安装包校验通过，正在请求 Antigravity 退出...');
          return ctx.macos.quitAntigravityGracefully(appPath, 15000);
        });
        const state = readUpdateState();
        if (inst.pending) {
          writeUpdateState({
            ...state,
            pendingDesktopUpdate: { version: info.desktop.remoteVersion, dmgPath, downloadedAt: Date.now() }
          });
          console.log('⚠️ 客户端未退出，已保留安装包。退出客户端后可重新执行更新。');
          return summary;
        }
        delete state.pendingDesktopUpdate;
        state.lastInstalledDesktopVersion = inst.installedVersion;
        state.lastInstalledAt = Date.now();
        writeUpdateState(state);
        console.log(`✅ Antigravity 桌面端已更新至 v${inst.installedVersion}（官方签名完整）`);
        summary.desktopUpdated = true;
      } else {
        console.log(`ℹ️ Antigravity 桌面端  ${formatUpdateStatus(info.desktop)}`);
      }

      return summary;
    });

    if (locked.kind === 'busy') {
      throw new Error(`另一个更新任务正在进行 (PID=${locked.holder?.pid || '?'})，请稍后重试`);
    }
    return locked.value;
  }
};
