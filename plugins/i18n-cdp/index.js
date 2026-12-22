'use strict';

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { sleep } = require('../../kernel/macos');
const {
  PID_FILE,
  PORT_FILE,
  getCandidateCdpPorts,
  fetchLocalJson,
  isPidAlive
} = require('./cdp-watcher');
const { buildInjectionPayload } = require('./payload');
const { runUpdateDict } = require('./update-dict');

async function isCdpAliveOnPort(port) {
  try {
    const ver = await fetchLocalJson(port, '/json/version', 1200);
    return Boolean(ver && ver.webSocketDebuggerUrl);
  } catch (_err) {
    // Port unreachable or not serving DevTools JSON endpoint.
    return false;
  }
}

async function waitForPidExit(
  pid,
  timeoutMs = 500,
  stepMs = 25,
  checkAlive = isPidAlive,
  sleepFn = sleep
) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!checkAlive(pid)) return true;
    await sleepFn(stepMs);
  }
  return !checkAlive(pid);
}

async function spawnWatcherIfNeeded(cdpPort, log, options = {}) {
  const {
    replaceExisting = false,
    pidFile = PID_FILE,
    portFile = PORT_FILE,
    isPidAliveFn = isPidAlive,
    killPidFn = process.kill,
    spawnFn = spawn,
    sleepFn = sleep,
    waitExitTimeoutMs = 500
  } = options;

  let replacedPid = null;
  try {
    if (fs.existsSync(pidFile) && fs.existsSync(portFile)) {
      const existingPid = Number(fs.readFileSync(pidFile, 'utf8').trim());
      const existingPort = Number(fs.readFileSync(portFile, 'utf8').trim());
      if (isPidAliveFn(existingPid)) {
        if (!replaceExisting && existingPort === Number(cdpPort)) {
          log('INFO', `汉化守护进程已在运行 (PID=${existingPid}, port=${existingPort})，跳过重复启动`);
          return { action: 'reused', pid: existingPid, port: existingPort };
        }
        const reason =
          existingPort !== Number(cdpPort)
            ? `端口变更 (${existingPort} -> ${cdpPort})`
            : '启动器已开启新会话';
        log('INFO', `正在替换旧汉化守护进程 (PID=${existingPid}, port=${existingPort}, 原因=${reason})`);
        if (existingPid !== process.pid) {
          try {
            killPidFn(existingPid, 'SIGTERM');
          } catch (_killErr) {
            // Previous watcher exited between liveness check and SIGTERM.
          }
          await waitForPidExit(existingPid, waitExitTimeoutMs, 25, isPidAliveFn, sleepFn);
          replacedPid = existingPid;
        }
      }
    }
  } catch (err) {
    log('WARN', `检查既有守护进程状态失败，将启动新实例: ${err.message}`);
  }

  const watcherScript = path.join(__dirname, 'cdp-watcher.js');
  const child = spawnFn(process.execPath, ['--no-warnings', watcherScript, String(cdpPort)], {
    detached: true,
    stdio: 'ignore',
    env: { ...process.env }
  });
  if (child && typeof child.unref === 'function') {
    child.unref();
  }
  log('INFO', `已启动后台 CDP 汉化守护进程 (PID=${child.pid}, port=${cdpPort})`);
  return { action: 'spawned', pid: child.pid, port: Number(cdpPort), replacedPid };
}

function spawnDictAutoUpdater(log) {
  const workerScript = path.join(__dirname, 'auto-update-worker.js');
  const child = spawn(process.execPath, ['--no-warnings', workerScript], {
    detached: true,
    stdio: 'ignore',
    env: { ...process.env }
  });
  child.unref();
  log('INFO', `已触发后台词库自动更新检查 (PID=${child.pid})`);
}

let activePort = null;

module.exports = {
  onInit(ctx) {
    activePort = Number(ctx.pluginConfig.cdpPort || 9222);
    ctx.provide('i18nCdp', {
      getPort: () => activePort
    });
  },

  async onAlreadyRunning(ctx, { result }) {
    const preferredPort = Number(ctx.pluginConfig.cdpPort || 9222);
    const savedPort = fs.existsSync(PORT_FILE)
      ? Number(fs.readFileSync(PORT_FILE, 'utf8').trim())
      : null;
    const candidatePorts = getCandidateCdpPorts({ savedPort, preferredPort });

    for (const p of candidatePorts) {
      if (await isCdpAliveOnPort(p)) {
        ctx.log('INFO', `检测到 Antigravity 已在运行且 CDP 端口 ${p} 可用，保持汉化挂载并唤起窗口`);
        activePort = p;
        await spawnWatcherIfNeeded(p, ctx.log, { replaceExisting: false });
        if (ctx.pluginConfig.autoUpdateDictOnLaunch !== false) {
          spawnDictAutoUpdater(ctx.log);
        }
        result.handled = true;
        return;
      }
    }

    result.needsRestart = true;
    result.reason =
      '检测到 Antigravity 已在运行，但未开启调试端口（无法热挂载汉化或重新加载代理环境变量）。\n\n是否优雅退出并以「代理 + 自动汉化」模式重新启动？';
  },

  async onArgsBuild(ctx, { args, dryRun }) {
    const preferredPort = Number(ctx.pluginConfig.cdpPort || 9222);
    activePort = dryRun ? preferredPort : await ctx.macos.findAvailablePort(preferredPort);
    args.push(`--remote-debugging-port=${activePort}`);
  },

  async afterLaunch(ctx) {
    const port = activePort || Number(ctx.pluginConfig.cdpPort || 9222);
    await spawnWatcherIfNeeded(port, ctx.log, { replaceExisting: true });
    if (ctx.pluginConfig.autoUpdateDictOnLaunch !== false) {
      spawnDictAutoUpdater(ctx.log);
    }
  },

  onCheck(ctx) {
    const built = buildInjectionPayload({
      customDictPath: ctx.pluginConfig.customDictPath,
      translateNotifications: ctx.pluginConfig.translateNotifications !== false,
      companionAutoYield: ctx.pluginConfig.companionAutoYield !== false
    });
    return {
      cdpPort: Number(ctx.pluginConfig.cdpPort || 9222),
      autoUpdateDictOnLaunch: ctx.pluginConfig.autoUpdateDictOnLaunch !== false,
      dictCheckIntervalHours: Number(ctx.pluginConfig.dictCheckIntervalHours ?? 4),
      translateNotifications: ctx.pluginConfig.translateNotifications !== false,
      companionAutoYield: ctx.pluginConfig.companionAutoYield !== false,
      includeAllPluginIframes: ctx.pluginConfig.includeAllPluginIframes === true,
      dictVersion: built.version,
      dictSource: built.source,
      payloadHash: built.hash,
      dictEntries: built.entryCount,
      customEntries: built.customEntryCount
    };
  },

  async onCommand(ctx, cmd, argv = []) {
    if (cmd !== 'update-dict') return;
    const checkOnly = argv.includes('--check-only');
    const proxySvc = ctx.service('proxy');
    const proxyInfo = proxySvc ? proxySvc.info : null;

    const locked = await ctx.lock.withLock('dict-update', { staleMs: 5 * 60 * 1000 }, () =>
      runUpdateDict({
        proxyInfo,
        customDictPath: ctx.pluginConfig.customDictPath,
        force: !checkOnly
      })
    );
    if (locked.kind === 'busy') {
      throw new Error(`另一个词库更新任务正在运行 (PID=${locked.holder?.pid || '?'})，请稍后重试`);
    }
    return locked.value;
  },

  spawnWatcherIfNeeded
};
