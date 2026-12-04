'use strict';

const LAUNCHER_VERSION = '2.3.0';

function parseSemver(ver) {
  const m = String(ver || '').trim().match(/^v?(\d+)\.(\d+)\.(\d+)/);
  if (!m) return null;
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

function compareSemver(a, b) {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa || !pb) return 0;
  for (let i = 0; i < 3; i++) {
    if (pa[i] > pb[i]) return 1;
    if (pa[i] < pb[i]) return -1;
  }
  return 0;
}

/**
 * Evaluate simple semver comparator expressions: ">=2.0.0", "<3.0.0", "^2.1.0", "2.1.0",
 * or space-separated AND clauses like ">=2.0.0 <3.0.0".
 */
function satisfiesRange(actualVersion, rangeExpr) {
  if (!rangeExpr || typeof rangeExpr !== 'string') return { ok: false, reason: '无效的版本范围声明' };
  const actual = parseSemver(actualVersion);
  if (!actual) return { ok: false, reason: `无法解析运行时版本: ${actualVersion}` };

  const clauses = rangeExpr.trim().split(/\s+/).filter(Boolean);
  if (clauses.length === 0) return { ok: false, reason: '版本范围不能为空' };

  for (const clause of clauses) {
    const m = clause.match(/^(>=|<=|>|<|=|\^)?v?(\d+\.\d+\.\d+)$/);
    if (!m) return { ok: false, reason: `不支持的版本范围语法: ${clause}` };
    const op = m[1] || '=';
    const target = m[2];
    const cmp = compareSemver(actualVersion, target);

    if (op === '>=' && !(cmp >= 0)) return { ok: false, reason: `需要 ${clause}，当前为 ${actualVersion}` };
    if (op === '<=' && !(cmp <= 0)) return { ok: false, reason: `需要 ${clause}，当前为 ${actualVersion}` };
    if (op === '>' && !(cmp > 0)) return { ok: false, reason: `需要 ${clause}，当前为 ${actualVersion}` };
    if (op === '<' && !(cmp < 0)) return { ok: false, reason: `需要 ${clause}，当前为 ${actualVersion}` };
    if (op === '=' && cmp !== 0) return { ok: false, reason: `需要 ${clause}，当前为 ${actualVersion}` };
    if (op === '^') {
      const targetParts = parseSemver(target);
      const upper = targetParts[0] > 0
        ? `${targetParts[0] + 1}.0.0`
        : `0.${targetParts[1] + 1}.0`;
      if (!(cmp >= 0 && compareSemver(actualVersion, upper) < 0)) {
        return { ok: false, reason: `需要 ${clause}，当前为 ${actualVersion}` };
      }
    }
  }

  return { ok: true, reason: null };
}

module.exports = {
  LAUNCHER_VERSION,
  parseSemver,
  compareSemver,
  satisfiesRange
};
