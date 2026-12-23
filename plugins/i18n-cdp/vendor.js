'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { USER_CONFIG_DIR } = require('../../kernel/config');
const { compareVersions } = require('../../kernel/macos');

const BUNDLED_VENDOR_DIR = path.join(__dirname, '..', '..', 'vendor', 'antigravity-cn');
const USER_VENDOR_DIR = path.join(USER_CONFIG_DIR, 'vendor', 'antigravity-cn');
const CACHE_FILE = 'dictionary-v24.json';

// Git object IDs identify upstream file changes. Only the locally pinned
// SHA-256 translator below can be injected. No downloaded module is required.
const REVIEWED = {
  revision: 'ba43abe3275b036cd9de41e9e698771e0e1da38a',
  timestamp: Date.parse('2026-12-19T13:30:07Z'),
  version: '2.42.0',
  dictionaryId: '0641c7b0f160890705916d87da0cba78bf0b8866',
  builder: '1967db114199900663d5cfb9c6391b2e45753f2c',
  license: '3acfcdc917b7fcdbb1eb066889278bc0643942e5',
  translator: '00b722513b7d64b6e2e866575a70af2207caa951',
  translatorSha256: 'b70b0c257869aee3eb733aaa7c646e40f9b2c6cdbe8821c8a37e4fe31d4e00ec'
};

function gitBlob(text) {
  return crypto.createHash('sha1').update('blob ' + Buffer.byteLength(text) + '\0').update(text).digest('hex');
}

function validateMap(map) {
  if (!map || typeof map !== 'object' || Array.isArray(map) || !Object.keys(map).length) {
    throw new Error('词库为空或格式不正确');
  }
  for (const [key, value] of Object.entries(map)) {
    if (!key || ['__proto__', 'prototype', 'constructor'].includes(key) ||
        typeof value !== 'string' || !value || key.length > 16384 || value.length > 16384) {
      throw new Error('不支持的词条类型或长度');
    }
  }
}

// Accept just the two data literals in the upstream CommonJS file. Parse as
// JSON, including full-line comments and a final comma, without running JS.
function parseDictionary(source) {
  const clean = source.replace(/^[ \t]*\/\/[^\r\n]*/gm, '');
  const match = clean.match(/^\s*(?:['"]use strict['"];\s*)?(?:\/\*[\s\S]*?\*\/\s*)?const dictionary\s*=\s*(\{[\s\S]*?\});\s*const coreWords\s*=\s*(\{[\s\S]*?\});\s*module\.exports\s*=\s*\{\s*dictionary,\s*coreWords,?\s*\};?\s*$/);
  if (!match) throw new Error('上游词库结构已变化，保留当前词库');
  const [dictionary, coreWords] = match.slice(1).map(text => JSON.parse(text.replace(/,\s*\}$/, '}')));
  validateMap(dictionary);
  validateMap(coreWords);
  return { dictionary, coreWords };
}

function newerThan(candidate, current) {
  const diff = compareVersions(candidate.version, current.version);
  return diff > 0 || (diff === 0 && candidate.timestamp > current.timestamp);
}

// Cached by inode and timestamps so watcher polls never reparse the dictionary
// unless the atomic snapshot was replaced. Legacy user .js files are ignored.
let cached;
function readSnapshot(dir) {
  if (dir === BUNDLED_VENDOR_DIR) return null;
  try {
    const file = path.join(dir, CACHE_FILE);
    const st = fs.lstatSync(file);
    if (!st.isFile() || st.size > 8 * 1024 * 1024) return null;
    const key = [file, st.ino, st.size, st.mtimeMs, st.ctimeMs].join(':');
    if (cached?.key === key) return cached.value;
    const record = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!/^\d+\.\d+\.\d+$/.test(record.version) || !Number.isFinite(record.timestamp) ||
        !/^[a-f0-9]{40}$/.test(record.revision) || !/^[a-f0-9]{40}$/.test(record.dictionaryId) ||
        !newerThan(record, REVIEWED)) return null;
    validateMap(record.dictionary);
    validateMap(record.coreWords);
    cached = { key, value: record };
    return record;
  } catch (_err) {
    // Missing or invalid snapshot. The bundled release remains usable offline.
    return null;
  }
}

function resolveVendorDir(userDir = USER_VENDOR_DIR) {
  const data = readSnapshot(userDir);
  const { revision, timestamp, version, dictionaryId } = data || REVIEWED;
  return {
    dir: data ? userDir : BUNDLED_VENDOR_DIR, source: data ? 'user-updated' : 'bundled',
    revision, timestamp, version, dictionaryId
  };
}

function getDictVersion(dir) {
  return readSnapshot(dir)?.version || REVIEWED.version;
}

function loadVendor(dir = BUNDLED_VENDOR_DIR) {
  const read = file => fs.readFileSync(path.join(BUNDLED_VENDOR_DIR, file), 'utf8');
  const template = read('dom-translator.js');
  if (crypto.createHash('sha256').update(template).digest('hex') !== REVIEWED.translatorSha256) {
    throw new Error('内置汉化引擎校验失败');
  }
  const { dictionary, coreWords } = readSnapshot(dir) || parseDictionary(read('dictionary.js'));
  function buildDomTranslatorInjection(entries = dictionary, words = coreWords) {
    return template.replace(/\/\* __AGY_(DICTIONARY|CORE_WORDS)__ \*\/ \{\}/g,
      (_, name) => JSON.stringify(name === 'DICTIONARY' ? entries : words, null, 4)
        .replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029')).trim();
  }
  return { dictionary, coreWords, buildDomTranslatorInjection };
}

module.exports = {
  BUNDLED_VENDOR_DIR, USER_VENDOR_DIR, CACHE_FILE, REVIEWED, gitBlob, parseDictionary,
  newerThan, resolveVendorDir, getDictVersion, loadVendor
};
