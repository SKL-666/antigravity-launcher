'use strict';

/**
 * Test isolation guardrails modeled after PolarBearJo/antigravity-context-viewer.
 * Prevents automated tests from accidentally mutating real user LaunchAgents,
 * ~/.gemini/config files, or attaching to a live user Antigravity CDP port.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');

function isTestMode() {
  return process.env.AGY_LAUNCHER_TEST_MODE === '1' || process.env.NODE_ENV === 'test';
}

function normalizeForPrefix(p) {
  if (!p || typeof p !== 'string') return '';
  let resolved = path.resolve(p);
  try {
    resolved = fs.realpathSync(resolved);
  } catch (_err) {
    // Target file may not exist yet; resolve parent directory realpath if available.
    try {
      resolved = path.join(fs.realpathSync(path.dirname(resolved)), path.basename(resolved));
    } catch (_parentErr) {
      // Parent also not created yet; keep lexical resolution.
    }
  }
  return resolved;
}

function isIsolatedTestPath(targetPath) {
  if (!targetPath || typeof targetPath !== 'string') return false;
  const resolved = normalizeForPrefix(targetPath);
  const tmpRoots = Array.from(
    new Set([normalizeForPrefix(os.tmpdir()), '/tmp', '/private/tmp', '/var/folders'])
  ).filter(Boolean);

  return tmpRoots.some((root) => resolved === root || resolved.startsWith(`${root}${path.sep}`));
}

function assertIsolatedWrite(targetPath, label = '系统路径', options = {}) {
  if (!isTestMode() || options.allowNonIsolatedInTest === true) return true;
  if (!isIsolatedTestPath(targetPath)) {
    throw new Error(`测试模式安全拦截：禁止写入非隔离${label} (${targetPath})`);
  }
  return true;
}

function shouldBlockLiveCdpInTest(options = {}) {
  if (!isTestMode() || options.allowLiveCdpInTest === true) return false;
  const hasExplicitTestTarget = Boolean(
    options.explicitTestPort ||
      (options.appDataDir && isIsolatedTestPath(options.appDataDir))
  );
  return !hasExplicitTestTarget;
}

module.exports = {
  isTestMode,
  isIsolatedTestPath,
  assertIsolatedWrite,
  shouldBlockLiveCdpInTest
};
