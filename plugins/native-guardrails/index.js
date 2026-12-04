'use strict';

const { inspectManagedRule, setManagedRuleTier } = require('./rules');
const { getAutoguardStatus, enableAutoguard, disableAutoguard } = require('./autoguard');

module.exports = {
  onInit(ctx) {
    ctx.provide('nativeGuardrails', {
      inspectRules: () => inspectManagedRule(),
      autoguardStatus: () => getAutoguardStatus()
    });
  },

  onCheck() {
    return {
      rules: inspectManagedRule(),
      autoguard: getAutoguardStatus()
    };
  },

  async onCommand(ctx, cmd, argv = []) {
    const jsonFlag = argv.includes('--json');

    if (cmd === 'rules') {
      const sub = argv[0] || 'status';
      if (sub === 'set') {
        const tier = argv[1];
        const force = argv.includes('--force');
        const res = setManagedRuleTier(tier, { force });
        if (jsonFlag) console.log(JSON.stringify(res, null, 2));
        else console.log(`✅ 全局防幻觉规则已切换为 ${res.tier} 档 (${res.filePath})`);
        return res;
      }
      if (sub === 'restore' || sub === 'off') {
        const force = argv.includes('--force');
        const res = setManagedRuleTier(0, { force });
        if (jsonFlag) console.log(JSON.stringify(res, null, 2));
        else console.log(`✅ 已关闭托管全局规则 (${res.filePath})`);
        return res;
      }
      const st = inspectManagedRule();
      if (jsonFlag) console.log(JSON.stringify(st, null, 2));
      else {
        console.log(`托管全局规则档位: ${st.tier} 档 (exists=${st.exists}, customModified=${st.customModified})`);
        console.log(`托管文件路径: ${st.filePath}`);
        console.log(`保留的个人规则文件: ${st.preservedUserRules.join(', ') || '(无)'}`);
      }
      return st;
    }

    if (cmd === 'autoguard') {
      const sub = argv[0] || 'status';
      if (sub === 'enable') {
        const res = enableAutoguard();
        if (jsonFlag) console.log(JSON.stringify(res, null, 2));
        else console.log(`✅ 已启用 PreToolUse 智能审批安全护栏 (${res.hooksPath})`);
        return res;
      }
      if (sub === 'disable') {
        const res = disableAutoguard();
        if (jsonFlag) console.log(JSON.stringify(res, null, 2));
        else console.log(`✅ 已停用 PreToolUse 智能审批安全护栏 (${res.hooksPath})`);
        return res;
      }
      const st = getAutoguardStatus();
      if (jsonFlag) console.log(JSON.stringify(st, null, 2));
      else {
        console.log(`PreToolUse 安全护栏状态: ${st.enabled ? '已启用' : '未启用'}`);
        console.log(`Hooks 文件: ${st.hooksPath}`);
        console.log(`保留的其他 Hook 组: ${st.otherGroups.join(', ') || '(无)'}`);
      }
      return st;
    }
  }
};
