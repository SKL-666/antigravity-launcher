'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { USER_CONFIG_DIR, expandHome } = require('../../kernel/config');
const { compareVersions } = require('../../kernel/macos');

const STATE_FILE = path.join(USER_CONFIG_DIR, 'state', 'app-update-state.json');
const CLI_MANIFEST_BASE_URL =
  'https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests';
const GETTING_STARTED_URL = 'https://antigravity.google/docs/getting-started.md';
const DOWNLOAD_PAGE_URL = 'https://antigravity.google/download';
const CHANGELOG_URL = 'https://antigravity.google/docs/changelog.md';
const STABLE_VERSION = /^\d+\.\d+\.\d+$/;
const GOOGLE_APP_REQUIREMENT = 'anchor apple generic and identifier "com.google.antigravity" ' +
  'and certificate 1[field.1.2.840.113635.100.6.2.6] exists ' +
  'and certificate leaf[field.1.2.840.113635.100.6.1.13] exists ' +
  'and certificate leaf[subject.OU] = "EQHXZ8M8AV"';

function readUpdateState() {
  try {
    return JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
  } catch (_err) {
    // Missing or unreadable state file; start with empty state.
    return {};
  }
}

function writeUpdateState(state) {
  fs.mkdirSync(path.dirname(STATE_FILE), { recursive: true });
  fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2) + '\n', 'utf8');
}

function getLocalDesktopVersion(appPath) {
  const plistPath = path.join(appPath, 'Contents', 'Info.plist');
  if (!fs.existsSync(plistPath)) return null;
  try {
    return execFileSync('/usr/bin/defaults', ['read', plistPath, 'CFBundleShortVersionString'], {
      encoding: 'utf8',
      timeout: 3000
    }).trim();
  } catch (_err) {
    // Info.plist unreadable or missing version key; report unknown.
    return null;
  }
}

function findAgyCliPath() {
  const candidates = [
    path.join(os.homedir(), '.local', 'bin', 'agy'),
    '/opt/homebrew/bin/agy',
    '/usr/local/bin/agy'
  ];
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  try {
    const out = execFileSync('/usr/bin/which', ['agy'], { encoding: 'utf8', timeout: 2000 }).trim();
    if (out && fs.existsSync(out)) return out;
  } catch (_err) {
    // agy not present in PATH.
  }
  return null;
}

function getLocalCliVersion(agyPath) {
  if (!agyPath || !fs.existsSync(agyPath)) return null;
  try {
    const out = execFileSync(agyPath, ['--version'], { encoding: 'utf8', timeout: 5000 }).trim();
    const m = out.match(/(\d+\.\d+\.\d+)/);
    return m ? m[1] : null;
  } catch (_err) {
    // CLI invocation failed; version unknown.
    return null;
  }
}

function fetchText(url, proxyUrl, timeoutSec = 12) {
  const args = ['-fsSL', '--connect-timeout', String(timeoutSec), '--max-time', String(timeoutSec * 2)];
  if (proxyUrl) args.push('--proxy', proxyUrl);
  args.push(url);
  return execFileSync('/usr/bin/curl', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

function getCliManifestPlatform(platform = process.platform, arch = process.arch) {
  const osPart = platform === 'darwin' ? 'darwin' : platform === 'linux' ? 'linux' : platform;
  const archPart = arch === 'arm64' ? 'arm64' : arch === 'x64' ? 'amd64' : arch;
  return `${osPart}_${archPart}`;
}

function parseCliManifestJson(rawJson) {
  if (!rawJson || typeof rawJson !== 'string') return null;
  try {
    const parsed = JSON.parse(rawJson);
    const ver = parsed && typeof parsed.version === 'string' ? parsed.version.trim().replace(/^v/i, '') : '';
    if (!STABLE_VERSION.test(ver)) return null;
    return {
      version: ver,
      url: typeof parsed.url === 'string' ? parsed.url : null,
      sha512: typeof parsed.sha512 === 'string' ? parsed.sha512 : null
    };
  } catch (_err) {
    // Malformed manifest JSON; caller falls back to secondary source.
    return null;
  }
}

function parseDesktopDmgFromMarkdown(mdText, arch = process.arch) {
  const text = String(mdText || '');
  const isArm = arch === 'arm64';
  const archTokens = isArm
    ? ['darwin-arm64', 'darwin_arm64', 'darwin-arm', 'macos-arm64', 'arm64']
    : ['darwin-x64', 'darwin_amd64', 'darwin-amd64', 'macos-x64', 'x64'];

  const urlRegex = /https:\/\/[^\s)"'<>]+\.dmg/gi;
  const candidates = text.match(urlRegex) || [];

  for (const url of candidates) {
    const lower = url.toLowerCase();
    const matchesArch = archTokens.some((tok) => lower.includes(tok));
    if (!matchesArch) continue;
    const verMatch = url.match(/\/v?(\d+\.\d+\.\d+)(?:[-/]|$)/i) || url.match(/(\d+\.\d+\.\d+)/);
    if (verMatch) {
      return { remoteVersion: verMatch[1], dmgUrl: url };
    }
  }

  return { remoteVersion: null, dmgUrl: null };
}

function parseCliVersionFromChangelog(mdText) {
  const text = String(mdText || '');
  const idx = text.indexOf('## Antigravity CLI');
  if (idx === -1) return null;
  const section = text.slice(idx, idx + 800);
  const m = section.match(/\[v?(\d+\.\d+\.\d+)\]/);
  return m ? m[1] : null;
}

function updateStatus(installed, local, remote, source) {
  if (!installed) return 'not-installed';
  if (!STABLE_VERSION.test(local)) return 'unknown-local';
  if (!remote) return 'check-failed';
  const cmp = compareVersions(remote, local);
  if (cmp < 0) return 'source-behind';
  // The CLI changelog can lag several releases behind the platform manifest.
  if (source === 'changelog-fallback') return 'fallback';
  return cmp > 0 ? 'update-available' : 'up-to-date';
}

function formatUpdateStatus({ status, localVersion, remoteVersion, source }) {
  const labels = {
    'not-installed': '未安装',
    'unknown-local': '无法读取本地版本',
    'check-failed': '查询失败，无法确认最新版本',
    'source-behind': '来源版本低于本地，无法确认最新版本',
    fallback: '主清单不可用，备用信息仅供参考',
    'up-to-date': '已是最新',
    'update-available': '有新版本'
  };
  const local = localVersion ? `本地 v${localVersion}` : '本地版本未知';
  const remote = remoteVersion ? `v${remoteVersion}` : '未知';
  const origin = source === 'changelog-fallback' ? '备用更新日志' : '官方来源';
  return `${status === 'not-installed' ? '未安装' : local} → ${origin} ${remote}` +
    (status === 'not-installed' ? '' : `（${labels[status]}）`);
}

function checkAppUpdates({ appPath, downloadsDir, proxyInfo }) {
  const proxyUrl = proxyInfo
    ? proxyInfo.httpsProxy || proxyInfo.httpProxy || proxyInfo.allProxy || ''
    : '';

  const localDesktopVersion = getLocalDesktopVersion(appPath);
  const agyPath = findAgyCliPath();
  const localCliVersion = getLocalCliVersion(agyPath);

  let desktopRemote = { remoteVersion: null, dmgUrl: null };
  for (const docUrl of [GETTING_STARTED_URL, DOWNLOAD_PAGE_URL]) {
    try {
      const pageText = fetchText(docUrl, proxyUrl, 10);
      const parsed = parseDesktopDmgFromMarkdown(pageText);
      if (parsed.remoteVersion && parsed.dmgUrl) {
        desktopRemote = {
          ...parsed,
          source: docUrl === GETTING_STARTED_URL ? 'getting-started' : 'download-page'
        };
        break;
      }
    } catch (_docErr) {
      // Documentation endpoint unreachable or restructured; try fallback or degrade gracefully.
    }
  }

  let remoteCliVersion = null;
  let cliSource = null;
  try {
    const manifestUrl = `${CLI_MANIFEST_BASE_URL}/${getCliManifestPlatform()}.json`;
    const manifestJson = fetchText(manifestUrl, proxyUrl, 10);
    const parsedManifest = parseCliManifestJson(manifestJson);
    if (parsedManifest && parsedManifest.version) {
      remoteCliVersion = parsedManifest.version;
      cliSource = 'official-manifest';
    }
  } catch (_manifestErr) {
    // Official JSON manifest temporarily unreachable; fall back to changelog.md below.
  }

  if (!remoteCliVersion) {
    try {
      const changelogMd = fetchText(CHANGELOG_URL, proxyUrl, 10);
      remoteCliVersion = parseCliVersionFromChangelog(changelogMd);
      if (remoteCliVersion) cliSource = 'changelog-fallback';
    } catch (_err) {
      // Changelog fetch optional when CLI manifest is also unreachable.
    }
  }

  const resolvedDownloadsDir = expandHome(
    downloadsDir || '~/.config/antigravity-launcher/downloads'
  );
  const expectedDmgPath = desktopRemote.remoteVersion
    ? path.join(resolvedDownloadsDir, `Antigravity-${desktopRemote.remoteVersion}.dmg`)
    : null;

  const desktopStatus = updateStatus(fs.existsSync(appPath), localDesktopVersion, desktopRemote.remoteVersion);
  const cliStatus = updateStatus(agyPath, localCliVersion, remoteCliVersion, cliSource);
  return {
    desktop: {
      appPath,
      localVersion: localDesktopVersion,
      remoteVersion: desktopRemote.remoteVersion,
      dmgUrl: desktopRemote.dmgUrl,
      source: desktopRemote.source || null,
      status: desktopStatus,
      hasUpdate: desktopStatus === 'update-available',
      downloadedDmgPath:
        expectedDmgPath && fs.existsSync(expectedDmgPath) ? expectedDmgPath : null,
      expectedDmgPath
    },
    cli: {
      path: agyPath,
      localVersion: localCliVersion,
      remoteVersion: remoteCliVersion,
      source: cliSource,
      status: cliStatus,
      hasUpdate: cliStatus === 'update-available'
    }
  };
}

function updateAgyCli(agyPath, proxyInfo, expectedVersion) {
  if (!agyPath || !fs.existsSync(agyPath)) {
    throw new Error('未找到 agy CLI 可执行文件');
  }
  const before = getLocalCliVersion(agyPath);
  if (!before || !STABLE_VERSION.test(expectedVersion)) throw new Error('无法确认 agy CLI 版本');
  if (compareVersions(before, expectedVersion) >= 0) return { skipped: true, newVersion: before };
  const env = { ...process.env, ...(proxyInfo && proxyInfo.env ? proxyInfo.env : {}) };
  const output = execFileSync(agyPath, ['update'], {
    encoding: 'utf8',
    env,
    timeout: 120000
  });
  const newVersion = getLocalCliVersion(agyPath);
  if (!newVersion || compareVersions(newVersion, expectedVersion) < 0) {
    throw new Error(`agy CLI 更新后版本不符，预期至少 v${expectedVersion}，实际为 ${newVersion || '未知'}`);
  }
  return { output: output.trim(), newVersion };
}

function downloadDesktopDmg(dmgUrl, version, downloadsDir, proxyInfo) {
  const dir = expandHome(downloadsDir || '~/.config/antigravity-launcher/downloads');
  fs.mkdirSync(dir, { recursive: true });
  const targetPath = path.join(dir, `Antigravity-${version}.dmg`);
  if (fs.existsSync(targetPath) && fs.statSync(targetPath).size > 10 * 1024 * 1024) {
    return targetPath;
  }

  const tmpPath = `${targetPath}.part-${Date.now()}`;
  const proxyUrl = proxyInfo
    ? proxyInfo.httpsProxy || proxyInfo.httpProxy || proxyInfo.allProxy || ''
    : '';
  const args = ['-fSL', '--connect-timeout', '20', '--max-time', '600'];
  if (proxyUrl) args.push('--proxy', proxyUrl);
  args.push('-o', tmpPath, dmgUrl);

  try {
    execFileSync('/usr/bin/curl', args, { stdio: 'pipe', timeout: 610000 });
    if (!fs.existsSync(tmpPath) || fs.statSync(tmpPath).size < 10 * 1024 * 1024) {
      throw new Error('下载的 DMG 文件体积异常');
    }
    fs.renameSync(tmpPath, targetPath);
    return targetPath;
  } catch (err) {
    if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    throw err;
  }
}

function verifyDesktopApp(appPath, expectedVersion) {
  if (!fs.lstatSync(appPath).isDirectory()) throw new Error('安装包中的应用目录无效');
  execFileSync('/usr/bin/codesign',
    ['--verify', '--deep', '--strict', '-R=' + GOOGLE_APP_REQUIREMENT, appPath],
    { stdio: 'pipe', timeout: 60000 }
  );
  if (getLocalDesktopVersion(appPath) !== expectedVersion) {
    throw new Error(`安装包版本与预期版本 v${expectedVersion} 不符`);
  }
}

function requireNewerVersion(appPath, expectedVersion) {
  const current = getLocalDesktopVersion(appPath);
  if (!STABLE_VERSION.test(current) || !STABLE_VERSION.test(expectedVersion) ||
      compareVersions(expectedVersion, current) <= 0) {
    throw new Error('无法确认安装包高于本地版本，已取消替换');
  }
}

// Verify and stage before requesting quit. Squirrel can race the download or finish during quit.
async function installDesktopDmg(dmgPath, appPath, expectedVersion, ensureClosed) {
  if (!dmgPath || !fs.existsSync(dmgPath)) {
    throw new Error(`DMG 文件不存在: ${dmgPath}`);
  }
  requireNewerVersion(appPath, expectedVersion);
  const mountPoint = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-dmg-mount-'));
  let mounted = false;

  try {
    execFileSync(
      '/usr/bin/hdiutil',
      ['attach', '-nobrowse', '-readonly', '-mountpoint', mountPoint, dmgPath],
      { stdio: 'pipe', timeout: 60000 }
    );
    mounted = true;
    const srcApp = path.join(mountPoint, 'Antigravity.app');
    verifyDesktopApp(srcApp, expectedVersion);

    const stage = fs.mkdtempSync(path.join(path.dirname(appPath), '.agy-update-'));
    const stagingApp = path.join(stage, 'Antigravity.app');
    const backupApp = path.join(stage, 'previous.app');
    try {
      execFileSync('/usr/bin/ditto', [srcApp, stagingApp], { stdio: 'pipe', timeout: 120000 });
      verifyDesktopApp(stagingApp, expectedVersion);
      requireNewerVersion(appPath, expectedVersion);
      if (!await ensureClosed()) return { pending: true };
      requireNewerVersion(appPath, expectedVersion);
      fs.renameSync(appPath, backupApp);
      try {
        fs.renameSync(stagingApp, appPath);
      } catch (err) {
        if (!fs.existsSync(appPath)) fs.renameSync(backupApp, appPath);
        throw err;
      }
      fs.rmSync(backupApp, { recursive: true, force: true });
      return { installedVersion: expectedVersion };
    } finally {
      // Leave the backup intact if the rollback itself failed.
      if (!fs.existsSync(backupApp)) fs.rmSync(stage, { recursive: true, force: true });
    }
  } finally {
    if (mounted) {
      try {
        execFileSync('/usr/bin/hdiutil', ['detach', mountPoint, '-force'], {
          stdio: 'pipe',
          timeout: 20000
        });
      } catch (_detachErr) {
        // Best-effort DMG detach in cleanup path.
      }
    }
    try {
      fs.rmdirSync(mountPoint);
    } catch (_rmErr) {
      // Never recurse into a still-mounted disk.
    }
  }
}

module.exports = {
  STATE_FILE,
  CLI_MANIFEST_BASE_URL,
  readUpdateState,
  writeUpdateState,
  getLocalDesktopVersion,
  findAgyCliPath,
  getLocalCliVersion,
  getCliManifestPlatform,
  parseCliManifestJson,
  parseDesktopDmgFromMarkdown,
  parseCliVersionFromChangelog,
  checkAppUpdates,
  formatUpdateStatus,
  updateAgyCli,
  downloadDesktopDmg,
  installDesktopDmg
};
