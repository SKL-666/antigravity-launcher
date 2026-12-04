'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { OperationJournal } = require('./journal');

const USER_CONFIG_DIR = path.join(os.homedir(), '.config', 'antigravity-launcher');
const USER_CONFIG_PATH = path.join(USER_CONFIG_DIR, 'config.json');
const DEFAULT_CONFIG_PATH = path.join(__dirname, '..', 'config.default.json');
const LOCKS_DIR = path.join(USER_CONFIG_DIR, 'locks');
const CRASH_DIR = path.join(USER_CONFIG_DIR, 'crash-reports');

function expandHome(filePath) {
  if (!filePath || typeof filePath !== 'string') return filePath;
  if (filePath === '~') return os.homedir();
  if (filePath.startsWith('~/')) {
    return path.join(os.homedir(), filePath.slice(2));
  }
  return filePath;
}

function isPlainObject(v) {
  return Boolean(v && typeof v === 'object' && !Array.isArray(v));
}

function deepEqual(a, b) {
  if (a === b) return true;
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((item, i) => deepEqual(item, b[i]));
  }
  if (isPlainObject(a) && isPlainObject(b)) {
    const ka = Object.keys(a);
    const kb = Object.keys(b);
    return ka.length === kb.length && ka.every((k) => Object.prototype.hasOwnProperty.call(b, k) && deepEqual(a[k], b[k]));
  }
  return false;
}

function deepMerge(base, override) {
  const result = { ...base };
  if (!isPlainObject(override)) return result;
  for (const key of Object.keys(override)) {
    const val = override[key];
    if (isPlainObject(val) && isPlainObject(base[key])) {
      result[key] = deepMerge(base[key], val);
    } else if (val !== undefined) {
      result[key] = val;
    }
  }
  return result;
}

/**
 * Compute minimal delta patch between `base` (defaults) and `target` (user values).
 * Only keys that differ from defaults are persisted in the user patch layer.
 */
function diffFromDefault(base, target) {
  if (!isPlainObject(target)) return target;
  if (!isPlainObject(base)) return target;

  const delta = {};
  for (const key of Object.keys(target)) {
    const tv = target[key];
    if (tv === undefined) continue;
    const bv = base[key];
    if (deepEqual(bv, tv)) continue;
    if (isPlainObject(bv) && isPlainObject(tv)) {
      const nested = diffFromDefault(bv, tv);
      if (Object.keys(nested).length > 0) {
        delta[key] = nested;
      }
    } else {
      delta[key] = tv;
    }
  }
  return delta;
}

function collectLeafOrigins(obj, layerName, origins, prefix = '') {
  if (!isPlainObject(obj)) return;
  for (const key of Object.keys(obj)) {
    const fullKey = prefix ? `${prefix}.${key}` : key;
    const val = obj[key];
    if (isPlainObject(val) && Object.keys(val).length > 0) {
      collectLeafOrigins(val, layerName, origins, fullKey);
    } else if (val !== undefined) {
      origins[fullKey] = layerName;
    }
  }
}

/**
 * Seamlessly convert legacy v1 flat config ({ proxy, localization, cdpPort }) into v2 patch shape.
 */
function migrateV1Config(rawConfig) {
  if (!isPlainObject(rawConfig)) return { migrated: false, data: {} };
  const hasV1Keys =
    Object.prototype.hasOwnProperty.call(rawConfig, 'proxy') ||
    Object.prototype.hasOwnProperty.call(rawConfig, 'localization') ||
    Object.prototype.hasOwnProperty.call(rawConfig, 'cdpPort');
  if (Number(rawConfig.schemaVersion) >= 2 || !hasV1Keys) {
    return { migrated: false, data: rawConfig };
  }

  const migrated = {
    schemaVersion: 2,
    ...(rawConfig.appPath !== undefined ? { appPath: rawConfig.appPath } : {}),
    ...(rawConfig.extraArgs !== undefined ? { extraArgs: rawConfig.extraArgs } : {}),
    ...(rawConfig.logFile !== undefined ? { logFile: rawConfig.logFile } : {}),
    ...(Array.isArray(rawConfig.pluginDirs) ? { pluginDirs: rawConfig.pluginDirs } : {}),
    plugins: { ...(rawConfig.plugins || {}) }
  };

  if (isPlainObject(rawConfig.proxy)) {
    migrated.plugins.proxy = {
      enabled: rawConfig.proxy.mode !== 'off',
      ...rawConfig.proxy,
      ...(migrated.plugins.proxy || {})
    };
  }

  if (isPlainObject(rawConfig.localization) || rawConfig.cdpPort !== undefined) {
    migrated.plugins['i18n-cdp'] = {
      ...(isPlainObject(rawConfig.localization) ? rawConfig.localization : {}),
      ...(rawConfig.cdpPort !== undefined ? { cdpPort: rawConfig.cdpPort } : {}),
      ...(migrated.plugins['i18n-cdp'] || {})
    };
  }

  return { migrated: true, data: migrated };
}

/**
 * Backup a damaged or unwanted user config with a unique timestamp suffix and reset to an empty delta patch.
 */
function sanitizeUserConfig(configPath = USER_CONFIG_PATH) {
  const dir = path.dirname(configPath);
  fs.mkdirSync(dir, { recursive: true });
  let backupPath = null;
  if (fs.existsSync(configPath)) {
    const stamp = Date.now();
    backupPath = `${configPath}.bak-${stamp}`;
    let seq = 1;
    while (fs.existsSync(backupPath)) {
      backupPath = `${configPath}.bak-${stamp}-${seq++}`;
    }
    fs.renameSync(configPath, backupPath);
  }
  const cleanPatch = {
    $comment: '仅需填写你想覆盖默认值的差量字段；未写字段自动继承最新内置默认值。运行 dump-config 可预览完整生效配置。',
    schemaVersion: 2
  };
  fs.writeFileSync(configPath, JSON.stringify(cleanPatch, null, 2) + '\n', 'utf8');
  return { backupPath, configPath };
}

function readJsonFileStrict(filePath, label) {
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    if (!isPlainObject(parsed)) {
      throw new Error('根节点必须是 JSON 对象');
    }
    return parsed;
  } catch (err) {
    throw new Error(`${label}解析失败 (${filePath}): ${err.message}`);
  }
}

/**
 * Load layered configuration:
 *   Layer 1: built-in defaults (`config.default.json`)
 *   Layer 2: user delta patch (`~/.config/antigravity-launcher/config.json`)
 *   Layer 3: optional CLI `--patch <file>` overlays (in order)
 */
function ensureUserConfig(configPath = USER_CONFIG_PATH, options = {}) {
  const defaultConfig = readJsonFileStrict(DEFAULT_CONFIG_PATH, '内置默认配置');
  const dir = path.dirname(configPath);
  fs.mkdirSync(dir, { recursive: true });

  if (!fs.existsSync(configPath)) {
    const initialPatch = {
      $comment: '仅保存你自定义覆盖的差量配置；未填写的字段自动沿用启动器最新默认值。运行 dump-config 可查看完整合并结果。',
      schemaVersion: 2
    };
    fs.writeFileSync(configPath, JSON.stringify(initialPatch, null, 2) + '\n', 'utf8');
  }

  const rawUserConfig = readJsonFileStrict(configPath, '用户配置文件');
  const { migrated, data: normalizedUser } = migrateV1Config(rawUserConfig);

  // Strip helper comment keys before merging
  const cleanUserPatch = { ...normalizedUser };
  delete cleanUserPatch.$comment;

  if (migrated) {
    const backupPath = `${configPath}.v1.bak`;
    if (!fs.existsSync(backupPath)) {
      fs.copyFileSync(configPath, backupPath);
    }
    const delta = { schemaVersion: 2, ...diffFromDefault(defaultConfig, cleanUserPatch) };
    fs.writeFileSync(configPath, JSON.stringify(delta, null, 2) + '\n', 'utf8');
  }

  const origins = {};
  collectLeafOrigins(defaultConfig, 'default', origins);

  let merged = deepMerge(defaultConfig, cleanUserPatch);
  collectLeafOrigins(cleanUserPatch, 'user-patch', origins);

  const cliPatchPaths = Array.isArray(options.patchFiles) ? options.patchFiles : [];
  const appliedCliPatches = [];
  for (const rawPatchPath of cliPatchPaths) {
    const resolvedPatch = expandHome(rawPatchPath);
    const patchObj = readJsonFileStrict(resolvedPatch, 'CLI overlay patch');
    merged = deepMerge(merged, patchObj);
    collectLeafOrigins(patchObj, `cli-patch:${resolvedPatch}`, origins);
    appliedCliPatches.push(resolvedPatch);
  }

  merged.appPath = expandHome(merged.appPath);
  merged.logFile = expandHome(merged.logFile);
  if (Array.isArray(merged.pluginDirs)) {
    merged.pluginDirs = merged.pluginDirs.map(expandHome);
  }

  return {
    config: merged,
    configPath,
    migrated,
    layers: {
      defaultPath: DEFAULT_CONFIG_PATH,
      userPatchPath: configPath,
      cliPatches: appliedCliPatches
    },
    origins
  };
}

/**
 * Save user overrides back to `config.json` as a minimal delta patch against `config.default.json`.
 */
function saveUserPatch(targetFullOrPartialConfig, configPath = USER_CONFIG_PATH) {
  const defaultConfig = readJsonFileStrict(DEFAULT_CONFIG_PATH, '内置默认配置');
  const delta = diffFromDefault(defaultConfig, targetFullOrPartialConfig);
  const out = {
    $comment: '仅保存与默认值的差量覆盖；未写字段自动继承最新默认配置。',
    schemaVersion: 2,
    ...delta
  };
  fs.mkdirSync(path.dirname(configPath), { recursive: true });
  fs.writeFileSync(configPath, JSON.stringify(out, null, 2) + '\n', 'utf8');
  return out;
}

function createLogger(logFilePath, source = 'kernel') {
  const resolved = expandHome(logFilePath || path.join(USER_CONFIG_DIR, 'launcher.jsonl'));
  const journal = new OperationJournal(resolved, {
    segmentBytes: 512 * 1024,
    recordBytes: 16 * 1024
  });

  const logFn = function log(level, message, extra) {
    journal.write(level, source, message, extra);
  };
  logFn.child = (childSource) => (level, message, extra) => journal.write(level, childSource, message, extra);
  logFn.journal = journal;
  return logFn;
}

module.exports = {
  USER_CONFIG_DIR,
  USER_CONFIG_PATH,
  DEFAULT_CONFIG_PATH,
  LOCKS_DIR,
  CRASH_DIR,
  expandHome,
  deepMerge,
  diffFromDefault,
  migrateV1Config,
  sanitizeUserConfig,
  ensureUserConfig,
  saveUserPatch,
  createLogger
};
