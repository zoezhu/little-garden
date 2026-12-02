const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const manifest = require('../../package.json');
const entry = path.resolve(__dirname, '../..', manifest.main);
const source = fs.readFileSync(entry, 'utf8');

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'little-garden-profile-')),
    appData = path.join(root, 'application-data'),
    temporary = path.join(root, 'temporary');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(appData);
  fs.mkdirSync(temporary);
  return {
    root,
    appData,
    temporary,
    legacy: path.join(appData, 'bloom-desktop'),
    renamed: path.join(appData, 'little-garden'),
    custom: path.join(root, 'custom-profile'),
  };
}

function saveFixture(directory, id) {
  fs.mkdirSync(directory, { recursive: true });
  const bytes = JSON.stringify({ flowers: [{ id }], book: { entries: [{ id }] } }) + '\n';
  fs.writeFileSync(path.join(directory, 'garden.json'), bytes);
  return bytes;
}

function launch(f, { smoke = false, custom = false } = {}) {
  const paths = {
      appData: f.appData,
      temp: f.temporary,
      userData: custom ? f.custom : f.renamed,
      sessionData: f.renamed,
    },
    loaded = [];
  const app = {
    commandLine: { hasSwitch: (name) => name === 'user-data-dir' && custom },
    getPath(name) {
      assert.ok(Object.hasOwn(paths, name), `Unexpected path request: ${name}`);
      return paths[name];
    },
    setPath(name, value) {
      assert.ok(['userData', 'sessionData'].includes(name));
      assert.ok(value.startsWith(f.root + path.sep), 'Profiles must remain inside the fixture');
      assert.ok(fs.statSync(value).isDirectory(), 'Create the profile before configuring Electron');
      paths[name] = value;
    },
  };
  vm.runInNewContext(
    source,
    {
      process: { argv: smoke ? ['electron', '.', '--smoke'] : ['electron', '.'] },
      require(name) {
        if (name === 'electron') return { app };
        if (name === 'node:fs') return fs;
        if (name === 'node:path') return path;
        assert.equal(name, './app.cjs');
        // Observe the paths at the instant the real application would start,
        // before it acquires its instance lock or reads the garden.
        const file = path.join(paths.userData, 'garden.json');
        loaded.push({
          userData: paths.userData,
          sessionData: paths.sessionData,
          garden: fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null,
        });
        return {};
      },
    },
    { filename: entry },
  );
  assert.equal(loaded.length, 1);
  return loaded[0];
}

test('renamed app reads the existing garden and fixes both paths before application startup', (t) => {
  const f = fixture(t),
    previous = saveFixture(f.legacy, 'existing-flower'),
    unrelated = saveFixture(f.renamed, 'other-profile');
  assert.deepEqual(launch(f), {
    userData: f.legacy,
    sessionData: f.legacy,
    garden: previous,
  });
  assert.equal(fs.readFileSync(path.join(f.legacy, 'garden.json'), 'utf8'), previous);
  assert.equal(fs.readFileSync(path.join(f.renamed, 'garden.json'), 'utf8'), unrelated);
});

test('first launch creates the stable profile without creating or overwriting a garden', (t) => {
  const f = fixture(t);
  assert.deepEqual(launch(f), {
    userData: f.legacy,
    sessionData: f.legacy,
    garden: null,
  });
  assert.deepEqual(fs.readdirSync(f.legacy), []);
  assert.equal(fs.existsSync(f.renamed), false);
});

test('explicit user-data-dir keeps its garden and cache separate from the existing profile', (t) => {
  const f = fixture(t),
    previous = saveFixture(f.legacy, 'existing-flower'),
    custom = saveFixture(f.custom, 'isolated-flower');
  assert.deepEqual(launch(f, { custom: true }), {
    userData: f.custom,
    sessionData: f.custom,
    garden: custom,
  });
  assert.equal(fs.readFileSync(path.join(f.legacy, 'garden.json'), 'utf8'), previous);
  assert.equal(fs.readFileSync(path.join(f.custom, 'garden.json'), 'utf8'), custom);
  assert.equal(fs.existsSync(f.renamed), false);
});

test('smoke startup isolates both paths even when an explicit user-data-dir is supplied', (t) => {
  const f = fixture(t),
    previous = saveFixture(f.legacy, 'existing-flower'),
    custom = saveFixture(f.custom, 'custom-flower');
  const first = launch(f, { smoke: true, custom: true }),
    second = launch(f, { smoke: true, custom: true });
  for (const result of [first, second]) {
    assert.ok(result.userData.startsWith(path.join(f.temporary, 'bloom-smoke-')));
    assert.equal(result.userData, result.sessionData);
    assert.equal(result.garden, null);
    assert.deepEqual(fs.readdirSync(result.userData), []);
  }
  assert.notEqual(first.userData, second.userData, 'Repeated QA runs never reuse plants');
  assert.equal(fs.readFileSync(path.join(f.legacy, 'garden.json'), 'utf8'), previous);
  assert.equal(fs.readFileSync(path.join(f.custom, 'garden.json'), 'utf8'), custom);
  assert.equal(fs.existsSync(f.renamed), false);
});
