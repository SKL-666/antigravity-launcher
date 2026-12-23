'use strict';

const assert = require('assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');
const { createRequire } = require('module');

// Stub the updater's imports only. No calls to real agy, hdiutil, curl, or codesign.
module.exports = async function testAppUpdaterV24() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-v24-'));
  const app = path.join(dir, 'Antigravity.app');
  const cli = path.join(dir, '.local/bin/agy');
  const dmg = path.join(dir, 'update.dmg');
  const plist = p => path.join(p, 'Contents/Info.plist');
  const writeVersion = (p, v) => {
    fs.mkdirSync(path.dirname(plist(p)), { recursive: true });
    fs.writeFileSync(plist(p), v);
  };
  let currentCli = '1.6.2', afterUpdate = '1.6.3', cliUpdates = 0;
  let manifest = '1.6.3', changelog, signed = true, packageVersion = '2.43.0';
  let quits = 0, failSwap = false;
  const events = [];
  function exec(file, args) {
    const url = args.at(-1);
    switch (file) {
      case '/usr/bin/curl':
        if (url.includes('/manifests/') && manifest) return JSON.stringify({ version: manifest });
        if (url.endsWith('changelog.md') && changelog) return '## Antigravity CLI\n### [v' + changelog + ']';
        throw Error('offline');
      case '/usr/bin/which': throw Error('not found');
      case '/usr/bin/defaults': return fs.readFileSync(args[1], 'utf8');
      case cli:
        if (args[0] === '--version') return currentCli;
        assert.equal(args[0], 'update');
        cliUpdates++;
        currentCli = afterUpdate;
        return 'Done';
      case '/usr/bin/hdiutil':
        if (args[0] === 'attach') {
          assert.ok(args.includes('-readonly'));
          writeVersion(path.join(args[args.indexOf('-mountpoint') + 1], 'Antigravity.app'), packageVersion);
        }
        return '';
      case '/usr/bin/codesign':
        events.push('verify');
        for (const required of ['--strict','--deep','anchor apple generic','com.google.antigravity','EQHXZ8M8AV']) {
          assert.ok(args.join(' ').includes(required));
        }
        if (!signed) throw Error('bad signature');
        return '';
      case '/usr/bin/ditto': fs.cpSync(args[0], args[1], { recursive: true }); return '';
      default: throw Error('Unexpected command ' + file);
    }
  }

  try {
    fs.mkdirSync(path.dirname(cli), { recursive: true });
    fs.writeFileSync(cli, '');
    fs.writeFileSync(dmg, '');
    writeVersion(app, '2.42.0');
    const source = require.resolve('../plugins/app-updater/updater');
    const load = createRequire(source);
    const mod = { exports: {} };
    vm.compileFunction(fs.readFileSync(source, 'utf8'), ['module','require'])(mod, id => {
      if (id === 'child_process') return { execFileSync: exec };
      if (id === 'os') return { homedir: () => dir, tmpdir: () => dir };
      if (id === 'fs') return {
        ...fs,
        existsSync: p => p.startsWith(dir) && fs.existsSync(p),
        renameSync(from, to) {
          if (failSwap && to === app && path.basename(from) === 'Antigravity.app') throw Error('swap failed');
          fs.renameSync(from, to);
        }
      };
      return load(id);
    });
    const u = mod.exports;
    const check = () => u.checkAppUpdates({ appPath: app, downloadsDir: dir });
    const info = check();
    assert.equal(info.cli.status, 'update-available');
    assert.equal(info.desktop.status, 'check-failed');
    assert.doesNotMatch(u.formatUpdateStatus(info.desktop), /已是最新/);
    manifest = null;
    assert.equal(check().cli.status, 'check-failed');
    changelog = '1.5.30';
    assert.equal(check().cli.source, 'changelog-fallback');
    assert.equal(check().cli.status, 'source-behind');
    changelog = currentCli;
    assert.equal(check().cli.status, 'fallback');
    assert.doesNotMatch(u.formatUpdateStatus(check().cli), /已是最新/);
    manifest = currentCli;
    assert.equal(check().cli.status, 'up-to-date');
    assert.equal(u.updateAgyCli(cli, null, '1.6.3').newVersion, '1.6.3');
    assert.equal(u.updateAgyCli(cli, null, '1.6.3').skipped, true);
    assert.equal(cliUpdates, 1);
    assert.throws(() => u.updateAgyCli(cli, null, '1.6.4'), /1\.6\.4/);
    afterUpdate = 'unavailable';
    assert.throws(() => u.updateAgyCli(cli, null, '1.6.4'), /1\.6\.4/);
    assert.equal(check().cli.status, 'unknown-local');
    fs.unlinkSync(cli);
    assert.equal(check().cli.status, 'not-installed');

    const install = (close = async () => { quits++; events.push('quit'); return true; }) =>
      u.installDesktopDmg(dmg, app, '2.43.0', close);
    signed = false;
    await assert.rejects(install(), /signature|签名/);
    signed = true;
    packageVersion = '2.41.0';
    await assert.rejects(install(), /版本/);
    assert.equal(quits, 0);
    packageVersion = '2.43.0';
    assert.equal((await install(async () => false)).pending, true);
    assert.equal(u.getLocalDesktopVersion(app), '2.42.0');
    // A concurrent Squirrel update can finish during quit.
    await assert.rejects(install(async () => { writeVersion(app, '2.44.0'); return true; }), /版本/);
    assert.equal(u.getLocalDesktopVersion(app), '2.44.0');
    writeVersion(app, '2.42.0');
    failSwap = true;
    await assert.rejects(install(), /swap failed/);
    assert.equal(u.getLocalDesktopVersion(app), '2.42.0');
    failSwap = false;
    events.length = 0;
    assert.equal((await install()).installedVersion, '2.43.0');
    assert.ok(events.indexOf('verify') >= 0 && events.indexOf('verify') < events.indexOf('quit'));
    assert.equal(u.getLocalDesktopVersion(app), '2.43.0');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
};
