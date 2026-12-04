'use strict';

/**
 * macOS LaunchAgent autostart manager for the Antigravity Launcher CDP watcher.
 * Prefers stable Homebrew / system Node symlinks (`/opt/homebrew/bin/node`) over versioned
 * Cellar paths so `brew upgrade node` never breaks the LaunchAgent plist.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { assertIsolatedWrite } = require('../../kernel/test-guard');

const DEFAULT_LABEL = 'local.antigravity.cn-launcher.watcher';

function escapeXml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/**
 * Resolve a stable Node.js binary path that survives `brew upgrade node`.
 */
function resolveStableNodePath(explicitNodePath) {
  if (explicitNodePath) return explicitNodePath;
  if (process.platform === 'darwin') {
    for (const candidate of ['/opt/homebrew/bin/node', '/usr/local/bin/node']) {
      try {
        if (fs.existsSync(candidate)) return candidate;
      } catch (_err) {
        // Ignore inaccessible candidate and continue checking.
      }
    }
  }
  return process.execPath;
}

function resolveLaunchAgentPath(options = {}) {
  const homeDir = options.homeDir || os.homedir();
  const label = options.label || DEFAULT_LABEL;
  const dir = path.join(homeDir, 'Library', 'LaunchAgents');
  return {
    label,
    dir,
    plistPath: path.join(dir, `${label}.plist`),
    logPath: options.logPath || path.join(homeDir, 'Library', 'Logs', 'antigravity-launcher-watcher.log')
  };
}

function buildLaunchAgentPlist(options = {}) {
  const label = options.label || DEFAULT_LABEL;
  const nodeBin = resolveStableNodePath(options.nodePath);
  const watcherScript =
    options.watcherScript || path.resolve(__dirname, '..', 'i18n-cdp', 'cdp-watcher.js');
  const homeDir = options.homeDir || os.homedir();
  const logPath =
    options.logPath || path.join(homeDir, 'Library', 'Logs', 'antigravity-launcher-watcher.log');
  const keepAlive = options.keepAlive !== false;
  const args = [nodeBin, '--no-warnings', watcherScript, '--persistent'];
  if (options.cdpPort) args.push(String(options.cdpPort));

  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">',
    '<dict>',
    '  <key>Label</key>',
    `  <string>${escapeXml(label)}</string>`,
    '  <key>ProgramArguments</key>',
    '  <array>',
    ...args.map((a) => `    <string>${escapeXml(a)}</string>`),
    '  </array>',
    '  <key>EnvironmentVariables</key>',
    '  <dict>',
    '    <key>PATH</key>',
    '    <string>/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin</string>',
    '    <key>HOME</key>',
    `    <string>${escapeXml(homeDir)}</string>`,
    '  </dict>',
    '  <key>RunAtLoad</key>',
    '  <true/>',
    '  <key>KeepAlive</key>',
    `  <${keepAlive ? 'true' : 'false'}/>`,
    ...(keepAlive ? ['  <key>ThrottleInterval</key>', '  <integer>10</integer>'] : []),
    '  <key>ProcessType</key>',
    '  <string>Background</string>',
    '  <key>StandardOutPath</key>',
    `  <string>${escapeXml(logPath)}</string>`,
    '  <key>StandardErrorPath</key>',
    `  <string>${escapeXml(logPath)}</string>`,
    '</dict>',
    '</plist>',
    ''
  ].join('\n');
}

function parseProgramArguments(plistText) {
  const m = String(plistText || '').match(/<key>ProgramArguments<\/key>\s*<array>([\s\S]*?)<\/array>/);
  if (!m) return [];
  return [...m[1].matchAll(/<string>([\s\S]*?)<\/string>/g)].map((hit) =>
    hit[1]
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/&apos;/g, "'")
      .replace(/&amp;/g, '&')
  );
}

function getLaunchctlDomain() {
  const uid = typeof process.getuid === 'function' ? process.getuid() : null;
  return uid !== null ? `gui/${uid}` : null;
}

function runLaunchctl(args, execFn) {
  const exec = execFn || ((cmd, argv) => execFileSync(cmd, argv, { encoding: 'utf8', stdio: 'pipe', timeout: 5000 }));
  try {
    return { ok: true, output: exec('/bin/launchctl', args) };
  } catch (err) {
    return { ok: false, error: err && err.message ? err.message : String(err) };
  }
}

function getAutostartStatus(options = {}) {
  const target = resolveLaunchAgentPath(options);
  if (!fs.existsSync(target.plistPath)) {
    return {
      enabled: false,
      label: target.label,
      plistPath: target.plistPath,
      programArguments: []
    };
  }
  const text = fs.readFileSync(target.plistPath, 'utf8');
  return {
    enabled: true,
    label: target.label,
    plistPath: target.plistPath,
    programArguments: parseProgramArguments(text)
  };
}

function enableAutostart(options = {}) {
  const target = resolveLaunchAgentPath(options);
  assertIsolatedWrite(target.plistPath, 'LaunchAgent plist', options);
  fs.mkdirSync(target.dir, { recursive: true });
  fs.mkdirSync(path.dirname(target.logPath), { recursive: true });

  const plistContent = buildLaunchAgentPlist(options);
  fs.writeFileSync(target.plistPath, plistContent, { encoding: 'utf8', mode: 0o644 });

  let launchctlResult = { ok: true, skipped: true };
  if (options.skipLaunchctl !== true && process.platform === 'darwin') {
    const domain = getLaunchctlDomain();
    if (domain) {
      // Unload prior definition if present, then bootstrap & kickstart cleanly
      runLaunchctl(['bootout', `${domain}/${target.label}`], options.exec);
      const boot = runLaunchctl(['bootstrap', domain, target.plistPath], options.exec);
      const kick = runLaunchctl(['kickstart', '-k', `${domain}/${target.label}`], options.exec);
      launchctlResult = { ok: boot.ok || kick.ok, bootstrap: boot, kickstart: kick };
    }
  }

  return {
    enabled: true,
    label: target.label,
    plistPath: target.plistPath,
    nodePath: resolveStableNodePath(options.nodePath),
    launchctl: launchctlResult
  };
}

function disableAutostart(options = {}) {
  const target = resolveLaunchAgentPath(options);
  assertIsolatedWrite(target.plistPath, 'LaunchAgent plist', options);

  let launchctlResult = { ok: true, skipped: true };
  if (options.skipLaunchctl !== true && process.platform === 'darwin') {
    const domain = getLaunchctlDomain();
    if (domain) {
      launchctlResult = runLaunchctl(['bootout', `${domain}/${target.label}`], options.exec);
    }
  }

  const existed = fs.existsSync(target.plistPath);
  if (existed) {
    fs.unlinkSync(target.plistPath);
  }

  return {
    enabled: false,
    removed: existed,
    label: target.label,
    plistPath: target.plistPath,
    launchctl: launchctlResult
  };
}

function kickstartAutostart(options = {}) {
  const target = resolveLaunchAgentPath(options);
  const domain = getLaunchctlDomain();
  if (!domain) return { ok: false, reason: 'no-uid' };
  const kick = runLaunchctl(['kickstart', `${domain}/${target.label}`], options.exec);
  if (kick.ok) return { ok: true, action: 'kickstarted' };
  if (fs.existsSync(target.plistPath)) {
    runLaunchctl(['bootstrap', domain, target.plistPath], options.exec);
    const retry = runLaunchctl(['kickstart', `${domain}/${target.label}`], options.exec);
    return { ok: retry.ok, action: 'bootstrapped-and-kickstarted' };
  }
  return { ok: false, reason: 'plist-missing' };
}

module.exports = {
  DEFAULT_LABEL,
  resolveStableNodePath,
  resolveLaunchAgentPath,
  buildLaunchAgentPlist,
  parseProgramArguments,
  getAutostartStatus,
  enableAutostart,
  disableAutostart,
  kickstartAutostart
};
