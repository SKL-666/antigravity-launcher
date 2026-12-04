'use strict';

/**
 * macOS native notification localization runtime for Antigravity (zero DOM scan).
 * Hooks React's `core.notificationService.sendNotification` and `window.Notification`
 * so macOS Notification Center alerts ("Agent finished: ...", permission prompts, questions)
 * render in Chinese while preserving conversation titles, shell commands, and URLs verbatim.
 */

const NOTIFICATION_TITLE_EXACT = {
  'Requesting your permission in Terminal:': '请求终端操作权限：',
  'Requesting your permission to open URL:': '请求打开链接权限：',
  'The agent has questions for you:': '智能体有多个问题需要您回答：',
  'The agent has a question for you:': '智能体有一个问题需要您回答：',
  'Requesting your permission:': '请求您的权限：',
  'Action requires your attention': '需要您的操作'
};

function translateNotificationTitle(title) {
  if (typeof title !== 'string') return title;
  const trimmed = title.trim();
  if (!trimmed) return title;
  if (Object.prototype.hasOwnProperty.call(NOTIFICATION_TITLE_EXACT, trimmed)) {
    return NOTIFICATION_TITLE_EXACT[trimmed];
  }
  const prefixMatch = trimmed.match(/^([^\r\n:]{1,40}:\s+)(.+)$/);
  if (prefixMatch && Object.prototype.hasOwnProperty.call(NOTIFICATION_TITLE_EXACT, prefixMatch[2])) {
    return prefixMatch[1] + NOTIFICATION_TITLE_EXACT[prefixMatch[2]];
  }
  return title;
}

function translateNotificationBody(body) {
  if (typeof body !== 'string') return body;
  const trimmed = body.trim();
  if (!trimmed) return body;

  if (/^Agent finished:\s*([\s\S]+)$/i.test(trimmed)) {
    return trimmed.replace(/^Agent finished:\s*([\s\S]+)$/i, '智能体已完成：$1');
  }
  if (/^Agent finished\.?$/i.test(trimmed)) return '智能体已完成';
  if (/^Command:\s*([\s\S]+)$/i.test(trimmed)) {
    return trimmed.replace(/^Command:\s*([\s\S]+)$/i, '命令：$1');
  }
  if (/^URL:\s*([\s\S]+)$/i.test(trimmed)) {
    return trimmed.replace(/^URL:\s*([\s\S]+)$/i, '链接：$1');
  }
  if (/^Click to respond to the questions\.?$/i.test(trimmed)) return '点击回复这些问题。';
  if (/^Click to respond to the question\.?$/i.test(trimmed)) return '点击回复此问题。';
  if (/^The agent is waiting for your input\.?$/i.test(trimmed)) return '智能体正在等待您的输入。';
  if (/^The agent has encountered an internal error\.?$/i.test(trimmed)) return '智能体遇到了内部错误。';
  return body;
}

function translateNotificationPayload(payload) {
  if (!payload || typeof payload !== 'object') return payload;
  let next = null;
  if (typeof payload.title === 'string') {
    const t = translateNotificationTitle(payload.title);
    if (t !== payload.title) {
      next = { ...payload, title: t };
    }
  }
  if (typeof payload.body === 'string') {
    const b = translateNotificationBody(payload.body);
    if (b !== payload.body) {
      next = next ? { ...next, body: b } : { ...payload, body: b };
    }
  }
  return next || payload;
}

function buildNotificationI18nScript() {
  const titleMapJson = JSON.stringify(NOTIFICATION_TITLE_EXACT);
  return `(function () {
  if (typeof window === 'undefined' || window.__agyNotificationI18nHooked) return;
  window.__agyNotificationI18nHooked = true;

  var TITLE_MAP = ${titleMapJson};

  function trTitle(title) {
    if (typeof title !== 'string') return title;
    var trimmed = title.trim();
    if (!trimmed) return title;
    if (Object.prototype.hasOwnProperty.call(TITLE_MAP, trimmed)) return TITLE_MAP[trimmed];
    var m = trimmed.match(/^([^\\r\\n:]{1,40}:\\s+)(.+)$/);
    if (m && Object.prototype.hasOwnProperty.call(TITLE_MAP, m[2])) return m[1] + TITLE_MAP[m[2]];
    return title;
  }

  function trBody(body) {
    if (typeof body !== 'string') return body;
    var trimmed = body.trim();
    if (!trimmed) return body;
    if (/^Agent finished:\\s*([\\s\\S]+)$/i.test(trimmed)) return trimmed.replace(/^Agent finished:\\s*([\\s\\S]+)$/i, '智能体已完成：$1');
    if (/^Agent finished\\.?$/i.test(trimmed)) return '智能体已完成';
    if (/^Command:\\s*([\\s\\S]+)$/i.test(trimmed)) return trimmed.replace(/^Command:\\s*([\\s\\S]+)$/i, '命令：$1');
    if (/^URL:\\s*([\\s\\S]+)$/i.test(trimmed)) return trimmed.replace(/^URL:\\s*([\\s\\S]+)$/i, '链接：$1');
    if (/^Click to respond to the questions\\.?$/i.test(trimmed)) return '点击回复这些问题。';
    if (/^Click to respond to the question\\.?$/i.test(trimmed)) return '点击回复此问题。';
    if (/^The agent is waiting for your input\\.?$/i.test(trimmed)) return '智能体正在等待您的输入。';
    if (/^The agent has encountered an internal error\\.?$/i.test(trimmed)) return '智能体遇到了内部错误。';
    return body;
  }

  function trPayload(payload) {
    if (!payload || typeof payload !== 'object') return payload;
    var next = null;
    if (typeof payload.title === 'string') {
      var nt = trTitle(payload.title);
      if (nt !== payload.title) next = Object.assign({}, payload, { title: nt });
    }
    if (typeof payload.body === 'string') {
      var nb = trBody(payload.body);
      if (nb !== payload.body) next = Object.assign({}, next || payload, { body: nb });
    }
    return next || payload;
  }

  // 1. Wrap Web Notification API
  if (typeof window.Notification === 'function' && !window.Notification.__agyNotifWrapped) {
    var OrigNotification = window.Notification;
    var WrappedNotification = function (title, options) {
      var nextTitle = trTitle(title);
      var nextOpts = options && typeof options === 'object' && typeof options.body === 'string'
        ? Object.assign({}, options, { body: trBody(options.body) })
        : options;
      return new OrigNotification(nextTitle, nextOpts);
    };
    WrappedNotification.prototype = OrigNotification.prototype;
    Object.defineProperty(WrappedNotification, 'permission', {
      get: function () { return OrigNotification.permission; },
      configurable: true
    });
    if (typeof OrigNotification.requestPermission === 'function') {
      WrappedNotification.requestPermission = OrigNotification.requestPermission.bind(OrigNotification);
    }
    WrappedNotification.__agyNotifWrapped = true;
    try {
      window.Notification = WrappedNotification;
    } catch (_assignErr) {
      // Non-writable Notification property in strict iframe; ignore safely.
    }
  }

  // 2. Locate React root core.notificationService.sendNotification via Fiber BFS
  function findNotificationService() {
    if (typeof document === 'undefined') return null;
    var candidates = [];
    var rootEl = document.getElementById('root');
    if (rootEl) candidates.push(rootEl);
    if (document.body) {
      if (document.body.firstElementChild) candidates.push(document.body.firstElementChild);
      candidates.push(document.body);
    }
    var startFiber = null;
    for (var i = 0; i < candidates.length && !startFiber; i++) {
      var el = candidates[i];
      var keys = Object.keys(el);
      for (var j = 0; j < keys.length; j++) {
        if (keys[j].indexOf('__reactContainer$') === 0 || keys[j].indexOf('__reactFiber$') === 0) {
          startFiber = el[keys[j]];
          break;
        }
      }
    }
    if (!startFiber) return null;

    var queue = [startFiber];
    var visited = typeof WeakSet !== 'undefined' ? new WeakSet() : null;
    var steps = 0;
    while (queue.length > 0 && steps < 400) {
      var fiber = queue.shift();
      if (!fiber || typeof fiber !== 'object') continue;
      if (visited) {
        if (visited.has(fiber)) continue;
        visited.add(fiber);
      }
      steps++;
      var mp = fiber.memoizedProps;
      if (mp && typeof mp === 'object') {
        var list = [
          mp.services && mp.services.core && mp.services.core.notificationService,
          mp.notificationService,
          mp.value && mp.value.notificationService,
          mp.value && mp.value.core && mp.value.core.notificationService
        ];
        for (var k = 0; k < list.length; k++) {
          if (list[k] && typeof list[k].sendNotification === 'function') return list[k];
        }
      }
      if (fiber.child) queue.push(fiber.child);
      if (fiber.sibling) queue.push(fiber.sibling);
    }
    return null;
  }

  function hookService() {
    var svc = findNotificationService();
    if (!svc) return false;
    var proto = Object.getPrototypeOf(svc);
    var holder = proto && typeof proto.sendNotification === 'function' ? proto : svc;
    if (holder.sendNotification.__agyNotifWrapped) return true;
    var orig = holder.sendNotification;
    var wrapped = function (payload) {
      var args = Array.prototype.slice.call(arguments);
      if (args.length > 0) args[0] = trPayload(payload);
      return orig.apply(this, args);
    };
    wrapped.__agyNotifWrapped = true;
    try {
      holder.sendNotification = wrapped;
      return true;
    } catch (_hookErr) {
      return false;
    }
  }

  if (!hookService()) {
    var attempts = 0;
    var timer = setInterval(function () {
      attempts++;
      if (hookService() || attempts >= 20) clearInterval(timer);
    }, 500);
  }
})();`;
}

module.exports = {
  NOTIFICATION_TITLE_EXACT,
  translateNotificationTitle,
  translateNotificationBody,
  translateNotificationPayload,
  buildNotificationI18nScript
};
