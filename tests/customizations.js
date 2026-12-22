'use strict';

const assert = require('assert');
const vm = require('vm');
const { withCustomizations } = require('../plugins/i18n-cdp/customizations');
const descriptions = require('../plugins/i18n-cdp/installed-descriptions.json');
const tools = require('../plugins/i18n-cdp/tool-descriptions.json');
const intros = require('../plugins/i18n-cdp/skill-intros.json');
const pluginIntros = require('../plugins/i18n-cdp/plugin-intros.json');

// Run the serialized injection, including its hook, without a live user window.
module.exports = function testCustomizations() {
  const page = { pathname: '/customizations/installed' };
  let observe;
  const context = {
    location: page,
    Node: { TEXT_NODE: 3 },
    MutationObserver: class {
      constructor(cb) { observe = cb; }
      observe() {}
    },
    document: { getElementById: () => ({}), querySelectorAll: () => [] }
  };
  const upstream = 'function translateTextNode(node) { node.fellThrough = true; }';
  vm.runInNewContext(withCustomizations(upstream, descriptions, tools, { ...intros, ...pluginIntros }), context);
  assert.strictEqual(withCustomizations('otherEngine()', {}, {}, {}), 'otherEngine()');
  function render(text, tag, ancestor, server) {
    const attrs = new Map();
    const el = {
      title: tag === 'span.truncate[title]' ? text : '',
      closest(selector) {
        if (selector.includes('mcp-server-row') && server) {
          return { querySelector: () => ({ textContent: server }) };
        }
        return ancestor && selector.includes(ancestor) ? el : null;
      },
      matches: selector => selector.split(', ').includes(tag),
      getAttribute: key => attrs.get(key),
      hasAttribute: key => attrs.has(key),
      setAttribute: (key, value) => attrs.set(key, value)
    };
    const node = { nodeType: 3, isConnected: true, parentElement: el, nodeValue: text };
    context.translateTextNode(node);
    return node;
  }

  for (const [source, zh] of Object.entries(descriptions)) {
    assert.match(zh, /[\u4e00-\u9fff]/);
    const row = render(source.replace(/ /g, '\n '), 'span.truncate[title]', 'span.truncate[title]');
    assert.strictEqual(row.nodeValue, zh);
    assert.strictEqual(row.parentElement.title, zh);
    assert.strictEqual(render(source, 'p', 'p.leading-relaxed').nodeValue, zh);
  }
  assert.ok(!render('fast', 'span.font-medium[title]', '', 'fast').fellThrough);
  for (const [server, entries] of Object.entries(tools)) {
    for (const [name, value] of Object.entries(entries)) {
      const tag = server === 'fast' ? 'span.rounded-full.border' : 'button[aria-pressed]';
      const node = render(name, tag, '', server);
      const [short, help] = value.split('｜');
      assert.ok(short && help && !node.fellThrough);
      assert.strictEqual(node.nodeValue, name);
      assert.strictEqual(node.parentElement.getAttribute('data-agy-tool-label'), short);
      assert.strictEqual(node.parentElement.title, help);
      assert.strictEqual(node.parentElement.getAttribute('aria-description'), help);
    }
  }
  const unknown = render('click', 'button[aria-pressed]', '', 'other-server');
  assert.ok(!unknown.fellThrough && !unknown.parentElement.title);
  const heading = 'Efficient loop';
  const preview = render(heading, 'h2', 'data-markdown-root');
  const code = render(heading, 'code', 'code,');
  code.parentElement.closest = selector => /data-markdown-root|code,/.test(selector);
  observe([preview, code].map(target => ({ type: 'characterData', target })));
  assert.strictEqual(preview.nodeValue, '高效操作流程');
  assert.strictEqual(code.nodeValue, heading);

  function previewFragment(value, next, path = '/skills/plugin/SKILL.md') {
    const node = render(value, 'strong', '');
    node.nextSibling = { textContent: next };
    node.parentElement.nextSibling = node.nextSibling;
    node.parentElement.closest = selector => selector.includes('doc-row-modal')
      ? { querySelector: () => ({ textContent: path }) }
      : null;
    observe([{ type: 'characterData', target: node }]);
    return node.nodeValue.trim();
  }
  assert.strictEqual(previewFragment('An ', 'MCP App'), '');
  assert.strictEqual(previewFragment('A ', 'scheduled automation'), '');
  assert.strictEqual(previewFragment('A ', 'new term'), 'A');
  assert.strictEqual(previewFragment('plugin', ' is a namespaced bundle of customizations'), '插件');
  assert.strictEqual(previewFragment('plugin', ' unrelated'), 'plugin');
  assert.strictEqual(previewFragment(heading, '', '/rules/AGENTS.md'), heading);

  page.pathname = '/c/current';
  const sentence = Object.keys(descriptions).find(key => key.startsWith('Interactive guide'));
  assert.ok(sentence);
  assert.strictEqual(render(sentence, 'p', 'p.leading-relaxed').nodeValue, sentence);
  assert.strictEqual(render(sentence, 'span', 'menu-option-description').nodeValue, descriptions[sentence]);
  for (const name of ['automation', 'plugin', 'click', '/cua-driver', 'gmail']) {
    for (const target of ['menu-option-label', 'skill-scope-item-pill']) {
      const item = render(name, 'span', target);
      assert.ok(!item.fellThrough);
      assert.strictEqual(item.nodeValue, name);
    }
  }
  assert.ok(render('Fast', 'span', '').fellThrough);
  const message = render(heading, 'h2', 'data-markdown-root');
  observe([{ type: 'characterData', target: message }]);
  assert.strictEqual(message.nodeValue, heading);
};
