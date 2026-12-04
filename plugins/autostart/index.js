'use strict';

const {
  getAutostartStatus,
  enableAutostart,
  disableAutostart,
  kickstartAutostart,
  resolveStableNodePath
} = require('./autostart');

module.exports = {
  onInit(ctx) {
    ctx.provide('autostart', {
      status: () => getAutostartStatus({ label: ctx.pluginConfig.label }),
      kickstart: () => kickstartAutostart({ label: ctx.pluginConfig.label })
    });
  },

  onCheck(ctx) {
    const st = getAutostartStatus({ label: ctx.pluginConfig.label });
    return {
      ...st,
      stableNodePath: resolveStableNodePath()
    };
  },

  async onCommand(ctx, cmd, argv = []) {
    if (cmd !== 'autostart') return;
    const sub = argv[0] || 'status';
    const jsonFlag = argv.includes('--json');
    const i18nSvc = ctx.service('i18nCdp');
    const cdpPort = i18nSvc ? i18nSvc.getPort() : undefined;

    if (sub === 'enable') {
      const res = enableAutostart({
        label: ctx.pluginConfig.label,
        keepAlive: ctx.pluginConfig.keepAlive !== false,
        cdpPort
      });
      if (jsonFlag) {
        console.log(JSON.stringify(res, null, 2));
      } else {
        console.log(`✅ 已启用 macOS launchd 登录自启守护 (${res.label})`);
        console.log(`   Plist: ${res.plistPath}`);
        console.log(`   Node : ${res.nodePath}`);
      }
      return res;
    }

    if (sub === 'disable') {
      const res = disableAutostart({ label: ctx.pluginConfig.label });
      if (jsonFlag) {
        console.log(JSON.stringify(res, null, 2));
      } else {
        console.log(`✅ 已停用并移除 macOS launchd 登录自启守护 (${res.label})`);
      }
      return res;
    }

    if (sub === 'kickstart') {
      const res = kickstartAutostart({ label: ctx.pluginConfig.label });
      console.log(JSON.stringify(res, null, 2));
      return res;
    }

    const st = getAutostartStatus({ label: ctx.pluginConfig.label });
    if (jsonFlag) {
      console.log(JSON.stringify(st, null, 2));
    } else {
      console.log(`launchd 登录自启状态: ${st.enabled ? '已启用' : '未启用'}`);
      console.log(`Label: ${st.label}`);
      console.log(`Plist: ${st.plistPath}`);
      if (st.programArguments.length > 0) {
        console.log(`命令 : ${st.programArguments.join(' ')}`);
      }
    }
    return st;
  }
};
