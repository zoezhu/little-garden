const { test } = require('node:test');
const assert = require('node:assert/strict');
const { create, DAY, species } = require('../../src/domain/lifecycle.cjs');
const { normalizeGarden, addFlower, countPlantingUnits } = require('../../src/domain/garden.cjs');
const { DEFAULT_SETTINGS } = require('../../src/domain/preferences.cjs');
const { advanceFlowerRecord } = require('../../src/domain/flower-book.cjs');
const { absenceTime } = require('../../src/domain/absence.cjs');
const {
  mergeClusters,
  canCoPlant,
  splitCluster,
  splitAvailability,
} = require('../../src/domain/co-planting.cjs');
const {
  displayAvailability,
  setPlantDisplay,
  displayClockPolicy,
  resetDisplayClock,
  rollbackPlantDisplay,
} = require('../../src/domain/plant-display.cjs');

const now = Date.UTC(2026, 10, 2, 9);
function gardenOf(kinds = ['sunflower']) {
  return normalizeGarden(
    {
      flowers: kinds.map((kind, index) => ({
        id: `plant-${index}`,
        flower: {
          ...create(kind, '', now - 100 * DAY),
          checked: now,
          lastSeen: now,
          bloomed: now - 11 * DAY,
          growth: species[kind].days * DAY,
        },
        settings: { ...DEFAULT_SETTINGS },
      })),
    },
    DEFAULT_SETTINGS,
  );
}
function display(garden, shown, time = now, id = 'plant-0') {
  const group = garden.clusters.find((item) => item.memberIds.includes(id));
  return setPlantDisplay(garden, { flowerId: id, clusterId: group?.id ?? null, shown }, time);
}
function life(flower) {
  return Object.fromEntries(
    ['growth', 'together', 'wilt', 'dead', 'planted', 'bloomed', 'lastSeen'].map((key) => [
      key,
      flower[key],
    ]),
  );
}

test('display eligibility uses strictly more than ten days after terminal maturity for flowers and crops', () => {
  for (const kind of ['sunflower', 'corn', 'cotton']) {
    const garden = gardenOf([kind]);
    garden.flowers[0].flower.bloomed = now - 10 * DAY;
    for (const time of [now - 1, now]) {
      const plan = displayAvailability(garden, 'plant-0', time);
      assert.equal(plan.shown, true);
      assert.equal(plan.canHide, false);
      assert.equal(plan.eligibleAt, now);
      assert.throws(() => display(garden, false, now), /超过10天/);
    }
    assert.equal(displayAvailability(garden, 'plant-0', now + 1).canHide, true);
    assert.equal(display(garden, false, now + 1).flowers[0].settings.hidden, true);
    garden.flowers[0].flower.bloomed = null;
    assert.equal(displayAvailability(garden, 'plant-0', now + 100 * DAY).canHide, false);
    assert.equal(displayAvailability(garden, 'plant-0').eligibleAt, null);
  }
});

test('explicit hiding releases exactly one display unit and restoring requires a free slot', () => {
  let garden = gardenOf(['sunflower', 'tulip', 'corn', 'pumpkin', 'cotton']);
  const original = structuredClone(garden);
  assert.equal(countPlantingUnits(garden), 5);
  garden = display(garden, false);
  assert.deepEqual(original.flowers[0].settings.hidden, false);
  assert.equal(countPlantingUnits(garden), 4);
  assert.equal(garden.flowers.length, 5);
  garden = addFlower(garden, { kind: 'pea' }, now);
  assert.equal(countPlantingUnits(garden), 5);
  const full = structuredClone(garden);
  assert.equal(displayAvailability(garden, 'plant-0', now).canShow, false);
  assert.throws(() => display(garden, true), /已显示5处/);
  assert.deepEqual(garden, full);
  garden = display(garden, false, now, 'plant-1');
  garden = display(garden, true);
  assert.equal(countPlantingUnits(garden), 5);
  assert.equal(garden.flowers.length, 6);
  assert.equal(garden.activeFlowerId, full.activeFlowerId);
  assert.ok(garden.book.entries.every((entry) => entry.active));
  assert.ok(
    garden.book.entries.every((entry) => entry.events.every((event) => event.stage !== 'removed')),
  );
});

test('a dead seedling can hide immediately and restores the same dead appearance and history', () => {
  let garden = gardenOf(['corn']);
  Object.assign(garden.flowers[0].flower, { bloomed: null, growth: 2 * DAY, wilt: 1, dead: true });
  garden.flowers[0].clockQuestion = true;
  const before = structuredClone(garden.flowers[0].flower);
  assert.equal(displayAvailability(garden, 'plant-0', now).canHide, true);
  assert.equal(displayAvailability(garden, 'plant-0', now).eligibleAt, null);
  garden = display(garden, false);
  assert.equal(countPlantingUnits(garden), 0);
  advanceFlowerRecord(garden, garden.flowers[0], now + 60 * DAY, false);
  assert.deepEqual(garden.flowers[0].flower, before);
  garden = display(garden, true, now + 60 * DAY);
  assert.deepEqual(garden.flowers[0].flower, before);
  assert.equal(countPlantingUnits(garden), 1);
  assert.ok(garden.book.entries[0].active);
  assert.ok(garden.book.entries[0].events.every((event) => event.stage !== 'removed'));
});

test('a dead cluster member can hide without changing a living member or waiting for its eligibility', () => {
  let garden = gardenOf(['sunflower', 'corn']);
  garden = mergeClusters(garden, 'plant-1', 'plant-0', { seed: 14 });
  Object.assign(garden.flowers[0].flower, { bloomed: null, dead: true, checked: now + 20 * DAY });
  garden.flowers[0].clockQuestion = true;
  garden.flowers[1].flower.bloomed = now - 10 * DAY;
  assert.equal(displayAvailability(garden, 'plant-0', now).canHide, true);
  assert.equal(displayAvailability(garden, 'plant-1', now).canHide, false);
  const living = structuredClone(garden.flowers[1]),
    hidden = display(garden, false);
  assert.equal(hidden.flowers[0].settings.hidden, true);
  assert.deepEqual(hidden.flowers[1], living);
  assert.equal(hidden.flowers[0].flower.dead, true);
  assert.equal(countPlantingUnits(hidden), 1);
});

test('dead plants remain hideable after clock rollback while their pause history stays ordered', () => {
  let garden = gardenOf(['corn']);
  Object.assign(garden.flowers[0].flower, { bloomed: null, dead: true, wilt: 1 });
  const before = structuredClone(garden.flowers[0].flower);
  for (const time of [now - DAY, now - 30 * DAY]) {
    assert.equal(displayAvailability(garden, 'plant-0', time).canHide, true);
    garden = display(garden, false, time);
    assert.equal(countPlantingUnits(garden), 0);
    assert.equal(displayAvailability(garden, 'plant-0', time - DAY).canShow, true);
    garden = display(garden, true, time - DAY);
    assert.equal(countPlantingUnits(garden), 1);
    garden = normalizeGarden(garden, DEFAULT_SETTINGS);
    assert.deepEqual(garden.flowers[0].flower, before);
    assert.equal(garden.flowers[0].clockQuestion, false);
  }
  assert.deepEqual(garden.flowers[0].displayPauses, [
    { start: now, end: now },
    { start: now, end: now },
  ]);
});

test('hidden time preserves life exactly across ticks, restart and restoring while visible time still recovers', () => {
  let garden = gardenOf(['tomato']);
  garden.flowers[0].flower.wilt = 0.6;
  const before = life(garden.flowers[0].flower);
  garden = display(garden, false);
  for (const time of [now + DAY, now + 20 * DAY, now + 60 * DAY]) {
    advanceFlowerRecord(garden, garden.flowers[0], time, false);
    assert.deepEqual(life(garden.flowers[0].flower), before);
    garden = normalizeGarden(JSON.parse(JSON.stringify(garden)), DEFAULT_SETTINGS);
    assert.deepEqual(life(garden.flowers[0].flower), before);
  }
  assert.equal(absenceTime(now, now + 60 * DAY, displayClockPolicy(garden.flowers[0])), 0);
  garden = display(garden, true, now + 60 * DAY);
  assert.deepEqual(life(garden.flowers[0].flower), before, 'restoring itself changes no life data');
  advanceFlowerRecord(garden, garden.flowers[0], now + 60 * DAY, true);
  assert.deepEqual(life(garden.flowers[0].flower), { ...before, lastSeen: now + 60 * DAY });
  advanceFlowerRecord(garden, garden.flowers[0], now + 60 * DAY + 3600000, true);
  assert.equal(garden.flowers[0].flower.together, before.together + 3600000);
  assert.ok(Math.abs(garden.flowers[0].flower.wilt - (0.6 - 1 / 30)) < 1e-12);
  assert.equal(garden.flowers[0].flower.dead, false);
});

test('legacy hidden seedlings remain hidden and paused without requiring a mature date to restore', () => {
  const flower = { ...create('corn', '', now), growth: 2 * DAY, together: DAY, wilt: 0.2 };
  let garden = normalizeGarden(
    { flowers: [{ id: 'young', flower, settings: { ...DEFAULT_SETTINGS, hidden: true } }] },
    DEFAULT_SETTINGS,
  );
  assert.deepEqual(garden.flowers[0].displayPauses, [{ start: now, end: null }]);
  assert.deepEqual(garden.flowers[0].flower, flower);
  const plan = displayAvailability(garden, 'young', now);
  assert.equal(plan.shown, false);
  assert.equal(plan.canShow, true);
  assert.equal(plan.canHide, false);
  advanceFlowerRecord(garden, garden.flowers[0], now + 60 * DAY, true);
  assert.deepEqual(
    life(garden.flowers[0].flower),
    life(flower),
    'even an erroneous visible sample cannot advance a saved pause',
  );
  garden = display(garden, true, now + 60 * DAY, 'young');
  assert.throws(() => display(garden, false, now + 60 * DAY, 'young'), /超过10天/);
  assert.equal(garden.flowers[0].settings.hidden, false);
});

test('pauses preserve the absence accumulated before hiding instead of erasing it or replaying hidden days', () => {
  const hiddenAt = now + 2 * DAY,
    resumedAt = hiddenAt + 14 * DAY,
    flower = { ...create('tomato', '', now), checked: hiddenAt, growth: 2 * DAY };
  let garden = normalizeGarden(
    { flowers: [{ id: 'young', flower, settings: { ...DEFAULT_SETTINGS, hidden: true } }] },
    DEFAULT_SETTINGS,
  );
  advanceFlowerRecord(garden, garden.flowers[0], resumedAt, false);
  assert.equal(garden.flowers[0].flower.growth, 2 * DAY);
  garden = display(garden, true, resumedAt, 'young');
  assert.equal(absenceTime(now, resumedAt, displayClockPolicy(garden.flowers[0])), 2 * DAY);
  advanceFlowerRecord(garden, garden.flowers[0], resumedAt + DAY, false);
  assert.equal(garden.flowers[0].flower.wilt, 0);
  assert.equal(garden.flowers[0].flower.growth, 3 * DAY);
  advanceFlowerRecord(garden, garden.flowers[0], resumedAt + 2 * DAY, false);
  assert.ok(garden.flowers[0].flower.wilt > 0);
  assert.equal(garden.flowers[0].flower.growth, 3 * DAY);
});

test('repeated display actions are idempotent and pause only the actual hidden intervals', () => {
  let garden = gardenOf();
  garden = display(garden, false);
  assert.deepEqual(display(garden, false, now + DAY), garden);
  advanceFlowerRecord(garden, garden.flowers[0], now + 2 * DAY, false);
  garden = display(garden, true, now + 2 * DAY);
  assert.deepEqual(display(garden, true, now + 2 * DAY), garden);
  advanceFlowerRecord(garden, garden.flowers[0], now + 3 * DAY, true);
  garden = display(garden, false, now + 3 * DAY);
  advanceFlowerRecord(garden, garden.flowers[0], now + 7 * DAY, false);
  garden = display(garden, true, now + 7 * DAY);
  assert.equal(garden.flowers[0].flower.together, DAY);
  assert.deepEqual(garden.flowers[0].displayPauses, [
    { start: now, end: now + 2 * DAY },
    { start: now + 3 * DAY, end: now + 7 * DAY },
  ]);
});

test('a mixed cluster hides only the selected eligible plant and preserves every member and layout', () => {
  let garden = gardenOf(['sunflower', 'corn']);
  garden.flowers[1].flower.bloomed = now - 6 * DAY;
  garden = mergeClusters(garden, 'plant-1', 'plant-0', { seed: 8 });
  const cluster = structuredClone(garden.clusters[0]),
    younger = structuredClone(garden.flowers[1]);
  const plan = displayAvailability(garden, 'plant-0', now);
  assert.equal(plan.scope, 'plant');
  assert.deepEqual(plan.memberIds, ['plant-0']);
  assert.equal(plan.eligibleAt, now - DAY);
  assert.equal(plan.canHide, true);
  assert.equal(displayAvailability(garden, 'plant-1', now).canHide, false);
  assert.throws(() => display(garden, false, now, 'plant-1'), /超过10天/);
  garden = display(garden, false);
  assert.deepEqual(garden.clusters[0], cluster);
  assert.deepEqual(garden.flowers[1], younger);
  assert.equal(garden.flowers[0].settings.hidden, true);
  assert.equal(countPlantingUnits(garden), 1);
  for (const record of garden.flowers) advanceFlowerRecord(garden, record, now + DAY, true);
  assert.equal(garden.flowers[0].flower.together, 0);
  assert.equal(garden.flowers[1].flower.together, DAY);
  garden = display(garden, true, now + DAY);
  assert.equal(countPlantingUnits(garden), 1);
  assert.deepEqual(garden.flowers[0].displayPauses, [{ start: now, end: now + DAY }]);
  assert.equal(Object.hasOwn(garden.flowers[1], 'displayPauses'), false);
  assert.deepEqual(garden.clusters[0], cluster);
});

test('hidden units cannot join a shown cluster through a direct domain call', () => {
  let garden = gardenOf(['sunflower', 'corn', 'cotton']);
  garden = mergeClusters(garden, 'plant-1', 'plant-0', { seed: 4 });
  garden = display(garden, false);
  assert.equal(canCoPlant(garden, 'plant-2', 'plant-0'), false);
  assert.equal(canCoPlant(garden, 'plant-0', 'plant-2'), false);
  assert.equal(canCoPlant(garden, 'plant-2', 'plant-1'), false);
  assert.throws(() => mergeClusters(garden, 'plant-2', 'plant-1'), /恢复显示.*所有植物/);
});

test('splitting a hidden cluster keeps all members hidden even with five other displayed units', () => {
  let garden = gardenOf(Array(8).fill('sunflower'));
  garden = mergeClusters(garden, 'plant-1', 'plant-0', { seed: 2 });
  garden = mergeClusters(garden, 'plant-2', 'plant-0', { seed: 3 });
  for (const id of garden.clusters[0].memberIds) garden = display(garden, false, now, id);
  assert.equal(countPlantingUnits(garden), 5);
  for (const all of [false, true]) {
    const plan = splitAvailability(garden, 'plant-0', all);
    assert.equal(plan.allowed, true);
    assert.equal(plan.resultingCount, 5);
    const split = splitCluster(garden, 'plant-0', all);
    assert.equal(countPlantingUnits(split), 5);
    assert.equal(displayAvailability(split, 'plant-0', now).shown, false);
    assert.equal(displayAvailability(split, 'plant-0', now).canShow, false);
    assert.deepEqual(split.flowers[0].displayPauses, garden.flowers[0].displayPauses);
    if (all) assert.ok(split.flowers.slice(0, 3).every((record) => record.settings.hidden));
  }
});

test('splitting a partly shown cluster preserves each display state and checks only shown resulting units', () => {
  let garden = gardenOf(Array(7).fill('sunflower'));
  garden = mergeClusters(garden, 'plant-1', 'plant-0', { seed: 2 });
  garden = mergeClusters(garden, 'plant-2', 'plant-0', { seed: 3 });
  garden = display(garden, false, now, 'plant-2');
  assert.equal(countPlantingUnits(garden), 5);
  const partial = splitCluster(garden, 'plant-2');
  assert.equal(countPlantingUnits(partial), 5);
  assert.equal(partial.flowers[2].settings.hidden, true);
  assert.deepEqual(partial.flowers[2].displayPauses, garden.flowers[2].displayPauses);
  assert.equal(splitAvailability(garden, 'plant-0', true).resultingCount, 6);
  assert.throws(() => splitCluster(garden, 'plant-0', true), /占用6个/);
  garden = display(garden, false, now, 'plant-1');
  const split = splitCluster(garden, 'plant-0', true);
  assert.equal(countPlantingUnits(split), 5);
  assert.deepEqual(
    split.flowers.map((record) => record.settings),
    garden.flowers.map((record) => record.settings),
  );
});

test('restoring a member of an already shown cluster needs no new slot but the first shown member does', () => {
  let garden = gardenOf(Array(6).fill('sunflower'));
  garden = mergeClusters(garden, 'plant-1', 'plant-0', { seed: 2 });
  garden = display(garden, false);
  assert.equal(countPlantingUnits(garden), 5);
  assert.equal(displayAvailability(garden, 'plant-0', now).canShow, true);
  garden = display(garden, true);
  assert.equal(countPlantingUnits(garden), 5);
  garden = display(garden, false);
  garden = display(garden, false, now, 'plant-1');
  assert.equal(countPlantingUnits(garden), 4);
  garden = addFlower(garden, { kind: 'tomato' }, now);
  assert.equal(countPlantingUnits(garden), 5);
  for (const id of ['plant-0', 'plant-1']) {
    assert.equal(displayAvailability(garden, id, now).canShow, false);
    assert.throws(() => display(garden, true, now, id), /已显示5处/);
  }
  garden = display(garden, false, now, 'plant-2');
  garden = display(garden, true, now, 'plant-1');
  assert.equal(countPlantingUnits(garden), 5);
  assert.equal(garden.flowers[0].settings.hidden, true);
  garden = display(garden, true);
  assert.equal(countPlantingUnits(garden), 5);
  assert.equal(garden.clusters[0].memberIds.length, 2);
});

test('legacy shared hiding migrates once, preserving hidden intent, pause history and independent future choices', () => {
  let raw = gardenOf(['sunflower', 'corn']);
  raw = mergeClusters(raw, 'plant-1', 'plant-0', { seed: 7 });
  raw.clusters[0].settings.hidden = true;
  for (const record of raw.flowers) record.displayPauses = [{ start: now - DAY, end: null }];
  const before = structuredClone(raw);
  let garden = normalizeGarden(raw, DEFAULT_SETTINGS);
  assert.deepEqual(raw, before);
  assert.equal(Object.hasOwn(garden.clusters[0].settings, 'hidden'), false);
  assert.ok(garden.flowers.every((record) => record.settings.hidden));
  assert.equal(countPlantingUnits(garden), 0);
  for (const [index, record] of garden.flowers.entries()) {
    assert.deepEqual(record.flower, raw.flowers[index].flower);
    assert.deepEqual(record.displayPauses, raw.flowers[index].displayPauses);
  }
  garden = display(garden, true, now, 'plant-1');
  const mixed = structuredClone(garden);
  garden = normalizeGarden(JSON.parse(JSON.stringify(garden)), DEFAULT_SETTINGS);
  assert.deepEqual(garden, mixed);
  assert.equal(garden.flowers[0].settings.hidden, true);
  assert.equal(garden.flowers[1].settings.hidden, false);
  assert.deepEqual(garden.clusters[0].layout, raw.clusters[0].layout);
  assert.equal(countPlantingUnits(garden), 1);
});

test('legacy shared showing supersedes dormant personal hidden flags only during migration', () => {
  let raw = gardenOf(['sunflower', 'corn']);
  raw = mergeClusters(raw, 'plant-1', 'plant-0', { seed: 7 });
  raw.clusters[0].settings.hidden = false;
  raw.flowers[0].settings.hidden = true;
  raw.flowers[0].displayPauses = [{ start: now - DAY, end: null }];
  let garden = normalizeGarden(raw, DEFAULT_SETTINGS);
  assert.ok(garden.flowers.every((record) => !record.settings.hidden));
  assert.deepEqual(garden.flowers[0].displayPauses, [{ start: now - DAY, end: now }]);
  garden = display(garden, false);
  assert.equal(normalizeGarden(garden, DEFAULT_SETTINGS).flowers[0].settings.hidden, true);
});

test('stale display targets, invalid requests and unconfirmed clock changes cannot mutate the garden', () => {
  const garden = gardenOf(),
    before = structuredClone(garden);
  for (const request of [
    undefined,
    { flowerId: 'gone', shown: false },
    { flowerId: 'plant-0', shown: 'false' },
    { flowerId: 'plant-0', clusterId: 'gone', shown: false },
  ]) {
    assert.throws(() => setPlantDisplay(garden, request, now));
    assert.deepEqual(garden, before);
  }
  for (const time of [NaN, Infinity, now - 1]) assert.throws(() => display(garden, false, time));
  garden.flowers[0].clockQuestion = true;
  assert.equal(displayAvailability(garden, 'plant-0', now).canHide, false);
  assert.throws(() => display(garden, false), /确认/);
  assert.equal(displayAvailability(garden, 'gone', now).canShow, false);
});

test('normalization leaves shown records untouched and rejects malformed pause history without losing source data', () => {
  const garden = gardenOf();
  assert.equal(Object.hasOwn(garden.flowers[0], 'displayPauses'), false);
  assert.deepEqual(normalizeGarden(JSON.parse(JSON.stringify(garden)), DEFAULT_SETTINGS), garden);
  for (const displayPauses of [
    null,
    [{ start: NaN, end: null }],
    [{ start: now, end: now - 1 }],
    [
      { start: now, end: null },
      { start: now + DAY, end: null },
    ],
  ]) {
    const raw = structuredClone(garden);
    raw.flowers[0].displayPauses = displayPauses;
    const before = structuredClone(raw);
    assert.throws(() => normalizeGarden(raw, DEFAULT_SETTINGS), /暂停显示记录/);
    assert.deepEqual(raw, before);
  }
});

test('clock rollback cannot rewrite a hidden interval and explicit correction rebases only its clock', () => {
  let garden = display(gardenOf(), false);
  advanceFlowerRecord(garden, garden.flowers[0], now + 4 * DAY, false);
  const before = structuredClone(garden),
    record = garden.flowers[0];
  advanceFlowerRecord(garden, record, now - DAY, false);
  assert.deepEqual(garden, before);
  assert.equal(displayAvailability(garden, 'plant-0', now - DAY).canShow, false);
  assert.throws(() => display(garden, true, now - DAY), /时间记录/);
  const counters = life(record.flower);
  resetDisplayClock(record, now - DAY);
  assert.deepEqual(life(record.flower), { ...counters, lastSeen: now - DAY });
  assert.deepEqual(record.displayPauses, [{ start: now - DAY, end: null }]);
  advanceFlowerRecord(garden, record, now + 8 * DAY, false);
  assert.deepEqual(life(record.flower), { ...counters, lastSeen: now - DAY });
  garden = display(garden, true, now + 8 * DAY);
  resetDisplayClock(garden.flowers[0], now);
  assert.equal(Object.hasOwn(garden.flowers[0], 'displayPauses'), false);
  advanceFlowerRecord(garden, garden.flowers[0], now + DAY, true);
  assert.equal(garden.flowers[0].flower.together, counters.together + DAY);
});

test('a failed first paint can re-hide a legacy seedling while preserving concurrent edits and every other record', () => {
  let garden = gardenOf(['corn', 'sunflower']);
  garden = mergeClusters(garden, 'plant-1', 'plant-0', { seed: 9 });
  Object.assign(garden.flowers[0].flower, { bloomed: null, growth: 2 * DAY, wilt: 0.2 });
  garden.flowers[0].settings.hidden = true;
  garden = normalizeGarden(garden, DEFAULT_SETTINGS);
  const previous = structuredClone(garden.flowers[0]),
    clusterId = garden.clusters[0].id;
  garden = display(garden, true, now + DAY);
  assert.throws(() => display(garden, false, now + DAY), /超过10天/);
  garden.flowers[0].settings.reminders = 3;
  garden.flowers[0].flower.name = '留下的新名字';
  garden.flowers[0].flower.naming.assigned = true;
  advanceFlowerRecord(garden, garden.flowers[1], now + DAY + 20000, true);
  const sibling = structuredClone(garden.flowers[1]),
    cluster = structuredClone(garden.clusters[0]);
  garden = rollbackPlantDisplay(garden, previous, { clusterId }, now + DAY + 20000);
  assert.equal(garden.flowers[0].settings.hidden, true);
  assert.equal(garden.flowers[0].settings.reminders, 3);
  assert.equal(garden.flowers[0].flower.name, '留下的新名字');
  assert.equal(garden.flowers[0].flower.naming.assigned, true);
  assert.deepEqual(life(garden.flowers[0].flower), life(previous.flower));
  assert.deepEqual(garden.flowers[0].displayPauses, previous.displayPauses);
  assert.deepEqual(garden.flowers[1], sibling);
  assert.deepEqual(garden.clusters[0], cluster);
  assert.equal(countPlantingUnits(garden), 1);
  const frozen = life(garden.flowers[0].flower);
  advanceFlowerRecord(garden, garden.flowers[0], now + 60 * DAY, true);
  assert.deepEqual(life(garden.flowers[0].flower), frozen);
});

test('failed-display rollback rejects an unhidden snapshot and stale composition without changing the garden', () => {
  let garden = gardenOf(['sunflower', 'corn']);
  const shown = structuredClone(garden.flowers[0]);
  garden = display(garden, false);
  const previous = structuredClone(garden.flowers[0]);
  garden = display(garden, true);
  garden = mergeClusters(garden, 'plant-1', 'plant-0', { seed: 8 });
  const before = structuredClone(garden);
  assert.throws(() => rollbackPlantDisplay(garden, shown, {}, now), /无效/);
  assert.throws(
    () => rollbackPlantDisplay(garden, previous, { clusterId: null }, now),
    /合栽已经变化/,
  );
  assert.deepEqual(garden, before);
});
