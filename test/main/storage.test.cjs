const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'),
  os = require('node:os'),
  path = require('node:path');
const { loadGarden, saveGarden } = require('../../src/main/storage.cjs');
const { DEFAULT_SETTINGS } = require('../../src/domain/preferences.cjs');
const { addFlower, normalizeGarden, removeFlower } = require('../../src/domain/garden.cjs');
const { create, DAY } = require('../../src/domain/lifecycle.cjs');
const { version: appVersion } = require('../../package.json');

function fixture(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'bloom-storage-test-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  return { directory, file: path.join(directory, 'garden.json') };
}

function backupRoot(directory) {
  return path.join(directory, 'backups', `v${appVersion}`);
}

function backupsIn(directory, label) {
  const root = backupRoot(directory);
  if (!fs.existsSync(root)) return [];
  return fs
    .readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && entry.name.startsWith(label + '-'))
    .map((entry) => path.join(root, entry.name, 'garden.json'));
}

function assertProtected(file, value) {
  const directory = path.dirname(file),
    raw = '\n' + JSON.stringify(value, null, 2) + '\n';
  fs.writeFileSync(file, raw);
  const previous = new Set(backupsIn(directory, 'recovery'));
  assert.throws(() => loadGarden(file, DEFAULT_SETTINGS), /原始存档未修改/);
  assert.equal(fs.readFileSync(file, 'utf8'), raw);
  const backups = backupsIn(directory, 'recovery').filter((backup) => !previous.has(backup));
  assert.equal(backups.length, 1);
  assert.equal(fs.readFileSync(backups[0], 'utf8'), raw);
}

test('new gardens and atomic saves preserve the complete named record and flower book', (t) => {
  const { directory, file } = fixture(t);
  const garden = addFlower(
    loadGarden(file, DEFAULT_SETTINGS),
    { kind: 'tulip', name: '小香' },
    1234567,
  );
  saveGarden(file, garden);
  assert.deepEqual(loadGarden(file, DEFAULT_SETTINGS), garden);
  assert.deepEqual(fs.readdirSync(directory), ['garden.json']);
});

test('malformed JSON and invalid JSON roots are backed up before a new garden is returned', (t) => {
  const { directory, file } = fixture(t);
  for (const raw of ['{broken', 'null', '[]', '"garden"', '2']) {
    fs.writeFileSync(file, raw);
    const recovered = [];
    const garden = loadGarden(file, DEFAULT_SETTINGS, {
      onRecovery: (backup) => recovered.push(backup),
    });
    assert.equal(garden.flowers.length, 0);
    assert.equal(recovered.length, 1);
    assert.equal(fs.readFileSync(file, 'utf8'), raw, 'reading never overwrites the original');
    assert.equal(fs.readFileSync(recovered[0], 'utf8'), raw);
    assert.equal(path.dirname(path.dirname(recovered[0])), backupRoot(directory));
    assert.match(path.basename(path.dirname(recovered[0])), /^recovery-\d+(?:-\d+)?$/);
    assert.equal(path.basename(recovered[0]), 'garden.json');
  }
});

test('legacy single plants migrate only after retaining an exact original backup', (t) => {
  const { directory, file } = fixture(t),
    old = {
      flower: create('sunflower', '小葵', 1234567),
      settings: { ...DEFAULT_SETTINGS, size: 160 },
    };
  const raw = JSON.stringify(old);
  fs.writeFileSync(file, raw);
  const garden = loadGarden(file, DEFAULT_SETTINGS);
  assert.equal(garden.flowers[0].flower.name, '小葵');
  assert.equal(garden.flowers[0].settings.size, 160);
  const backups = backupsIn(directory, 'before-multi');
  assert.equal(backups.length, 1);
  assert.equal(fs.readFileSync(backups[0], 'utf8'), raw);
  assert.equal(fs.readFileSync(file, 'utf8'), raw);
});

test('same-timestamp backups claim new directories and never overwrite earlier files or legacy backups', (t) => {
  const { directory, file } = fixture(t),
    timestamp = 1700000000000,
    root = backupRoot(directory),
    occupied = path.join(root, `recovery-${timestamp}`),
    reserved = path.join(root, `recovery-${timestamp}-1`),
    legacy = file + '.before-multi-1234567';
  t.mock.method(Date, 'now', () => timestamp);
  fs.mkdirSync(occupied, { recursive: true });
  fs.writeFileSync(path.join(occupied, 'garden.json'), 'previous backup');
  fs.mkdirSync(reserved);
  fs.writeFileSync(legacy, 'legacy backup');
  const recovered = [];
  for (const raw of ['{first broken save', '{second broken save']) {
    fs.writeFileSync(file, raw);
    loadGarden(file, DEFAULT_SETTINGS, { onRecovery: (backup) => recovered.push(backup) });
    assert.equal(fs.readFileSync(file, 'utf8'), raw);
    assert.equal(fs.readFileSync(recovered.at(-1), 'utf8'), raw);
  }
  assert.deepEqual(recovered, [
    path.join(root, `recovery-${timestamp}-2`, 'garden.json'),
    path.join(root, `recovery-${timestamp}-3`, 'garden.json'),
  ]);
  assert.equal(fs.readFileSync(recovered[0], 'utf8'), '{first broken save');
  assert.equal(fs.readFileSync(path.join(occupied, 'garden.json'), 'utf8'), 'previous backup');
  assert.deepEqual(fs.readdirSync(reserved), []);
  assert.equal(fs.readFileSync(legacy, 'utf8'), 'legacy backup');
});

test('backup version directories come only from package metadata, never garden fields', (t) => {
  const { directory, file } = fixture(t);
  assertProtected(file, { version: 999, appVersion: '../../outside', flowers: [] });
  assert.deepEqual(fs.readdirSync(path.join(directory, 'backups')), [`v${appVersion}`]);
  assert.deepEqual(fs.readdirSync(directory).sort(), ['backups', 'garden.json']);
});

test('future schemas and unsupported species fail without replacing the saved garden', (t) => {
  const { file } = fixture(t);
  for (const value of [
    { version: 3, flowers: [] },
    { version: 2, flowers: [{ flower: { kind: 'unknown' } }] },
    { version: 2, flowers: [{ flower: { kind: 'constructor' } }] },
    { version: 2, flowers: [null] },
    { version: 2, flowers: [{ id: 'kept-record', flower: null, custom: { original: true } }] },
    { version: 2, flowers: { bad: 'list' } },
    { version: 2, flowers: [{ flower: { kind: 'sunflower' } }] },
  ])
    assertProtected(file, value);
});

test('damaged and unsupported flower books retain every original byte before refusing to load', (t) => {
  const { file } = fixture(t),
    entry = { id: 'archived', flower: create('sunflower', '旧花', 1234567), events: [] };
  for (const book of [
    null,
    [],
    { version: 1 },
    { version: 1, entries: { archived: entry } },
    { version: 2, entries: [entry] },
    { version: null, entries: [entry] },
    { entries: [null] },
    { entries: [[]] },
    { entries: [{ ...entry, id: 7 }] },
    { entries: [{ ...entry, flower: null }] },
    { entries: [{ ...entry, flower: [] }] },
    { entries: [entry, { ...entry, events: [{ id: 'other-history', stage: 'bloom' }] }] },
    { entries: [{ ...entry, events: null }] },
    { entries: [{ ...entry, events: { old: 'history' } }] },
    { entries: [{ ...entry, events: [null] }] },
    { entries: [{ ...entry, events: [[]] }] },
    { entries: [{ ...entry, events: ['old stage'] }] },
  ])
    assertProtected(file, { version: 2, flowers: [], book });
});

test('v1 and unversioned books preserve archived histories, extensions and recovered null timestamps', (t) => {
  const { directory, file } = fixture(t),
    planted = 1234567,
    flower = { ...create('sunflower', '旧花', planted), growth: 2 * DAY },
    initial = normalizeGarden({ flower }, DEFAULT_SETTINGS),
    garden = removeFlower(initial, initial.flowers[0].id, planted + 3 * DAY);
  garden.book.custom = { retained: true };
  garden.book.entries[0].events[0].custom = { original: true };
  assert.equal(garden.book.entries[0].events[0].snapshot.checked, null);
  assert.equal(garden.book.entries[0].events[0].snapshot.lastSeen, null);
  assert.equal(garden.book.entries[0].events[0].snapshot.together, null);
  for (const versioned of [true, false]) {
    const original = structuredClone(garden);
    if (!versioned) delete original.book.version;
    const raw = JSON.stringify(original);
    fs.writeFileSync(file, raw);
    const loaded = loadGarden(file, DEFAULT_SETTINGS);
    assert.equal(fs.readFileSync(file, 'utf8'), raw);
    assert.deepEqual(loaded, garden);
    saveGarden(file, loaded);
    assert.deepEqual(loadGarden(file, DEFAULT_SETTINGS), garden);
    assert.deepEqual(fs.readdirSync(directory), ['garden.json']);
  }
});

test('legacy gardens without books or event lists can still reconstruct their available history', (t) => {
  const { directory, file } = fixture(t),
    garden = addFlower(normalizeGarden({}, DEFAULT_SETTINGS), { kind: 'tulip' }, 1234567);
  for (const withBook of [false, true]) {
    const original = structuredClone(garden);
    if (withBook) delete original.book.entries[0].events;
    else delete original.book;
    fs.writeFileSync(file, JSON.stringify(original));
    const loaded = loadGarden(file, DEFAULT_SETTINGS);
    assert.deepEqual(loaded.flowers, garden.flowers);
    assert.equal(loaded.book.entries.length, 1);
    assert.equal(loaded.book.entries[0].id, garden.flowers[0].id);
    assert.equal(loaded.book.entries[0].events[0].stage, 'rooting');
    assert.deepEqual(fs.readdirSync(directory), ['garden.json']);
  }
});
