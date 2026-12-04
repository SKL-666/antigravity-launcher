#!/usr/bin/env node
'use strict';

/**
 * Automated static architecture gates modeled after DeepSeek Harness `scripts/run-gates.ts`.
 * Enforces structural invariants mechanically so maintenance never drifts.
 */

const fs = require('fs');
const path = require('path');
const { validateManifest } = require('../kernel/plugin-loader');

const ROOT = path.join(__dirname, '..');
let failures = 0;

function fail(gate, message) {
  failures++;
  console.error(`  ❌ [${gate}] ${message}`);
}

function pass(gate, message) {
  console.log(`  ✅ [${gate}] ${message}`);
}

function walkJs(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) walkJs(full, out);
    else if (ent.isFile() && ent.name.endsWith('.js')) out.push(full);
  }
  return out;
}

console.log('运行静态架构门禁 (Architecture Gates)...\n');

// Gate 1: Plugin manifests match actual exports & declare engines/platforms
(() => {
  const pluginsDir = path.join(ROOT, 'plugins');
  const dirs = fs.readdirSync(pluginsDir, { withFileTypes: true }).filter((d) => d.isDirectory());
  let checked = 0;

  for (const d of dirs) {
    const pDir = path.join(pluginsDir, d.name);
    const mPath = path.join(pDir, 'manifest.json');
    if (!fs.existsSync(mPath)) {
      fail('verify-plugin-manifests', `插件目录缺少 manifest.json: ${d.name}`);
      continue;
    }
    const raw = JSON.parse(fs.readFileSync(mPath, 'utf8'));
    const meta = validateManifest(raw, pDir);
    if (!meta.engines || !meta.engines.launcher || !meta.engines.node) {
      fail('verify-plugin-manifests', `[${meta.id}] 缺少 engines.launcher 或 engines.node 声明`);
    }
    if (!Array.isArray(meta.platforms) || meta.platforms.length === 0) {
      fail('verify-plugin-manifests', `[${meta.id}] 缺少 platforms 声明`);
    }

    const mod = require(meta.entryPath);
    for (const h of meta.hooks) {
      if (typeof mod[h] !== 'function') {
        fail('verify-plugin-manifests', `[${meta.id}] manifest 声明了钩子 ${h}，但入口未导出该函数`);
      }
    }
    if (meta.commands.length > 0 && typeof mod.onCommand !== 'function') {
      fail('verify-plugin-manifests', `[${meta.id}] manifest 声明了命令 ${meta.commands.join(',')}，但未导出 onCommand`);
    }
    checked++;
  }
  if (failures === 0) {
    pass('verify-plugin-manifests', `已校验 ${checked} 个内置插件的 manifest、兼容性声明与导出钩子一致性`);
  }
})();

// Gate 2: No unexplained bare empty catch blocks in kernel/, plugins/, or bin/
(() => {
  const before = failures;
  const files = [
    ...walkJs(path.join(ROOT, 'kernel')),
    ...walkJs(path.join(ROOT, 'plugins')),
    ...walkJs(path.join(ROOT, 'bin'))
  ];
  const bareEmptyCatchRe = /catch\s*(?:\([^)]*\))?\s*\{\s*\}/g;

  for (const file of files) {
    const text = fs.readFileSync(file, 'utf8');
    let m;
    while ((m = bareEmptyCatchRe.exec(text)) !== null) {
      const lineNo = text.slice(0, m.index).split('\n').length;
      fail('verify-no-empty-catch', `${path.relative(ROOT, file)}:${lineNo} 存在未说明原因的空 catch 块`);
    }
  }
  if (failures === before) {
    pass('verify-no-empty-catch', `已扫描 ${files.length} 个核心源文件，零未注释空 catch 块`);
  }
})();

if (failures > 0) {
  console.error(`\n❌ 架构门禁失败：共 ${failures} 项违规。`);
  process.exit(1);
}
console.log('\n全部静态架构门禁通过。');
