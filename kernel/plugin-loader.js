'use strict';

const fs = require('fs');
const path = require('path');
const { LAUNCHER_VERSION, satisfiesRange } = require('./version');

const BUILTIN_PLUGINS_DIR = path.join(__dirname, '..', 'plugins');

function validateManifest(manifest, dirPath) {
  if (!manifest || typeof manifest !== 'object') {
    throw new Error(`无效的 manifest.json: ${dirPath}`);
  }
  if (!manifest.id || typeof manifest.id !== 'string') {
    throw new Error(`插件缺少有效的 id 字段: ${dirPath}`);
  }
  const entry = manifest.main || 'index.js';
  const entryPath = path.join(dirPath, entry);
  if (!fs.existsSync(entryPath)) {
    throw new Error(`插件入口文件不存在: ${entryPath}`);
  }

  return {
    id: manifest.id,
    name: manifest.name || manifest.id,
    version: manifest.version || '1.0.0',
    description: manifest.description || '',
    priority: Number.isFinite(Number(manifest.priority)) ? Number(manifest.priority) : 100,
    required: manifest.required === true,
    platforms: Array.isArray(manifest.platforms) ? manifest.platforms : null,
    engines: manifest.engines && typeof manifest.engines === 'object' ? manifest.engines : {},
    provides: Array.isArray(manifest.provides) ? manifest.provides : [],
    inject: Array.isArray(manifest.inject) ? manifest.inject : [],
    optionalInject: Array.isArray(manifest.optionalInject) ? manifest.optionalInject : [],
    hooks: Array.isArray(manifest.hooks) ? manifest.hooks : [],
    commands: Array.isArray(manifest.commands) ? manifest.commands : [],
    entryPath,
    dirPath
  };
}

/**
 * Pre-import compatibility gate modeled after DeepSeek Harness app-boot:
 * checks platform and runtime engine requirements BEFORE require() executes plugin code.
 */
function checkCompatibility(meta, runtimeInfo = {}) {
  const platform = runtimeInfo.platform || process.platform;
  const launcherVersion = runtimeInfo.launcherVersion || LAUNCHER_VERSION;
  const nodeVersion = runtimeInfo.nodeVersion || process.version;

  if (Array.isArray(meta.platforms) && meta.platforms.length > 0 && !meta.platforms.includes(platform)) {
    return {
      compatible: false,
      code: 'unsupported-platform',
      reason: `插件 [${meta.id}] 仅支持平台 [${meta.platforms.join(', ')}]，当前为 ${platform}`
    };
  }

  if (meta.engines && meta.engines.launcher) {
    const chk = satisfiesRange(launcherVersion, meta.engines.launcher);
    if (!chk.ok) {
      return {
        compatible: false,
        code: 'incompatible-engine',
        reason: `插件 [${meta.id}] 要求 launcher ${meta.engines.launcher}（${chk.reason}）`
      };
    }
  }

  if (meta.engines && meta.engines.node) {
    const chk = satisfiesRange(nodeVersion, meta.engines.node);
    if (!chk.ok) {
      return {
        compatible: false,
        code: 'incompatible-node',
        reason: `插件 [${meta.id}] 要求 Node.js ${meta.engines.node}（${chk.reason}）`
      };
    }
  }

  return { compatible: true, code: null, reason: null };
}

function discoverPlugins(extraPluginDirs = [], log) {
  const dirsToScan = [
    { dir: BUILTIN_PLUGINS_DIR, origin: 'builtin' },
    ...extraPluginDirs.map((dir) => ({ dir, origin: 'user' }))
  ];

  const byId = new Map();

  for (const { dir, origin } of dirsToScan) {
    if (!dir || !fs.existsSync(dir)) continue;
    let entries = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch (readErr) {
      if (log) log('WARN', `无法读取插件目录 (${dir}): ${readErr.message}`);
      continue;
    }

    for (const ent of entries) {
      if (!ent.isDirectory() && !ent.isSymbolicLink()) continue;
      const pluginDir = path.join(dir, ent.name);
      const manifestPath = path.join(pluginDir, 'manifest.json');
      if (!fs.existsSync(manifestPath)) continue;

      try {
        const raw = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
        const meta = validateManifest(raw, pluginDir);
        byId.set(meta.id, { ...meta, origin });
      } catch (err) {
        if (log) log('WARN', `跳过无效插件 (${pluginDir}): ${err.message}`);
      }
    }
  }

  return Array.from(byId.values());
}

/**
 * Topologically order candidate plugins by their `provides` / `inject` / `optionalInject` graph.
 * Detects cycles and missing required service dependencies before importing plugin modules.
 */
function resolveDependencyOrder(candidates) {
  const providerByService = new Map();
  for (const item of candidates) {
    if (!item.eligible) continue;
    for (const svc of item.meta.provides) {
      if (providerByService.has(svc)) {
        item.eligible = false;
        item.status = 'duplicate-service';
        item.error = `服务 "${svc}" 已被插件 [${providerByService.get(svc).meta.id}] 声明占用`;
      } else {
        providerByService.set(svc, item);
      }
    }
  }

  // Filter out plugins whose required `inject` services have no eligible provider
  let changed = true;
  while (changed) {
    changed = false;
    for (const item of candidates) {
      if (!item.eligible) continue;
      const missing = item.meta.inject.filter((svc) => {
        const provider = providerByService.get(svc);
        return !provider || !provider.eligible;
      });
      if (missing.length > 0) {
        item.eligible = false;
        item.status = 'waiting-dependency';
        item.error = `缺少必需服务依赖: ${missing.join(', ')}`;
        for (const svc of item.meta.provides) {
          if (providerByService.get(svc) === item) providerByService.delete(svc);
        }
        changed = true;
      }
    }
  }

  // Kahn's topological sort over eligible plugins (edges: provider -> consumer)
  const eligible = candidates.filter((c) => c.eligible);
  const inDegree = new Map();
  const dependents = new Map();
  for (const item of eligible) {
    inDegree.set(item.meta.id, 0);
    dependents.set(item.meta.id, []);
  }

  for (const item of eligible) {
    const allDeps = new Set([...item.meta.inject, ...item.meta.optionalInject]);
    const seenProviders = new Set();
    for (const svc of allDeps) {
      const prov = providerByService.get(svc);
      if (!prov || !prov.eligible || prov === item) continue;
      if (seenProviders.has(prov.meta.id)) continue;
      seenProviders.add(prov.meta.id);
      dependents.get(prov.meta.id).push(item);
      inDegree.set(item.meta.id, inDegree.get(item.meta.id) + 1);
    }
  }

  const compareTieBreak = (a, b) => {
    if (a.meta.priority !== b.meta.priority) return a.meta.priority - b.meta.priority;
    return a.meta.id.localeCompare(b.meta.id);
  };

  const ready = eligible.filter((item) => inDegree.get(item.meta.id) === 0).sort(compareTieBreak);
  const ordered = [];

  while (ready.length > 0) {
    const current = ready.shift();
    ordered.push(current);
    for (const dep of dependents.get(current.meta.id)) {
      const nextDeg = inDegree.get(dep.meta.id) - 1;
      inDegree.set(dep.meta.id, nextDeg);
      if (nextDeg === 0) {
        ready.push(dep);
        ready.sort(compareTieBreak);
      }
    }
  }

  // Any remaining eligible items belong to a dependency cycle
  if (ordered.length < eligible.length) {
    const orderedIds = new Set(ordered.map((x) => x.meta.id));
    for (const item of eligible) {
      if (!orderedIds.has(item.meta.id)) {
        item.eligible = false;
        item.status = 'dependency-cycle';
        item.error = `检测到循环服务依赖，涉及插件 [${item.meta.id}]`;
      }
    }
  }

  const nonEligible = candidates.filter((c) => !c.eligible).sort(compareTieBreak);
  return [...ordered, ...nonEligible];
}

function loadPlugins(config, log, runtimeInfo = {}) {
  const descriptors = discoverPlugins(config.pluginDirs || [], log);

  const candidates = descriptors.map((meta) => {
    const pluginConfig = (config.plugins && config.plugins[meta.id]) || {};
    const enabledByConfig = pluginConfig.enabled !== false;

    if (!enabledByConfig) {
      return {
        meta,
        config: pluginConfig,
        eligible: false,
        enabled: false,
        status: 'disabled',
        error: null,
        instance: null
      };
    }

    const compat = checkCompatibility(meta, runtimeInfo);
    if (!compat.compatible) {
      if (log) log('WARN', `前置兼容门禁拦截插件 [${meta.id}]: ${compat.reason}`);
      return {
        meta,
        config: pluginConfig,
        eligible: false,
        enabled: false,
        status: compat.code,
        error: compat.reason,
        instance: null
      };
    }

    return {
      meta,
      config: pluginConfig,
      eligible: true,
      enabled: true,
      status: 'pending',
      error: null,
      instance: null
    };
  });

  const ordered = resolveDependencyOrder(candidates);

  for (const item of ordered) {
    if (!item.eligible) {
      if (item.error && log) {
        log('WARN', `插件 [${item.meta.id}] 未激活 (${item.status}): ${item.error}`);
      }
      continue;
    }

    try {
      delete require.cache[require.resolve(item.meta.entryPath)];
      const mod = require(item.meta.entryPath);
      item.instance = typeof mod === 'function' ? mod() : mod;
      item.status = 'loaded';
    } catch (err) {
      if (log) log('ERROR', `加载插件 [${item.meta.id}] 失败，已自动降级跳过: ${err.message}`);
      item.enabled = false;
      item.eligible = false;
      item.status = 'load-error';
      item.error = err.message;
      item.instance = null;
    }
  }

  return ordered;
}

module.exports = {
  BUILTIN_PLUGINS_DIR,
  validateManifest,
  checkCompatibility,
  discoverPlugins,
  resolveDependencyOrder,
  loadPlugins
};
