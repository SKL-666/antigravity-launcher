'use strict';

const fs = require('fs');
const path = require('path');

/**
 * Redact common credentials, tokens, proxy passwords, and email addresses from diagnostic text
 * so logs and crash reports can be shared safely.
 */
function redactDiagnosticText(value) {
  let str = String(value ?? '');
  // Hub URLs may carry a one-time bootstrap token anywhere in the fragment.
  str = str.replace(/([#?&]t=)[^&\s"'<>]+/gi, '$1[REDACTED]');
  str = str.replace(
    /\b(authorization|bearer|x-antigravity-csrf-token|x-codeium-csrf-token|csrf[_-]?token|access[_-]?token|refresh[_-]?token|id[_-]?token|api[_-]?key|token|cookie|password|passwd|secret)\s*([:=]\s*)(?:Bearer\s+)?[^\s,;'"`}\]]+/gi,
    '$1$2[REDACTED]'
  );
  str = str.replace(/\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/g, 'Bearer [REDACTED]');
  str = str.replace(/(https?|socks5h?|socks4a?):\/\/([^/\s:@]+):([^/\s@]+)@/gi, '$1://[REDACTED]@');
  str = str.replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '[REDACTED_EMAIL]');
  return str;
}

function redactDiagnosticValue(val, depth = 0) {
  if (depth > 6 || val === null || val === undefined) return val;
  if (typeof val === 'string') return redactDiagnosticText(val);
  if (Array.isArray(val)) return val.map((item) => redactDiagnosticValue(item, depth + 1));
  if (typeof val === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(val)) {
      if (/(token|password|passwd|secret|cookie|authorization|api[_-]?key)/i.test(k)) {
        out[k] = '[REDACTED]';
      } else {
        out[k] = redactDiagnosticValue(v, depth + 1);
      }
    }
    return out;
  }
  return val;
}

/**
 * Bounded, self-repairing JSONL operation journal inspired by DeepSeek Harness OperationJournal.
 * Maintains two rotating segments (`current` and `previous`) and trims unfinished trailing lines
 * left behind by hard crashes.
 */
class OperationJournal {
  constructor(filePath, limits = {}) {
    this.currentPath = filePath;
    const ext = path.extname(filePath) || '.jsonl';
    const base = ext ? filePath.slice(0, -ext.length) : filePath;
    this.previousPath = `${base}.previous${ext}`;
    this.segmentBytes = Number(limits.segmentBytes || 512 * 1024);
    this.recordBytes = Number(limits.recordBytes || 16 * 1024);
    this.initialized = false;
    this.repairedSegments = 0;
    this.dropped = 0;
  }

  prepare() {
    if (this.initialized) return;
    fs.mkdirSync(path.dirname(this.currentPath), { recursive: true, mode: 0o700 });

    if (fs.existsSync(this.previousPath)) {
      const prevSize = fs.statSync(this.previousPath).size;
      if (prevSize > this.segmentBytes) {
        fs.writeFileSync(this.previousPath, '', { mode: 0o600 });
        this.repairedSegments++;
      }
    }

    if (fs.existsSync(this.currentPath)) {
      const st = fs.statSync(this.currentPath);
      if (st.size > this.segmentBytes) {
        fs.writeFileSync(this.currentPath, '', { mode: 0o600 });
        this.repairedSegments++;
      } else if (st.size > 0) {
        const buf = fs.readFileSync(this.currentPath);
        if (buf[buf.length - 1] !== 0x0a) {
          const lastNl = buf.lastIndexOf(0x0a);
          const clean = lastNl >= 0 ? buf.subarray(0, lastNl + 1) : Buffer.alloc(0);
          fs.writeFileSync(this.currentPath, clean, { mode: 0o600 });
          this.repairedSegments++;
        }
      }
    }

    this.initialized = true;
  }

  write(level, source, message, extra = undefined) {
    const cleanMsg = redactDiagnosticText(message);
    const cleanExtra = extra !== undefined ? redactDiagnosticValue(extra) : undefined;
    const payload = {
      ts: new Date().toISOString(),
      pid: process.pid,
      level,
      source,
      msg: cleanMsg,
      ...(cleanExtra !== undefined ? { extra: cleanExtra } : {})
    };
    let line = JSON.stringify(payload) + '\n';
    if (Buffer.byteLength(line, 'utf8') > this.recordBytes) {
      const truncated = {
        ts: payload.ts,
        pid: payload.pid,
        level,
        source,
        msg: cleanMsg.slice(0, 1024) + ' [truncated]'
      };
      line = JSON.stringify(truncated) + '\n';
    }

    try {
      this.prepare();
      const bytes = Buffer.byteLength(line, 'utf8');
      let size = 0;
      if (fs.existsSync(this.currentPath)) {
        size = fs.statSync(this.currentPath).size;
      }
      if (size + bytes > this.segmentBytes) {
        try {
          fs.renameSync(this.currentPath, this.previousPath);
        } catch (_renameErr) {
          // Concurrent rotation by another process; continue appending cleanly.
        }
      }
      fs.appendFileSync(this.currentPath, line, { encoding: 'utf8', mode: 0o600 });
    } catch (_writeErr) {
      // Journal I/O failure must never crash the launcher itself; count drop.
      this.dropped++;
    }

    if (process.env.AGY_LAUNCHER_VERBOSE === '1') {
      process.stdout.write(`[${payload.ts}] [${level}] [${source}] ${payload.msg}\n`);
    }
  }
}

function writeCrashReport(crashDir, error, context = {}) {
  try {
    fs.mkdirSync(crashDir, { recursive: true, mode: 0o700 });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const reportPath = path.join(crashDir, `crash-${stamp}.json`);
    const body = {
      timestamp: new Date().toISOString(),
      pid: process.pid,
      nodeVersion: process.version,
      platform: process.platform,
      arch: process.arch,
      error: {
        name: error && error.name ? error.name : 'Error',
        message: redactDiagnosticText(error && error.message ? error.message : String(error)),
        stack: error && error.stack ? redactDiagnosticText(error.stack) : null
      },
      context: redactDiagnosticValue(context)
    };
    fs.writeFileSync(reportPath, JSON.stringify(body, null, 2) + '\n', { mode: 0o600 });
    return { kind: 'ready', path: reportPath };
  } catch (writeErr) {
    return { kind: 'failed', error: writeErr.message };
  }
}

module.exports = {
  redactDiagnosticText,
  redactDiagnosticValue,
  OperationJournal,
  writeCrashReport
};
