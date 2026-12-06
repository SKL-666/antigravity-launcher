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
    return m ? m[1] : out;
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
    if (!/^\d+\.\d+\.\d+/.test(ver)) return null;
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
        desktopRemote = parsed;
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

  return {
    desktop: {
      appPath,
      localVersion: localDesktopVersion,
      remoteVersion: desktopRemote.remoteVersion,
      dmgUrl: desktopRemote.dmgUrl,
      hasUpdate: Boolean(
        localDesktopVersion &&
          desktopRemote.remoteVersion &&
          compareVersions(desktopRemote.remoteVersion, localDesktopVersion) > 0
      ),
      downloadedDmgPath:
        expectedDmgPath && fs.existsSync(expectedDmgPath) ? expectedDmgPath : null,
      expectedDmgPath
    },
    cli: {
      path: agyPath,
      localVersion: localCliVersion,
      remoteVersion: remoteCliVersion,
      source: cliSource,
      hasUpdate: Boolean(
        agyPath &&
          localCliVersion &&
          remoteCliVersion &&
          compareVersions(remoteCliVersion, localCliVersion) > 0
      )
    }
  };
}

function updateAgyCli(agyPath, proxyInfo) {
  if (!agyPath || !fs.existsSync(agyPath)) {
    throw new Error('未找到 agy CLI 可执行文件');
  }
  const env = { ...process.env, ...(proxyInfo && proxyInfo.env ? proxyInfo.env : {}) };
  const output = execFileSync(agyPath, ['update'], {
    encoding: 'utf8',
    env,
    timeout: 120000
  });
  const newVersion = getLocalCliVersion(agyPath);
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

/**
 * Mount official DMG read-only, verify Google code signature, and atomically swap /Applications/Antigravity.app.
 */
function installDesktopDmg(dmgPath, appPath) {
  if (!dmgPath || !fs.existsSync(dmgPath)) {
    throw new Error(`DMG 文件不存在: ${dmgPath}`);
  }
  const mountPoint = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-dmg-mount-'));
  const backupAppPath = `${appPath}.prev-${Date.now()}`;
  let mounted = false;

  try {
    execFileSync(
      '/usr/bin/hdiutil',
      ['attach', '-nobrowse', '-readonly', '-mountpoint', mountPoint, dmgPath],
      { stdio: 'pipe', timeout: 60000 }
    );
    mounted = true;

    const srcApp = path.join(mountPoint, 'Antigravity.app');
    if (!fs.existsSync(srcApp)) {
      throw new Error('DMG 中未找到 Antigravity.app');
    }

    // Verify official Apple/Google code signature before touching /Applications
    execFileSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', srcApp], {
      stdio: 'pipe',
      timeout: 60000
    });

    const newVersion = getLocalDesktopVersion(srcApp);

    // Stage copy next to appPath, then atomically swap
    const stagingApp = `${appPath}.new-${Date.now()}`;
    try {
      execFileSync('/usr/bin/ditto', [srcApp, stagingApp], { stdio: 'pipe', timeout: 120000 });
      if (fs.existsSync(appPath)) {
        fs.renameSync(appPath, backupAppPath);
      }
      fs.renameSync(stagingApp, appPath);
      if (fs.existsSync(backupAppPath)) {
        fs.rmSync(backupAppPath, { recursive: true, force: true });
      }
    } catch (swapErr) {
      if (fs.existsSync(stagingApp)) fs.rmSync(stagingApp, { recursive: true, force: true });
      if (!fs.existsSync(appPath) && fs.existsSync(backupAppPath)) {
        fs.renameSync(backupAppPath, appPath);
      }
      throw swapErr;
    }

    return { installedVersion: newVersion };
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
      fs.rmSync(mountPoint, { recursive: true, force: true });
    } catch (_rmErr) {
      // Best-effort temporary mountpoint cleanup.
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
  updateAgyCli,
  downloadDesktopDmg,
  installDesktopDmg
};
