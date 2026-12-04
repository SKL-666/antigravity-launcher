'use strict';

/**
 * Managed native Antigravity global rules (~/.gemini/config/rules/antigravity-launcher-guardrails.md).
 * Provides 3 incremental tiers (0: off, 1: light evidence guardrails, 2: strict verification guardrails)
 * while strictly preserving all other user-authored rule files and refusing to silently overwrite
 * hand-modified managed files unless `force: true` is passed.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { assertIsolatedWrite } = require('../../kernel/test-guard');

const MANAGED_RULE_FILENAME = 'antigravity-launcher-guardrails.md';

const TIER_TEMPLATES = {
  1: [
    '---',
    'trigger: always_on',
    'managed_by: antigravity-launcher',
    'tier: 1',
    'description: "轻度防幻觉护栏：证据优先、问答与修改边界隔离、诚实标注不确定性。"',
    '---',
    '',
    '# 轻度防幻觉护栏（1 档）',
    '',
    '- 严禁猜测未读取的文件内容、API 签名或命令输出；解释或修改前先用工具核查真实代码与运行态。',
    '- 纯提问与只读排查不擅自改动工作区文件；仅在明确要求修改时进入检查 -> 修改 -> 验证闭环。',
    '- 未经实测验证的内容必须明示边界，涉及核查或改动过的文件提供可点击 `file://` 路径链接。',
    ''
  ].join('\n'),
  2: [
    '---',
    'trigger: always_on',
    'managed_by: antigravity-launcher',
    'tier: 2',
    'description: "严格工程护栏：证据优先、最小作用域改动、修改后强制定向验证。"',
    '---',
    '',
    '# 严格工程护栏（2 档）',
    '',
    '- **先读后改**：严禁猜测未读取的文件内容、符号名或命令输出；修改前先核对真实上下文。',
    '- **最小作用域**：不顺手重构无关代码或删除无关注释，严格围绕本次任务范围修改。',
    '- **必须实测验证**：改动完成后运行最窄定向语法检查、门禁或单元测试，禁止跳过校验直接宣称通过。',
    '- **诚实透明**：如实报告已跑检查、未覆盖项与限制条件，文件引用统一使用 `file://` 链接。',
    ''
  ].join('\n')
};

function resolveRulesDir(options = {}) {
  if (options.rulesDir) return path.resolve(options.rulesDir);
  const homeDir = options.homeDir || os.homedir();
  return path.join(homeDir, '.gemini', 'config', 'rules');
}

function getManagedRulePath(options = {}) {
  return path.join(resolveRulesDir(options), MANAGED_RULE_FILENAME);
}

function listPreservedUserRules(rulesDir) {
  if (!fs.existsSync(rulesDir)) return [];
  try {
    return fs
      .readdirSync(rulesDir)
      .filter((f) => f.endsWith('.md') && f !== MANAGED_RULE_FILENAME)
      .sort();
  } catch (_err) {
    // Rules directory unreadable; report empty preserved list.
    return [];
  }
}

function inspectManagedRule(options = {}) {
  const rulesDir = resolveRulesDir(options);
  const filePath = getManagedRulePath(options);
  const preservedUserRules = listPreservedUserRules(rulesDir);

  if (!fs.existsSync(filePath)) {
    return {
      exists: false,
      tier: 0,
      managed: false,
      customModified: false,
      filePath,
      preservedUserRules
    };
  }

  const raw = fs.readFileSync(filePath, 'utf8');
  const isManaged = /managed_by:\s*antigravity-launcher/i.test(raw);
  const mTier = raw.match(/^\s*tier:\s*([12])\s*$/m);
  const tier = mTier ? Number(mTier[1]) : 0;
  const expected = TIER_TEMPLATES[tier] || '';
  const customModified = !isManaged || raw.trim() !== expected.trim();

  return {
    exists: true,
    tier,
    managed: isManaged,
    customModified,
    filePath,
    preservedUserRules
  };
}

function setManagedRuleTier(tier, options = {}) {
  const n = Number(tier);
  if (![0, 1, 2].includes(n)) {
    throw new Error(`无效的规则档位: ${tier}（仅支持 0、1、2）`);
  }

  const filePath = getManagedRulePath(options);
  assertIsolatedWrite(filePath, 'Antigravity 全局规则文件', options);

  const current = inspectManagedRule(options);
  if (current.exists && current.customModified && options.force !== true) {
    throw new Error(
      `检测到 ${filePath} 已被手动修改，为防误覆盖已中止（如需强制覆盖请传 --force）`
    );
  }

  if (n === 0) {
    if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
    return { tier: 0, removed: current.exists, filePath };
  }

  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, TIER_TEMPLATES[n], 'utf8');
  return { tier: n, written: true, filePath };
}

module.exports = {
  MANAGED_RULE_FILENAME,
  TIER_TEMPLATES,
  resolveRulesDir,
  getManagedRulePath,
  inspectManagedRule,
  setManagedRuleTier
};
