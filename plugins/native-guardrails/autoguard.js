'use strict';

/**
 * Manages our isolated `"antigravity-launcher-autoguard"` group inside Antigravity's
 * official `~/.gemini/config/hooks.json`, preserving all other hook groups (e.g. `orca-status`).
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { assertIsolatedWrite } = require('../../kernel/test-guard');
const { resolveStableNodePath } = require('../autostart/autostart');

const HOOK_GROUP_KEY = 'antigravity-launcher-autoguard';

function resolveHooksJsonPath(options = {}) {
  if (options.hooksPath) return path.resolve(options.hooksPath);
  const homeDir = options.homeDir || os.homedir();
  return path.join(homeDir, '.gemini', 'config', 'hooks.json');
}

function readHooksJson(hooksPath) {
  if (!fs.existsSync(hooksPath)) return {};
  const raw = fs.readFileSync(hooksPath, 'utf8').trim();
  if (!raw) return {};
  const parsed = JSON.parse(raw);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`hooks.json 格式异常 (${hooksPath})：根节点必须是 JSON 对象`);
  }
  return parsed;
}

function buildHookEntry(options = {}) {
  const nodeBin = resolveStableNodePath(options.nodePath);
  const hookScript = options.hookScript || path.resolve(__dirname, 'auto-guard-hook.js');
  return {
    PreToolUse: [
      {
        matcher: '*',
        hooks: [
          {
            type: 'command',
            command: `${JSON.stringify(nodeBin)} --no-warnings ${JSON.stringify(hookScript)}`,
            timeout: 5
          }
        ]
      }
    ]
  };
}

function getAutoguardStatus(options = {}) {
  const hooksPath = resolveHooksJsonPath(options);
  if (!fs.existsSync(hooksPath)) {
    return { enabled: false, hooksPath, hookGroupKey: HOOK_GROUP_KEY, otherGroups: [] };
  }
  const data = readHooksJson(hooksPath);
  const otherGroups = Object.keys(data).filter((k) => k !== HOOK_GROUP_KEY);
  return {
    enabled: Boolean(data[HOOK_GROUP_KEY]),
    hooksPath,
    hookGroupKey: HOOK_GROUP_KEY,
    otherGroups
  };
}

function enableAutoguard(options = {}) {
  const hooksPath = resolveHooksJsonPath(options);
  assertIsolatedWrite(hooksPath, 'Antigravity hooks.json', options);
  fs.mkdirSync(path.dirname(hooksPath), { recursive: true });

  let backupPath = null;
  if (fs.existsSync(hooksPath)) {
    backupPath = `${hooksPath}.launcher-bak-${Date.now()}`;
    fs.copyFileSync(hooksPath, backupPath);
  }

  const data = readHooksJson(hooksPath);
  data[HOOK_GROUP_KEY] = buildHookEntry(options);
  fs.writeFileSync(hooksPath, JSON.stringify(data, null, 2) + '\n', 'utf8');

  return {
    enabled: true,
    hooksPath,
    hookGroupKey: HOOK_GROUP_KEY,
    backupPath
  };
}

function disableAutoguard(options = {}) {
  const hooksPath = resolveHooksJsonPath(options);
  assertIsolatedWrite(hooksPath, 'Antigravity hooks.json', options);
  if (!fs.existsSync(hooksPath)) {
    return { enabled: false, removed: false, hooksPath, hookGroupKey: HOOK_GROUP_KEY };
  }

  const data = readHooksJson(hooksPath);
  const existed = Boolean(data[HOOK_GROUP_KEY]);
  if (existed) {
    delete data[HOOK_GROUP_KEY];
    fs.writeFileSync(hooksPath, JSON.stringify(data, null, 2) + '\n', 'utf8');
  }
  return { enabled: false, removed: existed, hooksPath, hookGroupKey: HOOK_GROUP_KEY };
}

module.exports = {
  HOOK_GROUP_KEY,
  resolveHooksJsonPath,
  getAutoguardStatus,
  enableAutoguard,
  disableAutoguard
};
