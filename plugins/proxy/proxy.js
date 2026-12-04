'use strict';

const { execFileSync } = require('child_process');

function parseScutilProxy(output) {
  const data = {
    httpEnable: false,
    httpProxy: '',
    httpPort: '',
    httpsEnable: false,
    httpsProxy: '',
    httpsPort: '',
    socksEnable: false,
    socksProxy: '',
    socksPort: '',
    exceptions: []
  };

  if (!output || typeof output !== 'string') return data;

  const lines = output.split(/\r?\n/);
  let inExceptions = false;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (inExceptions) {
      if (line === '}') {
        inExceptions = false;
        continue;
      }
      const itemMatch = line.match(/^\d+\s*:\s*(.+)$/);
      if (itemMatch) data.exceptions.push(itemMatch[1].trim());
      continue;
    }

    if (/^ExceptionsList\s*:\s*<array>/.test(line)) {
      inExceptions = true;
      continue;
    }

    const kv = line.match(/^([A-Za-z0-9_]+)\s*:\s*(.+)$/);
    if (!kv) continue;
    const [, key, value] = kv;
    const val = value.trim();

    switch (key) {
      case 'HTTPEnable':
        data.httpEnable = val === '1';
        break;
      case 'HTTPProxy':
        data.httpProxy = val;
        break;
      case 'HTTPPort':
        data.httpPort = val;
        break;
      case 'HTTPSEnable':
        data.httpsEnable = val === '1';
        break;
      case 'HTTPSProxy':
        data.httpsProxy = val;
        break;
      case 'HTTPSPort':
        data.httpsPort = val;
        break;
      case 'SOCKSEnable':
        data.socksEnable = val === '1';
        break;
      case 'SOCKSProxy':
        data.socksProxy = val;
        break;
      case 'SOCKSPort':
        data.socksPort = val;
        break;
      default:
        break;
    }
  }

  return data;
}

function readSystemProxy() {
  try {
    const stdout = execFileSync('/usr/sbin/scutil', ['--proxy'], {
      encoding: 'utf8',
      timeout: 3000
    });
    return parseScutilProxy(stdout);
  } catch (_err) {
    // scutil unavailable (e.g. non-macOS or restricted environment); treat as no system proxy.
    return parseScutilProxy('');
  }
}

function normalizeHostPort(host, port, scheme) {
  if (!host || !port) return '';
  const cleanHost = host.includes(':') && !host.startsWith('[') ? `[${host}]` : host;
  return `${scheme}://${cleanHost}:${port}`;
}

function buildNoProxyList(baseNoProxy, scutilExceptions = []) {
  const mustHave = ['127.0.0.1', 'localhost', '::1'];
  const items = [];
  const seen = new Set();

  const add = (entry) => {
    const s = String(entry || '').trim();
    if (!s) return;
    const normalized = s.startsWith('*.') ? s.slice(1) : s;
    if (!seen.has(normalized)) {
      seen.add(normalized);
      items.push(normalized);
    }
  };

  for (const m of mustHave) add(m);
  if (baseNoProxy) {
    for (const part of String(baseNoProxy).split(',')) add(part);
  }
  for (const ex of scutilExceptions) add(ex);

  return items.join(',');
}

function buildChromiumBypassList(noProxyCsv) {
  const parts = String(noProxyCsv || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => (s.startsWith('.') ? `*${s}` : s));
  if (!parts.includes('<-loopback>')) {
    parts.unshift('<-loopback>');
  }
  return Array.from(new Set(parts)).join(';');
}

function resolveProxy(proxyConfig = {}, systemProxyReader = readSystemProxy) {
  const mode = (proxyConfig.mode || 'auto').toLowerCase();
  if (mode === 'off') {
    return {
      source: 'off',
      httpProxy: '',
      httpsProxy: '',
      allProxy: '',
      noProxy: buildNoProxyList(proxyConfig.noProxy),
      env: {},
      chromiumArgs: []
    };
  }

  let httpProxy = '';
  let httpsProxy = '';
  let allProxy = '';
  let scutilExceptions = [];
  let source = 'fallback';

  if (mode === 'auto') {
    const sys = systemProxyReader();
    scutilExceptions = sys.exceptions || [];
    if (sys.httpEnable && sys.httpProxy && sys.httpPort) {
      httpProxy = normalizeHostPort(sys.httpProxy, sys.httpPort, 'http');
    }
    if (sys.httpsEnable && sys.httpsProxy && sys.httpsPort) {
      httpsProxy = normalizeHostPort(sys.httpsProxy, sys.httpsPort, 'http');
    }
    if (sys.socksEnable && sys.socksProxy && sys.socksPort) {
      allProxy = normalizeHostPort(sys.socksProxy, sys.socksPort, 'socks5');
    }

    if (httpProxy || httpsProxy || allProxy) {
      source = 'macos-scutil';
      if (!httpProxy && httpsProxy) httpProxy = httpsProxy;
      if (!httpsProxy && httpProxy) httpsProxy = httpProxy;
      if (!allProxy && httpProxy) allProxy = httpProxy;
    }
  }

  if (source !== 'macos-scutil') {
    source = mode === 'fixed' ? 'fixed' : 'fallback';
    httpProxy = proxyConfig.fallbackHttp || '';
    httpsProxy = proxyConfig.fallbackHttps || httpProxy || '';
    allProxy = proxyConfig.fallbackAll || httpProxy || '';
  }

  const noProxy = buildNoProxyList(proxyConfig.noProxy, scutilExceptions);
  const env = {};
  if (httpProxy) {
    env.HTTP_PROXY = httpProxy;
    env.http_proxy = httpProxy;
  }
  if (httpsProxy) {
    env.HTTPS_PROXY = httpsProxy;
    env.https_proxy = httpsProxy;
  }
  if (allProxy) {
    env.ALL_PROXY = allProxy;
    env.all_proxy = allProxy;
  }
  if (noProxy) {
    env.NO_PROXY = noProxy;
    env.no_proxy = noProxy;
  }

  const chromiumArgs = [];
  if (proxyConfig.passChromiumProxyFlag !== false) {
    const primaryProxy = httpProxy || httpsProxy || allProxy;
    if (primaryProxy) {
      chromiumArgs.push(`--proxy-server=${primaryProxy}`);
      chromiumArgs.push(`--proxy-bypass-list=${buildChromiumBypassList(noProxy)}`);
    }
  }

  return {
    source,
    httpProxy,
    httpsProxy,
    allProxy,
    noProxy,
    env,
    chromiumArgs
  };
}

module.exports = {
  parseScutilProxy,
  readSystemProxy,
  buildNoProxyList,
  buildChromiumBypassList,
  resolveProxy
};
