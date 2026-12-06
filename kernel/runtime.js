'use strict';

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { ensureUserConfig, createLogger, expandHome, LOCKS_DIR, CRASH_DIR } = require('./config');
const { loadPlugins } = require('./plugin-loader');
const { LAUNCHER_VERSION } = require('./version');
const { readLoginShellEnvironment } = require('./login-shell-env');
const lockUtil = require('./lock');
const macos = require('./macos');

const NESTED_HOST_ENV_KEYS = [
  'ELECTRON_RUN_AS_NODE',
  'ANTIGRAVITY_AGENT',
  'ANTIGRAVITY_CONVERSATION_ID',
  'ANTIGRAVITY_LS_ADDRESS',
  'ANTIGRAVITY_CSRF_TOKEN',
  'ANTIGRAVITY_PROJECT_ID',
  'ANTIGRAVITY_VSCODE_HOST',
  'ANTIGRAVITY_CLI_ALIAS'
];

function stripNestedHostEnv(envObj) {
  const cleaned = { ...envObj };
  for (const key of NESTED_HOST_ENV_KEYS) {
    delete cleaned[key];
  }
  return cleaned;
}

function parseLauncherCliFlags(rawArgv = []) {
  const patchFiles = [];
  let safeMode = false;
  let relaunchBare = false;
  const positional = [];

  for (let i = 0; i < rawArgv.length; i++) {
    const tok = rawArgv[i];
    if (tok === '--safe-mode') {
      safeMode = true;
    } else if (tok === '--relaunch-bare') {
      relaunchBare = true;
    } else if (tok === '--patch' && rawArgv[i + 1]) {
      patchFiles.push(rawArgv[++i]);
    } else if (tok.startsWith('--patch=')) {
      patchFiles.push(tok.slice('--patch='.length));
    } else {
      positional.push(tok);
    }
  }

  return { patchFiles, safeMode, relaunchBare, positional };
}

class StartupError extends Error {
  constructor(message, details = {}) {
    super(message);
    this.name = 'StartupError';
    this.details = details;
  }
}

class LauncherKernel {
  constructor(options = {}) {
    const loadedCfg = ensureUserConfig(options.configPath, {
      patchFiles: options.patchFiles || []
    });
    this.config = loadedCfg.config;
    this.configPath = loadedCfg.configPath;
    this.migrated = loadedCfg.migrated;
    this.layers = loadedCfg.layers;
    this.origins = loadedCfg.origins;
    this.safeMode = options.safeMode === true;
    this.nonInteractiveRestart = options.nonInteractiveRestart === true;
    this.macos = options.macos || macos;
    this.log = options.logger || createLogger(this.config.logFile, 'kernel');
    this.services = new Map();
    this.serviceOwners = new Map();
    this.disposers = [];
    this.plugins = this.safeMode
      ? []
      : loadPlugins(this.config, this.log, options.runtimeInfo || {});
  }

  getEnabledPlugins() {
    return this.plugins.filter((p) => p.enabled && p.instance);
  }

  getPlugin(id) {
    return this.plugins.find((p) => p.meta.id === id) || null;
  }

  /**
   * Register a service owned by `ownerId`. Enforces single owner per service key.
   */
  provideService(ownerId, serviceName, value) {
    const existingOwner = this.serviceOwners.get(serviceName);
    if (existingOwner && existingOwner !== ownerId) {
      throw new Error(`服务 "${serviceName}" 已被 [${existingOwner}] 注册，[${ownerId}] 不可覆盖`);
    }
    this.services.set(serviceName, value);
    this.serviceOwners.set(serviceName, ownerId);
    return () => {
      if (this.serviceOwners.get(serviceName) === ownerId) {
        this.services.delete(serviceName);
        this.serviceOwners.delete(serviceName);
      }
    };
  }

  getService(consumerMeta, serviceName) {
    const allowed = new Set([
      ...(consumerMeta.provides || []),
      ...(consumerMeta.inject || []),
      ...(consumerMeta.optionalInject || [])
    ]);
    if (!allowed.has(serviceName)) {
      throw new Error(
        `插件 [${consumerMeta.id}] 读取了未声明的服务 "${serviceName}"，请在 manifest.json 的 inject / optionalInject 中显式声明`
      );
    }
    return this.services.get(serviceName);
  }

  createPluginContext(pluginRecord) {
    const pluginLog = typeof this.log.child === 'function'
      ? this.log.child(pluginRecord.meta.id)
      : (level, msg, extra) => this.log(level, `[${pluginRecord.meta.id}] ${msg}`, extra);

    return {
      kernel: this,
      launcherVersion: LAUNCHER_VERSION,
      config: this.config,
      configPath: this.configPath,
      pluginConfig: pluginRecord.config,
      pluginMeta: pluginRecord.meta,
      provide: (serviceName, value) => {
        if (!pluginRecord.meta.provides.includes(serviceName)) {
          throw new Error(
            `插件 [${pluginRecord.meta.id}] 尝试提供未在 manifest.json provides 中声明的服务 "${serviceName}"`
          );
        }
        const dispose = this.provideService(pluginRecord.meta.id, serviceName, value);
        this.disposers.push({ owner: pluginRecord.meta.id, fn: dispose });
        return dispose;
      },
      service: (serviceName) => this.getService(pluginRecord.meta, serviceName),
      effect: (disposerFn) => {
        if (typeof disposerFn === 'function') {
          this.disposers.push({ owner: pluginRecord.meta.id, fn: disposerFn });
        }
      },
      lock: {
        locksDir: LOCKS_DIR,
        acquire: (name, opts) =>
          lockUtil.acquireFileLock(path.join(LOCKS_DIR, `${name}.lock`), {
            owner: pluginRecord.meta.id,
            ...(opts || {})
          }),
        withLock: (name, opts, fn) =>
          lockUtil.withFileLock(
            path.join(LOCKS_DIR, `${name}.lock`),
            { owner: pluginRecord.meta.id, ...(opts || {}) },
            fn
          )
      },
      log: pluginLog,
      expandHome,
      macos: this.macos
    };
  }

  async dispose() {
    while (this.disposers.length > 0) {
      const entry = this.disposers.pop();
      try {
        await entry.fn();
      } catch (err) {
        this.log('WARN', `释放插件 [${entry.owner}] 副作用时发生错误: ${err.message}`);
      }
    }
  }

  assertRequiredPluginsHealthy(stage) {
    const failedRequired = this.plugins.filter(
      (p) => p.meta.required && p.status !== 'disabled' && (!p.enabled || p.error)
    );
    if (failedRequired.length > 0) {
      const summary = failedRequired
        .map((p) => `${p.meta.id} (${p.status}: ${p.error || 'unknown'})`)
        .join('; ');
      throw new StartupError(`必需插件在 ${stage} 阶段未就绪: ${summary}`, {
        stage,
        failedRequired: failedRequired.map((p) => ({ id: p.meta.id, status: p.status, error: p.error }))
      });
    }
  }

  async runHook(hookName, payload = {}) {
    const results = [];
    for (const p of this.getEnabledPlugins()) {
      const fn = p.instance && p.instance[hookName];
      if (typeof fn !== 'function') continue;
      const ctx = this.createPluginContext(p);
      try {
        const value = await fn.call(p.instance, ctx, payload);
        results.push({ id: p.meta.id, ok: true, value });
      } catch (err) {
        this.log('ERROR', `插件 [${p.meta.id}] 钩子 ${hookName} 执行异常: ${err.stack || err.message}`);
        p.error = err.message;
        if (p.meta.required) {
          await this.dispose();
          throw new StartupError(`必需插件 [${p.meta.id}] 在 ${hookName} 阶段失败: ${err.message}`, {
            pluginId: p.meta.id,
            hookName
          });
        }
        results.push({ id: p.meta.id, ok: false, error: err.message });
      }
    }
    return results;
  }

  async init() {
    this.assertRequiredPluginsHealthy('load');
    await this.runHook('onInit');
    this.assertRequiredPluginsHealthy('onInit');
  }

  dumpConfig() {
    return {
      launcherVersion: LAUNCHER_VERSION,
      layers: this.layers,
      effective: this.config,
      origins: this.origins
    };
  }

  async runCheck() {
    await this.init();
    const appPath = this.config.appPath || '/Applications/Antigravity.app';
    const appExec = path.join(appPath, 'Contents', 'MacOS', 'Antigravity');

    const env = {};
    const args = [];
    await this.runHook('onEnvBuild', { env });
    await this.runHook('onArgsBuild', { args, dryRun: true });
    const pluginChecks = await this.runHook('onCheck');

    return {
      launcherVersion: LAUNCHER_VERSION,
      schemaVersion: this.config.schemaVersion,
      safeMode: this.safeMode,
      node: process.execPath,
      nodeVersion: process.version,
      configPath: this.configPath,
      migratedFromV1: this.migrated,
      layers: this.layers,
      appPath,
      appExists: fs.existsSync(appExec),
      antigravityRunning: this.macos.isAntigravityRunning(appPath),
      registeredServices: Array.from(this.serviceOwners.entries()).map(([service, owner]) => ({
        service,
        owner
      })),
      plugins: this.plugins.map((p) => {
        const chk = pluginChecks.find((c) => c.id === p.meta.id);
        return {
          id: p.meta.id,
          name: p.meta.name,
          version: p.meta.version,
          origin: p.meta.origin,
          status: p.status,
          required: p.meta.required,
          provides: p.meta.provides,
          inject: p.meta.inject,
          optionalInject: p.meta.optionalInject,
          enabled: p.enabled,
          commands: p.meta.commands,
          error: p.error || (chk && !chk.ok ? chk.error : null),
          details: chk && chk.ok ? chk.value : null
        };
      }),
      computedEnv: env,
      computedArgs: [...args, ...(Array.isArray(this.config.extraArgs) ? this.config.extraArgs : [])]
    };
  }

  async runCommand(commandName, argv = []) {
    await this.init();
    for (const p of this.getEnabledPlugins()) {
      const commands = p.meta.commands || [];
      if (commands.includes(commandName) && typeof p.instance.onCommand === 'function') {
        const ctx = this.createPluginContext(p);
        return await p.instance.onCommand(ctx, commandName, argv);
      }
    }
    throw new Error(`未找到处理命令 "${commandName}" 的已启用插件`);
  }

  async launch() {
    this.log('INFO', `========== 微内核 v${LAUNCHER_VERSION} 启动器触发 (safeMode=${this.safeMode}) ==========`);
    await this.init();

    const appPath = this.config.appPath || '/Applications/Antigravity.app';
    const appExec = path.join(appPath, 'Contents', 'MacOS', 'Antigravity');
    if (!fs.existsSync(appExec)) {
      throw new StartupError(`未找到 Antigravity 客户端：${appPath}（请检查配置：${this.configPath}）`);
    }

    // 1. Pre-launch hooks (such as a pending app update)
    await this.runHook('beforeLaunch', { appPath, appExec });

    // 2. Check if already running and let plugins decide whether to attach or request restart
    const running = this.macos.isAntigravityRunning(appPath);
    if (running && !this.safeMode) {
      const attachResult = { handled: false, needsRestart: false, reason: '' };
      await this.runHook('onAlreadyRunning', { appPath, appExec, result: attachResult });

      if (attachResult.handled) {
        this.macos.activateApp(appPath);
        return { action: 'attached' };
      }

      if (attachResult.needsRestart) {
        if (!this.nonInteractiveRestart) {
          const choice = this.macos.showMacDialog(
            attachResult.reason ||
              '检测到 Antigravity 已在运行，但缺少启动器环境（调试端口/代理变量）。\n\n是否优雅退出并重新启动？',
            ['取消', '重启并应用'],
            '重启并应用'
          );
          if (choice !== '重启并应用') {
            this.log('INFO', '用户取消重启，保持原运行状态');
            return { action: 'cancelled' };
          }
        } else {
          this.log('INFO', '免交互自动重挂模式触发，正在优雅退出裸运行的 Antigravity 实例...');
        }
        this.log('INFO', '正在优雅退出原 Antigravity 实例以重新应用启动环境...');
        const exited = await this.macos.quitAntigravityGracefully(appPath, 10000);
        if (!exited) {
          const msg = '原 Antigravity 未能在 10 秒内完全退出（可能有未保存或弹窗确认）。请手动退出后重试。';
          this.log('WARN', msg);
          if (!this.nonInteractiveRestart) {
            this.macos.showMacDialog(msg, ['好']);
          }
          return { action: 'quit-timeout' };
        }
      } else {
        this.macos.activateApp(appPath);
        return { action: 'activated' };
      }
    }

    // 3. Capture full macOS login-shell environment when launched via GUI (LaunchServices minimal PATH)
    let baseEnv = stripNestedHostEnv(process.env);
    if (this.config.inheritLoginShellEnv !== false && process.platform === 'darwin') {
      const shellRes = await readLoginShellEnvironment(baseEnv, {
        timeoutMs: Number(this.config.loginShellTimeoutMs || 4000)
      });
      if (shellRes.kind === 'ok') {
        baseEnv = stripNestedHostEnv(shellRes.environment);
        this.log('INFO', `已捕获用户登录 Shell 环境 (${shellRes.shell})`);
      } else if (shellRes.failures.length > 0) {
        this.log('WARN', `捕获登录 Shell 环境回退到继承环境: ${JSON.stringify(shellRes.failures)}`);
      }
    }

    // 4. Assemble env & args via plugins
    const injectedEnv = {};
    const args = [];
    await this.runHook('onEnvBuild', { env: injectedEnv });
    await this.runHook('onArgsBuild', { args, dryRun: false });
    if (Array.isArray(this.config.extraArgs)) {
      args.push(...this.config.extraArgs);
    }

    const childEnv = stripNestedHostEnv({ ...baseEnv, ...injectedEnv });
    let launchedPid = null;

    if (process.platform === 'darwin' && typeof this.macos.launchAppViaLaunchServices === 'function') {
      this.log('INFO', `通过 macOS LaunchServices 拉起原版 Antigravity (TCC 归属隔离): ${appPath} ${args.join(' ')}`);
      this.macos.launchAppViaLaunchServices(appPath, args, childEnv);
      if (typeof this.macos.inspectAntigravityProcess === 'function') {
        launchedPid = this.macos.inspectAntigravityProcess(appPath).pid;
      }
    } else {
      this.log('INFO', `拉起原版 Antigravity (免改签名): ${appExec} ${args.join(' ')}`);
      const appChild = spawn(appExec, args, {
        detached: true,
        stdio: 'ignore',
        env: childEnv
      });
      appChild.unref();
      launchedPid = appChild.pid;
    }

    // 5. Post-launch hooks (CDP watcher, background auto-updaters)
    await this.runHook('afterLaunch', { appPath, appExec, pid: launchedPid, args, env: injectedEnv });
    return { action: 'launched', pid: launchedPid, args };
  }
}

module.exports = {
  NESTED_HOST_ENV_KEYS,
  stripNestedHostEnv,
  parseLauncherCliFlags,
  StartupError,
  LauncherKernel,
  CRASH_DIR
};
