'use strict';

/**
 * Actionable fatal recovery dialog modeled after DeepSeek Harness `DesktopFatalRecovery`.
 * Writes a full JSON crash report before presenting native macOS recovery actions:
 * - Reveal diagnostic report in Finder
 * - Launch Antigravity cleanly in safe mode (skipping all launcher plugins)
 * - Exit
 */

const fs = require('fs');
const path = require('path');
const { execFileSync, spawn } = require('child_process');
const { writeCrashReport } = require('./journal');
const macos = require('./macos');

const DETAIL_TAIL_LINES = 8;
const DETAIL_CHAR_BUDGET = 900;

function formatErrorDetail(error, reportState) {
  const raw = error && error.stack ? error.stack : String(error && error.message ? error.message : error);
  const tail = raw.split(/\r?\n/).slice(-DETAIL_TAIL_LINES).join('\n');
  const shortened = tail.length > DETAIL_CHAR_BUDGET ? `...${tail.slice(-DETAIL_CHAR_BUDGET)}` : tail;
  const reportLine =
    reportState.kind === 'ready'
      ? `\n\n诊断报告已保存：\n${reportState.path}`
      : '\n\n（诊断报告写入失败）';
  return `${shortened}${reportLine}`;
}

function revealInFinder(filePath) {
  try {
    execFileSync('/usr/bin/open', ['-R', filePath], { timeout: 5000 });
    return true;
  } catch (_err) {
    // Finder reveal failed; caller keeps dialog available.
    return false;
  }
}

function launchAppSafeMode(appPath) {
  const execPath = path.join(appPath || '/Applications/Antigravity.app', 'Contents', 'MacOS', 'Antigravity');
  if (!fs.existsSync(execPath)) return false;
  const child = spawn(execPath, [], {
    detached: true,
    stdio: 'ignore',
    env: { ...process.env }
  });
  child.unref();
  return true;
}

function handleFatalError(error, options = {}) {
  const crashDir = options.crashDir;
  const appPath = options.appPath || '/Applications/Antigravity.app';
  const reportState = crashDir
    ? writeCrashReport(crashDir, error, options.context || {})
    : { kind: 'failed', error: 'no crashDir' };

  const interactive = options.interactive !== false && !process.stdout.isTTY;
  if (!interactive) {
    console.error(`[Antigravity Launcher Fatal] ${error && error.stack ? error.stack : error}`);
    if (reportState.kind === 'ready') {
      console.error(`诊断报告已保存: ${reportState.path}`);
    }
    return { action: 'logged', reportState };
  }

  const detail = formatErrorDetail(error, reportState);
  for (;;) {
    const buttons =
      reportState.kind === 'ready'
        ? ['退出', '查看诊断报告', '安全模式启动原版']
        : ['退出', '安全模式启动原版'];

    const choice = macos.showMacDialog(
      `Antigravity 中文启动器遇到致命错误：\n\n${detail}`,
      buttons,
      '安全模式启动原版'
    );

    if (choice === '查看诊断报告' && reportState.kind === 'ready') {
      revealInFinder(reportState.path);
      continue;
    }

    if (choice === '安全模式启动原版') {
      launchAppSafeMode(appPath);
      return { action: 'safe-mode-launched', reportState };
    }

    return { action: 'exited', reportState };
  }
}

module.exports = {
  formatErrorDetail,
  revealInFinder,
  launchAppSafeMode,
  handleFatalError
};
