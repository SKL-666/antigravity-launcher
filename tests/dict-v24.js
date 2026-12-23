'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const {
  BUNDLED_VENDOR_DIR, CACHE_FILE, REVIEWED, resolveVendorDir, loadVendor, parseDictionary, gitBlob
} = require('../plugins/i18n-cdp/vendor');
const { runUpdateDict } = require('../plugins/i18n-cdp/update-dict');

module.exports = async function testDictionaryUpdates() {
  const userDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-dict-'));
  try {
    const bundled = loadVendor(BUNDLED_VENDOR_DIR);
    assert.strictEqual(Object.keys(bundled.dictionary).length, 6887);
    const source = fs.readFileSync(path.join(BUNDLED_VENDOR_DIR, 'dictionary.js'), 'utf8');
    assert.strictEqual(gitBlob(source), REVIEWED.dictionaryId);
    for (const [file, key] of [['build-injection.js', 'builder'], ['dom-translator.js', 'translator'], ['LICENSE', 'license']]) {
      assert.strictEqual(gitBlob(fs.readFileSync(path.join(BUNDLED_VENDOR_DIR, file), 'utf8')), REVIEWED[key]);
    }
    assert.strictEqual(JSON.parse(fs.readFileSync(path.join(BUNDLED_VENDOR_DIR, 'package.json'))).version, REVIEWED.version);
    const data = source.replace('"File": "文件"', '"File": "文件选项"').replace('\n};', ',\n};');
    assert.strictEqual(parseDictionary(data).dictionary.File, '文件选项');
    assert.throws(() => parseDictionary(data + '\nthrow Error("unexpected code")'));
    assert.throws(() => parseDictionary(source.replace('"File":', '"__proto__":')));
    assert.throws(() => parseDictionary(source.replace('"文件"', '4')));

    // The previous launcher stored whole modules. No user JS may be loaded, even
    // if the old package declares the same or a newer version.
    for (const file of ['dictionary.js', 'build-injection.js', 'dom-translator.js']) {
      fs.writeFileSync(path.join(userDir, file), 'throw Error("untrusted legacy code")');
    }
    fs.writeFileSync(path.join(userDir, 'package.json'), '{"version":"2.42.0"}');
    assert.strictEqual(resolveVendorDir(userDir).source, 'bundled');
    let revision = 'a'.repeat(40);
    let pkg = JSON.stringify({ version: '2.42.0', license: 'MIT' });
    let raw = data;
    let dictionaryId = gitBlob(data);
    let date = '2026-12-22T00:00:00Z';
    const fetchText = url => {
      if (url.endsWith('/commits/master')) return JSON.stringify({ sha: revision, commit: { committer: { date } } });
      if (url.endsWith('/git/trees/' + revision + '?recursive=1')) {
        return JSON.stringify({ sha: revision, tree: [
          { path: 'LICENSE', sha: REVIEWED.license },
          { path: 'src/build-injection.js', sha: REVIEWED.builder },
          { path: 'src/dom-translator.js', sha: 'c'.repeat(40) },
          { path: 'package.json', sha: gitBlob(pkg) },
          { path: 'src/dictionary.js', sha: dictionaryId }
        ] });
      }
      assert.ok(url.includes(revision));
      if (url.endsWith('/package.json')) return pkg;
      if (url.endsWith('/src/dictionary.js')) return raw;
      throw Error('Unexpected request: ' + url);
    };
    const options = { userDir, fetchText, quiet: true };
    const cachePath = path.join(userDir, CACHE_FILE);
    const check = await runUpdateDict({ ...options, checkOnly: true });
    assert.ok(check.hasUpdate && check.enginePending && !check.updated);
    assert.ok(!fs.existsSync(cachePath));
    const result = await runUpdateDict(options);
    assert.ok(result.updated && result.enginePending);
    assert.strictEqual(loadVendor(userDir).dictionary.File, '文件选项');
    assert.strictEqual(resolveVendorDir(userDir).revision, revision);
    assert.strictEqual((await runUpdateDict(options)).hasUpdate, false);
    const previous = fs.readFileSync(cachePath);
    await assert.rejects(runUpdateDict({ ...options, fetchText: () => { throw Error('offline'); } }), /offline/);
    revision = 'b'.repeat(40);
    dictionaryId = gitBlob(source);
    date = '2026-12-20T00:00:00Z';
    assert.ok((await runUpdateDict(options)).stale);
    date = '2026-12-23T00:00:00Z';
    pkg = JSON.stringify({ version: '2.41.0', license: 'MIT' });
    assert.ok((await runUpdateDict(options)).stale);
    pkg = JSON.stringify({ version: '2.43.0', license: 'MIT' });
    raw = 'malformed';
    await assert.rejects(runUpdateDict(options), /校验/);
    dictionaryId = gitBlob(raw);
    await assert.rejects(runUpdateDict(options), /词库结构/);
    assert.deepStrictEqual(fs.readFileSync(cachePath), previous);
    fs.writeFileSync(cachePath, '{');
    assert.strictEqual(resolveVendorDir(userDir).source, 'bundled');
    assert.strictEqual(loadVendor(userDir).dictionary.File, '文件');
  } finally {
    fs.rmSync(userDir, { recursive: true, force: true });
  }
};
