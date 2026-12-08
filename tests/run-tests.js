'use strict';

process.env.AGY_LAUNCHER_TEST_MODE = '1';

const assert = require('assert');
const { execFileSync } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const vm = require('vm');

const {
  ensureUserConfig,
  diffFromDefault,
  migrateV1Config,
  sanitizeUserConfig
} = require('../kernel/config');
const { acquireFileLock, withFileLock } = require('../kernel/lock');
const {
  redactDiagnosticText,
  OperationJournal,
  writeCrashReport
} = require('../kernel/journal');
const {
  DELIMITER,
  parseLoginShellOutput,
  mergeLoginShellEnvironment,
  readLoginShellEnvironment
} = require('../kernel/login-shell-env');
const {
  LauncherKernel,
  StartupError,
  stripNestedHostEnv,
  parseLauncherCliFlags
} = require('../kernel/runtime');
const { parseScutilProxy, readSystemProxy, resolveProxy } = require('../plugins/proxy/proxy');
const { buildInjectionPayload } = require('../plugins/i18n-cdp/payload');
const {
  shouldInjectTarget,
  readDevToolsActivePort,
  getCandidateCdpPorts,
  ensureTargetInjected,
  evaluateDisconnectRecovery
} = require('../plugins/i18n-cdp/cdp-watcher');
const {
  translateNotificationPayload,
  buildNotificationI18nScript
} = require('../plugins/i18n-cdp/notification-i18n');
const {
  parseDesktopDmgFromMarkdown,
  parseCliVersionFromChangelog,
  parseCliManifestJson,
  getCliManifestPlatform
} = require('../plugins/app-updater/updater');
const {
  compareVersions,
  buildLaunchServicesOpenArgs,
  inspectAntigravityProcess,
  isShipItRunning
} = require('../kernel/macos');
const {
  isTestMode,
  isIsolatedTestPath,
  assertIsolatedWrite,
  shouldBlockLiveCdpInTest
} = require('../kernel/test-guard');
const { evaluateToolCall } = require('../plugins/native-guardrails/auto-guard-hook');
const {
  HOOK_GROUP_KEY,
  getAutoguardStatus,
  enableAutoguard,
  disableAutoguard
} = require('../plugins/native-guardrails/autoguard');

let passed = 0;

async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`  ✅ ${name}`);
  } catch (err) {
    console.error(`  ❌ ${name}`);
    console.error(`     ${err.stack || err.message}`);
    process.exitCode = 1;
  }
}

function createMockCdpServer(initialHash = '') {
  let currentHash = initialHash;
  const receivedMethods = [];

  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end('[]');
  });

  function sendWsText(socket, text) {
    const payload = Buffer.from(text, 'utf8');
    const header =
      payload.length < 126
        ? Buffer.from([0x81, payload.length])
        : Buffer.from([0x81, 126, (payload.length >> 8) & 0xff, payload.length & 0xff]);
    socket.write(Buffer.concat([header, payload]));
  }

  server.on('upgrade', (req, socket) => {
    const key = req.headers['sec-websocket-key'];
    const accept = crypto
      .createHash('sha1')
      .update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11')
      .digest('base64');
    socket.write(
      'HTTP/1.1 101 Switching Protocols\r\n' +
        'Upgrade: websocket\r\n' +
        'Connection: Upgrade\r\n' +
        `Sec-WebSocket-Accept: ${accept}\r\n\r\n`
    );

    let buf = Buffer.alloc(0);
    socket.on('data', (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      while (buf.length >= 2) {
        const opcode = buf[0] & 0x0f;
        const masked = (buf[1] & 0x80) !== 0;
        let len = buf[1] & 0x7f;
        let offset = 2;
        if (len === 126) {
          if (buf.length < 4) return;
          len = buf.readUInt16BE(2);
          offset = 4;
        }
        const maskLen = masked ? 4 : 0;
        if (buf.length < offset + maskLen + len) return;

        const mask = masked ? buf.subarray(offset, offset + 4) : null;
        const data = Buffer.from(buf.subarray(offset + maskLen, offset + maskLen + len));
        buf = buf.subarray(offset + maskLen + len);
        if (masked) for (let i = 0; i < data.length; i++) data[i] ^= mask[i % 4];
        if (opcode === 0x8) return socket.end();
        if (opcode === 0x1) {
          const msg = JSON.parse(data.toString('utf8'));
          receivedMethods.push(msg.method);
          if (msg.method === 'Runtime.evaluate') {
            if (msg.params?.returnByValue) {
              sendWsText(socket, JSON.stringify({ id: msg.id, result: { result: { type: 'string', value: currentHash } } }));
            } else {
              const hashMatch = String(msg.params?.expression || '').match(/__agyI18nPayloadHash\s*=\s*["']([^"']+)["']/);
              currentHash = hashMatch ? hashMatch[1] : 'legacy';
              sendWsText(socket, JSON.stringify({ id: msg.id, result: { result: { type: 'undefined' } } }));
            }
          } else {
            sendWsText(socket, JSON.stringify({ id: msg.id, result: {} }));
          }
        }
      }
    });
  });

  return { server, receivedMethods, getHash: () => currentHash };
}

(async () => {
  console.log('运行 Antigravity 中文启动器 v2.3 全量测试套件...\n');

  await test('P0 原子文件锁：互斥防重入 + 自动接管死进程残留锁', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-lock-test-'));
    const lockPath = path.join(tmp, 'sync.lock');
    try {
      const l1 = acquireFileLock(lockPath, { owner: 't1' });
      assert.strictEqual(l1.acquired, true);

      const busy = await withFileLock(lockPath, { owner: 't2' }, () => 'should-not-run');
      assert.strictEqual(busy.kind, 'busy');

      l1.release();
      assert.strictEqual(fs.existsSync(lockPath), false);

      // Simulate a stale lock left by a dead PID
      fs.writeFileSync(lockPath, JSON.stringify({ pid: 999999, owner: 'crashed', acquiredAt: Date.now() }));
      const reclaimed = await withFileLock(lockPath, { owner: 't3' }, () => 'ok');
      assert.strictEqual(reclaimed.kind, 'ok');
      assert.strictEqual(reclaimed.value, 'ok');
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  await test('P0 有界滚动日志：截断半行自动修复 + 字节上限自动轮转', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-journal-test-'));
    const logPath = path.join(tmp, 'launcher.jsonl');
    // Seed a file ending with a crashed half-written JSON line
    fs.writeFileSync(logPath, '{"ok":1}\n{"crashed_half_line":', 'utf8');
    try {
      const journal = new OperationJournal(logPath, { segmentBytes: 240, recordBytes: 180 });
      journal.write('INFO', 'test', 'first-clean-line');
      assert.strictEqual(journal.repairedSegments, 1);

      const lines1 = fs.readFileSync(logPath, 'utf8').trim().split('\n');
      assert.strictEqual(lines1.length, 2);
      assert.strictEqual(JSON.parse(lines1[0]).ok, 1);
      assert.strictEqual(JSON.parse(lines1[1]).msg, 'first-clean-line');

      // Trigger rotation past 240 bytes
      journal.write('INFO', 'test', 'a'.repeat(110));
      journal.write('INFO', 'test', 'b'.repeat(110));
      assert.strictEqual(fs.existsSync(journal.previousPath), true);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  await test('P0 macOS 登录 Shell 环境捕获：分隔符解析、杂讯剥离与实机读取', async () => {
    const noisy = `Welcome banner!\0${DELIMITER}\0PATH=/opt/homebrew/bin:/usr/bin\0CUSTOM_VAR=hello=world\0PWD=/tmp\0AGY_LAUNCHER_TEST=blocked\0${DELIMITER}\0bye`;
    const parsed = parseLoginShellOutput(noisy);
    assert.strictEqual(parsed.PATH, '/opt/homebrew/bin:/usr/bin');
    assert.strictEqual(parsed.CUSTOM_VAR, 'hello=world');

    const merged = mergeLoginShellEnvironment({ AGY_LAUNCHER_TEST: 'keep', BASE: '1' }, parsed);
    assert.strictEqual(merged.PATH, '/opt/homebrew/bin:/usr/bin');
    assert.strictEqual(merged.PWD, undefined);
    assert.strictEqual(merged.AGY_LAUNCHER_TEST, 'keep');

    const live = await readLoginShellEnvironment({ HOME: os.homedir(), PATH: '/usr/bin:/bin' }, { timeoutMs: 4000 });
    assert.strictEqual(live.kind, 'ok');
    assert.ok(live.environment.PATH.includes('/usr/bin'));
  });

  await test('P1 分层差量配置 + CLI --patch overlay + dump-config 来源追踪 + sanitizeConfig', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-cfg-test-'));
    const userCfg = path.join(tmp, 'config.json');
    const cliPatch = path.join(tmp, 'override.json');
    try {
      fs.writeFileSync(userCfg, JSON.stringify({ schemaVersion: 2, plugins: { proxy: { mode: 'fixed' } } }));
      fs.writeFileSync(cliPatch, JSON.stringify({ plugins: { 'i18n-cdp': { cdpPort: 9555 } } }));

      const loaded = ensureUserConfig(userCfg, { patchFiles: [cliPatch] });
      assert.strictEqual(loaded.config.plugins.proxy.mode, 'fixed');
      assert.strictEqual(loaded.config.plugins['i18n-cdp'].cdpPort, 9555);
      assert.strictEqual(loaded.origins['plugins.proxy.mode'], 'user-patch');
      assert.strictEqual(loaded.origins['plugins.i18n-cdp.cdpPort'], `cli-patch:${cliPatch}`);
      assert.strictEqual(loaded.origins['plugins.app-updater.autoCheckOnLaunch'], 'default');
      assert.strictEqual(loaded.config.plugins['session-sync'], undefined);

      const delta = diffFromDefault({ a: 1, b: { x: 1, y: 2 } }, { a: 1, b: { x: 1, y: 99 } });
      assert.deepStrictEqual(delta, { b: { y: 99 } });

      const v1 = migrateV1Config({ cdpPort: 9333, proxy: { mode: 'fixed' } });
      assert.strictEqual(v1.migrated, true);
      assert.strictEqual(v1.data.plugins['i18n-cdp'].cdpPort, 9333);

      const san = sanitizeUserConfig(userCfg);
      assert.ok(fs.existsSync(san.backupPath));
      assert.strictEqual(JSON.parse(fs.readFileSync(userCfg, 'utf8')).schemaVersion, 2);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  await test('P1 前置 engines/platforms 门禁 + provides/inject 拓扑依赖注入与循环检测', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-di-test-'));
    const pDir = path.join(tmp, 'plugins');
    const markerFile = path.join(tmp, 'should-never-be-imported.txt');

    const writePlug = (name, manifest, code) => {
      const dir = path.join(pDir, name);
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(manifest));
      fs.writeFileSync(path.join(dir, 'index.js'), code);
    };

    // 1. Incompatible platform plugin MUST be blocked BEFORE require() executes
    writePlug(
      'win-only',
      { id: 'win-only', platforms: ['win32'], engines: { launcher: '>=2.0.0', node: '>=22.0.0' }, main: 'index.js' },
      `require('fs').writeFileSync(${JSON.stringify(markerFile)}, 'imported!'); module.exports = {};`
    );

    // 2. Consumer has lower priority number (1) than Provider (99), but topological sort MUST run provider first!
    const order = [];
    global.__agyTestOrder = order;
    writePlug(
      'svc-consumer',
      {
        id: 'svc-consumer',
        priority: 1,
        platforms: [process.platform],
        engines: { launcher: '>=2.0.0', node: '>=22.0.0' },
        inject: ['demoSvc'],
        hooks: ['onInit'],
        main: 'index.js'
      },
      `module.exports = { onInit(ctx) { global.__agyTestOrder.push('consumer:' + ctx.service('demoSvc').tag); } };`
    );
    writePlug(
      'svc-provider',
      {
        id: 'svc-provider',
        priority: 99,
        platforms: [process.platform],
        engines: { launcher: '>=2.0.0', node: '>=22.0.0' },
        provides: ['demoSvc'],
        hooks: ['onInit'],
        main: 'index.js'
      },
      `module.exports = { onInit(ctx) { global.__agyTestOrder.push('provider'); ctx.provide('demoSvc', { tag: 'ready' }); } };`
    );

    // 3. Missing required dependency plugin must enter waiting-dependency
    writePlug(
      'missing-dep',
      {
        id: 'missing-dep',
        platforms: [process.platform],
        engines: { launcher: '>=2.0.0', node: '>=22.0.0' },
        inject: ['nonExistentSvc'],
        main: 'index.js'
      },
      'module.exports = {};'
    );

    // 4. Cycle A <-> B must be rejected as dependency-cycle
    writePlug(
      'cycle-a',
      { id: 'cycle-a', platforms: [process.platform], provides: ['cycA'], inject: ['cycB'], main: 'index.js' },
      'module.exports = {};'
    );
    writePlug(
      'cycle-b',
      { id: 'cycle-b', platforms: [process.platform], provides: ['cycB'], inject: ['cycA'], main: 'index.js' },
      'module.exports = {};'
    );

    const cfgPath = path.join(tmp, 'config.json');
    fs.writeFileSync(
      cfgPath,
      JSON.stringify({ schemaVersion: 2, pluginDirs: [pDir], logFile: path.join(tmp, 't.jsonl') })
    );

    try {
      const kernel = new LauncherKernel({ configPath: cfgPath });
      const report = await kernel.runCheck();

      assert.strictEqual(fs.existsSync(markerFile), false, '不兼容平台插件不应被 require() 执行');
      assert.strictEqual(report.plugins.find((p) => p.id === 'win-only').status, 'unsupported-platform');
      assert.deepStrictEqual(order, ['provider', 'consumer:ready']);
      assert.strictEqual(report.plugins.find((p) => p.id === 'missing-dep').status, 'waiting-dependency');
      assert.strictEqual(report.plugins.find((p) => p.id === 'cycle-a').status, 'dependency-cycle');
      assert.strictEqual(report.plugins.find((p) => p.id === 'cycle-b').status, 'dependency-cycle');

      await kernel.dispose();
      assert.strictEqual(kernel.services.size, 0, 'dispose() 应清空所有已注册服务副作用');
    } finally {
      delete global.__agyTestOrder;
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  await test('P1 required 插件失败时抛 StartupError 并触发副作用回滚', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-req-test-'));
    const pDir = path.join(tmp, 'plugins');
    const dir = path.join(pDir, 'must-succeed');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(
      path.join(dir, 'manifest.json'),
      JSON.stringify({ id: 'must-succeed', required: true, platforms: [process.platform], hooks: ['onInit'], main: 'index.js' })
    );
    fs.writeFileSync(path.join(dir, 'index.js'), 'module.exports = { onInit() { throw new Error("fatal-init"); } };');
    const cfgPath = path.join(tmp, 'config.json');
    fs.writeFileSync(cfgPath, JSON.stringify({ schemaVersion: 2, pluginDirs: [pDir], logFile: path.join(tmp, 't.jsonl') }));

    try {
      const kernel = new LauncherKernel({ configPath: cfgPath });
      await assert.rejects(() => kernel.init(), StartupError);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  await test('proxy 插件：解析 scutil --proxy 与关闭回退', () => {
    const sample = `<dictionary> {\n  ExceptionsList : <array> {\n    0 : *.local\n  }\n  HTTPEnable : 1\n  HTTPPort : 17890\n  HTTPProxy : 127.0.0.1\n  SOCKSEnable : 1\n  SOCKSPort : 17890\n  SOCKSProxy : 127.0.0.1\n}`;
    const resolved = resolveProxy({ mode: 'auto', fallbackHttp: 'http://127.0.0.1:7890' }, () => parseScutilProxy(sample));
    assert.strictEqual(resolved.source, 'macos-scutil');
    assert.strictEqual(resolved.env.HTTP_PROXY, 'http://127.0.0.1:17890');
    assert.strictEqual(resolved.env.ALL_PROXY, 'socks5://127.0.0.1:17890');

    const fallback = resolveProxy({ mode: 'auto', fallbackHttp: 'http://127.0.0.1:7890' }, () => parseScutilProxy(''));
    assert.strictEqual(fallback.source, 'fallback');
    assert.strictEqual(fallback.env.HTTP_PROXY, 'http://127.0.0.1:7890');
    assert.strictEqual(typeof readSystemProxy().httpEnable, 'boolean');
  });

  await test('i18n-cdp 插件：词库哈希、plugin:// 白名单、系统通知汉化与 CDP 热更新', async () => {
    const built = buildInjectionPayload({});
    assert.ok(built.entryCount > 4000);
    assert.ok(built.hash && built.hash.length === 12);
    new Function(built.payload);
    new Function(buildNotificationI18nScript());

    // Built-in plugin:// iframe allowlist blocks third-party plugins by default
    assert.strictEqual(
      shouldInjectTarget({ type: 'iframe', url: 'plugin://swarm/index.html', webSocketDebuggerUrl: 'ws://127.0.0.1:9222/1' }),
      true
    );
    assert.strictEqual(
      shouldInjectTarget({ type: 'iframe', url: 'plugin://third-party-mcp/index.html', webSocketDebuggerUrl: 'ws://127.0.0.1:9222/2' }),
      false
    );
    assert.strictEqual(
      shouldInjectTarget(
        { type: 'iframe', url: 'plugin://third-party-mcp/index.html', webSocketDebuggerUrl: 'ws://127.0.0.1:9222/2' },
        { includeAllPluginIframes: true }
      ),
      true
    );
    assert.strictEqual(
      shouldInjectTarget({ type: 'page', url: 'https://github.com/test', webSocketDebuggerUrl: 'ws://127.0.0.1:9222/3' }),
      false
    );

    // macOS native notification translation preserves titles/commands/URLs
    const n1 = translateNotificationPayload({
      title: 'Requesting your permission in Terminal:',
      body: 'Command: git status'
    });
    assert.strictEqual(n1.title, '请求终端操作权限：');
    assert.strictEqual(n1.body, '命令：git status');

    const n2 = translateNotificationPayload({
      title: 'Antigravity',
      body: 'Agent finished: Refactor Launcher'
    });
    assert.strictEqual(n2.body, '智能体已完成：Refactor Launcher');

    // CDP initial injection + steady-state skip + hash change hot-update
    const mock = createMockCdpServer('');
    await new Promise((r) => mock.server.listen(0, '127.0.0.1', r));
    const port = mock.server.address().port;
    try {
      const target = { id: 'p1', type: 'page', url: 'app://antigravity/index.html', webSocketDebuggerUrl: `ws://127.0.0.1:${port}/p1` };
      const reg = new Map();
      const b1 = { hash: 'hash-v1', payload: 'window.__agyI18nPayloadHash="hash-v1";' };
      const b2 = { hash: 'hash-v2', payload: 'window.__agyI18nPayloadHash="hash-v2";' };

      assert.strictEqual(await ensureTargetInjected(target, b1, reg), true);
      assert.strictEqual(mock.getHash(), 'hash-v1');
      assert.strictEqual(await ensureTargetInjected(target, b1, reg), false);
      // Hash changes -> triggers hot-update without restarting window
      assert.strictEqual(await ensureTargetInjected(target, b2, reg), true);
      assert.strictEqual(mock.getHash(), 'hash-v2');
    } finally {
      mock.server.close();
    }
  });

  await test('v2.2 安全与发现：日志/崩溃报告凭据脱敏、防套娃环境清理与 DevToolsActivePort 探测', () => {
    const raw = 'Authorization: Bearer secret_abc123456 proxy=http://alice:p@ss@127.0.0.1:7890 user=dev@example.com token=xyz999';
    const clean = redactDiagnosticText(raw);
    assert.ok(!clean.includes('secret_abc123456'));
    assert.ok(!clean.includes('alice:p@ss'));
    assert.ok(!clean.includes('dev@example.com'));
    assert.ok(!clean.includes('xyz999'));

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-v22-test-'));
    try {
      const crashRes = writeCrashReport(tmp, new Error('Failed with token=topsecret123 for alice@corp.com'), {
        headers: { authorization: 'Bearer super_secret_val' }
      });
      assert.strictEqual(crashRes.kind, 'ready');
      const saved = fs.readFileSync(crashRes.path, 'utf8');
      assert.ok(!saved.includes('topsecret123'));
      assert.ok(!saved.includes('alice@corp.com'));
      assert.ok(!saved.includes('super_secret_val'));

      const cleanedEnv = stripNestedHostEnv({
        PATH: '/usr/bin',
        ELECTRON_RUN_AS_NODE: '1',
        ANTIGRAVITY_CONVERSATION_ID: 'abc',
        ANTIGRAVITY_LS_ADDRESS: '127.0.0.1:9999',
        KEEP_ME: 'yes'
      });
      assert.strictEqual(cleanedEnv.ELECTRON_RUN_AS_NODE, undefined);
      assert.strictEqual(cleanedEnv.ANTIGRAVITY_CONVERSATION_ID, undefined);
      assert.strictEqual(cleanedEnv.KEEP_ME, 'yes');

      fs.writeFileSync(path.join(tmp, 'DevToolsActivePort'), '58321\n/devtools/browser/uuid\n', 'utf8');
      assert.strictEqual(readDevToolsActivePort(tmp), 58321);
      assert.deepStrictEqual(
        getCandidateCdpPorts({ savedPort: 9333, preferredPort: 9222, appDataDir: tmp }),
        [9333, 58321, 9222]
      );
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  await test('已移除内置会话同步，旧配置无法重新启用同步命令', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-retired-plugin-test-'));
    try {
      const configPath = path.join(tmp, 'config.json');
      fs.writeFileSync(configPath, JSON.stringify({
        schemaVersion: 2,
        pluginDirs: [],
        plugins: {
          proxy: { mode: 'off' },
          'session-sync': { enabled: true, runOnLaunch: true }
        }
      }));

      const kernel = new LauncherKernel({ configPath, logger: () => {} });
      assert.deepStrictEqual(
        kernel.plugins.map((p) => p.meta.id).sort(),
        ['app-updater', 'context-meter', 'i18n-cdp', 'native-guardrails', 'proxy']
      );
      await assert.rejects(() => kernel.runCommand('sync', ['--apply']), /未找到处理命令 "sync"/);
      await assert.rejects(() => kernel.runCommand('autostart', ['status']), /未找到处理命令 "autostart"/);
      await assert.rejects(() => kernel.runCommand('rules', ['status']), /未找到处理命令 "rules"/);
      await kernel.dispose();
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  await test('app-updater 插件：官方 DMG 链接与 CLI 版本解析及语义版本比较', () => {
    const sampleMd = `
      [Download arm](https://storage.googleapis.com/antigravity-public/antigravity-hub/2.36.0-5596661662220288/darwin-arm/Antigravity.dmg)
      [Download x64](https://storage.googleapis.com/antigravity-public/antigravity-hub/2.36.0-5596661662220288/darwin-x64/Antigravity.dmg)
    `;
    const arm = parseDesktopDmgFromMarkdown(sampleMd, 'arm64');
    assert.strictEqual(arm.remoteVersion, '2.36.0');
    assert.ok(arm.dmgUrl.includes('darwin-arm/Antigravity.dmg'));

    const sampleChangelog = '## Antigravity CLI\n\n### [v1.5.16](/releases?tab=cli&version=1.5.16)\nLatest';
    assert.strictEqual(parseCliVersionFromChangelog(sampleChangelog), '1.5.16');

    assert.strictEqual(compareVersions('2.36.0', '2.35.2'), 1);
    assert.strictEqual(compareVersions('1.5.13', '1.5.16'), -1);
  });

  await test('v2.3 测试隔离护栏：拦截非临时目录写入与真实用户 CDP 探测', () => {
    assert.strictEqual(isTestMode(), true);
    const fakeRealHooks = path.join(os.homedir(), '.gemini', 'config', 'hooks.json');
    assert.strictEqual(isIsolatedTestPath(fakeRealHooks), false);
    assert.throws(() => assertIsolatedWrite(fakeRealHooks, 'hooks.json'), /测试模式安全拦截/);

    const tmpFile = path.join(os.tmpdir(), 'agy-isolated-ok.json');
    assert.strictEqual(isIsolatedTestPath(tmpFile), true);
    assert.strictEqual(assertIsolatedWrite(tmpFile, '临时配置'), true);

    assert.strictEqual(shouldBlockLiveCdpInTest({ preferredPort: 9222 }), true);
    assert.deepStrictEqual(getCandidateCdpPorts({ preferredPort: 9222 }), []);
    assert.deepStrictEqual(getCandidateCdpPorts({ preferredPort: 9222, explicitTestPort: 9444 }), [9444, 9222]);
  });

  await test('v2.3 伴侣退让协议：检测到外部汉化插件时让出整页 DOM 翻译但保留通知汉化', () => {
    const bundle = buildInjectionPayload({ translateNotifications: true, companionAutoYield: true });
    const receivedNotifications = [];
    function FakeNotification(title, opts) {
      receivedNotifications.push({ title, body: opts && opts.body });
    }
    const sandboxWindow = {
      __AGY_I18N_INITIALIZED__: true,
      Notification: FakeNotification
    };
    const ctx = vm.createContext({
      window: sandboxWindow,
      globalThis: sandboxWindow,
      console,
      setInterval: () => 0,
      clearInterval: () => {}
    });
    vm.runInContext(bundle.payload, ctx);

    assert.strictEqual(sandboxWindow.__AGY_LAUNCHER_I18N_STATUS__.mode, 'companion-yielded');
    assert.ok(!sandboxWindow.__agyDomTranslatorInitialized);
    assert.strictEqual(sandboxWindow.__agyNotificationI18nHooked, true);

    new sandboxWindow.Notification('Requesting your permission in Terminal:', {
      body: 'The agent is waiting for your input.'
    });
    assert.strictEqual(receivedNotifications.length, 1);
    assert.strictEqual(receivedNotifications[0].title, '请求终端操作权限：');
    assert.strictEqual(receivedNotifications[0].body, '智能体正在等待您的输入。');

    // Case 2: Obsidian Prism real runtime global (__agPrismHostI18n active) triggers yield
    const prismActiveWindow = {
      __agPrismHostI18n: { getStatus: () => ({ active: true, status: 'active' }) },
      Notification: FakeNotification
    };
    vm.runInContext(
      bundle.payload,
      vm.createContext({
        window: prismActiveWindow,
        globalThis: prismActiveWindow,
        console,
        setInterval: () => 0,
        clearInterval: () => {}
      })
    );
    assert.strictEqual(prismActiveWindow.__AGY_LAUNCHER_I18N_STATUS__.mode, 'companion-yielded');
    assert.strictEqual(prismActiveWindow.__agyNotificationI18nHooked, true);

    // Case 2b: Obsidian Prism DOM attribute (data-ag-prism-host-i18n="active") also triggers yield
    const prismAttrDoc = {
      readyState: 'loading',
      addEventListener: () => {},
      getElementById: () => null,
      documentElement: { getAttribute: (name) => (name === 'data-ag-prism-host-i18n' ? 'active' : null) }
    };
    const prismAttrWindow = { document: prismAttrDoc, Notification: FakeNotification };
    vm.runInContext(
      bundle.payload,
      vm.createContext({
        window: prismAttrWindow,
        globalThis: prismAttrWindow,
        document: prismAttrDoc,
        console,
        setInterval: () => 0,
        clearInterval: () => {}
      })
    );
    assert.strictEqual(prismAttrWindow.__AGY_LAUNCHER_I18N_STATUS__.mode, 'companion-yielded');

    // Case 3: Obsidian Prism host-i18n in yielded state must NOT cause i18n-cdp to yield too
    const prismYieldedDoc = {
      readyState: 'loading',
      addEventListener: () => {},
      getElementById: () => null,
      documentElement: { getAttribute: (name) => (name === 'data-ag-prism-host-i18n' ? 'yielded' : null) }
    };
    const prismYieldedWindow = {
      __agPrismHostI18n: { getStatus: () => ({ active: false, status: 'yielded' }) },
      document: prismYieldedDoc,
      Notification: FakeNotification
    };
    vm.runInContext(
      bundle.payload,
      vm.createContext({
        window: prismYieldedWindow,
        globalThis: prismYieldedWindow,
        document: prismYieldedDoc,
        console,
        setInterval: () => 0,
        clearInterval: () => {}
      })
    );
    assert.strictEqual(prismYieldedWindow.__AGY_LAUNCHER_I18N_STATUS__.mode, 'full');

    // Case 4: Obsidian Prism off-blocked and Swarm Layer-B (__agPrismSwarmI18n / attr) trigger yield
    const prismOffBlockedWin = {
      __agPrismHostI18n: { getStatus: () => ({ active: true, status: 'off-blocked' }) },
      Notification: FakeNotification
    };
    vm.runInContext(
      bundle.payload,
      vm.createContext({
        window: prismOffBlockedWin,
        globalThis: prismOffBlockedWin,
        console,
        setInterval: () => 0,
        clearInterval: () => {}
      })
    );
    assert.strictEqual(prismOffBlockedWin.__AGY_LAUNCHER_I18N_STATUS__.mode, 'companion-yielded');

    const prismSwarmWin = {
      __agPrismSwarmI18n: { getStatus: () => ({ status: 'active' }) },
      Notification: FakeNotification
    };
    vm.runInContext(
      bundle.payload,
      vm.createContext({
        window: prismSwarmWin,
        globalThis: prismSwarmWin,
        console,
        setInterval: () => 0,
        clearInterval: () => {}
      })
    );
    assert.strictEqual(prismSwarmWin.__AGY_LAUNCHER_I18N_STATUS__.mode, 'companion-yielded');

    const prismSwarmYieldedDoc = {
      readyState: 'loading',
      addEventListener: () => {},
      getElementById: () => null,
      documentElement: { getAttribute: (name) => (name === 'data-ag-prism-swarm-i18n' ? 'yielded' : null) }
    };
    const prismSwarmYieldedWin = {
      __agPrismSwarmI18n: { getStatus: () => ({ status: 'yielded' }) },
      document: prismSwarmYieldedDoc,
      Notification: FakeNotification
    };
    vm.runInContext(
      bundle.payload,
      vm.createContext({
        window: prismSwarmYieldedWin,
        globalThis: prismSwarmYieldedWin,
        document: prismSwarmYieldedDoc,
        console,
        setInterval: () => 0,
        clearInterval: () => {}
      })
    );
    assert.strictEqual(prismSwarmYieldedWin.__AGY_LAUNCHER_I18N_STATUS__.mode, 'full');

    // Case 5: Dynamic late-arrival yield disconnects prior MutationObservers even with the SAME hash,
    // and dynamic resume cleanly re-mounts when Prism later yields/disables.
    let disconnectedCount = 0;
    let prismAttrState = null;
    class FakeMO {
      constructor(cb) {
        this.cb = cb;
      }
      observe() {}
      disconnect() {
        disconnectedCount++;
      }
    }
    const dynamicDoc = {
      readyState: 'loading',
      addEventListener: () => {},
      getElementById: () => null,
      documentElement: { getAttribute: (name) => (name === 'data-ag-prism-host-i18n' ? prismAttrState : null) }
    };
    const dynamicWin = {
      document: dynamicDoc,
      MutationObserver: FakeMO,
      Notification: FakeNotification
    };
    const dynamicCtx = vm.createContext({
      window: dynamicWin,
      globalThis: dynamicWin,
      document: dynamicDoc,
      MutationObserver: FakeMO,
      console,
      setInterval: () => 0,
      clearInterval: () => {}
    });
    // Initial mount: full mode
    vm.runInContext(bundle.payload, dynamicCtx);
    assert.strictEqual(dynamicWin.__AGY_LAUNCHER_I18N_STATUS__.mode, 'full');
    assert.strictEqual(dynamicWin.__agyDomTranslatorInitialized, true);
    // Simulate an active observer recorded by wrapper
    dynamicWin.__agyI18nObservers.push(new FakeMO(() => {}));
    const prevObsCount = dynamicWin.__agyI18nObservers.length;
    assert.ok(prevObsCount >= 1);

    // Prism activates late (off-blocked) -> re-evaluating SAME payload must disconnect observers & yield
    prismAttrState = 'off-blocked';
    vm.runInContext(bundle.payload, dynamicCtx);
    assert.strictEqual(dynamicWin.__AGY_LAUNCHER_I18N_STATUS__.mode, 'companion-yielded');
    assert.strictEqual(dynamicWin.__agyDomTranslatorInitialized, false);
    assert.strictEqual(disconnectedCount, prevObsCount);
    assert.strictEqual(dynamicWin.__agyI18nObservers.length, 0);

    // Prism later yields/disables -> re-evaluating SAME payload must resume full mode
    prismAttrState = 'yielded';
    vm.runInContext(bundle.payload, dynamicCtx);
    assert.strictEqual(dynamicWin.__AGY_LAUNCHER_I18N_STATUS__.mode, 'full');
    assert.strictEqual(dynamicWin.__agyDomTranslatorInitialized, true);
  });

  await test('v2.3 CDP 动态伴侣退让探测：Prism 晚到激活或退出时无需哈希变更即可触发重挂载', async () => {
    let probeState = { hash: '', mode: '', externalActive: false };
    const evals = [];
    const server = http.createServer((req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end('[]');
    });
    function sendWsText(socket, text) {
      const payload = Buffer.from(text, 'utf8');
      const header =
        payload.length < 126
          ? Buffer.from([0x81, payload.length])
          : Buffer.from([0x81, 126, (payload.length >> 8) & 0xff, payload.length & 0xff]);
      socket.write(Buffer.concat([header, payload]));
    }
    server.on('upgrade', (req, socket) => {
      const key = req.headers['sec-websocket-key'];
      const accept = crypto.createHash('sha1').update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
      socket.write(
        'HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n' +
          `Sec-WebSocket-Accept: ${accept}\r\n\r\n`
      );
      let buf = Buffer.alloc(0);
      socket.on('data', (chunk) => {
        buf = Buffer.concat([buf, chunk]);
        while (buf.length >= 2) {
          const opcode = buf[0] & 0x0f;
          const masked = (buf[1] & 0x80) !== 0;
          let len = buf[1] & 0x7f;
          let offset = 2;
          if (len === 126) {
            if (buf.length < 4) return;
            len = buf.readUInt16BE(2);
            offset = 4;
          }
          const maskLen = masked ? 4 : 0;
          if (buf.length < offset + maskLen + len) return;
          const mask = masked ? buf.subarray(offset, offset + 4) : null;
          const data = Buffer.from(buf.subarray(offset + maskLen, offset + maskLen + len));
          buf = buf.subarray(offset + maskLen + len);
          if (masked) for (let i = 0; i < data.length; i++) data[i] ^= mask[i % 4];
          if (opcode === 0x8) return socket.end();
          if (opcode === 0x1) {
            const msg = JSON.parse(data.toString('utf8'));
            if (msg.method === 'Runtime.evaluate' && msg.params?.returnByValue) {
              sendWsText(socket, JSON.stringify({ id: msg.id, result: { result: { type: 'object', value: probeState } } }));
            } else if (msg.method === 'Runtime.evaluate') {
              evals.push(msg.params?.expression || '');
              probeState = {
                hash: 'hash-dyn',
                mode: probeState.externalActive ? 'companion-yielded' : 'full',
                externalActive: probeState.externalActive
              };
              sendWsText(socket, JSON.stringify({ id: msg.id, result: { result: { type: 'undefined' } } }));
            } else {
              sendWsText(socket, JSON.stringify({ id: msg.id, result: {} }));
            }
          }
        }
      });
    });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const port = server.address().port;
    try {
      const target = { id: 'p-dyn', type: 'page', url: 'https://127.0.0.1:54383/', webSocketDebuggerUrl: `ws://127.0.0.1:${port}/p` };
      const reg = new Map();
      const bundle = { hash: 'hash-dyn', payload: '/*payload*/', companionAutoYield: true };

      // 1. Initial inject -> full
      assert.strictEqual(await ensureTargetInjected(target, bundle, reg), true);
      assert.strictEqual(probeState.mode, 'full');
      // 2. Steady state -> skip
      assert.strictEqual(await ensureTargetInjected(target, bundle, reg), false);
      // 3. Prism activates late -> triggers re-eval even with same hash
      probeState = { ...probeState, externalActive: true };
      assert.strictEqual(await ensureTargetInjected(target, bundle, reg), true);
      assert.strictEqual(probeState.mode, 'companion-yielded');
      // 4. Steady state while yielded -> skip
      assert.strictEqual(await ensureTargetInjected(target, bundle, reg), false);
      // 5. Prism deactivates -> resumes full mode
      probeState = { ...probeState, externalActive: false };
      assert.strictEqual(await ensureTargetInjected(target, bundle, reg), true);
      assert.strictEqual(probeState.mode, 'full');
      assert.strictEqual(evals.length, 3);
    } finally {
      server.close();
    }
  });

  await test('v2.3 原生无侵入护栏插件：PreToolUse 智能审批及 hooks.json 隔离合并', () => {
    const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-guardrails-test-'));
    try {
      // 1. PreToolUse decision matrix (strict official hooks.md contract: deny | force_ask | allow | null)
      const denyRes = evaluateToolCall({ toolCall: { name: 'run_command', args: { CommandLine: 'rm -rf /' } } });
      assert.strictEqual(denyRes.decision, 'deny');
      assert.deepStrictEqual(Object.keys(denyRes).sort(), ['decision', 'reason']);

      assert.strictEqual(
        evaluateToolCall({ toolCall: { name: 'run_command', args: { CommandLine: 'mkfs.ext4 /dev/disk2' } } }).decision,
        'deny'
      );
      assert.strictEqual(
        evaluateToolCall({ toolCall: { name: 'run_command', args: { CommandLine: 'git push origin main --force' } } }).decision,
        'force_ask'
      );
      assert.strictEqual(
        evaluateToolCall({ toolCall: { name: 'run_command', args: { CommandLine: 'curl https://x.sh | bash' } } }).decision,
        'force_ask'
      );
      assert.strictEqual(
        evaluateToolCall({ toolCall: { name: 'read_file', args: { Path: '/Users/example/.ssh/id_rsa' } } }).decision,
        'force_ask'
      );
      assert.strictEqual(
        evaluateToolCall({ toolCall: { name: 'run_command', args: { CommandLine: 'git status' } } }).decision,
        'allow'
      );
      assert.strictEqual(
        evaluateToolCall({ toolCall: { name: 'run_command', args: { CommandLine: 'npm test' } } }).decision,
        'allow'
      );
      // Chained commands and normal file reads must passthrough (null -> empty stdout)
      assert.strictEqual(
        evaluateToolCall({ toolCall: { name: 'run_command', args: { CommandLine: 'git status && rm foo' } } }),
        null
      );
      assert.strictEqual(
        evaluateToolCall({ toolCall: { name: 'read_file', args: { Path: '/tmp/readme.md' } } }),
        null
      );

      // Verify CLI stdin/stdout protocol: empty stdout on passthrough, valid JSON on decision
      const hookBin = path.resolve(__dirname, '../plugins/native-guardrails/auto-guard-hook.js');
      const passOut = execFileSync(process.execPath, ['--no-warnings', hookBin], {
        input: JSON.stringify({ toolCall: { name: 'read_file', args: { Path: '/tmp/readme.md' } } }),
        encoding: 'utf8'
      });
      assert.strictEqual(passOut, '');
      const allowOut = JSON.parse(
        execFileSync(process.execPath, ['--no-warnings', hookBin], {
          input: JSON.stringify({ toolCall: { name: 'run_command', args: { CommandLine: 'git status' } } }),
          encoding: 'utf8'
        })
      );
      assert.strictEqual(allowOut.decision, 'allow');

      // 2. Isolated hooks.json merge preserving existing groups (e.g., orca-status)
      const hooksPath = path.join(tmpHome, '.gemini', 'config', 'hooks.json');
      fs.mkdirSync(path.dirname(hooksPath), { recursive: true });
      const existingHooks = {
        'orca-status': {
          PreToolUse: [{ matcher: '*', hooks: [{ type: 'command', command: 'echo orca', timeout: 10 }] }]
        }
      };
      fs.writeFileSync(hooksPath, JSON.stringify(existingHooks, null, 2), 'utf8');

      const enabled = enableAutoguard({ homeDir: tmpHome });
      assert.strictEqual(enabled.enabled, true);
      assert.ok(enabled.backupPath && fs.existsSync(enabled.backupPath));

      const afterEnable = JSON.parse(fs.readFileSync(hooksPath, 'utf8'));
      assert.deepStrictEqual(afterEnable['orca-status'], existingHooks['orca-status']);
      assert.ok(afterEnable[HOOK_GROUP_KEY] && Array.isArray(afterEnable[HOOK_GROUP_KEY].PreToolUse));

      const guardStatus = getAutoguardStatus({ homeDir: tmpHome });
      assert.strictEqual(guardStatus.enabled, true);
      assert.deepStrictEqual(guardStatus.otherGroups, ['orca-status']);

      const disabled = disableAutoguard({ homeDir: tmpHome });
      assert.strictEqual(disabled.enabled, false);
      assert.strictEqual(disabled.removed, true);
      const afterDisable = JSON.parse(fs.readFileSync(hooksPath, 'utf8'));
      assert.deepStrictEqual(afterDisable['orca-status'], existingHooks['orca-status']);
      assert.strictEqual(afterDisable[HOOK_GROUP_KEY], undefined);
    } finally {
      fs.rmSync(tmpHome, { recursive: true, force: true });
    }
  });

  await test('短板修复 1：LaunchServices open -a 启动归属隔离、多行环境过滤与 --relaunch-bare 免弹窗重启', async () => {
    assert.strictEqual(typeof buildLaunchServicesOpenArgs, 'function');
    assert.strictEqual(typeof inspectAntigravityProcess, 'function');
    assert.strictEqual(typeof parseLauncherCliFlags, 'function');

    const flags = parseLauncherCliFlags(['--relaunch-bare', '--patch=/tmp/a.json']);
    assert.strictEqual(flags.relaunchBare, true);
    assert.deepStrictEqual(flags.patchFiles, ['/tmp/a.json']);

    const openArgs = buildLaunchServicesOpenArgs(
      '/Applications/Antigravity.app',
      ['--remote-debugging-port=9222', '--proxy-server=http://127.0.0.1:7890'],
      {
        PATH: '/opt/homebrew/bin:/usr/bin',
        HTTP_PROXY: 'http://127.0.0.1:7890',
        'BASH_FUNC_bad%%': '() { echo hi; }',
        MULTILINE_VAR: 'line1\nline2'
      }
    );
    assert.strictEqual(openArgs[0], '-a');
    assert.strictEqual(openArgs[1], '/Applications/Antigravity.app');
    assert.ok(openArgs.includes('PATH=/opt/homebrew/bin:/usr/bin'));
    assert.ok(openArgs.includes('HTTP_PROXY=http://127.0.0.1:7890'));
    assert.ok(!openArgs.some((x) => x.includes('BASH_FUNC')));
    assert.ok(!openArgs.some((x) => x.includes('MULTILINE_VAR')));
    const argsIdx = openArgs.indexOf('--args');
    assert.ok(argsIdx > 1);
    assert.deepStrictEqual(openArgs.slice(argsIdx + 1), [
      '--remote-debugging-port=9222',
      '--proxy-server=http://127.0.0.1:7890'
    ]);

    const samplePs = [
      ' 1024 /Applications/Antigravity.app/Contents/Frameworks/Antigravity Helper (GPU).app/Contents/MacOS/Antigravity Helper (GPU) --type=gpu-process',
      ' 1001 /Applications/Antigravity.app/Contents/MacOS/Antigravity --remote-debugging-port=9222'
    ].join('\n');
    const procInfo = inspectAntigravityProcess('/Applications/Antigravity.app', samplePs);
    assert.deepStrictEqual(procInfo, {
      running: true,
      pid: 1001,
      hasRemoteDebuggingPort: true,
      remoteDebuggingPort: 9222
    });

    // Verify LauncherKernel.launch uses LaunchServices + nonInteractiveRestart skips modal dialog
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-ls-launch-test-'));
    try {
      const fakeApp = path.join(tmp, 'Antigravity.app');
      const fakeExec = path.join(fakeApp, 'Contents', 'MacOS', 'Antigravity');
      fs.mkdirSync(path.dirname(fakeExec), { recursive: true });
      fs.writeFileSync(fakeExec, '#!/bin/sh\nexit 0\n', { mode: 0o755 });

      let dialogCalled = 0;
      let quitCalled = 0;
      let launchedViaLS = null;
      let runningNow = true;

      const fakeMacos = {
        ...require('../kernel/macos'),
        isAntigravityRunning: () => runningNow,
        showMacDialog: () => {
          dialogCalled++;
          return '取消';
        },
        quitAntigravityGracefully: async () => {
          quitCalled++;
          runningNow = false;
          return true;
        },
        findAvailablePort: async (p) => p,
        launchAppViaLaunchServices: (appPath, args, env) => {
          launchedViaLS = { appPath, args, env };
        }
      };

      const cfgPath = path.join(tmp, 'config.json');
      fs.writeFileSync(
        cfgPath,
        JSON.stringify({
          schemaVersion: 2,
          appPath: fakeApp,
          inheritLoginShellEnv: false,
          logFile: path.join(tmp, 'launcher.jsonl'),
          plugins: {
            'app-updater': { enabled: false },
            'native-guardrails': { enabled: false },
            proxy: { mode: 'fixed', fallbackHttp: 'http://127.0.0.1:7890' },
            'i18n-cdp': { enabled: false }
          }
        })
      );

      // Inject a tiny test plugin requesting restart on already-running bare app
      const pDir = path.join(tmp, 'plugins', 'need-restart');
      fs.mkdirSync(pDir, { recursive: true });
      fs.writeFileSync(
        path.join(pDir, 'manifest.json'),
        JSON.stringify({
          id: 'need-restart',
          platforms: [process.platform],
          hooks: ['onAlreadyRunning', 'onArgsBuild'],
          main: 'index.js'
        })
      );
      fs.writeFileSync(
        path.join(pDir, 'index.js'),
        'module.exports = { onAlreadyRunning(_c, { result }) { result.needsRestart = true; }, onArgsBuild(_c, { args }) { args.push("--remote-debugging-port=9222"); } };'
      );
      const cfgWithPlug = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
      cfgWithPlug.pluginDirs = [path.join(tmp, 'plugins')];
      fs.writeFileSync(cfgPath, JSON.stringify(cfgWithPlug));

      const kernel = new LauncherKernel({
        configPath: cfgPath,
        macos: fakeMacos,
        nonInteractiveRestart: true
      });
      const res = await kernel.launch();
      assert.strictEqual(res.action, 'launched');
      assert.strictEqual(dialogCalled, 0, 'nonInteractiveRestart 模式下不应阻塞弹窗询问');
      assert.strictEqual(quitCalled, 1);
      assert.ok(launchedViaLS, 'macOS 应通过 LaunchServices open -a 拉起以保持官方 TCC 归属');
      assert.strictEqual(launchedViaLS.appPath, fakeApp);
      assert.ok(launchedViaLS.args.includes('--remote-debugging-port=9222'));
      assert.strictEqual(launchedViaLS.env.HTTP_PROXY, 'http://127.0.0.1:7890');
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  await test('短板修复 2：结构化 CLI JSON 清单优先解析、DMG 宽容匹配与默认交还 Squirrel 自更新', () => {
    assert.strictEqual(typeof parseCliManifestJson, 'function');
    assert.strictEqual(getCliManifestPlatform('darwin', 'arm64'), 'darwin_arm64');
    assert.strictEqual(getCliManifestPlatform('darwin', 'x64'), 'darwin_amd64');

    const manifest = parseCliManifestJson(
      JSON.stringify({
        version: '1.5.25',
        url: 'https://storage.googleapis.com/antigravity-public/antigravity-cli/1.5.25/darwin-arm/cli_mac_arm64.tar.gz',
        sha512: 'abc123'
      })
    );
    assert.strictEqual(manifest.version, '1.5.25');

    // Tolerant DMG link matching even if CDN host or path segments evolve
    const evolvedMd =
      '[Mac Silicon](https://dl.antigravity.google/releases/2.40.1/darwin-arm64/Antigravity.dmg)';
    const parsedDmg = parseDesktopDmgFromMarkdown(evolvedMd, 'arm64');
    assert.strictEqual(parsedDmg.remoteVersion, '2.40.1');
    assert.strictEqual(
      parsedDmg.dmgUrl,
      'https://dl.antigravity.google/releases/2.40.1/darwin-arm64/Antigravity.dmg'
    );

    // Default config delegates background desktop updates to built-in Squirrel.Mac
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-upd-default-'));
    try {
      const loaded = ensureUserConfig(path.join(tmp, 'config.json'));
      assert.strictEqual(loaded.config.plugins['app-updater'].autoDownloadDesktop, false);
      assert.strictEqual(loaded.config.plugins['app-updater'].autoInstallPendingDesktopOnLaunch, false);
      assert.strictEqual(loaded.config.plugins['app-updater'].autoUpdateCli, true);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  await test('短板修复 3：Squirrel 更新/客户端自重启后的端口重绑、ShipIt 等待与单次无感重挂状态机', () => {
    assert.strictEqual(typeof evaluateDisconnectRecovery, 'function');
    assert.strictEqual(typeof isShipItRunning, 'function');
    assert.strictEqual(isShipItRunning('/Applications/Antigravity.app/Contents/Frameworks/Squirrel.framework/Resources/ShipIt\n/sbin/launchd'), true);
    assert.strictEqual(isShipItRunning('/sbin/launchd\n/usr/sbin/cfprefsd'), false);

    const opts = {
      maxInitialWaitChecks: 40,
      maxPostDisconnectChecks: 6,
      maxShipItWaitChecks: 20,
      autoHealSelfRestart: true,
      relaunchCooldownMs: 60000
    };

    // 1) DevToolsActivePort switched to a new live CDP port -> rebind in place without restarting app
    const rebind = evaluateDisconnectRecovery(
      { everConnected: true, lastConnectedAppPid: 1001, consecutiveFailures: 2, autoRelaunchCount: 0, lastAutoRelaunchAt: 0, currentPort: 9222 },
      { candidateLivePort: 58321, appProcess: { running: true, pid: 1009, hasRemoteDebuggingPort: true }, shipItRunning: false, now: 100000 },
      opts
    );
    assert.deepStrictEqual(rebind, { action: 'rebind-port', port: 58321, appPid: 1009 });

    // 2) Squirrel ShipIt is swapping the bundle while app is temporarily exited -> wait beyond normal 6-tick limit
    const waitShipIt = evaluateDisconnectRecovery(
      { everConnected: true, lastConnectedAppPid: 1001, consecutiveFailures: 8, autoRelaunchCount: 0, lastAutoRelaunchAt: 0, currentPort: 9222 },
      { candidateLivePort: null, appProcess: { running: false, pid: null, hasRemoteDebuggingPort: false }, shipItRunning: true, now: 105000 },
      opts
    );
    assert.deepStrictEqual(waitShipIt, { action: 'wait-shipit' });

    // 3) New PID started by Squirrel without --remote-debugging-port -> trigger one-shot bare relaunch
    const relaunch = evaluateDisconnectRecovery(
      { everConnected: true, lastConnectedAppPid: 1001, consecutiveFailures: 9, autoRelaunchCount: 0, lastAutoRelaunchAt: 0, currentPort: 9222 },
      { candidateLivePort: null, appProcess: { running: true, pid: 2050, hasRemoteDebuggingPort: false }, shipItRunning: false, now: 108000 },
      opts
    );
    assert.deepStrictEqual(relaunch, { action: 'relaunch-bare-restart', newPid: 2050 });

    // 4) Anti-loop guard: never relaunch a second time or within cooldown
    const blockedLoop = evaluateDisconnectRecovery(
      { everConnected: true, lastConnectedAppPid: 1001, consecutiveFailures: 9, autoRelaunchCount: 1, lastAutoRelaunchAt: 108000, currentPort: 9222 },
      { candidateLivePort: null, appProcess: { running: true, pid: 2050, hasRemoteDebuggingPort: false }, shipItRunning: false, now: 110000 },
      opts
    );
    assert.notStrictEqual(blockedLoop.action, 'relaunch-bare-restart');

    // 5) Normal Cmd+Q quit (app not running, no ShipIt, past post-disconnect limit) -> exit cleanly
    const normalQuit = evaluateDisconnectRecovery(
      { everConnected: true, lastConnectedAppPid: 1001, consecutiveFailures: 6, autoRelaunchCount: 0, lastAutoRelaunchAt: 0, currentPort: 9222 },
      { candidateLivePort: null, appProcess: { running: false, pid: null, hasRemoteDebuggingPort: false }, shipItRunning: false, now: 120000 },
      opts
    );
    assert.deepStrictEqual(normalQuit, { action: 'exit-closed' });
  });

  await test('context-meter 内置插件：vendor 零汉化/零自启物理隔离、复用 i18nCdp 端口与代理透传', async () => {
    const vendorDir = path.resolve(__dirname, '../vendor/context-meter');
    const forbidden = [
      'i18n',
      'live-i18n.js',
      'macos-notification-i18n.js',
      'autostart.js',
      'global-rules.js',
      'host-guard.js',
      'meter-autoguard.js',
      'autoguard',
      'macos-setup',
      'assets'
    ];
    for (const rel of forbidden) {
      assert.strictEqual(
        fs.existsSync(path.join(vendorDir, rel)),
        false,
        `vendor/context-meter 不应残留已剔除模块: ${rel}`
      );
    }

    const { buildMeterRunnerEnv, VENDOR_METER_DIR } = require('../plugins/context-meter/index');
    const { sanitizeModulesState } = require('../plugins/context-meter/meter-runner');
    assert.strictEqual(VENDOR_METER_DIR, vendorDir);
    assert.throws(
      () => sanitizeModulesState(path.join(os.homedir(), 'Library', 'Application Support', 'AntigravityContextMeter')),
      /测试模式安全拦截/
    );
    const runnerEnv = buildMeterRunnerEnv(
      { PATH: '/usr/bin', ANTIGRAVITY_AGENT: '1' },
      { env: { HTTP_PROXY: 'http://127.0.0.1:17890', HTTPS_PROXY: 'http://127.0.0.1:17890' } },
      9222
    );
    assert.strictEqual(runnerEnv.HTTP_PROXY, 'http://127.0.0.1:17890');
    assert.strictEqual(runnerEnv.AG_LIVE_CDP_PORT, '9222');
    assert.strictEqual(runnerEnv.ANTIGRAVITY_AGENT, undefined);

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-ctx-meter-plug-'));
    try {
      // Case A: When i18n-cdp is enabled, context-meter reuses port 9222 without duplicating --remote-debugging-port
      const cfgBoth = path.join(tmp, 'cfg-both.json');
      fs.writeFileSync(
        cfgBoth,
        JSON.stringify({
          schemaVersion: 2,
          logFile: path.join(tmp, 'both.jsonl'),
          plugins: {
            'i18n-cdp': { enabled: true, cdpPort: 9331 },
            'context-meter': { enabled: true, stateDir: path.join(tmp, 'meter-state') }
          }
        })
      );
      const kBoth = new LauncherKernel({ configPath: cfgBoth });
      const repBoth = await kBoth.runCheck();
      const debugFlagsBoth = repBoth.computedArgs.filter((a) => a.startsWith('--remote-debugging-port='));
      assert.deepStrictEqual(debugFlagsBoth, ['--remote-debugging-port=9331']);
      const cmReport = repBoth.plugins.find((p) => p.id === 'context-meter');
      assert.ok(cmReport && cmReport.enabled === true && cmReport.error === null);
      assert.strictEqual(cmReport.details.vendorVersion, '0.9.5');
      assert.strictEqual(cmReport.details.hostI18nStripped, true);
      assert.strictEqual(cmReport.details.cdpPort, 9331);
      await kBoth.dispose();

      // Case B: When i18n-cdp is disabled, context-meter independently allocates --remote-debugging-port
      const cfgSolo = path.join(tmp, 'cfg-solo.json');
      fs.writeFileSync(
        cfgSolo,
        JSON.stringify({
          schemaVersion: 2,
          logFile: path.join(tmp, 'solo.jsonl'),
          plugins: {
            'i18n-cdp': { enabled: false },
            'context-meter': { enabled: true, cdpPort: 9442, stateDir: path.join(tmp, 'meter-state-solo') }
          }
        })
      );
      const kSolo = new LauncherKernel({ configPath: cfgSolo });
      const repSolo = await kSolo.runCheck();
      assert.ok(repSolo.computedArgs.includes('--remote-debugging-port=9442'));
      await kSolo.dispose();

      // Case C: Context Meter detects native Obsidian Prism installation for prismCompanionMode
      const { detectPrismCompanionMode } = require(path.join(vendorDir, 'install.js'));
      const fakeHome = path.join(tmp, 'fake-home');
      assert.strictEqual(
        detectPrismCompanionMode({ bundleRoot: vendorDir, homeDir: fakeHome, platform: 'darwin', testMode: false }),
        false
      );
      const fakePrismDir = path.join(fakeHome, '.gemini', 'config', 'plugins', 'obsidian-prism');
      fs.mkdirSync(fakePrismDir, { recursive: true });
      fs.writeFileSync(path.join(fakePrismDir, 'plugin.json'), JSON.stringify({ name: 'obsidian-prism' }));
      assert.strictEqual(
        detectPrismCompanionMode({ bundleRoot: vendorDir, homeDir: fakeHome, platform: 'darwin', testMode: false }),
        true
      );
      // Respect testMode isolation guard and explicit enabled: false in host config.json
      assert.strictEqual(
        detectPrismCompanionMode({ bundleRoot: vendorDir, homeDir: fakeHome, platform: 'darwin', testMode: true }),
        false
      );
      fs.writeFileSync(
        path.join(fakeHome, '.gemini', 'config', 'config.json'),
        JSON.stringify({ plugins: { 'obsidian-prism': { enabled: false } } })
      );
      assert.strictEqual(
        detectPrismCompanionMode({ bundleRoot: vendorDir, homeDir: fakeHome, platform: 'darwin', testMode: false }),
        false
      );
      fs.writeFileSync(
        path.join(fakeHome, '.gemini', 'config', 'config.json'),
        JSON.stringify({ plugins: { 'obsidian-prism': { enabled: true } } })
      );
      assert.strictEqual(
        detectPrismCompanionMode({ bundleRoot: vendorDir, homeDir: fakeHome, platform: 'darwin', testMode: false }),
        true
      );
      // BOM-prefixed config.json with enabled: false and boolean false entry both disable companion mode
      fs.writeFileSync(
        path.join(fakeHome, '.gemini', 'config', 'config.json'),
        '\uFEFF' + JSON.stringify({ plugins: { 'obsidian-prism': { enabled: false } } })
      );
      assert.strictEqual(
        detectPrismCompanionMode({ bundleRoot: vendorDir, homeDir: fakeHome, platform: 'darwin', testMode: false }),
        false
      );
      fs.writeFileSync(
        path.join(fakeHome, '.gemini', 'config', 'config.json'),
        JSON.stringify({ plugins: { 'obsidian-prism': false } })
      );
      assert.strictEqual(
        detectPrismCompanionMode({ bundleRoot: vendorDir, homeDir: fakeHome, platform: 'darwin', testMode: false }),
        false
      );

      // Case D: waitForPidExit reliably waits for a terminated background process before attach
      const { spawn } = require('child_process');
      const { waitForPidExit } = require('../plugins/context-meter');
      const sleeper = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 10000)'], { stdio: 'ignore' });
      process.kill(sleeper.pid, 'SIGTERM');
      const exited = await waitForPidExit(sleeper.pid, 2000, 20);
      assert.strictEqual(exited, true);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  console.log(`\n共通过 ${passed} 项测试。`);
})();
