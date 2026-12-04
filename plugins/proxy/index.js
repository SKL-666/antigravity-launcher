'use strict';

const { resolveProxy } = require('./proxy');

module.exports = {
  onInit(ctx) {
    const proxyInfo = resolveProxy(ctx.pluginConfig);
    ctx.provide('proxy', {
      info: proxyInfo,
      getPrimaryUrl: () => proxyInfo.httpsProxy || proxyInfo.httpProxy || proxyInfo.allProxy || ''
    });
    ctx.log(
      'INFO',
      `代理决策: source=${proxyInfo.source}, HTTP=${proxyInfo.httpProxy || '(none)'}, ALL=${proxyInfo.allProxy || '(none)'}`
    );
  },

  onEnvBuild(ctx, { env }) {
    const proxySvc = ctx.service('proxy');
    const proxyInfo = proxySvc ? proxySvc.info : resolveProxy(ctx.pluginConfig);
    Object.assign(env, proxyInfo.env);
  },

  onArgsBuild(ctx, { args }) {
    const proxySvc = ctx.service('proxy');
    const proxyInfo = proxySvc ? proxySvc.info : resolveProxy(ctx.pluginConfig);
    args.push(...proxyInfo.chromiumArgs);
  },

  onCheck(ctx) {
    const proxySvc = ctx.service('proxy');
    const proxyInfo = proxySvc ? proxySvc.info : resolveProxy(ctx.pluginConfig);
    return {
      source: proxyInfo.source,
      httpProxy: proxyInfo.httpProxy,
      httpsProxy: proxyInfo.httpsProxy,
      allProxy: proxyInfo.allProxy,
      noProxy: proxyInfo.noProxy
    };
  }
};
