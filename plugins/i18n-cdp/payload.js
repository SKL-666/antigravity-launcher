'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { expandHome } = require('../../kernel/config');
const { buildNotificationI18nScript } = require('./notification-i18n');
const { withCustomizations } = require('./customizations');

const descriptionFiles = ['installed-descriptions.json', 'tool-descriptions.json', 'skill-intros.json', 'plugin-intros.json']
  .map(name => path.join(__dirname, name));

const { BUNDLED_VENDOR_DIR, USER_VENDOR_DIR, CACHE_FILE, resolveVendorDir, getDictVersion, loadVendor } = require('./vendor');
const { scopeTranslator, createTranslatorScope } = require('./translator-scope');
const payloadCache = new Map();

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
  const { source, revision } = resolveVendorDir();
  const customResolved = expandHome(customDictPath);
  return [
    source, revision,
    safeStatMtime(path.join(USER_VENDOR_DIR, CACHE_FILE)),
    ...['dictionary.js', 'dom-translator.js', 'build-injection.js', 'package.json']
      .map(file => safeStatMtime(path.join(BUNDLED_VENDOR_DIR, file))),
    ...descriptionFiles.map(safeStatMtime),
    safeStatMtime(customResolved)
  ].join('|');
}

/**
 * Browser-side pure expression that returns true when an external full-page i18n runtime
 * (e.g. Obsidian Prism host-i18n / swarm-i18n or third-party CN patches) is actively controlling
 * localization in the current document, while ignoring Obsidian Prism's own `yielded` / `off` states.
 */
const EXTERNAL_I18N_DETECT_EXPR = `(function (_win) {
  if (!_win) return false;
  var _prismActive = false;
  try {
    var _docEl = _win.document && _win.document.documentElement;
    var _getAttr = _docEl && typeof _docEl.getAttribute === 'function'
      ? function (n) { return _docEl.getAttribute(n); }
      : function () { return null; };
    var _hostInst = _win.__agPrismHostI18n;
    var _hostSt = _hostInst && typeof _hostInst.getStatus === 'function' ? _hostInst.getStatus() : null;
    var _hostAttr = _getAttr('data-ag-prism-host-i18n');
    var _isPrismHostStatus = function (s) {
      return s === 'active' || s === 'off-enforced' || s === 'off-blocked';
    };
    var _swarmInst = _win.__agPrismSwarmI18n;
    var _swarmSt = _swarmInst && typeof _swarmInst.getStatus === 'function' ? _swarmInst.getStatus() : null;
    var _swarmAttr = _getAttr('data-ag-prism-swarm-i18n');
    _prismActive = Boolean(
      (_hostSt && _hostSt.active === true && _isPrismHostStatus(_hostSt.status)) ||
      _isPrismHostStatus(_hostAttr) ||
      (_swarmSt && _swarmSt.status === 'active') ||
      _swarmAttr === 'active'
    );
  } catch (_prismErr) {
    /* Ignore unreadable external Obsidian Prism i18n status. */
  }
  return Boolean(
    _win.__AGY_I18N_INITIALIZED__ ||
    _win.__PRISM_I18N_ACTIVE__ ||
    _win.__AGY_EXTERNAL_I18N__ ||
    _prismActive
  );
})`;

// Both the watcher and injected script consult the application's live message
// catalogue. System locale and the availability of zh-CN resources are insufficient.
function nativeChineseActive(win) {
  try {
    const i18n = win?.chrome?.i18n;
    return /^zh-(?:CN|Hans(?:-CN)?)$/i.test(i18n?.getUILanguage?.()) &&
      ['5404815407260756566', '4056908190948537012'].some(id => /[\u4e00-\u9fff]/.test(i18n.getMessage(id)));
  } catch (_err) {
    // The app can still be initializing the language service.
    return false;
  }
}
const NATIVE_ZH_DETECT_EXPR = '(' + nativeChineseActive.toString() + ')';

function wrapWithHotUpdateAndNotification(rawTranslatorCode, meta, translateNotifications, companionAutoYield) {
  const notifScript = translateNotifications ? buildNotificationI18nScript() : '';
  return `(function () {
    const win = window;
    const hash = ${JSON.stringify(meta.hash)};
    const version = ${JSON.stringify(meta.version)};
    const nativeZh = (${NATIVE_ZH_DETECT_EXPR})(win);
    const yielded = ${companionAutoYield} && (${EXTERNAL_I18N_DETECT_EXPR})(win);
    const mode = yielded ? 'companion-yielded' : nativeZh ? 'native-zh' : 'full';
    const previous = win.__AGY_LAUNCHER_I18N_STATUS__;
    if (previous?.hash === hash && previous.mode === mode && win.__agyI18nPayloadHash === hash) return;
    if (win.__agyDisposeTranslation) win.__agyDisposeTranslation();
    else for (const obs of win.__agyI18nObservers || []) obs.disconnect();
    win.__agyDomTranslatorInitialized = false;
    win.__agyI18nPayloadHash = '';
    win.__AGY_LAUNCHER_I18N_STATUS__ = null;
    const scope = (${createTranslatorScope})(win);
    win.__agyDisposeTranslation = scope.dispose;
    try {
      if (!yielded) scope.run(() => {
        const { MutationObserver, setTimeout, clearTimeout, queueMicrotask, requestIdleCallback } = scope;
        ${rawTranslatorCode}
      });
      ${notifScript}
    } catch (err) {
      scope.dispose();
      delete win.__agyDisposeTranslation;
      throw err;
    }
    win.__agyI18nPayloadHash = hash;
    win.__agyI18nVersion = version;
    win.__AGY_LAUNCHER_I18N_STATUS__ = { mode, hash, version };
    win.__AGY_I18N_HOT_UPDATE__ = candidate => candidate === hash
      ? { hotUpdated: false, upToDate: true, hash }
      : { hotUpdated: true, upToDate: false, previousHash: hash };
  })();`;
}

function buildInjectionPayload(options = {}) {
  const translateNotifications = options.translateNotifications !== false;
  const companionAutoYield = options.companionAutoYield !== false;
  const fingerprint = `${getDictFingerprint(options.customDictPath)}|notif:${translateNotifications ? 1 : 0}|yield:${companionAutoYield ? 1 : 0}`;
  if (payloadCache.has(fingerprint)) {
    return payloadCache.get(fingerprint);
  }

  const { dir, source, revision } = resolveVendorDir();
  const { buildDomTranslatorInjection, dictionary, coreWords } = loadVendor(dir);
  const customDict = loadCustomDictionary(options.customDictPath);
  const mergedDict = Object.keys(customDict).length > 0 ? { ...dictionary, ...customDict } : dictionary;

  const [descriptions, tools, skillIntros, pluginIntros] = descriptionFiles.map(loadCustomDictionary);
  const intros = { ...skillIntros, ...pluginIntros };
  for (const key of Object.keys(customDict)) {
    if (Object.hasOwn(descriptions, key)) descriptions[key] = customDict[key];
    if (Object.hasOwn(intros, key)) intros[key] = customDict[key];
  }
  const rawTranslator = withCustomizations(
    scopeTranslator(buildDomTranslatorInjection(mergedDict, coreWords)), descriptions, tools, intros, true
  );
  const version = getDictVersion(dir);
  const hash = crypto
    .createHash('sha256')
    .update(revision).update(rawTranslator, 'utf8')
    .update(createTranslatorScope.toString()).update(NATIVE_ZH_DETECT_EXPR).update(buildNotificationI18nScript())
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
    revision,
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
  EXTERNAL_I18N_DETECT_EXPR,
  NATIVE_ZH_DETECT_EXPR,
  resolveVendorDir,
  getDictVersion,
  loadCustomDictionary,
  getDictFingerprint,
  buildInjectionPayload
};
