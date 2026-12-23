'use strict';

const fs = require('fs');
const path = require('path');
const { ensureUserConfig, createLogger, LOCKS_DIR } = require('../../kernel/config');
const { withFileLock } = require('../../kernel/lock');
const { showMacNotification } = require('../../kernel/macos');
const { resolveProxy } = require('../proxy/proxy');
const {
  readUpdateState,
  writeUpdateState,
  checkAppUpdates,
  formatUpdateStatus,
  updateAgyCli,
  downloadDesktopDmg
} = require('./updater');

async function main() {
  const { config } = ensureUserConfig();
  const log = createLogger(config.logFile, 'app-updater-worker');
  const pluginCfg = (config.plugins && config.plugins['app-updater']) || {};
  const proxyCfg = (config.plugins && config.plugins.proxy) || {};

  if (pluginCfg.autoCheckOnLaunch === false) return;

  const locked = await withFileLock(
    path.join(LOCKS_DIR, 'app-updater.lock'),
    { owner: 'app-updater-worker', staleMs: 15 * 60 * 1000 },
    async () => {
      const intervalHours = Number(pluginCfg.checkIntervalHours ?? 6);
      const forceCheck = process.argv.includes('--force');
      const state = readUpdateState();
      const now = Date.now();

      if (!forceCheck && state.lastCheckedAt && now - state.lastCheckedAt < intervalHours * 3600 * 1000) {
        return;
      }

      writeStateSafe(state, now);
      const proxyInfo = proxyCfg.enabled !== false ? resolveProxy(proxyCfg) : { source: 'off', env: {} };

      try {
        const info = checkAppUpdates({
          appPath: config.appPath,
          downloadsDir: pluginCfg.downloadsDir,
          proxyInfo
        });

        log(
          'INFO',
          `版本检查: Desktop ${formatUpdateStatus(info.desktop)}, CLI ${formatUpdateStatus(info.cli)}`
        );

        if (pluginCfg.autoUpdateCli !== false && info.cli.hasUpdate) {
          try {
            const res = updateAgyCli(info.cli.path, proxyInfo, info.cli.remoteVersion);
            if (!res.skipped) {
              log('INFO', `agy CLI 自动更新完成: v${info.cli.localVersion} -> v${res.newVersion}`);
              showMacNotification(
                `Antigravity CLI (agy) 已自动更新至 v${res.newVersion}`,
                '反重力 CLI 自动更新'
              );
            }
          } catch (cliErr) {
            log('WARN', `agy CLI 自动更新失败: ${cliErr.message}`);
          }
        }

        if (pluginCfg.autoDownloadDesktop === true && info.desktop.hasUpdate && info.desktop.dmgUrl) {
          const dmgPath = downloadDesktopDmg(
            info.desktop.dmgUrl,
            info.desktop.remoteVersion,
            pluginCfg.downloadsDir,
            proxyInfo
          );
          if (fs.existsSync(dmgPath)) {
            writeUpdateState({
              ...readUpdateState(),
              lastCheckedAt: now,
              pendingDesktopUpdate: {
                version: info.desktop.remoteVersion,
                dmgPath,
                downloadedAt: now
              }
            });
            log('INFO', `已预下载官方桌面端安装包: ${dmgPath}`);
            showMacNotification(
              `Antigravity v${info.desktop.remoteVersion} 已下载，` +
                (pluginCfg.autoInstallPendingDesktopOnLaunch === true
                  ? '下次冷启动时将校验并安装'
                  : '可通过启动器手动校验并安装'),
              '反重力桌面端更新就绪'
            );
          }
        }
      } catch (err) {
        log('WARN', `后台自动检查更新失败（已忽略，不影响使用）: ${err.message}`);
      }
    }
  );

  if (locked.kind === 'busy') {
    log('INFO', `跳过重复的后台更新检查：锁被 PID=${locked.holder?.pid || '?'} 持有`);
  }
}

function writeStateSafe(state, now) {
  writeUpdateState({ ...state, lastCheckedAt: now });
}

main();
