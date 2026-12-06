#!/usr/bin/env node
'use strict';

const { LauncherKernel, CRASH_DIR, parseLauncherCliFlags } = require('../kernel/runtime');
const { sanitizeUserConfig, USER_CONFIG_PATH } = require('../kernel/config');
const { handleFatalError } = require('../kernel/recovery');

async function main() {
  const { patchFiles, safeMode, relaunchBare, positional } = parseLauncherCliFlags(
    process.argv.slice(2)
  );
  const cmd = positional[0];

  if (cmd === 'sanitize-config') {
    const res = sanitizeUserConfig(USER_CONFIG_PATH);
    console.log(JSON.stringify(res, null, 2));
    return;
  }

  const kernel = new LauncherKernel({
    patchFiles,
    safeMode,
    nonInteractiveRestart: relaunchBare
  });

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

if (require.main === module) {
  main().catch((err) => {
    handleFatalError(err, {
      crashDir: CRASH_DIR,
      context: { argv: process.argv.slice(2) }
    });
    process.exit(1);
  });
}

module.exports = { main };
