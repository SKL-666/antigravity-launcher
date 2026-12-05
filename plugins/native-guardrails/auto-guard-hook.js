#!/usr/bin/env node
'use strict';

/**
 * Antigravity official PreToolUse Smart Approval Hook.
 * Conforms strictly to Antigravity's `hooks.json` PreToolUse protojson contract:
 *   - Input (stdin): `{ toolCall: { id, name, args }, ... }`
 *   - Output (stdout):
 *       * `{ "decision": "deny" | "force_ask" | "allow", "reason": "..." }` when a rule matches
 *       * Empty stdout (0 bytes, exit 0) when no rule matches, letting Antigravity use its
 *         built-in permission policy (same passthrough behavior as `orca-status`).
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

/**
 * Evaluate a PreToolUse payload and return either an official Antigravity hook decision
 * `{ decision: 'deny' | 'force_ask' | 'allow', reason: string }` or `null` for passthrough.
 */
function evaluateToolCall(input) {
  const { name, command, targetPath } = extractCommandText(input);
  const inspected = command || targetPath;
  if (!inspected) return null;

  if (COMMAND_TOOLS.has(name) || command) {
    for (const rule of DENY_RULES) {
      if (rule.pattern.test(command)) {
        return { decision: 'deny', reason: rule.reason };
      }
    }
    for (const rule of ASK_RULES) {
      if (rule.pattern.test(command)) {
        return { decision: 'force_ask', reason: rule.reason };
      }
    }
    // Only auto-allow simple single commands without shell chaining operators
    if (!/[;&|`$()<>]/.test(command)) {
      for (const rule of ALLOW_RULES) {
        if (rule.pattern.test(command)) {
          return { decision: 'allow', reason: rule.reason };
        }
      }
    }
  } else if (targetPath) {
    const sensRule = ASK_RULES.find((r) => r.id === 'ask-sensitive-paths');
    if (sensRule && sensRule.pattern.test(targetPath)) {
      return { decision: 'force_ask', reason: sensRule.reason };
    }
  }

  return null;
}

if (require.main === module) {
  let raw = '';
  let finished = false;

  const finalize = (parsed) => {
    if (finished) return;
    finished = true;
    const result = evaluateToolCall(parsed);
    if (result && result.decision) {
      process.stdout.write(JSON.stringify(result) + '\n');
    }
    process.exit(0);
  };

  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (chunk) => {
    raw += chunk;
    const trimmed = raw.trim();
    if (!trimmed) return;
    try {
      const parsed = JSON.parse(trimmed);
      finalize(parsed);
    } catch (_partialErr) {
      // Wait for remaining stdin chunks if payload spans multiple buffers.
    }
  });
  process.stdin.on('end', () => {
    if (finished) return;
    let parsed = {};
    try {
      parsed = raw.trim() ? JSON.parse(raw) : {};
    } catch (_parseErr) {
      // Unparseable stdin; passthrough cleanly with empty stdout.
      finished = true;
      process.exit(0);
    }
    finalize(parsed);
  });
}

module.exports = {
  DENY_RULES,
  ASK_RULES,
  ALLOW_RULES,
  evaluateToolCall
};
