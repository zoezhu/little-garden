const { test } = require('node:test'),
  assert = require('node:assert/strict');
const { create, DAY } = require('../../src/domain/lifecycle.cjs');
const {
  MAX_FLOWERS,
  normalizeGarden,
  selectedRecord,
  addFlower,
  selectFlower,
  removeFlower,
} = require('../../src/domain/garden.cjs');
const start = Date.UTC(2026, 9, 15, 8);
const defaults = { pot: 'soil', size: 220, top: true, hidden: false, reminders: 6 };
const empty = () => normalizeGarden({}, defaults);
const plant = (garden, kind = 'sunflower', extra = {}) =>
  addFlower(garden, { kind, ...extra }, start);

test('legacy save migrates the full flower, settings, placement and clock state', () => {
  const flower = {
    ...create('daisy', '第一棵', start),
    growth: 3 * DAY,
    wilt: 0.2,
    together: DAY,
    bloomed: start + DAY,
    customGrowth: { value: 7 },
  };
  const raw = {
    flower,
    settings: { size: 280, hidden: true, vacation: { from: start, to: start + DAY } },
    position: { x: 150, y: 240, width: 280, height: 434 },
    flowerBounds: { left: 0.1, right: 0.9, top: 0.2, bottom: 0.96 },
    lastNote: start + 100,
    clockQuestion: true,
    customRoot: { kept: true },
  };
  const snapshot = structuredClone(raw),
    garden = normalizeGarden(raw, defaults),
    record = selectedRecord(garden);
  assert.equal(garden.version, 2);
  assert.equal(garden.flowers.length, 1);
  assert.equal(garden.activeFlowerId, record.id);
  assert.ok(record.id);
  assert.deepEqual(record.flower, flower);
  assert.deepEqual(record.settings, { ...defaults, ...raw.settings });
  for (const key of ['position', 'flowerBounds', 'lastNote', 'clockQuestion'])
    assert.deepEqual(record[key], raw[key]);
  assert.deepEqual(garden.customRoot, { kept: true });
  assert.deepEqual(raw, snapshot);
  assert.equal(Object.hasOwn(garden, 'flower'), false);
});

test('normalization is idempotent after serialization and keeps existing record extensions', () => {
  const garden = plant(empty());
  garden.flowers[0].extension = { remember: 'value' };
  const normalized = normalizeGarden(garden, defaults);
  assert.deepEqual(normalized, garden);
  assert.deepEqual(normalizeGarden(JSON.parse(JSON.stringify(normalized)), defaults), normalized);
});

test('missing and duplicate record ids are repaired without dropping extra saved flowers', () => {
  const records = Array.from({ length: MAX_FLOWERS + 1 }, (_, index) => ({
    id: index < 2 ? 'same' : undefined,
    flower: create('tulip', `花${index}`, start),
    settings: { size: 160 },
  }));
  const garden = normalizeGarden(
    { flowers: records, activeFlowerId: 'missing', settings: { reminders: 3 } },
    defaults,
  );
  assert.equal(garden.flowers.length, MAX_FLOWERS + 1);
  assert.equal(new Set(garden.flowers.map((record) => record.id)).size, MAX_FLOWERS + 1);
  assert.equal(garden.flowers[0].id, 'same');
  assert.equal(garden.activeFlowerId, 'same');
  assert.equal(garden.flowers[3].settings.reminders, 3);
  assert.throws(() => plant(garden), /名额已满，最多5个/);
  assert.deepEqual(normalizeGarden(garden, defaults), garden);
});

test('adding flowers selects the new record, preserves existing growth, and enforces the limit', () => {
  let garden = plant(empty());
  const first = garden.flowers[0];
  first.flower.growth = DAY;
  const original = structuredClone(garden);
  garden = plant(garden, 'daisy', { name: '  第二棵  ', pot: 'cream' });
  assert.deepEqual(garden.flowers[0], first);
  assert.deepEqual(original.flowers[0], first);
  assert.equal(selectedRecord(garden).flower.name, '第二棵');
  assert.equal(selectedRecord(garden).settings.pot, 'cream');
  assert.equal(selectedRecord(garden).flower.planted, start);
  garden = plant(garden, 'tulip');
  garden = plant(garden, 'rose');
  garden = plant(garden, 'corn');
  assert.equal(garden.flowers.length, MAX_FLOWERS);
  const before = structuredClone(garden);
  assert.throws(() => plant(garden), /名额已满，最多5个/);
  assert.deepEqual(garden, before);
});

test('new plants use independent garden defaults without inheriting another plant’s settings or vacation', () => {
  const initial = empty();
  initial.settings.vacations = [{ start, end: start + DAY }];
  initial.settings.vacation = { from: start, to: start + DAY };
  initial.settings.hidden = true;
  const first = plant(initial, 'sunflower', { pot: 'clay' });
  Object.assign(first.flowers[0].settings, {
    size: 280,
    hidden: true,
    top: false,
    pass: true,
    reminders: 0,
    quietStart: 18,
    quietEnd: 12,
    systemContext: false,
    vacations: [{ start, end: start + 2 * DAY }],
  });
  const savedFirst = structuredClone(first.flowers[0]);
  const second = plant(first, 'tulip', { pot: 'invalid' }),
    record = selectedRecord(second);
  assert.deepEqual(record.settings, { ...defaults, hidden: false, pot: 'soil' });
  assert.deepEqual(second.flowers[0], savedFirst);
  assert.deepEqual(first.flowers[0], savedFirst);
  record.settings.size = 160;
  assert.equal(second.settings.size, 220);
  assert.equal(second.flowers[0].settings.size, 280);
  assert.deepEqual(second.settings.vacations, [{ start, end: start + DAY }]);
  assert.equal(initial.flowers.length, 0);
});

test('new flowers and crops start at medium even when a legacy garden used another size', () => {
  for (const size of [160, 280])
    for (const kind of ['tulip', 'corn']) {
      const migrated = normalizeGarden(
        { flower: create('sunflower', '旧株', start), settings: { ...defaults, size } },
        defaults,
      );
      const original = structuredClone(migrated.flowers[0]);
      const planted = plant(migrated, kind);
      assert.equal(selectedRecord(planted).settings.size, 220);
      assert.deepEqual(planted.flowers[0], original);
      const restored = normalizeGarden(JSON.parse(JSON.stringify(planted)), defaults);
      assert.equal(selectedRecord(restored).settings.size, 220);
      assert.equal(restored.flowers[0].settings.size, size);
      assert.equal(restored.settings.size, size);
    }
});

test('new flower vacations stay independent after restarting a migrated garden', () => {
  const legacyVacation = { from: start, to: start + DAY },
    legacyVacations = [{ start, end: start + DAY }];
  const migrated = normalizeGarden(
    {
      flower: create('sunflower', '旧株', start),
      settings: { ...defaults, vacation: legacyVacation, vacations: legacyVacations },
    },
    defaults,
  );
  const originalId = migrated.flowers[0].id;
  assert.deepEqual(migrated.flowers[0].settings.vacation, legacyVacation);
  assert.deepEqual(migrated.flowers[0].settings.vacations, legacyVacations);
  const planted = plant(migrated, 'tulip'),
    newId = planted.activeFlowerId,
    restored = normalizeGarden(JSON.parse(JSON.stringify(planted)), defaults),
    original = restored.flowers.find((record) => record.id === originalId),
    newcomer = restored.flowers.find((record) => record.id === newId);
  assert.deepEqual(original.settings.vacation, legacyVacation);
  assert.deepEqual(original.settings.vacations, legacyVacations);
  assert.equal(Object.hasOwn(newcomer.settings, 'vacation'), false);
  assert.equal(Object.hasOwn(newcomer.settings, 'vacations'), false);
  assert.deepEqual(
    restored,
    planted,
    'a restart does not introduce a vacation or alter the saved book',
  );
  assert.deepEqual(
    restored.settings.vacations,
    legacyVacations,
    'the legacy top-level data remains preserved',
  );
});

test('modern records keep only their own vacation fields, including empty or missing settings', () => {
  const ownVacations = [{ start: start + 3 * DAY, end: start + 5 * DAY }],
    ownVacation = { from: start + 4 * DAY, to: start + 6 * DAY };
  const garden = normalizeGarden(
    {
      settings: {
        size: 280,
        vacation: { from: start, to: start + DAY },
        vacations: [{ start, end: start + DAY }],
      },
      flowers: [
        {
          id: 'own',
          flower: create('sunflower', '自己的假期', start),
          settings: { vacations: ownVacations, vacation: ownVacation },
        },
        { id: 'empty', flower: create('tulip', '空设置', start), settings: {} },
        { id: 'missing', flower: create('daisy', '缺少设置', start) },
      ],
    },
    defaults,
  );
  assert.deepEqual(garden.flowers[0].settings.vacations, ownVacations);
  assert.deepEqual(garden.flowers[0].settings.vacation, ownVacation);
  for (const record of garden.flowers.slice(1)) {
    assert.equal(Object.hasOwn(record.settings, 'vacations'), false);
    assert.equal(Object.hasOwn(record.settings, 'vacation'), false);
    assert.equal(record.settings.size, 280, 'ordinary display defaults still migrate');
  }
  assert.deepEqual(normalizeGarden(JSON.parse(JSON.stringify(garden)), defaults), garden);
});

test('selection uses stable ids, does not reorder plants, and rejects unknown ids', () => {
  const garden = plant(plant(empty()), 'daisy'),
    ids = garden.flowers.map((record) => record.id);
  const chosen = selectFlower(garden, ids[0]);
  assert.deepEqual(
    chosen.flowers.map((record) => record.id),
    ids,
  );
  assert.equal(selectedRecord(chosen).id, ids[0]);
  assert.equal(garden.activeFlowerId, ids[1]);
  assert.throws(() => selectFlower(garden, 'gone'), /找不到/);
});

test('removing one plant keeps the others and makes room for another', () => {
  let garden = empty();
  for (const kind of ['sunflower', 'daisy', 'tulip', 'rose', 'corn']) garden = plant(garden, kind);
  assert.throws(() => plant(garden), /名额已满/);
  const ids = garden.flowers.map((record) => record.id);
  garden = selectFlower(garden, ids[1]);
  const removed = removeFlower(garden);
  assert.deepEqual(
    removed.flowers.map((record) => record.id),
    [ids[0], ...ids.slice(2)],
  );
  assert.equal(removed.activeFlowerId, ids[2]);
  assert.equal(garden.flowers.length, MAX_FLOWERS);
  const replanted = plant(removed, 'daisy');
  assert.equal(replanted.flowers.length, MAX_FLOWERS);
  assert.ok(!ids.includes(replanted.activeFlowerId));
  const lastRemoved = removeFlower(replanted);
  assert.equal(lastRemoved.activeFlowerId, ids.at(-1));
});

test('removing an unselected flower keeps the current selection; empty gardens preserve preferences', () => {
  const garden = plant(plant(empty()), 'daisy'),
    active = garden.activeFlowerId;
  const one = removeFlower(garden, garden.flowers[0].id);
  assert.equal(one.activeFlowerId, active);
  const zero = removeFlower(one);
  assert.equal(zero.activeFlowerId, null);
  assert.equal(selectedRecord(zero), null);
  assert.deepEqual(zero.settings, defaults);
  assert.deepEqual(removeFlower(zero), zero);
  assert.deepEqual(normalizeGarden({ flower: null, settings: { size: 160 } }, defaults).settings, {
    ...defaults,
    size: 160,
  });
  assert.throws(() => removeFlower(garden, 'gone'), /找不到/);
});

test('new flower kinds and containers are checked against supported values', () => {
  for (const kind of ['unknown', '__proto__', 'constructor', undefined])
    assert.throws(() => addFlower(empty(), { kind }, start), /未知花种/);
  for (const pot of ['soil', 'clay', 'cream', 'black', 'enamel', 'pixel'])
    assert.equal(selectedRecord(plant(empty(), 'daisy', { pot })).settings.pot, pot);
  assert.equal(selectedRecord(plant(empty(), 'daisy', { name: null })).flower.name, '雏菊');
});

test('an unsupported saved species fails migration without rewriting or replacing its record', () => {
  for (const kind of ['future-species', 'constructor', '__proto__']) {
    const raw = {
        flower: { ...create('sunflower', '保留原记录', start), kind },
        settings: { ...defaults },
      },
      before = structuredClone(raw);
    assert.throws(() => normalizeGarden(raw, defaults), /未知花种/);
    assert.deepEqual(raw, before);
  }
});
