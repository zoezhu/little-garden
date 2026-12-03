const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const asar = require('@electron/asar');
const { finished } = require('node:stream/promises');
const { protectAssets } = require('../fixtures/protected-package.cjs');
const {
  parseArguments,
  deploymentConfig,
  installedVersion,
  createDeploymentPaths,
  journal,
  preservation,
  ensureLifecycle,
  main,
  comparePlantSources,
  validateBundle,
} = require('../../scripts/deploy/deploy-local.cjs');
const {
  artworkFile,
  readArtwork,
  plantSources,
  runtimeAssets,
} = require('../../scripts/lib/artwork-files.cjs');

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bloom-deploy-test-'));
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ version: '1.2.3' }));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

test('deployment arguments use package version by default and accept only explicit safe overrides', (t) => {
  const root = fixture(t);
  assert.deepEqual(parseArguments(['--check'], root), { mode: '--check', version: '1.2.3' });
  assert.deepEqual(
    parseArguments(['--deploy', '--version=2.0.0-rc.1', '--lifecycle', '/custom/helper'], root),
    { mode: '--deploy', version: '2.0.0-rc.1', lifecycle: '/custom/helper' },
  );
  for (const args of [
    [],
    ['--check', '--deploy'],
    ['--check', '--from', 'release-old'],
    ['--check', '--version', '../outside'],
    ['--check', '--version'],
    ['--check', '--version', '1.2.3', '--version=2.0.0'],
    ['--check', '--lifecycle=relative/helper'],
  ])
    assert.throws(() => parseArguments(args, root), undefined, JSON.stringify(args));
});

test('deployment paths separate the selected build and release from the stable active application', (t) => {
  const root = fixture(t),
    config = deploymentConfig({ version: '2.0.0' }, root);
  assert.equal(config.incoming, path.join(root, 'artifacts/builds/v2.0.0/mac-arm64/一小株.app'));
  assert.equal(config.active, path.join(root, 'release/mac-arm64/一小株.app'));
  assert.equal(config.releaseRoot, path.join(root, 'artifacts/releases/v2.0.0'));
  assert.deepEqual(fs.readdirSync(root), ['package.json'], 'resolving paths performs no writes');
});

test('the replaced version is read from the installed application archive, not the new project', async (t) => {
  const root = fixture(t),
    source = path.join(root, 'old-package'),
    bundle = path.join(root, 'old.app'),
    resources = path.join(bundle, 'Contents/Resources');
  fs.mkdirSync(source);
  fs.mkdirSync(resources, { recursive: true });
  fs.writeFileSync(path.join(source, 'package.json'), JSON.stringify({ version: '0.1.0' }));
  await finished(await asar.createPackage(source, path.join(resources, 'app.asar')));
  assert.equal(installedVersion(bundle, root), '0.1.0');
});

test('old-version backups and new-version journals remain independent even at the same timestamp', (t) => {
  const root = fixture(t),
    config = deploymentConfig({ version: '1.2.3' }, root);
  t.mock.method(Date, 'now', () => 1700000000000);
  const first = createDeploymentPaths(config, '0.1.0'),
    second = createDeploymentPaths(config, '0.1.0');
  assert.notEqual(first.backup, second.backup);
  assert.notEqual(first.journalPath, second.journalPath);
  assert.equal(path.dirname(first.backup), path.join(root, 'artifacts/backups/v0.1.0'));
  assert.match(path.basename(first.backup), /^1700000000000-[A-Za-z0-9]+$/);
  assert.equal(
    path.dirname(first.journalPath),
    path.join(root, 'artifacts/releases/v1.2.3/deployments'),
  );
  const report = { ...first, status: 'backed-up', previousVersion: '0.1.0', version: '1.2.3' };
  journal(report);
  report.status = 'deployed';
  journal(report);
  fs.rmSync(first.backup, { recursive: true });
  assert.deepEqual(JSON.parse(fs.readFileSync(first.journalPath, 'utf8')), report);
  assert.equal(fs.existsSync(first.journalPath + '.tmp'), false);
});

test('deployment output directories cannot redirect backups through a symlink', (t) => {
  const root = fixture(t),
    config = deploymentConfig({ version: '1.2.3' }, root),
    outside = fs.mkdtempSync(path.join(os.tmpdir(), 'bloom-deploy-outside-'));
  t.after(() => fs.rmSync(outside, { recursive: true, force: true }));
  fs.symlinkSync(outside, path.join(root, 'artifacts'), 'dir');
  assert.throws(() => createDeploymentPaths(config, '0.1.0'), /inside this project/);
  assert.equal(fs.existsSync(path.join(outside, 'backups/v0.1.0/garden.json')), false);
});

test('check mode validates the fixed incoming bundle without compiling, deploying or reading a garden', async (t) => {
  const root = fixture(t),
    messages = [];
  let validated = 0;
  await main(['--check'], {
    projectRoot: root,
    validate(configuration) {
      validated++;
      assert.equal(configuration.version, '1.2.3');
      assert.equal(
        configuration.incoming,
        path.join(root, 'artifacts/builds/v1.2.3/mac-arm64/一小株.app'),
      );
      return {
        previousVersion: '0.1.0',
        sourceFiles: [1],
        paintedPots: [1, 2],
        unchangedPlantSources: [1],
        archiveSha256: 'fixture',
      };
    },
    deployApplication() {
      assert.fail('check must not deploy');
    },
    log(message) {
      messages.push(JSON.parse(message));
    },
  });
  assert.equal(validated, 1);
  assert.equal(messages[0].status, 'preflight-passed');
  assert.equal(messages[0].previousVersion, '0.1.0');
  assert.deepEqual(fs.readdirSync(root), ['package.json']);
});

test('lifecycle compiler caches only a matching source and executable and never calls the real compiler in tests', (t) => {
  const root = fixture(t),
    source = path.join(root, 'scripts/deploy/mac-lifecycle.swift'),
    config = deploymentConfig({ version: '1.2.3' }, root),
    calls = [];
  fs.mkdirSync(path.dirname(source), { recursive: true });
  fs.writeFileSync(source, 'first source');
  const compile = (command, args) => {
    calls.push({ command, args });
    assert.equal(command, '/usr/bin/xcrun');
    assert.deepEqual(args.slice(0, 3), ['swiftc', source, '-o']);
    fs.writeFileSync(args[3], 'fixture executable ' + calls.length);
  };
  const executable = ensureLifecycle(config, compile);
  assert.equal(executable, path.join(root, 'artifacts/tools/mac-lifecycle'));
  assert.equal(ensureLifecycle(config, compile), executable);
  assert.equal(calls.length, 1);
  fs.writeFileSync(source, 'updated source');
  assert.equal(ensureLifecycle(config, compile), executable);
  assert.equal(calls.length, 2);
  fs.writeFileSync(executable, 'unexpected binary');
  ensureLifecycle(config, compile);
  assert.equal(calls.length, 3);
  fs.writeFileSync(source, 'another source');
  assert.throws(
    () =>
      ensureLifecycle(config, () => {
        throw Error('compiler failed');
      }),
    /compiler failed/,
  );
  assert.equal(fs.readFileSync(executable, 'utf8'), 'fixture executable 3');
  assert.deepEqual(fs.readdirSync(path.dirname(executable)).sort(), [
    'mac-lifecycle',
    'mac-lifecycle.json',
  ]);
});

test('an explicit lifecycle executable bypasses compilation', (t) => {
  const root = fixture(t),
    executable = path.join(root, 'custom-lifecycle');
  fs.writeFileSync(executable, 'fixture', { mode: 0o755 });
  assert.equal(
    ensureLifecycle({ projectRoot: root, lifecycle: executable }, () => assert.fail()),
    executable,
  );
  assert.equal(fs.existsSync(path.join(root, 'artifacts')), false);
});

function gardenFixture() {
  return {
    version: 2,
    activeFlowerId: 'first',
    settings: { size: 160 },
    flowers: [
      {
        id: 'first',
        settings: { pot: 'clay' },
        position: { x: 10, y: 20 },
        flower: {
          kind: 'tulip',
          name: '小香',
          planted: 1,
          naming: { assigned: true, changes: 0 },
          growth: 10,
          together: 4,
        },
      },
    ],
    book: {
      entries: [
        {
          id: 'first',
          events: [{ id: 'first:1', stage: 'rooting', at: 1, snapshot: { growth: 0 } }],
        },
      ],
    },
  };
}

test('preservation accepts only the declared display defaults when upgrading older saves', () => {
  const before = gardenFixture(),
    after = structuredClone(before);
  after.settings.transparency = 0;
  after.settings.facing = 'auto';
  after.flowers[0].settings.transparency = 0;
  after.flowers[0].settings.facing = 'auto';
  assert.equal(preservation(before, after).identitySettingsNamingGrowthBookPreserved, true);
  after.flowers[0].settings.facing = 'left';
  assert.throws(() => preservation(before, after), /Plant settings changed/);
  after.flowers[0].settings.facing = 'auto';
  after.flowers[0].settings.transparency = 50;
  assert.throws(() => preservation(before, after), /Plant settings changed/);
  before.flowers[0].settings.transparency = 50;
  assert.equal(preservation(before, after).identitySettingsNamingGrowthBookPreserved, true);
  after.flowers[0].settings.transparency = 0;
  assert.throws(() => preservation(before, after), /Plant settings changed/);
});

test('preservation permits forward growth and appended stages while rejecting changed identities or lost history', () => {
  const before = gardenFixture(),
    after = structuredClone(before);
  after.flowers[0].flower.growth++;
  after.flowers[0].flower.together++;
  after.flowers[0].position.x++;
  after.book.entries[0].events.push({ id: 'first:2', stage: 'sprouting' });
  assert.deepEqual(preservation(before, after), {
    identitySettingsNamingGrowthBookPreserved: true,
    positionChanges: ['first'],
  });
  for (const mutate of [
    (value) => {
      value.flowers[0].flower.name = 'changed';
    },
    (value) => {
      value.flowers[0].settings.pot = 'soil';
    },
    (value) => {
      value.flowers[0].flower.growth = 0;
    },
    (value) => {
      value.book.entries = [];
    },
    (value) => {
      value.book.entries[0].events = [];
    },
    (value) => {
      value.book.entries[0].events[0].snapshot.growth = 9;
    },
  ]) {
    const changed = structuredClone(before);
    mutate(changed);
    assert.throws(() => preservation(before, changed));
  }
});

function legacyPlantPath(id) {
  const [kind, stage] = id.split('/');
  return stage === 'atlas'
    ? `assets/motion/${kind}-v1.png`
    : `assets/expansion-v1/stills/${kind}-${stage}.png`;
}

async function artworkBundle(
  root,
  name,
  { artwork = readArtwork(), version = '1.0.2', legacy = false, mutate } = {},
) {
  const source = path.join(root, name + '-source'),
    bundle = path.join(root, name + '.app');
  const write = (file, content) => {
    const target = path.join(source, file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, content);
  };
  write('package.json', JSON.stringify({ version }));
  if (!legacy) write(artworkFile, JSON.stringify(artwork));
  for (const item of plantSources(artwork)) {
    write(
      legacy ? legacyPlantPath(item.id) : item.path,
      Buffer.from(`unchanged painting: ${item.id}`),
    );
  }
  mutate?.(source, write);
  const resources = path.join(bundle, 'Contents/Resources');
  fs.mkdirSync(resources, { recursive: true });
  await finished(await asar.createPackage(source, path.join(resources, 'app.asar')));
  return bundle;
}

test('deployment preserves legacy paintings while accepting new species', async (t) => {
  const root = fixture(t);
  const active = await artworkBundle(root, 'legacy', { legacy: true, version: '1.0.1' });
  const incoming = await artworkBundle(root, 'incoming');
  const checks = comparePlantSources({ active, incoming });
  assert.equal(checks.length, plantSources(readArtwork()).length);
  assert.equal(checks.filter((item) => !item.added).length, 24);
  assert.ok(
    checks
      .filter((item) => !item.added)
      .every((item) => item.previousPath === legacyPlantPath(item.id)),
  );
  const added = checks.filter((item) => item.added);
  assert.equal(added.length, plantSources(readArtwork()).length - 24);
  assert.deepEqual(
    added.filter((item) => item.id.endsWith('/sequence')).map((item) => item.id),
    Object.keys(readArtwork().sequences)
      .sort()
      .map((kind) => `${kind}/sequence`),
  );
  assert.ok(checks.every((item) => item.path !== item.previousPath));
  assert.ok(checks.every((item) => /^[a-f0-9]{64}$/.test(item.sha256)));
});

test('manifested packages compare stable plant identities across later path changes', async (t) => {
  const root = fixture(t),
    previousArtwork = readArtwork();
  for (const kind of Object.keys(previousArtwork.atlases))
    previousArtwork.atlases[kind] = `assets/previous/${kind}.png`;
  for (const [kind, stages] of Object.entries(previousArtwork.stills))
    for (const stage of Object.keys(stages)) stages[stage] = `assets/previous/${kind}-${stage}.png`;
  for (const [kind, sequence] of Object.entries(previousArtwork.sequences))
    sequence.file = `assets/previous/${kind}-sequence.png`;
  const active = await artworkBundle(root, 'previous-manifest', { artwork: previousArtwork });
  const incoming = await artworkBundle(root, 'new-manifest', { version: '1.0.3' });
  const checks = comparePlantSources({ active, incoming });
  assert.equal(checks.length, plantSources(readArtwork()).length);
  assert.ok(checks.every((item) => item.previousPath.startsWith('assets/previous/')));
});

test('deployment preserves original painting bytes across plaintext and encrypted releases', async (t) => {
  const root = fixture(t),
    artwork = readArtwork(),
    paths = plantSources(artwork).map((item) => item.path),
    encrypt = (source) => protectAssets(source, artwork, paths);
  const active = await artworkBundle(root, 'plain'),
    incoming = await artworkBundle(root, 'protected', { mutate: encrypt }),
    second = await artworkBundle(root, 'protected-again', { mutate: encrypt });
  for (const pair of [
    { active, incoming },
    { active: incoming, incoming: second },
  ]) {
    const checked = comparePlantSources(pair);
    assert.equal(checked.length, plantSources(readArtwork()).length);
    assert.ok(checked.every((item) => /^[a-f0-9]{64}$/.test(item.sha256)));
  }
});

test('a missing or modified legacy painting is never skipped or replaced by a guessed new path', async (t) => {
  const root = fixture(t),
    incoming = await artworkBundle(root, 'incoming');
  const id = 'rose/bloom',
    file = legacyPlantPath(id);
  for (const [name, mutate, error] of [
    [
      'missing',
      (source, write) => {
        fs.rmSync(path.join(source, file));
        write(readArtwork().stills.rose.bloom, `unchanged painting: ${id}`);
      },
      /Missing\/unreadable archive member assets\/expansion-v1\/stills\/rose-bloom.png/,
    ],
    [
      'changed',
      (_source, write) => write(file, 'changed painting'),
      /Original plant changed.*rose\/bloom/,
    ],
  ]) {
    const active = await artworkBundle(root, name, { legacy: true, version: '1.0.1', mutate });
    assert.throws(() => comparePlantSources({ active, incoming }), error);
  }
});

test('new versions cannot silently fall back when their manifest is missing or malformed', async (t) => {
  const root = fixture(t),
    incoming = await artworkBundle(root, 'incoming');
  const missing = await artworkBundle(root, 'unknown-version', { legacy: true, version: '1.0.2' });
  assert.throws(
    () => comparePlantSources({ active: missing, incoming }),
    /Missing artwork manifest for installed version 1.0.2/,
  );
  const malformed = await artworkBundle(root, 'malformed', {
    version: '1.0.1',
    mutate(_source, write) {
      write(artworkFile, '{broken json');
    },
  });
  assert.throws(() => comparePlantSources({ active: malformed, incoming }), SyntaxError);
});

test('missing plant identities and swapped stage assignments are rejected even with valid manifests', async (t) => {
  const root = fixture(t),
    incoming = await artworkBundle(root, 'incoming');
  const missing = await artworkBundle(root, 'missing-identity', {
    mutate(_source, write) {
      const artwork = readArtwork();
      delete artwork.stills.rose;
      write(artworkFile, JSON.stringify(artwork));
    },
  });
  assert.throws(
    () => comparePlantSources({ active: incoming, incoming: missing }),
    /Plant source identities mismatch/,
  );
  const swapped = await artworkBundle(root, 'swapped-stages', {
    mutate(_source, write) {
      const artwork = readArtwork();
      [artwork.stills.rose.seedling, artwork.stills.rose.bud] = [
        artwork.stills.rose.bud,
        artwork.stills.rose.seedling,
      ];
      write(artworkFile, JSON.stringify(artwork));
    },
  });
  assert.throws(
    () => comparePlantSources({ active: swapped, incoming }),
    /Original plant changed.*rose\//,
  );
});

test('deployment uses the shared complete asset check before any native signing or process operation', async (t) => {
  const root = fixture(t),
    artwork = readArtwork(),
    config = deploymentConfig({ version: '1.2.3' }, root);
  const write = (base, file, content) => {
    const target = path.join(base, file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, content);
  };
  write(root, artworkFile, JSON.stringify(artwork));
  write(root, 'src/main/app.cjs', 'test fixture');
  write(root, 'LICENSE', 'Noncommercial fixture license.\n');
  for (const file of runtimeAssets(artwork)) write(root, file, 'fixture: ' + file);
  const oldBundle = await artworkBundle(root, 'legacy', { version: '1.0.1', legacy: true });
  fs.mkdirSync(path.dirname(config.active), { recursive: true });
  fs.renameSync(oldBundle, config.active);
  const packed = path.join(root, 'incoming-source');
  fs.mkdirSync(packed);
  for (const entry of ['src', 'assets', 'package.json', 'LICENSE'])
    fs.cpSync(path.join(root, entry), path.join(packed, entry), { recursive: true });
  fs.rmSync(path.join(packed, artwork.overviewVideo));
  const archive = path.join(config.incoming, 'Contents/Resources/app.asar');
  fs.mkdirSync(path.dirname(archive), { recursive: true });
  await finished(await asar.createPackage(packed, archive));
  assert.throws(
    () => validateBundle(config),
    /Runtime assets mismatch: missing \[assets\/previews\/plant-overview.mp4\]/,
  );
});
