'use strict';

// Serialized into the page. Keep the extension dictionary out of the general
// translator: some of these sentences are also prompts users put in chat.
function customizationText(descriptions, tools) {
  const names = '[data-testid="menu-option-label"], [data-testid="skill-scope-item-pill"], [data-testid="doc-row-title"]';
  const server = 'span.font-medium[title]';
  const chip = 'button[aria-pressed], span.rounded-full.border';
  const normalize = text => text.trim().replace(/\s+/g, ' ');
  const descriptionsInPage = '[data-testid="customization-card"], [data-testid="plugin-suggested-prompt-row"], p.leading-relaxed, span.truncate[title]';

  function annotateTool(el, serverName, name) {
    const entry = tools[serverName]?.[name];
    if (typeof entry !== 'string') {
      if (el.hasAttribute('data-agy-tool-label')) {
        el.removeAttribute('data-agy-tool-label');
        el.removeAttribute('title');
        el.removeAttribute('aria-description');
      }
      return;
    }
    const [label, help] = entry.split('｜');
    if (!document.getElementById('agy-tool-labels')) {
      const style = document.createElement('style');
      style.id = 'agy-tool-labels';
      // A generated label leaves React's text node and copyable tool ID intact.
      style.textContent = '[data-agy-tool-label]::after { content: attr(data-agy-tool-label); margin-inline-start: .55em; opacity: .78; }';
      document.head.appendChild(style);
    }
    if (el.getAttribute('data-agy-tool-label') !== label) el.setAttribute('data-agy-tool-label', label);
    if (el.title !== help) el.title = help;
    if (el.getAttribute('aria-description') !== help) el.setAttribute('aria-description', help);
  }

  // Called before the upstream case-insensitive dictionary (fast, click,
  // automation, etc. are also ordinary UI words).
  return function handleText(node) {
    const el = node.parentElement;
    const text = node.nodeValue;
    if (!el || !el.closest || !text || !/[a-z]/i.test(text)) return false;
    if (el.closest(names)) return true;
    const menu = el.closest('[data-testid="menu-option-description"]');
    if (!menu && !/^\/customizations(?:\/|$)/.test(location.pathname)) return false;
    const key = normalize(text);
    if (!menu && el.matches('button[aria-label]')) {
      const more = /^See (\d+) more$/.exec(key);
      if (more && el.getAttribute('aria-label') === key + ' skills and rules') {
        node.nodeValue = '再显示 ' + more[1] + ' 项';
        el.setAttribute('aria-label', '再显示 ' + more[1] + ' 项技能与规则');
        return true;
      }
    }
    if (!menu && el.matches('span[data-tooltip-id][aria-label]')) {
      const label = el.getAttribute('aria-label');
      if (label.startsWith('Global: Installed in ')) {
        el.setAttribute('aria-label', label.replace('Global: Installed in ', '全局，安装位置为 '));
      }
    }
    if (!menu && el.matches(server + ', ' + chip)) {
      const row = el.closest('[data-testid="mcp-server-row"]');
      if (row) {
        if (el.matches(chip)) {
          const id = row.querySelector(server)?.textContent.trim();
          annotateTool(el, id, key);
        }
        return true;
      }
    }
    const zh = descriptions[key];
    if (typeof zh !== 'string') return false;
    if (!menu && !el.closest(descriptionsInPage)) return false;
    if (el.closest('code, pre, [contenteditable="true"], [data-testid="user-message-content"]')) return false;
    if (el.title && normalize(el.title) === key) el.title = zh;
    node.nodeValue = text.replace(text.trim(), () => zh);
    return true;
  };
}

// The upstream translator deliberately skips Markdown. Only visit the two
// read-only preview surfaces, never agent messages, source editors or code.
function installPreviewTranslations(entries, supplement) {
  if (typeof MutationObserver !== 'function' || typeof location === 'undefined') return;
  const scope = '[data-testid="doc-row-modal"] [data-markdown-root], #plugin-detail-tabpanel section[aria-label] [data-markdown-root]';
  const excluded = 'pre, code, kbd, samp, textarea, input, [contenteditable="true"], [data-language], [data-testid="markdown-code-block-preview"]';
  // The renderer splits "An **MCP App** is ..." into three text nodes.
  // Match the surrounding sentence before translating short fragments.
  const emphasis = {
    plugin: ['is a namespaced bundle', '插件'],
    one: ['plugin they own, at', '一'],
    pill: ['in chat that opens/toggles', '快捷按钮'],
    start: ['of implementing or updating', '开始'],
    MUST: ['read the corresponding subdocumentation', '务必']
  };
  function translate(node) {
    const original = node.nodeValue;
    const key = original.trim().replace(/\s+/g, ' ');
    const el = node.parentElement;
    let zh = entries[key];
    if (/^An?$/.test(key) && /^(scheduled automation|MCP App|plugin)$/.test(node.nextSibling?.textContent)) {
      zh = '';
    } else if (Object.hasOwn(emphasis, key) && el.matches('strong, b')) {
      const [suffix, word] = emphasis[key];
      if (el.nextSibling?.textContent.trim().replace(/\s+/g, ' ').startsWith(suffix)) zh = word;
    }
    if (typeof zh !== 'string' || el.closest(excluded)) return;
    const modal = el.closest('[data-testid="doc-row-modal"]');
    const file = modal?.querySelector('.font-mono.break-all')?.textContent;
    if (file && !/\bSKILL\.md\b/i.test(file)) return;
    if (!modal && (zh === '' || Object.hasOwn(emphasis, key))) return;
    if (['with', ', not', '(for example', ': row'].includes(key) && !file?.includes('/cua-driver/')) return;
    node.nodeValue = original.replace(original.trim(), () => zh);
  }
  function scan(root, visitText = translate) {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) visitText(n);
  }
  function visit(node) {
    if (!node.isConnected) return;
    if (node.nodeType === Node.TEXT_NODE) {
      if (node.parentElement?.closest(scope)) translate(node);
    } else if (node.nodeType === Node.ELEMENT_NODE) {
      if (node.closest(scope)) scan(node);
      else node.querySelectorAll(scope).forEach(scan);
    }
  }
  const active = () => /^\/customizations(?:\/|$)/.test(location.pathname);
  // On a natively localized client, scan only launcher-specific surfaces.
  // Slash suggestions also appear outside the Customizations route.
  function supplementNode(node) {
    if (!supplement || !node.isConnected) return;
    const menu = '[data-testid="menu-option-description"]';
    const selector = active()
      ? menu + ', [data-testid="customization-card"], [data-testid="plugin-suggested-prompt-row"], [data-testid="mcp-server-row"], p.leading-relaxed, span.truncate[title], button[aria-label], span[data-tooltip-id][aria-label]'
      : menu;
    const allowed = el => el?.closest(selector) && !el.closest(excluded + ', [data-testid="user-message-content"], [data-markdown-root], [data-testid="csv-scroll-viewport"]');
    const apply = text => { if (allowed(text.parentElement)) supplement(text); };
    if (node.nodeType === Node.TEXT_NODE) apply(node);
    else if (node.nodeType === Node.ELEMENT_NODE && node.closest(selector)) scan(node, apply);
    else node.querySelectorAll?.(selector).forEach(el => scan(el, apply));
  }
  if (active()) document.querySelectorAll(scope).forEach(scan);
  supplementNode(document);
  new MutationObserver(records => {
    const previews = active();
    if (!previews && !supplement) return;
    const update = node => {
      if (previews) visit(node);
      supplementNode(node);
    };
    for (const record of records) {
      if (record.type === 'characterData') update(record.target);
      else record.addedNodes.forEach(update);
    }
  }).observe(document, { childList: true, characterData: true, subtree: true });
}

function withCustomizations(source, descriptions, tools, intros, conditional = false) {
  const hook = /^ *function translateTextNode\(node\)\s*\{/m;
  // Leave a future incompatible upstream engine functional.
  if (!hook.test(source)) return source;
  const translator = source.replace(hook, '$&\n    if (handleCustomizationText(node)) return;');
  return `const customizationDescriptions = ${JSON.stringify(descriptions)};
    const handleCustomizationText = (${customizationText})(customizationDescriptions, ${JSON.stringify(tools)});
    ${conditional ? 'if (!nativeZh) {\n' + translator + '\n}' : translator}
    (${installPreviewTranslations})({ ...customizationDescriptions, ...${JSON.stringify(intros)} },
      ${conditional ? 'nativeZh ? handleCustomizationText : null' : 'null'});`;
}

module.exports = { customizationText, installPreviewTranslations, withCustomizations };
