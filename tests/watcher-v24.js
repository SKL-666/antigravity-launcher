'use strict';

const assert = require('assert');
const vm = require('vm');
const { ensureTargetInjected, shouldInjectTarget } = require('../plugins/i18n-cdp/cdp-watcher');
const { redactDiagnosticText } = require('../kernel/journal');

module.exports = async function testWatcher() {
  const secret = 'not-a-real-token';
  const target = {
    type: 'page',
    id: 'test',
    url: 'https://127.0.0.1:54383/#route=home&t=' + secret,
    title: 'Private workspace',
    webSocketDebuggerUrl: 'ws://127.0.0.1:9222/devtools/page/test'
  };
  for (const sep of ['#', '?', '&']) {
    const text = redactDiagnosticText('https://localhost/' + sep + 't=' + secret + '&theme=dark');
    assert.ok(!text.includes(secret) && text.endsWith('&theme=dark'));
  }
  for (const url of ['file:///tmp/example', 'blob:https://localhost/doc', 'about:srcdoc',
    'data:text/html,Preview', 'devtools://devtools/', 'https://other.invalid/', 'plugin://swarm--x@other.invalid/']) {
    assert.strictEqual(shouldInjectTarget({ ...target, url }), false, url);
  }
  assert.strictEqual(shouldInjectTarget({ ...target, type: 'iframe' }), false);
  assert.strictEqual(shouldInjectTarget({ ...target, webSocketDebuggerUrl: 'ws://other.invalid:9222/' }), false);
  assert.strictEqual(shouldInjectTarget(target, { cdpPort: 9223 }), false);

  const page = { location: new URL(target.url), document: { readyState: 'complete' } };
  page.window = page.top = page;
  const context = vm.createContext(page);
  const methods = [], logs = [], reg = new Map();
  const log = (_level, msg) => logs.push(msg);
  let failure, navigate;
  const bundle = {
    hash: 'test-v24',
    payload: `window.injected = (window.injected || 0) + 1;
      window.__agyI18nPayloadHash = 'test-v24';
      window.__AGY_LAUNCHER_I18N_STATUS__ = { mode: 'full' };`
  };

  // Run real expressions against a synthetic page. No live CDP connection.
  const original = global.WebSocket;
  global.WebSocket = class {
    constructor() {
      this.handlers = {};
      queueMicrotask(() => this.handlers.open());
    }
    addEventListener(type, fn) { this.handlers[type] = fn; }
    close() {}
    send(text) {
      const { method, id, params } = JSON.parse(text);
      methods.push(method);
      const msg = { id };
      if (failure === 'error' && !params.returnByValue) {
        msg.error = { code: -32000, message: secret };
      } else if (failure === 'exception' && !params.returnByValue) {
        msg.result = { exceptionDetails: { text: secret } };
      } else {
        if (navigate && !params.returnByValue) page.location = new URL('https://localhost:6000');
        const value = vm.runInContext(params.expression, context);
        msg.result = { result: { value } };
      }
      queueMicrotask(() => this.handlers.message({ data: JSON.stringify(msg) }));
    }
  };
  try {
    // Loopback pages without the Antigravity preload bridge are not UI targets.
    assert.strictEqual(await ensureTargetInjected(target, bundle, reg, log), false);
    assert.strictEqual(page.injected, undefined);
    Object.assign(page, { nativeNotifications: { send() {} }, nativeStorage: { getItems() {} }, electronNative: {} });
    for (failure of ['error', 'exception']) {
      await assert.rejects(ensureTargetInjected(target, bundle, reg, log), err => !err.message.includes(secret));
    }
    failure = null;
    await assert.rejects(ensureTargetInjected(target, { ...bundle, payload: 'void 0;' }, reg, log));
    navigate = true;
    await assert.rejects(ensureTargetInjected(target, bundle, reg, log));
    assert.strictEqual(page.injected, undefined);
    navigate = false;
    page.location = new URL(target.url);
    assert.strictEqual(reg.size, 0);
    assert.deepStrictEqual(logs, []);

    assert.strictEqual(await ensureTargetInjected(target, bundle, reg, log), true);
    assert.strictEqual(await ensureTargetInjected(target, bundle, reg, log), false);
    assert.strictEqual(page.injected, 1);
    assert.strictEqual(reg.get(target.id), bundle.hash);
    assert.strictEqual(logs.length, 1);
    assert.ok(!logs[0].includes(target.title) && !logs[0].includes(secret));
    page.__agyI18nPayloadHash = null;
    page.__AGY_LAUNCHER_I18N_STATUS__ = null;
    assert.strictEqual(await ensureTargetInjected({ ...target, title: '' }, bundle, reg, log), true);
    assert.ok(!logs[1].includes('127.0.0.1') && !logs[1].includes(secret));
    page.chrome = { i18n: { getUILanguage: () => 'zh-CN', getMessage: () => '语言' } };
    page.__AGY_EXTERNAL_I18N__ = true;
    const native = { ...bundle, companionAutoYield: false, payload: bundle.payload.replace("'full'", "'native-zh'") };
    assert.strictEqual(await ensureTargetInjected(target, native, reg, log), true);
    assert.strictEqual(await ensureTargetInjected(target, native, reg, log), false);
    assert.strictEqual(page.__AGY_LAUNCHER_I18N_STATUS__.mode, 'native-zh');
    const yielded = { ...bundle, payload: bundle.payload.replace("'full'", "'companion-yielded'") };
    assert.strictEqual(await ensureTargetInjected(target, yielded, reg, log), true);
    assert.strictEqual(page.__AGY_LAUNCHER_I18N_STATUS__.mode, 'companion-yielded');
    // Built-in plugin frames can run without a Hub bridge. Recheck allowlists at injection.
    const iframe = { ...target, type: 'iframe', url: 'plugin://swarm/index.html' };
    page.location = new URL(iframe.url);
    page.electronNative = null;
    page.top = {};
    page.chrome = null;
    page.__AGY_EXTERNAL_I18N__ = false;
    assert.strictEqual(await ensureTargetInjected(iframe, bundle, reg, log), true);
    const before = methods.length;
    assert.strictEqual(await ensureTargetInjected({ ...iframe, url: 'plugin://third-party/' }, bundle, reg, log), false);
    assert.strictEqual(methods.length, before);
    assert.ok(methods.every(method => method === 'Runtime.evaluate'));
  } finally {
    global.WebSocket = original;
  }
};
