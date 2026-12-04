#!/usr/bin/env node
'use strict';

const { LauncherKernel, CRASH_DIR } = require('../kernel/runtime');
const { sanitizeUserConfig, USER_CONFIG_PATH } = require('../kernel/config');
const { handleFatalError } = require('../kernel/recovery');

function parseGlobalFlags(rawArgv) {
  const patchFiles = [];
  let safeMode = false;
  const positional = [];

  for (let i = 0; i < rawArgv.length; i++) {
    const tok = rawArgv[i];
    if (tok === '--safe-mode') {
      safeMode = true;
    } else if (tok === '--patch' && rawArgv[i + 1]) {
      patchFiles.push(rawArgv[++i]);
    } else if (tok.startsWith('--patch=')) {
      patchFiles.push(tok.slice('--patch='.length));
    } else {
      positional.push(tok);
    }
  }

  return { patchFiles, safeMode, positional };
}

async function main() {
  const { patchFiles, safeMode, positional } = parseGlobalFlags(process.argv.slice(2));
  const cmd = positional[0];

  if (cmd === 'sanitize-config') {
    const res = sanitizeUserConfig(USER_CONFIG_PATH);
    console.log(JSON.stringify(res, null, 2));
    return;
  }

  const kernel = new LauncherKernel({ patchFiles, safeMode });

  if (cmd === '--check' || cmd === 'check') {
    const report = await kernel.runCheck();
    console.log(JSON.stringify(report, null, 2));
    return;
  }

  if (cmd === 'dump-config' || cmd === '--dump-config') {
    console.log(JSON.stringify(kernel.dumpConfig(), null, 2));
    return;
  }

  if (cmd === 'plugins' || cmd === '--plugins') {
    await kernel.init();
    const list = kernel.plugins.map((p) => ({
      id: p.meta.id,
      name: p.meta.name,
      version: p.meta.version,
      status: p.status,
      enabled: p.enabled,
      required: p.meta.required,
      provides: p.meta.provides,
      inject: p.meta.inject,
      optionalInject: p.meta.optionalInject,
      platforms: p.meta.platforms,
      engines: p.meta.engines,
      origin: p.meta.origin,
      commands: p.meta.commands,
      error: p.error
    }));
    console.log(JSON.stringify(list, null, 2));
    return;
  }

  if (cmd && !cmd.startsWith('-')) {
    await kernel.runCommand(cmd, positional.slice(1));
    return;
  }

  await kernel.launch();
}

main().catch((err) => {
  handleFatalError(err, {
    crashDir: CRASH_DIR,
    context: { argv: process.argv.slice(2) }
  });
  process.exit(1);
});
