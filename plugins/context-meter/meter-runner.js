'use strict';

const fs = require('fs');
const path = require('path');
const { ensureUserConfig, createLogger } = require('../../kernel/config');
const { assertIsolatedWrite } = require('../../kernel/test-guard');

const VENDOR_METER_DIR = path.resolve(__dirname, '..', '..', 'vendor', 'context-meter');

function sanitizeModulesState(stateDir) {
  assertIsolatedWrite(stateDir, 'Context Meter 状态目录');
  const modulesFile = path.join(stateDir, 'modules.json');
  try {
    fs.mkdirSync(stateDir, { recursive: true });
    let data = { schemaVersion: '0.8.8', modules: {} };
    if (fs.existsSync(modulesFile)) {
      const parsed = JSON.parse(fs.readFileSync(modulesFile, 'utf8'));
      if (parsed && typeof parsed === 'object') {
        data = {
          ...parsed,
          modules: parsed.modules && typeof parsed.modules === 'object' ? { ...parsed.modules } : {}
        };
      }
    }
    data.modules.meter = { ...(data.modules.meter || {}), enabled: true };
    data.modules.chinese = {
      ...(data.modules.chinese || {}),
      enabled: false,
      language: 'en'
    };
    delete data.modules.notificationI18n;
    data.modules.autoguard = { ...(data.modules.autoguard || {}), enabled: false };
    data.modules.hostGuard = { ...(data.modules.hostGuard || {}), enabled: false };
    fs.writeFileSync(modulesFile, JSON.stringify(data, null, 2) + '\n', 'utf8');
  } catch (_err) {
    // Non-fatal state normalization failure; vendor defaults also keep Chinese/hostGuard off.
  }
}

async function main() {
  const { config } = ensureUserConfig();
  const log = createLogger(config.logFile, 'context-meter-runner');
  const portArg = Number(process.argv[2] || process.env.AG_LIVE_CDP_PORT || 9222);
  const customStateDir = process.argv[3] || process.env.AG_METER_STATE_DIR || '';

  const { getStateDir } = require(path.join(VENDOR_METER_DIR, 'asar-engine.js'));
  const { runWatchDaemon } = require(path.join(VENDOR_METER_DIR, 'cli.js'));

  const stateDir = customStateDir ? path.resolve(customStateDir) : getStateDir();
  sanitizeModulesState(stateDir);

  log('INFO', `启动 Context Meter 会话伴侣 (PID=${process.pid}, cdpPort=${portArg}, stateDir=${stateDir})`);

  const res = await runWatchDaemon({
    port: portArg,
    strictPort: false,
    chinese: false,
    autoRecover: false,
    persistent: false,
    silent: true,
    bundleDir: VENDOR_METER_DIR,
    stateDir
  });

  if (res && res.alreadyRunning) {
    log('INFO', `Context Meter 伴侣已在运行 (PID=${res.pid})，本次实例自动退出`);
  } else {
    log('INFO', '检测到 Antigravity 会话结束，Context Meter 伴侣已自动退出');
  }
}

if (require.main === module) {
  main().catch((err) => {
    try {
      const { config } = ensureUserConfig();
      const log = createLogger(config.logFile, 'context-meter-runner');
      log('ERROR', `Context Meter 会话伴侣异常退出: ${err.stack || err.message}`);
    } catch (_logErr) {
      // Fallback to stderr if journal logger is unavailable.
      console.error(err);
    }
    process.exit(1);
  });
}

module.exports = { sanitizeModulesState };
