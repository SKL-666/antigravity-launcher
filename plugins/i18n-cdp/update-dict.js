'use strict';

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const {
  USER_VENDOR_DIR, CACHE_FILE, REVIEWED, gitBlob, parseDictionary, newerThan, resolveVendorDir
} = require('./vendor');

const REPO = 'antigravity-cn-community/Antigravity-Chinese-Localization';
const API = 'https://api.github.com/repos/' + REPO;

function fetchTextWithCurl(url, proxyInfo = {}) {
  const args = ['-q', '-fsSL', '--proto', '=https', '--connect-timeout', '10', '--max-time', '30'];
  const proxyUrl = proxyInfo?.httpsProxy || proxyInfo?.httpProxy || proxyInfo?.allProxy;
  if (proxyUrl) args.push('--proxy', proxyUrl);
  args.push(url);
  try {
    return execFileSync('/usr/bin/curl', args, { encoding: 'utf8', maxBuffer: 4 * 1024 * 1024 });
  } catch (err) {
    // curl's default error includes the full command line (possibly proxy credentials).
    throw new Error('无法获取上游词库信息，已保留本地词库 (curl ' + (err.status ?? 'error') + ')');
  }
}

function readPinnedFile(remote, name, expectedId, fetchText, proxyInfo) {
  const url = 'https://raw.githubusercontent.com/' + REPO + '/' + remote + '/' + name;
  const text = fetchText(url, proxyInfo);
  if (gitBlob(text) !== expectedId) throw new Error(name + ' 与上游清单不一致，校验失败');
  return text;
}

function checkRemoteDictVersion({ proxyInfo, userDir = USER_VENDOR_DIR, fetchText = fetchTextWithCurl } = {}) {
  const local = resolveVendorDir(userDir);
  // Resolve the commit once. A Git tree ID cannot be used as a raw file revision.
  const commit = JSON.parse(fetchText(API + '/commits/master', proxyInfo));
  const revision = commit.sha;
  if (!/^[0-9a-f]{40}$/.test(revision)) throw new Error('上游提交信息无效');
  const manifest = JSON.parse(fetchText(API + '/git/trees/' + revision + '?recursive=1', proxyInfo));
  if (manifest.truncated || !Array.isArray(manifest.tree)) {
    throw new Error('上游修订清单无效或不完整');
  }
  const files = new Map(manifest.tree.map(item => [item.path, item.sha]));
  const fileId = name => {
    const id = files.get(name);
    if (!/^[0-9a-f]{40}$/.test(id)) throw new Error('上游修订清单缺少 ' + name);
    return id;
  };
  if (fileId('LICENSE') !== REVIEWED.license) throw new Error('上游许可已变更，暂停更新，等待审核');
  const enginePending = fileId('src/dom-translator.js') !== REVIEWED.translator ||
    fileId('src/build-injection.js') !== REVIEWED.builder;
  const dictionaryId = fileId('src/dictionary.js');
  const check = {
    localVersion: local.version, localSource: local.source, remoteVersion: local.version,
    revision, dictionaryId, hasUpdate: false, enginePending
  };
  if (local.dictionaryId === dictionaryId) return check;

  const pkg = JSON.parse(readPinnedFile(revision, 'package.json', fileId('package.json'), fetchText, proxyInfo));
  if (pkg.license !== 'MIT' || !/^\d+\.\d+\.\d+$/.test(pkg.version)) {
    throw new Error('上游许可证或版本无效');
  }
  const timestamp = Date.parse(commit.commit?.committer?.date);
  if (!Number.isFinite(timestamp)) throw new Error('上游修订日期无效');
  const hasUpdate = newerThan({ version: pkg.version, timestamp }, local);
  return { ...check, remoteVersion: pkg.version, timestamp, hasUpdate, stale: !hasUpdate };
}

async function runUpdateDict({
  proxyInfo, quiet = false, checkOnly = false, userDir = USER_VENDOR_DIR, fetchText = fetchTextWithCurl
} = {}) {
  const check = checkRemoteDictVersion({ proxyInfo, userDir, fetchText });
  const { revision, dictionaryId, timestamp, remoteVersion: version } = check;
  const log = message => { if (!quiet) console.log(message); };
  if (check.enginePending) log('上游翻译脚本有变化，等待审核，继续使用内置引擎。');
  if (!check.hasUpdate) {
    log(check.stale ? '上游修订滞后，保留当前词库。' : '当前词库数据已是最新版本 (v' + check.localVersion + ')。');
    return { ...check, updated: false };
  }
  log('发现词库更新 v' + version + ' @ ' + revision.slice(0, 10));
  if (checkOnly) return { ...check, updated: false };

  const source = readPinnedFile(revision, 'src/dictionary.js', dictionaryId, fetchText, proxyInfo);
  const { dictionary, coreWords } = parseDictionary(source);
  const entryCount = Object.keys(dictionary).length;
  const snapshot = JSON.stringify({ version, revision, timestamp, dictionaryId, dictionary, coreWords });
  fs.mkdirSync(userDir, { recursive: true });
  const tempDir = fs.mkdtempSync(path.join(userDir, '.staging-'));
  try {
    const staged = path.join(tempDir, CACHE_FILE);
    fs.writeFileSync(staged, snapshot, { mode: 0o600 });
    if (resolveVendorDir(tempDir).revision !== revision) throw new Error('词库暂存校验失败');
    // Single-file atomic publication. All failures before rename preserve the old snapshot.
    fs.renameSync(staged, path.join(userDir, CACHE_FILE));
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
  log('汉化词库已更新，共 ' + entryCount + ' 条，守护进程将自动加载。');
  return { ...check, updated: true, version, entryCount };
}

module.exports = { checkRemoteDictVersion, runUpdateDict };
