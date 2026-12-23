'use strict';

const assert = require('assert');
const vm = require('vm');
const { buildInjectionPayload } = require('../plugins/i18n-cdp/payload');
const { translateNotificationPayload, buildNotificationI18nScript } = require('../plugins/i18n-cdp/notification-i18n');

// Exercise the serialized, bundled translator. No live page or CDP connection.
function element(attrs = {}, parent = null) {
  const el = {
    nodeType: 1, tagName: 'DIV', parentElement: parent, parentNode: parent,
    children: [], childNodes: [], className: '', isConnected: true,
    classList: { contains: () => false, [Symbol.iterator]: function* () {} },
    getAttribute: key => attrs[key] ?? null,
    hasAttribute: key => Object.hasOwn(attrs, key),
    setAttribute: (key, value) => { attrs[key] = value; },
    get childElementCount() { return this.children.length; },
    get textContent() { return this.childNodes.map(n => n.nodeValue ?? n.textContent).join(''); },
    querySelector: () => null, querySelectorAll: () => [],
    matches: s => s.split(', ').some(sel => sel === '[data-testid="' + attrs['data-testid'] + '"]'),
    closest(s) { return this.matches(s) ? this : parent?.closest(s) || null; }
  };
  if (parent) {
    parent.children.push(el);
    parent.childNodes.push(el);
  }
  return el;
}

function addText(el, text) {
  const node = { nodeType: 3, isConnected: true, parentElement: el, parentNode: el, nodeValue: text };
  el.childNodes.push(node);
  return node;
}

function fixture(loading = false) {
  const body = element();
  const observers = new Set(), listeners = new Map(), timers = new Set(), errors = [];
  const events = {
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) { listeners.get(type).delete(fn); }
  };
  const document = {
    ...events, body, readyState: loading ? 'loading' : 'complete',
    getElementById: () => null, querySelectorAll: () => [],
    createTreeWalker(root) {
      const nodes = [...root.childNodes];
      return { nextNode: () => nodes.shift() };
    }
  };
  const context = vm.createContext({
    ...events, document, Element: class { attachShadow() {} },
    location: { pathname: '/c/test' }, history: { pushState() {}, replaceState() {} },
    Node: { ELEMENT_NODE: 1, TEXT_NODE: 3, DOCUMENT_FRAGMENT_NODE: 11 }, NodeFilter: { SHOW_TEXT: 4 },
    MutationObserver: class {
      constructor(cb) { this.cb = cb; }
      observe() { observers.add(this); }
      disconnect() { observers.delete(this); }
    },
    setTimeout(fn) { timers.add(fn); return fn; },
    clearTimeout(fn) { timers.delete(fn); },
    queueMicrotask: fn => fn(), console: { error(...args) { errors.push(args.join(' ')); } }
  });
  context.window = context;
  const inject = (auto = true) => {
    const built = buildInjectionPayload({ translateNotifications: false, companionAutoYield: auto });
    vm.runInContext(built.payload, context, { timeout: 5000 });
    assert.deepStrictEqual(errors, []);
    return context.__AGY_LAUNCHER_I18N_STATUS__.mode;
  };
  function mutate(record) {
    for (const observer of observers) observer.cb([record]);
    assert.deepStrictEqual(errors, []);
  }
  return { context, body, observers, timers, listeners, inject, mutate };
}

function preview() {
  const { body, inject, mutate } = fixture();
  const viewer = element({ 'data-testid': 'csv-file-viewer' }, body);
  const clear = addText(element({ 'data-testid': 'csv-filter-clear' }, viewer), 'Clear');
  const grid = element({ 'data-testid': 'csv-scroll-viewport', role: 'grid' }, viewer);
  const header = element({ 'data-testid': 'csv-header-0', title: 'Status' }, grid);
  const label = addText(element({}, header), 'Status');
  const row = element({ 'data-testid': 'csv-data-row-0', role: 'row' }, grid);
  const cell = element({ role: 'gridcell', title: 'Open' }, row);
  const value = addText(cell, 'Open');
  const name = addText(element({ 'data-testid': 'context-provider-hover-card-title' }, body), 'Settings');
  assert.strictEqual(inject(), 'full');
  assert.strictEqual(value.nodeValue, 'Open');
  assert.strictEqual(cell.getAttribute('title'), 'Open');
  assert.strictEqual(label.nodeValue, 'Status');
  assert.strictEqual(header.getAttribute('title'), 'Status');
  assert.strictEqual(name.nodeValue, 'Settings');
  assert.notStrictEqual(clear.nodeValue, 'Clear');
  value.nodeValue = 'Delete';
  cell.setAttribute('title', 'Done');
  mutate({ type: 'characterData', target: value });
  mutate({ type: 'attributes', target: cell, attributeName: 'title' });
  assert.strictEqual(value.nodeValue, 'Delete');
  assert.strictEqual(cell.getAttribute('title'), 'Done');
  const newCell = element({ role: 'gridcell', title: 'Run' }, row);
  addText(newCell, 'Run');
  mutate({ type: 'childList', target: row, addedNodes: [newCell] });
  assert.strictEqual(newCell.textContent, 'Run');
}

function modes() {
  const { context: win, inject, mutate, body, observers, listeners, timers } = fixture(true);
  const originalPush = win.history.pushState;
  const originalShadow = win.Element.prototype.attachShadow;
  win.chrome = { i18n: { getUILanguage: () => 'zh-CN', getMessage: () => 'Language' } };
  assert.strictEqual(inject(), 'full');
  win.document.readyState = 'complete';
  for (const fn of listeners.get('DOMContentLoaded')) fn();
  assert.strictEqual(listeners.get('focus').size, 1);
  win.chrome.i18n.getMessage = id => id === '5404815407260756566' ? '语言' : '';
  const ordinary = addText(element({}, body), 'Open');
  assert.strictEqual(inject(false), 'native-zh');
  assert.strictEqual(win.history.pushState, originalPush);
  assert.strictEqual(win.Element.prototype.attachShadow, originalShadow);
  assert.strictEqual(listeners.get('focus').size, 0);
  assert.strictEqual(timers.size, 0);
  assert.strictEqual(ordinary.nodeValue, 'Open');
  const sample = 'Search, upload, download, and share files.';
  const desc = addText(element({ 'data-testid': 'menu-option-description' }, body), sample);
  mutate({ type: 'characterData', target: desc });
  assert.strictEqual(desc.nodeValue, '搜索、上传、下载和共享文件。');
  win.__AGY_EXTERNAL_I18N__ = true;
  assert.strictEqual(inject(), 'companion-yielded');
  assert.strictEqual(observers.size, 0);
  win.__AGY_EXTERNAL_I18N__ = false;
  win.chrome.i18n.getUILanguage = () => 'en';
  assert.strictEqual(inject(), 'full');
  assert.strictEqual(inject(), 'full');
  assert.strictEqual(ordinary.nodeValue, '打开');
  assert.strictEqual(listeners.get('focus').size, 1);
  assert.strictEqual(observers.size, 2);
}

function notifications() {
  const delivered = [];
  const win = { Notification: function (title, options) { delivered.push({ title, body: options.body }); } };
  vm.runInNewContext(buildNotificationI18nScript(), { window: win, setInterval: () => 1 });
  for (const title of ['Requesting your permission to open site:', 'Requesting your permission to download from:',
    'Confirm sensitive action', 'Computer app access', 'Workflow confirmation (Build $1)',
    'Workflow app access (Build $1)', 'Workflow permission (Build $1):']) {
    const body = title.startsWith('Workflow') ? 'Tool: build_v1' : 'Open to review and confirm before the agent continues.';
    const item = translateNotificationPayload({ title, body });
    assert.match(item.title, /[\u4e00-\u9fff]/);
    assert.match(item.body, /[\u4e00-\u9fff]/);
    if (title.startsWith('Workflow')) {
      assert.ok(item.title.includes('Build $1'));
      assert.ok(item.body.endsWith('build_v1'));
    }
    new win.Notification(title, { body });
    assert.deepStrictEqual(delivered.pop(), item);
  }
  const url = 'https://example.org/path?a=Open';
  assert.strictEqual(translateNotificationPayload({ title: 'Requesting your permission to open site:', body: url }).body, url);
}

module.exports = { preview, modes, notifications };
