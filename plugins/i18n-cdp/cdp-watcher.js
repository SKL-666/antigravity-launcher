'use strict';

const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { USER_CONFIG_DIR, ensureUserConfig, createLogger } = require('../../kernel/config');
const {
  inspectAntigravityProcess,
  isShipItRunning,
  showMacNotification
} = require('../../kernel/macos');
const { shouldBlockLiveCdpInTest } = require('../../kernel/test-guard');
const {
  buildInjectionPayload,
  getDictFingerprint,
  EXTERNAL_I18N_DETECT_EXPR,
  NATIVE_ZH_DETECT_EXPR
} = require('./payload');

const PID_FILE = path.join(USER_CONFIG_DIR, 'watcher.pid');
const PORT_FILE = path.join(USER_CONFIG_DIR, 'watcher.port');
const RELAUNCH_STATE_FILE = path.join(USER_CONFIG_DIR, 'state', 'last-auto-relaunch.json');

/**
 * Built-in plugin:// iframe prefixes allowed for UI localization.
 * Prevents accidentally injecting into third-party Marketplace plugins or MCP Apps.
 */
const DEFAULT_BUILTIN_PLUGIN_PREFIXES = [
  'plugin://swarm/',
  'plugin://swarm--',
  'plugin://antigravity/',
  'plugin://antigravity--',
  'plugin://agy/',
  'plugin://agy--',
  'plugin://google-antigravity/',
  'plugin://google-antigravity--',
  'plugin://builtin/',
  'plugin://builtin--'
];

function isAllowedPluginIframeUrl(url, options = {}) {
  if (!url || typeof url !== 'string') return false;
  const lower = url.trim().toLowerCase();
  if (!lower.startsWith('plugin://')) return false;
  if (options.includeAllPluginIframes === true) return true;
  const allowlist =
    Array.isArray(options.pluginIframeAllowlist) && options.pluginIframeAllowlist.length > 0
      ? options.pluginIframeAllowlist
      : DEFAULT_BUILTIN_PLUGIN_PREFIXES;
  return allowlist.some((prefix) => {
    const normalized = String(prefix || '').trim().toLowerCase();
    return normalized && lower.startsWith(normalized);
  });
}

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]']);

function shouldInjectTarget(target, options = {}) {
  if (!target || !['page', 'iframe', 'webview'].includes(target.type)) return false;
  try {
    const ws = new URL(target.webSocketDebuggerUrl);
    if (ws.protocol !== 'ws:' || !LOOPBACK.has(ws.hostname) || ws.username || ws.password) return false;
    if (options.cdpPort && Number(ws.port || 80) !== Number(options.cdpPort)) return false;
    const url = new URL(target.url);
    if (url.username || url.password) return false;
    if (url.protocol === 'plugin:') return isAllowedPluginIframeUrl(url.href, options);
    // Embedded browser pages, HTML/SVG previews and subframes are not Hub windows.
    return target.type === 'page' && (
      (['http:', 'https:'].includes(url.protocol) && LOOPBACK.has(url.hostname)) ||
      (url.protocol === 'app:' && url.hostname === 'antigravity')
    );
  } catch (_err) {
    // Incomplete metadata during navigation is retried on the next poll.
    return false;
  }
}

// Recheck inside Runtime.evaluate to cover navigation between target listing, probing and
// injection. Only compare protocol and host, never send URL paths or bootstrap tokens.
function documentGuard(url) {
  const { protocol, host } = new URL(url);
  const sameHost = `location.protocol === ${JSON.stringify(protocol)} && location.host === ${JSON.stringify(host)}`;
  if (protocol === 'plugin:') return sameHost;
  // These Hub preload APIs are present in both local and SSH windows. Never call them.
  return `${sameHost} && window.top === window && document.readyState !== 'loading' &&
    window.electronNative && (typeof window.nativeNotifications?.send === 'function' ||
    typeof window.nativeStorage?.getItems === 'function')`;
}

function getDefaultAntigravityAppDataDir() {
  if (process.platform === 'darwin') {
    return path.join(os.homedir(), 'Library', 'Application Support', 'Antigravity');
  }
  return path.join(os.homedir(), '.config', 'Antigravity');
}

/**
 * Read the actual active remote debugging port recorded by Electron in `DevToolsActivePort`.
 */
function readDevToolsActivePort(appDataDir = getDefaultAntigravityAppDataDir()) {
  const portFile = path.join(appDataDir, 'DevToolsActivePort');
  try {
    const firstLine = fs.readFileSync(portFile, 'utf8').split(/\r?\n/)[0].trim();
    const port = Number(firstLine);
    if (Number.isInteger(port) && port >= 1 && port <= 65535) return port;
    return null;
  } catch (_err) {
    // DevToolsActivePort absent when Electron was launched without remote debugging.
    return null;
  }
}

function getCandidateCdpPorts({
  savedPort = null,
  preferredPort = 9222,
  processPort = null,
  appDataDir,
  explicitTestPort = null
} = {}) {
  if (shouldBlockLiveCdpInTest({ appDataDir, explicitTestPort })) {
    return [];
  }
  const activePort = readDevToolsActivePort(appDataDir);
  const candidates = [explicitTestPort, processPort, savedPort, activePort, preferredPort]
    .map((p) => Number(p))
    .filter((p) => Number.isInteger(p) && p >= 1 && p <= 65535);
  return Array.from(new Set(candidates));
}

function fetchLocalJson(port, urlPath = '/json/list', timeoutMs = 2000) {
  return new Promise((resolve, reject) => {
    const req = http.get(
      {
        host: '127.0.0.1',
        port: Number(port),
        path: urlPath,
        timeout: timeoutMs
      },
      (res) => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => {
          body += chunk;
        });
        res.on('end', () => {
          if (res.statusCode !== 200) return reject(new Error(`HTTP ${res.statusCode}`));
          try {
            resolve(JSON.parse(body));
          } catch (err) {
            reject(err);
          }
        });
      }
    );
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
  });
}

function runCdpCommands(wsUrl, commands, timeoutMs = 8000) {
  return new Promise((resolve, reject) => {
    if (typeof WebSocket !== 'function') {
      return reject(new Error('当前 Node.js 版本不支持内置 WebSocket，请升级至 Node.js >= 22'));
    }

    let settled = false;
    const ws = new WebSocket(wsUrl);
    const pending = new Map();
    const results = [];
    let nextId = 1;

    const finish = (err, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        ws.close();
      } catch (_closeErr) {
        // WebSocket may already be closed during error teardown.
      }
      if (err) reject(err);
      else resolve(value);
    };

    const timer = setTimeout(() => finish(new Error('CDP command timeout')), timeoutMs);
    ws.addEventListener('error', () => finish(new Error('CDP WebSocket connection error')));
    ws.addEventListener('close', () => {
      if (!settled) finish(new Error('CDP WebSocket closed prematurely'));
    });

    ws.addEventListener('message', (event) => {
      let msg;
      try {
        msg = JSON.parse(typeof event.data === 'string' ? event.data : String(event.data));
      } catch (_parseErr) {
        // Ignore non-JSON frames from DevTools endpoint.
        return;
      }
      if (!msg.id || !pending.has(msg.id)) return;
      const idx = pending.get(msg.id);
      pending.delete(msg.id);
      // Protocol errors and page exceptions can contain user text or tokens.
      if (msg.error || !msg.result || msg.result.exceptionDetails) {
        return finish(new Error(msg.error ? 'CDP protocol error' : 'CDP evaluation failed'));
      }
      results[idx] = msg;
      if (pending.size === 0) finish(null, results);
    });

    ws.addEventListener('open', () => {
      commands.forEach((cmd, idx) => {
        const id = nextId++;
        pending.set(id, idx);
        ws.send(JSON.stringify({ id, method: cmd.method, params: cmd.params || {} }));
      });
    });
  });
}

// Probe only the current document. Preloading via Page.addScriptToEvaluateOnNewDocument
// would also affect unapproved child frames and future navigations.
async function ensureTargetInjected(target, payloadOrBundle, registeredHashMap, log, options = {}) {
  if (!shouldInjectTarget(target, options)) return false;
  const bundle = typeof payloadOrBundle === 'string' ? { payload: payloadOrBundle } : payloadOrBundle;
  const targetHash = bundle.hash || 'legacy';
  const guard = documentGuard(target.url);
  const probeExpr = `(function () {
    if (!(${guard})) return { host: false };
    var hash = window.__agyI18nPayloadHash || (window.__agyDomTranslatorInitialized ? 'legacy' : '');
    var mode = window.__AGY_LAUNCHER_I18N_STATUS__?.mode || (window.__agyDomTranslatorInitialized ? 'full' : '');
    var externalActive = (${EXTERNAL_I18N_DETECT_EXPR})(window);
    var nativeZh = (${NATIVE_ZH_DETECT_EXPR})(window);
    return { host: true, hash, mode, externalActive, nativeZh };
  })()`;

  async function probe() {
    const [reply] = await runCdpCommands(target.webSocketDebuggerUrl, [{
      method: 'Runtime.evaluate',
      params: { expression: probeExpr, returnByValue: true, silent: true }
    }]);
    const state = reply.result.result?.value;
    if (typeof state?.host !== 'boolean') throw new Error('CDP probe failed');
    return state;
  }

  const current = await probe();
  if (!current.host) return false;
  const desiredMode = bundle.companionAutoYield !== false && current.externalActive
    ? 'companion-yielded'
    : current.nativeZh ? 'native-zh' : 'full';
  if (current.hash === targetHash && current.mode === desiredMode) return false;

  registeredHashMap.delete(target.id);
  await runCdpCommands(target.webSocketDebuggerUrl, [{
    method: 'Runtime.evaluate',
    params: { expression: `if (${guard}) {\n${bundle.payload}\n}`, silent: true }
  }], 15000);
  const confirmed = await probe();
  if (!confirmed.host || confirmed.hash !== targetHash || confirmed.mode !== desiredMode) {
    throw new Error('CDP localization state not confirmed');
  }

  if (registeredHashMap instanceof Map) registeredHashMap.set(target.id, targetHash);
  else registeredHashMap.add(target.id);
  if (log) {
    const action = current.hash && current.hash !== targetHash ? '已热更新词库' : '已确认汉化状态';
    log('INFO', `${action} (${targetHash}) -> [${target.type}] ${desiredMode}`);
  }
  return true;
}

function isPidAlive(pid) {
  if (!pid || !Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    // EPERM indicates a live process owned by another user; ESRCH indicates dead.
    return err && err.code === 'EPERM';
  }
}

function writeWatcherPid(port) {
  fs.mkdirSync(USER_CONFIG_DIR, { recursive: true });
  fs.writeFileSync(PID_FILE, String(process.pid), 'utf8');
  fs.writeFileSync(PORT_FILE, String(port), 'utf8');
}

function cleanupWatcherPid() {
  try {
    if (fs.existsSync(PID_FILE) && fs.readFileSync(PID_FILE, 'utf8').trim() === String(process.pid)) {
      fs.unlinkSync(PID_FILE);
      if (fs.existsSync(PORT_FILE)) fs.unlinkSync(PORT_FILE);
    }
  } catch (_err) {
    // Best-effort PID file cleanup on process exit.
  }
}

function readLastAutoRelaunchAt(stateFile = RELAUNCH_STATE_FILE) {
  try {
    if (!fs.existsSync(stateFile)) return 0;
    const data = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
    return Number(data && data.lastAutoRelaunchAt) || 0;
  } catch (_err) {
    // Missing or unreadable relaunch state file; treat as no prior relaunch.
    return 0;
  }
}

function writeLastAutoRelaunchAt(now, newPid, stateFile = RELAUNCH_STATE_FILE) {
  try {
    fs.mkdirSync(path.dirname(stateFile), { recursive: true });
    fs.writeFileSync(
      stateFile,
      JSON.stringify({ lastAutoRelaunchAt: now, newPid, watcherPid: process.pid }, null, 2) + '\n',
      'utf8'
    );
  } catch (_err) {
    // Best-effort cooldown persistence; in-memory counter still guards current process.
  }
}

/**
 * Pure state machine deciding how the watcher reacts when the active CDP port disconnects.
 * Distinguishes normal Cmd+Q exit from DevTools port shifts, Squirrel ShipIt updates, and bare self-restarts.
 */
function evaluateDisconnectRecovery(state, envSnapshot, options = {}) {
  const {
    everConnected = false,
    lastConnectedAppPid = null,
    consecutiveFailures = 0,
    autoRelaunchCount = 0,
    lastAutoRelaunchAt = 0,
    sawShipIt = false
  } = state || {};
  const shipItWaitChecks = Number.isFinite(state && state.shipItWaitChecks)
    ? state.shipItWaitChecks
    : consecutiveFailures;
  const postShipItChecks = Number.isFinite(state && state.postShipItChecks)
    ? state.postShipItChecks
    : 0;
  const {
    candidateLivePort = null,
    appProcess = { running: false, pid: null, hasRemoteDebuggingPort: false },
    shipItRunning = false,
    now = Date.now()
  } = envSnapshot || {};

  const maxInitialWaitChecks = Number(options.maxInitialWaitChecks || 40);
  const maxPostDisconnectChecks = Number(options.maxPostDisconnectChecks || 6);
  const maxShipItWaitChecks = Number(options.maxShipItWaitChecks || 120);
  const maxPostShipItChecks = Number(options.maxPostShipItChecks || 20);
  const autoHealSelfRestart = options.autoHealSelfRestart !== false;
  const relaunchCooldownMs = Number(options.relaunchCooldownMs || 60000);

  if (Number.isInteger(candidateLivePort) && candidateLivePort > 0) {
    return {
      action: 'rebind-port',
      port: candidateLivePort,
      appPid: appProcess && appProcess.pid ? appProcess.pid : null
    };
  }

  if (!everConnected) {
    return consecutiveFailures >= maxInitialWaitChecks
      ? { action: 'exit-timeout' }
      : { action: 'wait' };
  }

  const pidChangedToBare = Boolean(
    appProcess &&
      appProcess.running &&
      appProcess.pid &&
      (lastConnectedAppPid ? appProcess.pid !== lastConnectedAppPid : sawShipIt) &&
      !appProcess.hasRemoteDebuggingPort
  );
  const withinCooldown = lastAutoRelaunchAt > 0 && now - lastAutoRelaunchAt < relaunchCooldownMs;

  if (autoHealSelfRestart && pidChangedToBare && autoRelaunchCount < 1 && !withinCooldown) {
    return { action: 'relaunch-bare-restart', newPid: appProcess.pid };
  }

  const pidChangedWithCdp = Boolean(
    appProcess &&
      appProcess.running &&
      appProcess.pid &&
      lastConnectedAppPid &&
      appProcess.pid !== lastConnectedAppPid &&
      appProcess.hasRemoteDebuggingPort
  );
  if (
    pidChangedWithCdp &&
    (consecutiveFailures < maxInitialWaitChecks || (sawShipIt && postShipItChecks < maxPostShipItChecks))
  ) {
    return {
      action: 'wait-new-cdp',
      newPid: appProcess.pid,
      port: appProcess.remoteDebuggingPort || null
    };
  }

  const shipItWaiting = Boolean(
    (!appProcess ||
      !appProcess.running ||
      (lastConnectedAppPid && appProcess.pid === lastConnectedAppPid)) &&
      shipItRunning
  );
  if (shipItWaiting) {
    return shipItWaitChecks < maxShipItWaitChecks
      ? { action: 'wait-shipit' }
      : { action: 'exit-shipit-timeout' };
  }

  if (sawShipIt && !shipItRunning && postShipItChecks < maxPostShipItChecks) {
    return { action: 'wait-post-shipit' };
  }

  if (consecutiveFailures >= maxPostDisconnectChecks) {
    return { action: 'exit-closed' };
  }

  return { action: 'wait' };
}

async function probeAlternateLivePort(currentPort, preferredPort, processPort = null) {
  const candidates = getCandidateCdpPorts({ savedPort: currentPort, preferredPort, processPort }).filter(
    (p) => p !== Number(currentPort)
  );
  for (const cand of candidates) {
    try {
      const ver = await fetchLocalJson(cand, '/json/version', 800);
      if (ver && ver.webSocketDebuggerUrl) return cand;
    } catch (_probeErr) {
      // Candidate port not listening; continue checking remaining candidates.
    }
  }
  return null;
}

async function startWatcher(portArg) {
  delete process.env.HTTP_PROXY;
  delete process.env.http_proxy;
  delete process.env.HTTPS_PROXY;
  delete process.env.https_proxy;
  delete process.env.ALL_PROXY;
  delete process.env.all_proxy;

  const { config } = ensureUserConfig();
  const appPath = config.appPath || '/Applications/Antigravity.app';
  const pluginCfg = (config.plugins && config.plugins['i18n-cdp']) || {};
  const log = createLogger(config.logFile, 'i18n-cdp-watcher');
  let port = Number(portArg || readDevToolsActivePort() || pluginCfg.cdpPort || 9222);
  const pollIntervalMs = Math.max(500, Number(pluginCfg.pollIntervalMs || 1500));
  const targetFilterOptions = {
    includeAllPluginIframes: pluginCfg.includeAllPluginIframes === true,
    pluginIframeAllowlist: pluginCfg.pluginIframeAllowlist
  };
  const payloadOptions = {
    customDictPath: pluginCfg.customDictPath,
    translateNotifications: pluginCfg.translateNotifications !== false,
    companionAutoYield: pluginCfg.companionAutoYield !== false
  };

  let lastFingerprint = getDictFingerprint(pluginCfg.customDictPath);
  let built = buildInjectionPayload(payloadOptions);

  writeWatcherPid(port);
  process.on('exit', cleanupWatcherPid);
  process.on('SIGINT', () => {
    cleanupWatcherPid();
    process.exit(0);
  });
  process.on('SIGTERM', () => {
    cleanupWatcherPid();
    process.exit(0);
  });

  log(
    'INFO',
    `CDP 汉化守护启动 (PID=${process.pid}, port=${port}, dict=v${built.version}/${built.source}, hash=${built.hash}, entries=${built.entryCount}, notif=${built.translateNotifications}, yield=${built.companionAutoYield})`
  );

  const registeredHashes = new Map();
  const retries = new Map();
  let everConnected = false;
  let lastConnectedAppPid = null;
  let consecutiveFailures = 0;
  let autoRelaunchCount = 0;
  const lastAutoRelaunchAt = readLastAutoRelaunchAt();
  let tickCount = 0;
  let sawShipIt = false;
  let shipItWaitChecks = 0;
  let postShipItChecks = 0;
  let loggedShipItWait = false;
  let loggedPostShipItWait = false;
  let tickInFlight = false;
  const maxInitialWaitChecks = Math.ceil(60000 / pollIntervalMs);
  const maxPostDisconnectChecks = Math.max(5, Math.ceil(8000 / pollIntervalMs));
  const shipItWaitTimeoutMs = Math.max(30000, Number(pluginCfg.shipItWaitTimeoutMs || 180000));
  const postShipItGraceMs = Math.max(10000, Number(pluginCfg.postShipItGraceMs || 30000));
  const maxShipItWaitChecks = Math.max(20, Math.ceil(shipItWaitTimeoutMs / pollIntervalMs));
  const maxPostShipItChecks = Math.max(8, Math.ceil(postShipItGraceMs / pollIntervalMs));

  const tick = async () => {
    if (tickInFlight) return;
    tickInFlight = true;
    try {
      tickCount++;
      if (tickCount % 5 === 0) {
        const nextFp = getDictFingerprint(pluginCfg.customDictPath);
        if (nextFp !== lastFingerprint) {
          try {
            const nextBuilt = buildInjectionPayload(payloadOptions);
            lastFingerprint = nextFp;
            if (nextBuilt.hash !== built.hash) {
              log(
                'INFO',
                `检测到磁盘词库变更 (v${built.version}#${built.hash} -> v${nextBuilt.version}#${nextBuilt.hash})，触发运行中窗口热更新`
              );
              built = nextBuilt;
            }
          } catch (reloadErr) {
            log('WARN', `重新组装词库失败，保留当前版本继续运行: ${reloadErr.message}`);
          }
        }
      }

      try {
        const targets = await fetchLocalJson(port, '/json/list', 2000);
        if (!everConnected || lastConnectedAppPid === null || consecutiveFailures > 0 || tickCount % 5 === 0) {
          const proc = inspectAntigravityProcess(appPath);
          if (proc.running && proc.pid) {
            lastConnectedAppPid = proc.pid;
          }
        }
        everConnected = true;
        consecutiveFailures = 0;
        sawShipIt = false;
        shipItWaitChecks = 0;
        postShipItChecks = 0;
        loggedShipItWait = false;
        loggedPostShipItWait = false;

        const activeIds = new Set();
        targetFilterOptions.cdpPort = port;
        for (const target of targets) {
          if (!shouldInjectTarget(target, targetFilterOptions)) continue;
          activeIds.add(target.id);
          const retry = retries.get(target.id);
          if (retry && Date.now() < retry.at) continue;
          try {
            await ensureTargetInjected(target, built, registeredHashes, log, targetFilterOptions);
            retries.delete(target.id);
          } catch (_injectErr) {
            registeredHashes.delete(target.id);
            const delay = Math.min(30000, retry ? retry.delay * 2 : pollIntervalMs);
            retries.set(target.id, { at: Date.now() + delay, delay });
            if (!retry) log('WARN', `未确认汉化挂载 [${target.type}]，将限速重试`);
          }
        }

        for (const map of [registeredHashes, retries]) {
          for (const id of map.keys()) if (!activeIds.has(id)) map.delete(id);
        }
      } catch (_pollErr) {
        // CDP port temporarily unreachable (app starting up, updating via ShipIt, or shutting down).
        consecutiveFailures++;
        const appProcess = inspectAntigravityProcess(appPath);
        const candidateLivePort = await probeAlternateLivePort(
          port,
          pluginCfg.cdpPort || 9222,
          appProcess.remoteDebuggingPort
        );
        const shipItRunning = isShipItRunning();
        const now = Date.now();

        if (shipItRunning) {
          sawShipIt = true;
          shipItWaitChecks++;
          postShipItChecks = 0;
          loggedPostShipItWait = false;
        } else if (sawShipIt) {
          postShipItChecks++;
        }

        const decision = evaluateDisconnectRecovery(
          {
            everConnected,
            lastConnectedAppPid,
            consecutiveFailures,
            autoRelaunchCount,
            lastAutoRelaunchAt,
            currentPort: port,
            sawShipIt,
            shipItWaitChecks,
            postShipItChecks
          },
          { candidateLivePort, appProcess, shipItRunning, now },
          {
            maxInitialWaitChecks,
            maxPostDisconnectChecks,
            maxShipItWaitChecks,
            maxPostShipItChecks,
            autoHealSelfRestart: pluginCfg.autoHealSelfRestart !== false,
            relaunchCooldownMs: 60000
          }
        );

        if (decision.action === 'rebind-port') {
          log('INFO', `检测到客户端调试端口迁移 (${port} -> ${decision.port})，自动无缝重绑`);
          port = decision.port;
          if (decision.appPid) lastConnectedAppPid = decision.appPid;
          writeWatcherPid(port);
          registeredHashes.clear();
          retries.clear();
          consecutiveFailures = 0;
          sawShipIt = false;
          shipItWaitChecks = 0;
          postShipItChecks = 0;
          loggedShipItWait = false;
          loggedPostShipItWait = false;
          return;
        }

        if (decision.action === 'wait-shipit') {
          if (!loggedShipItWait) {
            loggedShipItWait = true;
            log('INFO', '检测到官方 Squirrel (ShipIt) 正在应用客户端更新，等待重启完成后自动恢复挂载...');
          }
          return;
        }

        if (decision.action === 'wait-post-shipit') {
          if (!loggedPostShipItWait) {
            loggedPostShipItWait = true;
            log('INFO', '官方 Squirrel (ShipIt) 更新进程已结束，继续等待新版 Antigravity 启动并恢复挂载...');
          }
          return;
        }

        if (decision.action === 'wait-new-cdp') {
          return;
        }

        if (decision.action === 'relaunch-bare-restart') {
          autoRelaunchCount++;
          writeLastAutoRelaunchAt(now, decision.newPid);
          log(
            'INFO',
            `检测到客户端内部自重启后缺少调试端口 (旧 PID=${lastConnectedAppPid} -> 新 PID=${decision.newPid})，触发单次无感重挂...`
          );
          showMacNotification('检测到客户端更新/自重启，正在自动恢复代理与中文挂载', '反重力自动重挂');
          cleanupWatcherPid();
          const launcherEntry = path.resolve(__dirname, '..', '..', 'bin', 'launcher.js');
          const child = spawn(process.execPath, ['--no-warnings', launcherEntry, '--relaunch-bare'], {
            detached: true,
            stdio: 'ignore',
            env: { ...process.env }
          });
          child.unref();
          process.exit(0);
        }

        if (
          decision.action === 'exit-closed' ||
          decision.action === 'exit-timeout' ||
          decision.action === 'exit-shipit-timeout'
        ) {
          const exitMsg =
            decision.action === 'exit-shipit-timeout'
              ? '等待官方 Squirrel (ShipIt) 更新超时，汉化守护进程自动退出。'
              : decision.action === 'exit-closed'
                ? '检测到 Antigravity 已关闭，汉化守护进程自动退出。'
                : `等待 CDP 端口 ${port} 超时，守护进程自动退出。`;
          log('INFO', exitMsg);
          cleanupWatcherPid();
          process.exit(0);
        }
      }
    } finally {
      tickInFlight = false;
    }
  };

  await tick();
  setInterval(tick, pollIntervalMs);
}

if (require.main === module) {
  startWatcher(process.argv[2]).catch((err) => {
    try {
      const { config } = ensureUserConfig();
      const log = createLogger(config.logFile, 'i18n-cdp-watcher');
      log('ERROR', `CDP 汉化守护异常退出: ${err.stack || err.message}`);
    } catch (_logErr) {
      // Fallback to stderr when journal logger itself is unavailable.
      console.error(err);
    }
    cleanupWatcherPid();
    process.exit(1);
  });
}

module.exports = {
  PID_FILE,
  PORT_FILE,
  RELAUNCH_STATE_FILE,
  DEFAULT_BUILTIN_PLUGIN_PREFIXES,
  isAllowedPluginIframeUrl,
  shouldInjectTarget,
  readDevToolsActivePort,
  getCandidateCdpPorts,
  evaluateDisconnectRecovery,
  fetchLocalJson,
  runCdpCommands,
  ensureTargetInjected,
  isPidAlive,
  startWatcher
};
