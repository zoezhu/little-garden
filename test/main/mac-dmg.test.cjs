const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const asar = require('@electron/asar');
const { finished } = require('node:stream/promises');
const { parseArguments, buildMacDmg } = require('../../scripts/build/build-mac-dmg.cjs');

async function fixture(t, packagedVersion = '1.2.3') {
  const projectRoot = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'bloom-dmg-test-'))),
    appPath = path.join(projectRoot, 'artifacts/builds/v1.2.3/mac-arm64/一小株.app'),
    resources = path.join(appPath, 'Contents/Resources'),
    source = path.join(projectRoot, 'archive-input'),
    release = path.join(projectRoot, 'artifacts/releases/v1.2.3'),
    output = path.join(release, '一小株-1.2.3-mac-arm64.dmg');
  t.after(() => fs.rmSync(projectRoot, { recursive: true, force: true }));
  fs.mkdirSync(resources, { recursive: true });
  fs.mkdirSync(source);
  fs.writeFileSync(
    path.join(projectRoot, 'package.json'),
    JSON.stringify({ version: '1.2.3', build: { productName: '一小株' } }),
  );
  fs.writeFileSync(path.join(source, 'package.json'), JSON.stringify({ version: packagedVersion }));
  await finished(await asar.createPackage(source, path.join(resources, 'app.asar')));
  fs.writeFileSync(path.join(appPath, 'Contents/Info.plist'), 'fixture plist');
  return { projectRoot, appPath, release, output };
}

function nativeTools({ fail, architecture = 'arm64', detachRetry = false } = {}) {
  const calls = [];
  let stage;
  const run = (file, args, options) => {
    calls.push({ file, args, options });
    if (file.endsWith('/plutil')) return '一小株\n';
    if (file.endsWith('/lipo')) return architecture + '\n';
    if (file.endsWith('/codesign')) {
      assert.ok(fs.existsSync(args.at(-1)));
      if (fail === 'signature' && args.at(-1).includes('/mounted/'))
        throw Error('Mounted signature failed');
      return '';
    }
    if (file.endsWith('/ditto')) {
      fs.cpSync(args.at(-2), args.at(-1), { recursive: true });
      return '';
    }
    assert.equal(file, '/usr/bin/hdiutil');
    if (args[0] === 'create') {
      stage = args[args.indexOf('-srcfolder') + 1];
      fs.writeFileSync(args.at(-1), 'verified DMG fixture');
    } else if (args[0] === 'verify') {
      if (fail === 'verify') throw Error('Image verification failed');
    } else if (args[0] === 'attach') {
      const mount = args[args.indexOf('-mountpoint') + 1];
      for (const name of fs.readdirSync(stage)) {
        const from = path.join(stage, name),
          to = path.join(mount, name);
        if (fs.lstatSync(from).isSymbolicLink()) fs.symlinkSync(fs.readlinkSync(from), to);
        else fs.cpSync(from, to, { recursive: true });
      }
      if (fail === 'archive')
        fs.appendFileSync(path.join(mount, '一小株.app/Contents/Resources/app.asar'), 'tampered');
    } else if (args[0] === 'detach') {
      if (detachRetry && !args.includes('-force')) throw Error('Volume is busy');
      // hdiutil can remove the custom mount directory on detach.
      fs.rmSync(args.at(-1), { recursive: true });
    } else throw Error('Unexpected native tool command');
    return '';
  };
  return { run, calls };
}

test('DMG arguments accept only an explicit absolute application path', () => {
  assert.deepEqual(parseArguments([]), {});
  assert.deepEqual(parseArguments(['--app=/Applications/一小株.app']), {
    appPath: '/Applications/一小株.app',
  });
  for (const args of [['--app=relative.app'], ['--output=/tmp/result'], ['--app=/a', '--app=/b']])
    assert.throws(() => parseArguments(args));
});

test('a verified ULMO image is mounted read-only, detached and published in its version folder', async (t) => {
  const f = await fixture(t),
    tools = nativeTools(),
    original = fs.readFileSync(path.join(f.appPath, 'Contents/Resources/app.asar'));
  const result = buildMacDmg({ projectRoot: f.projectRoot, platform: 'darwin', run: tools.run });
  assert.equal(result.image, f.output);
  assert.equal(result.version, '1.2.3');
  assert.equal(result.format, 'ULMO');
  assert.ok(
    result.imageVerified && result.readOnlyMountVerified && result.mountedSignatureVerified,
  );
  assert.equal(result.bytes, fs.statSync(f.output).size);
  assert.equal(result.archiveSha256.length, 64);
  assert.equal(result.sha256.length, 64);
  const operations = tools.calls.map(({ file, args }) =>
    file.endsWith('/hdiutil') ? args[0] : path.basename(file),
  );
  assert.deepEqual(operations, [
    'plutil',
    'lipo',
    'codesign',
    'ditto',
    'create',
    'verify',
    'attach',
    'codesign',
    'detach',
  ]);
  const create = tools.calls.find((c) => c.args[0] === 'create'),
    attach = tools.calls.find((c) => c.args[0] === 'attach');
  assert.equal(create.args[create.args.indexOf('-format') + 1], 'ULMO');
  for (const option of ['-readonly', '-nobrowse', '-noautoopen'])
    assert.ok(attach.args.includes(option));
  assert.deepEqual(fs.readdirSync(f.release), [path.basename(f.output)]);
  assert.deepEqual(fs.readFileSync(path.join(f.appPath, 'Contents/Resources/app.asar')), original);
});

test('failed verification never replaces an existing installer or leaves temporary image contents', async (t) => {
  for (const fail of ['verify', 'archive', 'signature']) {
    const f = await fixture(t),
      tools = nativeTools({ fail });
    fs.mkdirSync(f.release, { recursive: true });
    fs.writeFileSync(f.output, 'previous good installer');
    assert.throws(
      () => buildMacDmg({ projectRoot: f.projectRoot, platform: 'darwin', run: tools.run }),
      /verification failed|archive differs|signature failed/,
    );
    assert.equal(fs.readFileSync(f.output, 'utf8'), 'previous good installer');
    assert.deepEqual(fs.readdirSync(f.release), [path.basename(f.output)]);
    if (fail !== 'verify') assert.ok(tools.calls.some((c) => c.args[0] === 'detach'));
  }
});

test('a busy installer volume is detached with a force retry before cleaning up', async (t) => {
  const f = await fixture(t),
    tools = nativeTools({ detachRetry: true });
  buildMacDmg({ projectRoot: f.projectRoot, platform: 'darwin', run: tools.run });
  assert.deepEqual(
    tools.calls.filter((c) => c.args[0] === 'detach').map((c) => c.args.includes('-force')),
    [false, true],
  );
  assert.deepEqual(fs.readdirSync(f.release), [path.basename(f.output)]);
});

test('wrong platform, version or architecture stops before copying or image creation', async (t) => {
  for (const [platform, version, architecture] of [
    ['linux', '1.2.3', 'arm64'],
    ['darwin', '1.0.0', 'arm64'],
    ['darwin', '1.2.3', 'x86_64'],
  ]) {
    const f = await fixture(t, version),
      tools = nativeTools({ architecture });
    assert.throws(() => buildMacDmg({ projectRoot: f.projectRoot, platform, run: tools.run }));
    assert.ok(!tools.calls.some((c) => c.file.endsWith('/ditto') || c.file.endsWith('/hdiutil')));
    assert.equal(fs.existsSync(f.release), false);
  }
});

test('release directory symlinks cannot redirect build output or cleanup outside the project', async (t) => {
  const f = await fixture(t),
    outside = fs.mkdtempSync(path.join(os.tmpdir(), 'bloom-dmg-outside-')),
    tools = nativeTools();
  t.after(() => fs.rmSync(outside, { recursive: true }));
  fs.symlinkSync(outside, path.join(f.projectRoot, 'artifacts/releases'), 'dir');
  assert.throws(() =>
    buildMacDmg({ projectRoot: f.projectRoot, platform: 'darwin', run: tools.run }),
  );
  assert.deepEqual(fs.readdirSync(outside), []);
  assert.ok(fs.existsSync(f.appPath));
  assert.ok(!tools.calls.some((c) => c.file.endsWith('/ditto') || c.file.endsWith('/hdiutil')));
});
