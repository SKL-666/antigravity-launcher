'use strict';

const { getAutoguardStatus, enableAutoguard, disableAutoguard } = require('./autoguard');

module.exports = {
  onInit(ctx) {
    ctx.provide('nativeGuardrails', {
      autoguardStatus: () => getAutoguardStatus()
    });
  },

  onCheck() {
    return {
      autoguard: getAutoguardStatus()
    };
  },

  async onCommand(ctx, cmd, argv = []) {
    const jsonFlag = argv.includes('--json');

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
