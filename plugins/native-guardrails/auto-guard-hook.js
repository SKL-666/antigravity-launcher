#!/usr/bin/env node
'use strict';

/**
 * Antigravity native PreToolUse Smart Approval Hook.
 * Reads JSON payload from stdin `{ toolCall: { name, args } }` and outputs JSON decision:
 *   { decision: "deny" | "force_ask" | "auto_approve", reason: "..." }
 * Returns `{}` when no rule matches so Antigravity falls back to its normal policy.
 */

const COMMAND_TOOLS = new Set(['run_command', 'bash', 'shell', 'execute_command']);

const DENY_RULES = [
  {
    id: 'deny-disk-wipe',
    reason: '高危拦截：检测到磁盘格式化或底层块设备覆写命令 (mkfs / dd / diskutil eraseDisk)',
    pattern: /(^|[\s;|&])(mkfs(\.\w+)?\b|dd\s+if=|diskutil\s+erase(Disk|Volume)\b|format\s+[a-z]:)/i
  },
  {
    id: 'deny-root-wipe',
    reason: '高危拦截：检测到针对根目录的递归强制删除命令 (rm -rf /)',
    pattern: /\brm\s+-[a-z]*r[a-z]*f[a-z]*\s+\/(\s|$|[;|&])|\brm\s+-[a-z]*f[a-z]*r[a-z]*\s+\/(\s|$|[;|&])/i
  }
];

const ASK_RULES = [
  {
    id: 'ask-git-destructive',
    reason: '高危 Git 操作需人工确认 (push --force / reset --hard / clean -f / branch -D)',
    pattern: /\bgit\s+(push\s+.*(--force|-f\b|--force-with-lease)|reset\s+--hard|clean\s+-[a-z]*f|branch\s+-D)\b/i
  },
  {
    id: 'ask-remote-pipe-exec',
    reason: '远程脚本管道执行需人工确认 (curl/wget | sh/bash)',
    pattern: /\b(curl|wget)\b[^|]*\|\s*(ba)?sh\b/i
  },
  {
    id: 'ask-sensitive-paths',
    reason: '访问敏感凭据路径需人工确认 (.ssh / .aws / .env / 私钥)',
    pattern: /(\.ssh[/\\]|\.aws[/\\]|\.git-credentials|id_rsa|id_ed25519|(^|[/\\\s"'])\.env(\b|\.(?!example|sample)))/i
  },
  {
    id: 'ask-recursive-delete',
    reason: '递归删除命令需人工确认 (rm -rf)',
    pattern: /\brm\s+-[a-z]*[rf][a-z]*\b/i
  }
];

const ALLOW_RULES = [
  {
    id: 'allow-git-readonly',
    reason: '只读 Git 状态查询自动放行',
    pattern: /^\s*git\s+(status|diff|log|branch|show|rev-parse|remote\s+-v|ls-files)\b/i
  },
  {
    id: 'allow-dev-checks',
    reason: '常见只读开发测试与版本检查命令自动放行',
    pattern: /^\s*(npm|pnpm|yarn|node|pytest|python3?|go|cargo)\s+(test|lint|check|typecheck|--version|-v)\b/i
  }
];

function extractCommandText(input) {
  const call = (input && (input.toolCall || input.tool_call)) || input || {};
  const name = String(call.name || call.tool_name || '').trim();
  const args = call.args || call.arguments || call.tool_input || {};
  const cmd =
    args.CommandLine ||
    args.command ||
    args.cmd ||
    args.script ||
    (typeof args === 'string' ? args : '');
  const targetPath = args.Path || args.path || args.file_path || args.TargetFile || '';
  return { name, command: String(cmd || ''), targetPath: String(targetPath || '') };
}

function evaluateToolCall(input) {
  const { name, command, targetPath } = extractCommandText(input);
  const inspected = command || targetPath;
  if (!inspected) return {};

  if (COMMAND_TOOLS.has(name) || command) {
    for (const rule of DENY_RULES) {
      if (rule.pattern.test(command)) {
        return { decision: 'deny', ruleId: rule.id, reason: rule.reason };
      }
    }
    for (const rule of ASK_RULES) {
      if (rule.pattern.test(command)) {
        return { decision: 'force_ask', ruleId: rule.id, reason: rule.reason };
      }
    }
    // Only auto-approve simple single commands without shell chaining operators
    if (!/[;&|`$()<>]/.test(command)) {
      for (const rule of ALLOW_RULES) {
        if (rule.pattern.test(command)) {
          return { decision: 'auto_approve', ruleId: rule.id, reason: rule.reason };
        }
      }
    }
  } else if (targetPath) {
    const sensRule = ASK_RULES.find((r) => r.id === 'ask-sensitive-paths');
    if (sensRule && sensRule.pattern.test(targetPath)) {
      return { decision: 'force_ask', ruleId: sensRule.id, reason: sensRule.reason };
    }
  }

  return {};
}

if (require.main === module) {
  let raw = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (chunk) => {
    raw += chunk;
  });
  process.stdin.on('end', () => {
    let result = {};
    try {
      const parsed = raw.trim() ? JSON.parse(raw) : {};
      result = evaluateToolCall(parsed);
    } catch (_err) {
      // Unparseable hook stdin; fall back cleanly to default Antigravity policy.
      result = {};
    }
    process.stdout.write(JSON.stringify(result) + '\n');
  });
}

module.exports = {
  DENY_RULES,
  ASK_RULES,
  ALLOW_RULES,
  evaluateToolCall
};
