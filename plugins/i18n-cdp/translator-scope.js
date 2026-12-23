'use strict';

// Adapt only the bundled, hash-checked engine. Do not rewrite dictionary strings.
function scopeTranslator(source) {
  const marker = '  const V241_PROTECTED_USER_TESTIDS = new Set([';
  if (!source.includes('\n' + marker) || !/^  function translateTextNode\(node\) \{/m.test(source)) {
    throw new Error('内置引擎缺少用户内容保护接口');
  }
  return source.replace('\n' + marker, '\n' + marker + [
    'csv-scroll-viewport',
    'context-provider-hover-card-title',
    'context-provider-hover-card-link',
    'context-provider-hover-card-description'
  ].map(id => '\n    ' + JSON.stringify(id) + ',').join(''))
    .replace(/^( +)(window|document)\.addEventListener\(/gm, '$1scope.listen($2, ');
}

// Serialized into the page. Bind resources lexically, including those created
// after DOMContentLoaded. Never replace the page's MutationObserver constructor.
function createTranslatorScope(win) {
  const observers = win.__agyI18nObservers = [];
  const cleanup = [];
  const timers = new Set();
  let active = true;
  const onceActive = fn => (...args) => { if (active) fn(...args); };
  const Observer = win.MutationObserver || globalThis.MutationObserver;
  function run(fn) {
    // The engine wraps history and attachShadow during its initial scan.
    const originals = [
      [win.history, 'pushState'], [win.history, 'replaceState'], [win.Element?.prototype, 'attachShadow']
    ].filter(([target]) => target).map(([target, key]) => [target, key, target[key]]);
    try {
      fn();
    } finally {
      for (const [target, key, before] of originals) {
        const after = target[key];
        if (before !== after) cleanup.push(() => {
          if (target[key] === after) target[key] = before;
        });
      }
    }
  }
  return {
    run,
    listen(target, type, fn, capture) {
      const handler = type === 'DOMContentLoaded' ? () => run(fn) : fn;
      target.addEventListener(type, handler, capture);
      cleanup.push(() => target.removeEventListener?.(type, handler, capture));
    },
    MutationObserver: Observer && class extends Observer {
      constructor(fn) {
        super(onceActive(fn));
        observers.push(this);
      }
    },
    setTimeout(fn, delay) {
      if (!active) return;
      const id = win.setTimeout(() => {
        timers.delete(id);
        if (active) fn();
      }, delay);
      timers.add(id);
      return id;
    },
    clearTimeout(id) {
      timers.delete(id);
      win.clearTimeout(id);
    },
    queueMicrotask(fn) { win.queueMicrotask(onceActive(fn)); },
    requestIdleCallback: win.requestIdleCallback && ((fn, opts) => win.requestIdleCallback(onceActive(fn), opts)),
    dispose() {
      active = false;
      for (const observer of observers) observer.disconnect();
      observers.length = 0;
      for (const id of timers) win.clearTimeout(id);
      for (const undo of cleanup.reverse()) undo();
      win.__agyDomTranslatorInitialized = false;
    }
  };
}

module.exports = { scopeTranslator, createTranslatorScope };
