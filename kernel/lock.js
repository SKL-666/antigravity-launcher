'use strict';

const fs = require('fs');
const path = require('path');

function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    // EPERM means process exists but owned by another user; ESRCH means dead.
    return err && err.code === 'EPERM';
  }
}

function readLockMeta(lockPath) {
  try {
    return JSON.parse(fs.readFileSync(lockPath, 'utf8'));
  } catch (_err) {
    // Corrupted or mid-write lock file: treat metadata as unknown.
    return null;
  }
}

/**
 * Acquire an exclusive file lock using O_CREAT | O_EXCL (`wx`), with automatic
 * stale-lock reclamation when the recorded PID is no longer alive or exceeded staleMs.
 */
function acquireFileLock(lockPath, options = {}) {
  const owner = options.owner || 'unknown';
  const staleMs = Number(options.staleMs ?? 10 * 60 * 1000);
  fs.mkdirSync(path.dirname(lockPath), { recursive: true });

  const tryCreate = () => {
    const fd = fs.openSync(lockPath, 'wx', 0o600);
    try {
      const meta = { pid: process.pid, owner, acquiredAt: Date.now() };
      fs.writeFileSync(fd, JSON.stringify(meta) + '\n', 'utf8');
    } finally {
      fs.closeSync(fd);
    }
  };

  try {
    tryCreate();
  } catch (err) {
    if (!err || err.code !== 'EEXIST') throw err;

    const existing = readLockMeta(lockPath);
    const dead = existing && Number.isInteger(existing.pid) ? !isPidAlive(existing.pid) : false;
    const expired = existing && Number.isFinite(existing.acquiredAt)
      ? Date.now() - existing.acquiredAt > staleMs
      : false;
    let fileTooOld = false;
    if (!existing) {
      try {
        fileTooOld = Date.now() - fs.statSync(lockPath).mtimeMs > 5000;
      } catch (_statErr) {
        // Lock disappeared concurrently; retry creation below.
        fileTooOld = true;
      }
    }

    if (dead || expired || fileTooOld) {
      try {
        fs.unlinkSync(lockPath);
      } catch (_unlinkErr) {
        // Another process may have already reclaimed/removed the stale lock.
      }
      try {
        tryCreate();
      } catch (retryErr) {
        if (retryErr && retryErr.code === 'EEXIST') {
          return { acquired: false, reason: 'lock-busy', holder: readLockMeta(lockPath) };
        }
        throw retryErr;
      }
    } else {
      return { acquired: false, reason: 'lock-busy', holder: existing };
    }
  }

  let released = false;
  return {
    acquired: true,
    lockPath,
    release() {
      if (released) return;
      released = true;
      const meta = readLockMeta(lockPath);
      if (!meta || meta.pid === process.pid) {
        try {
          fs.unlinkSync(lockPath);
        } catch (_err) {
          // Lock already removed during shutdown.
        }
      }
    }
  };
}

async function withFileLock(lockPath, options, fn) {
  const lock = acquireFileLock(lockPath, options);
  if (!lock.acquired) {
    return { kind: 'busy', holder: lock.holder };
  }
  try {
    const value = await fn();
    return { kind: 'ok', value };
  } finally {
    lock.release();
  }
}

module.exports = {
  isPidAlive,
  acquireFileLock,
  withFileLock
};
