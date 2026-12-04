'use strict';

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { USER_VENDOR_DIR, resolveVendorDir, getDictVersion, buildInjectionPayload } = require('./payload');
const { compareVersions } = require('../../kernel/macos');

const UPSTREAM_BASE =
  'https://raw.githubusercontent.com/antigravity-cn-community/Antigravity-Chinese-Localization/master/';
const FILES = [
  { remote: 'LICENSE', local: 'LICENSE' },
  { remote: 'package.json', local: 'package.json' },
  { remote: 'src/dictionary.js', local: 'dictionary.js' },
  { remote: 'src/dom-translator.js', local: 'dom-translator.js' },
  { remote: 'src/build-injection.js', local: 'build-injection.js' }
];

function fetchTextWithCurl(url, proxyUrl, timeoutSec = 10) {
  const args = ['-fsSL', '--connect-timeout', String(timeoutSec), '--max-time', String(timeoutSec * 2)];
  if (proxyUrl) args.push('--proxy', proxyUrl);
  args.push(url);
  return execFileSync('/usr/bin/curl', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

function downloadWithCurl(url, destPath, proxyUrl) {
  const args = ['-fsSL', '--connect-timeout', '15', '--max-time', '60'];
  if (proxyUrl) args.push('--proxy', proxyUrl);
  args.push('-o', destPath, url);
  execFileSync('/usr/bin/curl', args, { stdio: 'pipe' });
}

function checkRemoteDictVersion({ proxyInfo }) {
  const proxyUrl = proxyInfo
    ? proxyInfo.httpsProxy || proxyInfo.httpProxy || proxyInfo.allProxy || ''
    : '';
  const { dir, source } = resolveVendorDir();
  const localVersion = getDictVersion(dir);
  const pkgText = fetchTextWithCurl(`${UPSTREAM_BASE}package.json`, proxyUrl, 8);
  const remotePkg = JSON.parse(pkgText);
  const remoteVersion = remotePkg.version || '0.0.0';
  return {
    localVersion,
    localSource: source,
    remoteVersion,
    hasUpdate: compareVersions(remoteVersion, localVersion) > 0
  };
}

async function runUpdateDict({ proxyInfo, customDictPath, quiet = false, force = true }) {
  const proxyUrl = proxyInfo
    ? proxyInfo.httpsProxy || proxyInfo.httpProxy || proxyInfo.allProxy || ''
    : '';
  const logOut = (msg) => {
    if (!quiet) console.log(msg);
  };

  logOut('=== Antigravity 汉化词库更新器 (i18n-cdp 插件) ===');
  logOut(`代理来源: ${proxyInfo ? proxyInfo.source : 'none'} (${proxyUrl || '直连'})`);

  if (!force) {
    const check = checkRemoteDictVersion({ proxyInfo });
    if (!check.hasUpdate) {
      logOut(`当前词库已是最新版本 (v${check.localVersion})，无需下载。`);
      return { updated: false, ...check };
    }
    logOut(`发现新词库版本: v${check.localVersion} -> v${check.remoteVersion}，开始更新...`);
  }

  const tmpDir = `${USER_VENDOR_DIR}.tmp-${Date.now()}`;
  fs.mkdirSync(tmpDir, { recursive: true });

  try {
    for (const f of FILES) {
      const url = UPSTREAM_BASE + f.remote;
      const out = path.join(tmpDir, f.local);
      if (!quiet) process.stdout.write(`下载 ${f.remote} ... `);
      downloadWithCurl(url, out, proxyUrl);
      logOut(`OK (${fs.statSync(out).size} bytes)`);
    }

    const pkg = JSON.parse(fs.readFileSync(path.join(tmpDir, 'package.json'), 'utf8'));
    const { buildDomTranslatorInjection } = require(path.join(tmpDir, 'build-injection.js'));
    const assembled = buildDomTranslatorInjection();
    new Function(assembled);

    fs.mkdirSync(path.dirname(USER_VENDOR_DIR), { recursive: true });
    if (fs.existsSync(USER_VENDOR_DIR)) {
      fs.rmSync(USER_VENDOR_DIR, { recursive: true, force: true });
    }
    fs.renameSync(tmpDir, USER_VENDOR_DIR);

    const verify = buildInjectionPayload({ customDictPath });
    logOut(
      `\n✅ 更新成功！当前词库版本: v${pkg.version}，共 ${verify.entryCount} 条词条（已保存至 ${USER_VENDOR_DIR}）。`
    );
    logOut('重启 Antigravity（通过中文启动器）即可生效。');
    return { updated: true, ...verify };
  } catch (err) {
    if (fs.existsSync(tmpDir)) fs.rmSync(tmpDir, { recursive: true, force: true });
    throw err;
  }
}

module.exports = {
  checkRemoteDictVersion,
  runUpdateDict
};
