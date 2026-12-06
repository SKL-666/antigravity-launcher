'use strict';

const net = require('net');
const path = require('path');
const { execFileSync } = require('child_process');

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function showMacDialog(message, buttons = ['好'], defaultButton = buttons[buttons.length - 1]) {
  try {
    const escapedMsg = String(message).replace(/\\/g, '\\\\').replace(/"/g, '\\"');
    const btnList = buttons.map((b) => `"${String(b).replace(/"/g, '\\"')}"`).join(', ');
    const script = `button returned of (display dialog "${escapedMsg}" with title "Antigravity 中文启动器" buttons {${btnList}} default button "${defaultButton}")`;
    return execFileSync('/usr/bin/osascript', ['-e', script], { encoding: 'utf8' }).trim();
  } catch (_err) {
    // Dialog dismissed via Esc or non-GUI session; treat as empty selection.
    return '';
  }
}

function showMacNotification(message, subtitle = '') {
  try {
    const escapedMsg = String(message).replace(/\\/g, '\\\\').replace(/"/g, '\\"');
    const escapedSub = String(subtitle).replace(/\\/g, '\\\\').replace(/"/g, '\\"');
    const subPart = escapedSub ? ` subtitle "${escapedSub}"` : '';
    const script = `display notification "${escapedMsg}" with title "Antigravity 中文启动器"${subPart}`;
    execFileSync('/usr/bin/osascript', ['-e', script], { encoding: 'utf8', timeout: 3000 });
  } catch (_err) {
    // Notification center unavailable in headless sessions; non-fatal.
  }
}

function compareVersions(a, b) {
  const pa = String(a || '0').replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0);
  const pb = String(b || '0').replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const da = pa[i] || 0;
    const db = pb[i] || 0;
    if (da > db) return 1;
    if (da < db) return -1;
  }
  return 0;
}

function isAntigravityRunning(appPath) {
  const execPath = path.join(appPath, 'Contents', 'MacOS', 'Antigravity');
  try {
    const out = execFileSync('/bin/ps', ['-axo', 'comm='], { encoding: 'utf8', timeout: 3000 });
    return out.split(/\r?\n/).some((line) => line.trim() === execPath);
  } catch (_err) {
    // ps invocation failed; treat process state as not running.
    return false;
  }
}

function inspectAntigravityProcess(appPath, psOutput = null) {
  const execPath = path.join(appPath, 'Contents', 'MacOS', 'Antigravity');
  let raw = psOutput;
  if (typeof raw !== 'string') {
    try {
      raw = execFileSync('/bin/ps', ['-axo', 'pid=,args='], { encoding: 'utf8', timeout: 3000 });
    } catch (_err) {
      // ps invocation failed; report process as not running.
      return { running: false, pid: null, hasRemoteDebuggingPort: false, remoteDebuggingPort: null };
    }
  }

  for (const line of String(raw).split(/\r?\n/)) {
    const m = line.match(/^\s*(\d+)\s+(.*)$/);
    if (!m) continue;
    const pid = parseInt(m[1], 10);
    const cmdline = m[2].trim();
    if (!cmdline.startsWith(execPath)) continue;
    const nextChar = cmdline.charAt(execPath.length);
    if (nextChar !== '' && !/\s/.test(nextChar)) continue;
    if (cmdline.includes('--type=')) continue;

    const portMatch = cmdline.match(/--remote-debugging-port(?:=|\s+)(\d+)/);
    const port = portMatch ? parseInt(portMatch[1], 10) : null;
    return {
      running: true,
      pid: Number.isInteger(pid) ? pid : null,
      hasRemoteDebuggingPort: Number.isInteger(port) && port > 0,
      remoteDebuggingPort: Number.isInteger(port) && port > 0 ? port : null
    };
  }

  return { running: false, pid: null, hasRemoteDebuggingPort: false, remoteDebuggingPort: null };
}

function isShipItRunning(psOutput = null) {
  let raw = psOutput;
  if (typeof raw !== 'string') {
    try {
      raw = execFileSync('/bin/ps', ['-axo', 'comm='], { encoding: 'utf8', timeout: 3000 });
    } catch (_err) {
      // ps invocation failed; assume ShipIt is not active.
      return false;
    }
  }
  return String(raw)
    .split(/\r?\n/)
    .some((line) => {
      const trimmed = line.trim();
      return trimmed === 'ShipIt' || trimmed.endsWith('/ShipIt');
    });
}

function buildLaunchServicesOpenArgs(appPath, args = [], envObj = {}) {
  const openArgs = ['-a', appPath];
  const validNameRe = /^[A-Za-z_][A-Za-z0-9_]*$/;

  if (envObj && typeof envObj === 'object') {
    const keys = Object.keys(envObj).sort();
    for (const key of keys) {
      if (!validNameRe.test(key)) continue;
      const val = envObj[key];
      if (typeof val !== 'string') continue;
      if (val.includes('\0') || val.includes('\n') || val.includes('\r')) continue;
      openArgs.push('--env', `${key}=${val}`);
    }
  }

  if (Array.isArray(args) && args.length > 0) {
    openArgs.push('--args', ...args.map((a) => String(a)));
  }

  return openArgs;
}

function launchAppViaLaunchServices(appPath, args = [], envObj = {}, execFn = execFileSync) {
  const openArgs = buildLaunchServicesOpenArgs(appPath, args, envObj);
  execFn('/usr/bin/open', openArgs, { stdio: 'ignore', timeout: 10000 });
}

function activateApp(appPath) {
  try {
    execFileSync('/usr/bin/open', ['-a', appPath], { timeout: 5000 });
  } catch (_err) {
    // Window activation failed in background/locked session; non-fatal.
  }
}

async function quitAntigravityGracefully(appPath, timeoutMs = 10000) {
  try {
    execFileSync('/usr/bin/osascript', ['-e', 'tell application "Antigravity" to quit'], {
      timeout: 5000
    });
  } catch (_err) {
    // App may have already exited before AppleScript connected.
  }

  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!isAntigravityRunning(appPath)) return true;
    await sleep(400);
  }
  return !isAntigravityRunning(appPath);
}

function isPortFree(port) {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.once('error', () => resolve(false));
    srv.once('listening', () => {
      srv.close(() => resolve(true));
    });
    srv.listen(port, '127.0.0.1');
  });
}

async function findAvailablePort(preferredPort, span = 20) {
  const start = Number(preferredPort) || 9222;
  for (let p = start; p < start + span; p++) {
    if (await isPortFree(p)) return p;
  }
  return start;
}

module.exports = {
  sleep,
  showMacDialog,
  showMacNotification,
  compareVersions,
  isAntigravityRunning,
  inspectAntigravityProcess,
  isShipItRunning,
  buildLaunchServicesOpenArgs,
  launchAppViaLaunchServices,
  activateApp,
  quitAntigravityGracefully,
  isPortFree,
  findAvailablePort
};
