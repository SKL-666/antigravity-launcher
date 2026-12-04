'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { USER_CONFIG_DIR, expandHome } = require('../../kernel/config');
const { buildNotificationI18nScript } = require('./notification-i18n');

const BUNDLED_VENDOR_DIR = path.join(__dirname, '..', '..', 'vendor', 'antigravity-cn');
const USER_VENDOR_DIR = path.join(USER_CONFIG_DIR, 'vendor', 'antigravity-cn');

const payloadCache = new Map();

function resolveVendorDir() {
  const required = ['dictionary.js', 'dom-translator.js', 'build-injection.js'];
  const hasUserVendor = required.every((f) => fs.existsSync(path.join(USER_VENDOR_DIR, f)));
  if (hasUserVendor) {
    return { dir: USER_VENDOR_DIR, source: 'user-updated' };
  }
  return { dir: BUNDLED_VENDOR_DIR, source: 'bundled' };
}

function getDictVersion(vendorDir) {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(vendorDir, 'package.json'), 'utf8'));
    return pkg.version || 'unknown';
  } catch (_err) {
    // Vendor package.json missing or unreadable; report unknown version.
    return 'unknown';
  }
}

function loadCustomDictionary(customDictPath) {
  const resolved = expandHome(customDictPath);
  if (!resolved || !fs.existsSync(resolved)) return {};
  try {
    const raw = JSON.parse(fs.readFileSync(resolved, 'utf8'));
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
      return raw;
    }
  } catch (_err) {
    // Malformed custom-dict.json; skip user overrides rather than breaking built-in localization.
  }
  return {};
}

function safeStatMtime(filePath) {
  if (!filePath || !fs.existsSync(filePath)) return '0';
  try {
    const st = fs.statSync(filePath);
    return `${st.size}:${Math.trunc(st.mtimeMs)}`;
  } catch (_err) {
    // File disappeared concurrently during stat.
    return '0';
  }
}

/**
 * Lightweight on-disk fingerprint used by cdp-watcher to detect dictionary or custom-dict updates
 * without re-parsing large JS bundles every tick.
 */
function getDictFingerprint(customDictPath) {
  const { dir, source } = resolveVendorDir();
  const customResolved = expandHome(customDictPath);
  return [
    source,
    safeStatMtime(path.join(dir, 'dictionary.js')),
    safeStatMtime(path.join(dir, 'dom-translator.js')),
    safeStatMtime(customResolved)
  ].join('|');
}

/**
 * Wrap the upstream DOM translator with:
 * - Content hash identity (`window.__agyI18nPayloadHash`)
 * - Hot-update hook (`window.__AGY_I18N_HOT_UPDATE__`) that disconnects prior MutationObservers
 *   and re-initializes the new dictionary in place without restarting Antigravity
 * - Optional zero-DOM-scan macOS notification localization runtime
 */
function wrapWithHotUpdateAndNotification(
  rawTranslatorCode,
  meta,
  translateNotifications,
  companionAutoYield
) {
  const notifScript = translateNotifications !== false ? buildNotificationI18nScript() : '';
  const yieldFlag = companionAutoYield !== false ? 'true' : 'false';
  return `(function () {
  var _win = typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : null);
  var _nextHash = ${JSON.stringify(meta.hash)};
  var _nextVersion = ${JSON.stringify(meta.version)};
  var _autoYield = ${yieldFlag};

  if (_win) {
    if (_win.__agyI18nPayloadHash === _nextHash && (_win.__agyDomTranslatorInitialized || (_win.__AGY_LAUNCHER_I18N_STATUS__ && _win.__AGY_LAUNCHER_I18N_STATUS__.mode === 'companion-yielded'))) {
      return { init: true, hotUpdated: false, hash: _nextHash, version: _nextVersion };
    }

    // Companion Auto-Yield protocol: if another full-page i18n runtime (e.g. Obsidian Prism /
    // Context Viewer) is active, yield DOM translation to avoid fighting MutationObservers,
    // while keeping our lightweight zero-DOM macOS notification localization active below.
    var _externalI18nActive = Boolean(
      _win.__AGY_I18N_INITIALIZED__ ||
      _win.__PRISM_I18N_ACTIVE__ ||
      _win.__AGY_EXTERNAL_I18N__
    );
    if (_autoYield && _externalI18nActive) {
      _win.__agyI18nPayloadHash = _nextHash;
      _win.__agyI18nVersion = _nextVersion;
      _win.__AGY_LAUNCHER_I18N_STATUS__ = {
        mode: 'companion-yielded',
        reason: 'external-i18n-detected',
        hash: _nextHash,
        version: _nextVersion
      };
      return _win.__AGY_LAUNCHER_I18N_STATUS__;
    }

    var _wasInitialized = Boolean(_win.__agyDomTranslatorInitialized);
    if (_wasInitialized) {
      if (Array.isArray(_win.__agyI18nObservers)) {
        for (var i = 0; i < _win.__agyI18nObservers.length; i++) {
          try { _win.__agyI18nObservers[i].disconnect(); } catch (_discErr) { /* Observer already disconnected. */ }
        }
      }
      _win.__agyDomTranslatorInitialized = false;
    }

    _win.__agyI18nObservers = [];
    var _OrigMO = typeof _win.MutationObserver === 'function' ? _win.MutationObserver : null;
    if (_OrigMO) {
      _win.MutationObserver = function (cb) {
        var obs = new _OrigMO(cb);
        _win.__agyI18nObservers.push(obs);
        return obs;
      };
      _win.MutationObserver.prototype = _OrigMO.prototype;
    }
    try {
      ${rawTranslatorCode}
    } finally {
      if (_OrigMO) _win.MutationObserver = _OrigMO;
    }

    _win.__agyI18nPayloadHash = _nextHash;
    _win.__agyI18nVersion = _nextVersion;
    _win.__AGY_LAUNCHER_I18N_STATUS__ = {
      mode: 'full',
      hash: _nextHash,
      version: _nextVersion
    };
    _win.__AGY_I18N_HOT_UPDATE__ = function (candidateHash) {
      if (_win.__agyI18nPayloadHash === candidateHash) {
        return { hotUpdated: false, upToDate: true, hash: _nextHash };
      }
      return { hotUpdated: true, upToDate: false, previousHash: _win.__agyI18nPayloadHash };
    };
  }
})();
${notifScript}`;
}

function buildInjectionPayload(options = {}) {
  const translateNotifications = options.translateNotifications !== false;
  const companionAutoYield = options.companionAutoYield !== false;
  const fingerprint = `${getDictFingerprint(options.customDictPath)}|notif:${translateNotifications ? 1 : 0}|yield:${companionAutoYield ? 1 : 0}`;
  if (payloadCache.has(fingerprint)) {
    return payloadCache.get(fingerprint);
  }

  const { dir, source } = resolveVendorDir();
  const buildPath = path.join(dir, 'build-injection.js');
  const dictPath = path.join(dir, 'dictionary.js');

  delete require.cache[require.resolve(buildPath)];
  delete require.cache[require.resolve(dictPath)];

  const { buildDomTranslatorInjection, dictionary, coreWords } = require(buildPath);
  const customDict = loadCustomDictionary(options.customDictPath);
  const mergedDict = Object.keys(customDict).length > 0 ? { ...dictionary, ...customDict } : dictionary;

  const rawTranslator = buildDomTranslatorInjection(mergedDict, coreWords);
  const version = getDictVersion(dir);
  const hash = crypto
    .createHash('sha256')
    .update(rawTranslator, 'utf8')
    .update(`|notif:${translateNotifications ? 1 : 0}|yield:${companionAutoYield ? 1 : 0}`, 'utf8')
    .digest('hex')
    .slice(0, 12);

  const payload = wrapWithHotUpdateAndNotification(
    rawTranslator,
    { hash, version },
    translateNotifications,
    companionAutoYield
  );

  const result = {
    payload,
    hash,
    version,
    source,
    vendorDir: dir,
    entryCount: Object.keys(mergedDict).length,
    customEntryCount: Object.keys(customDict).length,
    translateNotifications,
    companionAutoYield
  };

  payloadCache.clear();
  payloadCache.set(fingerprint, result);
  return result;
}

module.exports = {
  BUNDLED_VENDOR_DIR,
  USER_VENDOR_DIR,
  resolveVendorDir,
  getDictVersion,
  loadCustomDictionary,
  getDictFingerprint,
  buildInjectionPayload
};
