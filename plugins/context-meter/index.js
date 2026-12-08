'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { stripNestedHostEnv } = require('../../kernel/runtime');
const { isTestMode, isIsolatedTestPath } = require('../../kernel/test-guard');
const {
  getCandidateCdpPorts,
  fetchLocalJson,
  isPidAlive
} = require('../i18n-cdp/cdp-watcher');

const VENDOR_METER_DIR = path.resolve(__dirname, '..', '..', 'vendor', 'context-meter');

function resolveDefaultMeterStateDir(pluginConfig, expandHomeFn) {
  if (pluginConfig && typeof pluginConfig.stateDir === 'string' && pluginConfig.stateDir.trim()) {
    return path.resolve(expandHomeFn(pluginConfig.stateDir.trim()));
  }
  return path.join(os.homedir(), 'Library', 'Application Support', 'AntigravityContextMeter');
}

function getVendorVersion() {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(VENDOR_METER_DIR, 'package.json'), 'utf8'));
    return pkg.displayVersion || pkg.version || 'unknown';
  } catch (_err) {
    // Missing or unreadable vendor package.json; report unknown version.
    return 'unknown';
  }
}

function isHostI18nStripped() {
  return (
    !fs.existsSync(path.join(VENDOR_METER_DIR, 'i18n')) &&
    !fs.existsSync(path.join(VENDOR_METER_DIR, 'live-i18n.js')) &&
    !fs.existsSync(path.join(VENDOR_METER_DIR, 'macos-notification-i18n.js'))
  );
}

function buildMeterRunnerEnv(baseEnv = {}, proxyInfo = null, cdpPort = 9222, stateDir = '') {
  const cleaned = stripNestedHostEnv(baseEnv);
  const proxyEnv = proxyInfo && proxyInfo.env ? proxyInfo.env : {};
  const merged = {
    ...cleaned,
    ...proxyEnv,
    AG_LIVE_CDP_PORT: String(cdpPort),
    AG_BUNDLE_SOURCE_DIR: VENDOR_METER_DIR
  };
  if (stateDir) {
    merged.AG_METER_STATE_DIR = stateDir;
  }
  return merged;
}

function readMeterRuntimeState(stateDir) {
  let watchPid = null;
  let watchAlive = false;
  let liveHostPort = null;
  let liveHostPid = null;
  let liveHostAlive = false;

  const watchPidPath = path.join(stateDir, 'watch.pid');
  try {
    if (fs.existsSync(watchPidPath)) {
      const raw = JSON.parse(fs.readFileSync(watchPidPath, 'utf8'));
      watchPid = Number(raw && raw.pid) || null;
      watchAlive = Boolean(watchPid && isPidAlive(watchPid));
    }
  } catch (_err) {
    // Ignore stale or partially written watch.pid.
  }

  const liveSessionPath = path.join(stateDir, '.live-session.json');
  try {
    if (fs.existsSync(liveSessionPath)) {
      const raw = JSON.parse(fs.readFileSync(liveSessionPath, 'utf8'));
      liveHostPid = Number(raw && raw.pid) || null;
      liveHostPort = Number(raw && raw.port) || null;
      liveHostAlive = Boolean(liveHostPid && isPidAlive(liveHostPid));
    }
  } catch (_err) {
    // Ignore stale or partially written .live-session.json.
  }

  return { watchPid, watchAlive, liveHostPid, liveHostPort, liveHostAlive };
}

async function waitForPidExit(pid, timeoutMs = 3000, intervalMs = 50) {
  if (!pid || !isPidAlive(pid)) return true;
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
    if (!isPidAlive(pid)) return true;
  }
  return !isPidAlive(pid);
}

async function isCdpAliveOnPort(port) {
  try {
    const ver = await fetchLocalJson(port, '/json/version', 1200);
    return Boolean(ver && ver.webSocketDebuggerUrl);
  } catch (_err) {
    // Port unreachable or not serving DevTools JSON endpoint.
    return false;
  }
}

function spawnMeterRunner(ctx, cdpPort) {
  const stateDir = resolveDefaultMeterStateDir(ctx.pluginConfig, ctx.expandHome);
  if (isTestMode() && !isIsolatedTestPath(stateDir)) {
    ctx.log('INFO', '测试模式隔离护栏：跳过拉起真实 Context Meter 后台进程');
    return null;
  }
  const runtimeState = readMeterRuntimeState(stateDir);
  if (runtimeState.watchAlive) {
    ctx.log('INFO', `Context Meter 伴侣已在运行 (PID=${runtimeState.watchPid})，跳过重复拉起`);
    return runtimeState.watchPid;
  }

  const proxySvc = ctx.service('proxy');
  const proxyInfo = proxySvc ? proxySvc.info : null;
  const runnerScript = path.join(__dirname, 'meter-runner.js');
  const env = buildMeterRunnerEnv(process.env, proxyInfo, cdpPort, stateDir);

  const child = spawn(process.execPath, ['--no-warnings', runnerScript, String(cdpPort), stateDir], {
    detached: true,
    stdio: 'ignore',
    env
  });
  child.unref();
  ctx.log('INFO', `已启动 Context Meter 看板与多账号伴侣 (PID=${child.pid}, cdpPort=${cdpPort})`);
  return child.pid;
}

let activePort = null;

function resolveEffectivePort(ctx) {
  const i18nSvc = ctx.service('i18nCdp');
  if (i18nSvc && typeof i18nSvc.getPort === 'function') {
    const sharedPort = Number(i18nSvc.getPort());
    if (Number.isInteger(sharedPort) && sharedPort > 0) return sharedPort;
  }
  return Number(activePort || ctx.pluginConfig.cdpPort || 9222);
}

module.exports = {
  VENDOR_METER_DIR,
  buildMeterRunnerEnv,
  readMeterRuntimeState,
  waitForPidExit,

  onInit(ctx) {
    activePort = Number(ctx.pluginConfig.cdpPort || 9222);
    ctx.provide('contextMeter', {
      getVendorDir: () => VENDOR_METER_DIR,
      getPort: () => resolveEffectivePort(ctx)
    });
  },

  async onAlreadyRunning(ctx, { result }) {
    if (result.handled) {
      const port = resolveEffectivePort(ctx);
      activePort = port;
      spawnMeterRunner(ctx, port);
      return;
    }

    const preferredPort = resolveEffectivePort(ctx);
    const candidates = getCandidateCdpPorts({ preferredPort });
    for (const p of candidates) {
      if (await isCdpAliveOnPort(p)) {
        activePort = p;
        spawnMeterRunner(ctx, p);
        result.handled = true;
        return;
      }
    }

    if (!result.needsRestart) {
      result.needsRestart = true;
      result.reason =
        '检测到 Antigravity 已在运行，但未开启调试端口（无法热挂载用量看板与多账号面板）。\n\n是否优雅退出并重新启动？';
    }
  },

  async onArgsBuild(ctx, { args, dryRun }) {
    const existingFlag = args.find((a) => String(a).startsWith('--remote-debugging-port='));
    if (existingFlag) {
      const parsed = Number(String(existingFlag).split('=')[1]);
      if (Number.isInteger(parsed) && parsed > 0) {
        activePort = parsed;
      }
      return;
    }

    const preferredPort = Number(ctx.pluginConfig.cdpPort || 9222);
    activePort = dryRun ? preferredPort : await ctx.macos.findAvailablePort(preferredPort);
    args.push(`--remote-debugging-port=${activePort}`);
  },

  afterLaunch(ctx) {
    const port = resolveEffectivePort(ctx);
    spawnMeterRunner(ctx, port);
  },

  onCheck(ctx) {
    const stateDir = resolveDefaultMeterStateDir(ctx.pluginConfig, ctx.expandHome);
    const runtimeState = readMeterRuntimeState(stateDir);
    return {
      vendorVersion: getVendorVersion(),
      vendorDir: VENDOR_METER_DIR,
      hostI18nStripped: isHostI18nStripped(),
      cdpPort: resolveEffectivePort(ctx),
      stateDir,
      ...runtimeState
    };
  },

  async onCommand(ctx, cmd, argv = []) {
    if (cmd !== 'meter') return;
    const sub = argv[0] || 'status';
    const stateDir = resolveDefaultMeterStateDir(ctx.pluginConfig, ctx.expandHome);

    if (sub === 'status') {
      const report = {
        vendorVersion: getVendorVersion(),
        hostI18nStripped: isHostI18nStripped(),
        cdpPort: resolveEffectivePort(ctx),
        stateDir,
        ...readMeterRuntimeState(stateDir)
      };
      console.log(JSON.stringify(report, null, 2));
      return report;
    }

    if (sub === 'attach') {
      const port = resolveEffectivePort(ctx);
      const pid = spawnMeterRunner(ctx, port);
      const out = { attached: true, pid, cdpPort: port, stateDir };
      console.log(JSON.stringify(out, null, 2));
      return out;
    }

    if (sub === 'stop') {
      const { stopLiveBridge } = require(path.join(VENDOR_METER_DIR, 'cli.js'));
      const cur = readMeterRuntimeState(stateDir);
      if (cur.watchAlive && cur.watchPid) {
        try {
          process.kill(cur.watchPid, 'SIGTERM');
        } catch (_killErr) {
          // Process already exited concurrently.
        }
      }
      if (typeof stopLiveBridge === 'function') {
        await stopLiveBridge({ stateDir });
      }
      let watchExited = true;
      if (cur.watchAlive && cur.watchPid) {
        watchExited = await waitForPidExit(cur.watchPid, 3000, 50);
        if (!watchExited) {
          try {
            process.kill(cur.watchPid, 'SIGKILL');
          } catch (_forceKillErr) {
            // Process exited right before SIGKILL.
          }
          watchExited = await waitForPidExit(cur.watchPid, 500, 25);
        }
        if (watchExited) {
          const watchPidPath = path.join(stateDir, 'watch.pid');
          try {
            if (fs.existsSync(watchPidPath)) {
              const raw = JSON.parse(fs.readFileSync(watchPidPath, 'utf8'));
              if (Number(raw && raw.pid) === cur.watchPid) {
                fs.unlinkSync(watchPidPath);
              }
            }
          } catch (_pidCleanErr) {
            // Best-effort cleanup of exited watch.pid.
          }
        }
      }
      const out = {
        stopped: true,
        watchExited,
        previousWatchPid: cur.watchPid,
        previousLiveHostPid: cur.liveHostPid
      };
      console.log(JSON.stringify(out, null, 2));
      return out;
    }

    throw new Error(`未知 meter 子命令: ${sub}（可选: status | attach | stop）`);
  }
};
