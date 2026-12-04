'use strict';

/**
 * POSIX login-shell environment reader modeled after DeepSeek Harness
 * `apps/desktop/src/login-shell-environment.ts`.
 * Captures the user's real shell environment (PATH, certs, toolchains, etc.)
 * when launched from macOS Finder/Dock where LaunchServices only passes `/usr/bin:/bin`.
 */

const { spawn } = require('child_process');
const os = require('os');

const DELIMITER = '_AGY_LAUNCHER_ENV_DELIMITER_';
const MARKER = Buffer.from(`\0${DELIMITER}\0`);
const DUMP_CMD = `printf '\\0%s\\0' '${DELIMITER}'; command env -0 || exit; printf '\\0%s\\0' '${DELIMITER}'; exit`;
const FALLBACK_SHELLS = ['/bin/zsh', '/bin/bash', '/bin/sh'];
const PROBE_ENVIRONMENT = {
  DISABLE_AUTO_UPDATE: 'true',
  ZSH_TMUX_AUTOSTARTED: 'true',
  ZSH_TMUX_AUTOSTART: 'false'
};
const SHELL_SESSION_KEYS = new Set(['PWD', 'OLDPWD', 'SHLVL', '_', ...Object.keys(PROBE_ENVIRONMENT)]);
const LAUNCHER_OWNED_PREFIXES = ['AGY_LAUNCHER_', 'ELECTRON_'];

function loginShellCandidates() {
  let accountShell = null;
  try {
    accountShell = os.userInfo().shell || null;
  } catch (_err) {
    // Account record unreadable; rely on standard POSIX shells.
  }
  return Array.from(new Set([...(accountShell ? [accountShell] : []), ...FALLBACK_SHELLS]));
}

function parseLoginShellOutput(stdout) {
  const parts = String(stdout || '').split('\0');
  const first = parts.indexOf(DELIMITER);
  const last = parts.lastIndexOf(DELIMITER);
  if (first === -1 || first === last) return undefined;

  const variables = {};
  for (const entry of parts.slice(first + 1, last)) {
    const sep = entry.indexOf('=');
    if (sep > 0) {
      variables[entry.slice(0, sep)] = entry.slice(sep + 1);
    }
  }
  return variables;
}

function mergeLoginShellEnvironment(base, shellVars) {
  const merged = { ...base };
  for (const [key, value] of Object.entries(shellVars || {})) {
    if (SHELL_SESSION_KEYS.has(key)) continue;
    if (LAUNCHER_OWNED_PREFIXES.some((prefix) => key.startsWith(prefix))) continue;
    merged[key] = value;
  }
  return merged;
}

function readSingleShell(shell, baseEnv, cwd, timeoutMs) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(shell, ['-ilc', DUMP_CMD], {
        cwd,
        env: { ...baseEnv, ...PROBE_ENVIRONMENT },
        stdio: ['ignore', 'pipe', 'ignore'],
        detached: true
      });
    } catch (err) {
      resolve({ ok: false, reason: String(err.message || err) });
      return;
    }

    const chunks = [];
    let tail = Buffer.alloc(0);
    let markers = 0;
    let settled = false;

    const killGroup = () => {
      if (!child.pid) return;
      try {
        process.kill(-child.pid, 'SIGKILL');
      } catch (_err) {
        // Process group already exited.
      }
    };

    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child.stdout.off('data', onData);
      child.stdout.resume();
      resolve(result);
    };

    const parseCollected = () => {
      const parsed = parseLoginShellOutput(Buffer.concat(chunks).toString('utf8'));
      return parsed ? { ok: true, vars: parsed } : { ok: false, reason: 'unparsed' };
    };

    const onData = (chunk) => {
      chunks.push(chunk);
      const win = Buffer.concat([tail, chunk]);
      for (let idx = win.indexOf(MARKER); idx !== -1; idx = win.indexOf(MARKER, idx + MARKER.length)) {
        markers++;
      }
      tail = win.subarray(Math.max(0, win.length - MARKER.length + 1));
      if (markers >= 2) {
        finish(parseCollected());
      }
    };

    const timer = setTimeout(() => {
      finish({ ok: false, reason: 'timeout' });
      killGroup();
    }, timeoutMs);

    child.stdout.on('data', onData);
    child.on('error', (err) => finish({ ok: false, reason: err.message }));
    child.on('close', (code, sig) => {
      if (code !== 0) {
        finish({ ok: false, reason: sig || `exit ${code}` });
      } else {
        finish(parseCollected());
      }
    });
  });
}

async function readLoginShellEnvironment(baseEnv = process.env, options = {}) {
  const platform = options.platform || process.platform;
  if (platform === 'win32') {
    return { kind: 'skipped', environment: { ...baseEnv }, failures: [] };
  }

  const timeoutMs = Number(options.timeoutMs || 5000);
  const shells = options.shells || loginShellCandidates();
  const cwd = options.cwd || os.homedir();
  const failures = [];

  for (const shell of shells) {
    const res = await readSingleShell(shell, baseEnv, cwd, timeoutMs);
    if (res.ok) {
      return {
        kind: 'ok',
        shell,
        environment: mergeLoginShellEnvironment(baseEnv, res.vars),
        failures
      };
    }
    failures.push({ shell, reason: res.reason });
  }

  return { kind: 'fallback', environment: { ...baseEnv }, failures };
}

module.exports = {
  DELIMITER,
  loginShellCandidates,
  parseLoginShellOutput,
  mergeLoginShellEnvironment,
  readLoginShellEnvironment
};
