'use strict';

const fs = require('fs');
const path = require('path');
const { USER_CONFIG_DIR, LOCKS_DIR, ensureUserConfig, createLogger } = require('../../kernel/config');
const { withFileLock } = require('../../kernel/lock');
const { showMacNotification } = require('../../kernel/macos');
const { resolveProxy } = require('../proxy/proxy');
const { runUpdateDict } = require('./update-dict');

const STATE_FILE = path.join(USER_CONFIG_DIR, 'state', 'i18n-update-state.json');

function readState() {
  try {
    return JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
  } catch (_err) {
    // Missing or unreadable state file; treat as never checked.
    return {};
  }
}

function writeState(state) {
  fs.mkdirSync(path.dirname(STATE_FILE), { recursive: true });
  fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2) + '\n', 'utf8');
}

async function main() {
  const { config } = ensureUserConfig();
  const log = createLogger(config.logFile, 'i18n-cdp-worker');
  const pluginCfg = (config.plugins && config.plugins['i18n-cdp']) || {};
  const proxyCfg = (config.plugins && config.plugins.proxy) || {};

  if (pluginCfg.autoUpdateDictOnLaunch === false) return;

  const locked = await withFileLock(
    path.join(LOCKS_DIR, 'dict-update.lock'),
    { owner: 'i18n-cdp-worker', staleMs: 5 * 60 * 1000 },
    async () => {
      const intervalHours = Number(pluginCfg.dictCheckIntervalHours ?? 4);
      const forceCheck = process.argv.includes('--force');
      const state = readState();
      const now = Date.now();

      if (!forceCheck && state.lastCheckedAt && now - state.lastCheckedAt < intervalHours * 3600 * 1000) {
        return;
      }

      writeState({ ...state, lastCheckedAt: now });
      const proxyInfo = proxyCfg.enabled !== false ? resolveProxy(proxyCfg) : { source: 'off' };

      try {
        const res = await runUpdateDict({
          proxyInfo,
          customDictPath: pluginCfg.customDictPath,
          quiet: true,
          force: false
        });
        if (res.updated) {
          log('INFO', `后台自动更新词库成功: v${res.version} (${res.entryCount} 条)`);
          writeState({ ...readState(), lastCheckedAt: now, lastUpdatedVersion: res.version, lastUpdatedAt: now });
          showMacNotification(
            `汉化词库已自动更新至 v${res.version}（${res.entryCount} 条），守护进程将自动热更新生效`,
            '词库自动更新'
          );
        } else {
          log('INFO', `后台词库检查完成：当前已是最新 (v${res.localVersion})`);
        }
      } catch (err) {
        log('WARN', `后台自动检查词库失败（已忽略，不影响使用）: ${err.message}`);
      }
    }
  );

  if (locked.kind === 'busy') {
    log('INFO', `跳过重复的后台词库检查：锁被 PID=${locked.holder?.pid || '?'} 持有`);
  }
}

main();
