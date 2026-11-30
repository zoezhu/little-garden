const { test } = require('node:test');
const assert = require('node:assert/strict');
const { DAY, create, species } = require('../../src/domain/lifecycle.cjs');
const {
  MAX_FLOWERS,
  countPlantingUnits,
  normalizeGarden,
  addFlower,
  removeFlower,
} = require('../../src/domain/garden.cjs');
const { DEFAULT_SETTINGS } = require('../../src/domain/preferences.cjs');
const {
  MAX_CLUSTER_MEMBERS,
  canCoPlant,
  mergeClusters,
  splitAvailability,
  splitCluster,
} = require('../../src/domain/co-planting.cjs');

const now = Date.UTC(2026, 10, 30, 8);
function grown(garden, flowerId) {
  const record = garden.flowers.find((item) => item.id === flowerId);
  Object.assign(record.flower, {
    bloomed: now - 6 * DAY,
    checked: now,
    lastSeen: now,
    growth: species[record.flower.kind].days * DAY,
  });
  return garden;
}
function legacyGarden(count) {
  // Deliberately represents the previous release's already-saved plants;
  // it does not use today's planting action to bypass the new slot limit.
  const garden = normalizeGarden(
    {
      flowers: Array.from({ length: count }, (_, index) => ({
        id: `old-${index}`,
        flower: create('sunflower', `旧株${index}`, now - 60 * DAY),
        settings: { ...DEFAULT_SETTINGS },
        position: { x: 100 + index * 240, y: 100, width: 220, height: 341 },
      })),
    },
    DEFAULT_SETTINGS,
  );
  for (const record of garden.flowers) grown(garden, record.id);
  return normalizeGarden(garden, DEFAULT_SETTINGS);
}
function groupFirst(garden, count) {
  for (let index = 1; index < count; index++)
    garden = mergeClusters(garden, `old-${index}`, 'old-0', { seed: 80 + index });
  return garden;
}

test('capacity is three independent plantings and does not exclude hidden or ended flowers', () => {
  assert.equal(MAX_FLOWERS, 3);
  assert.equal(MAX_CLUSTER_MEMBERS, 5, 'a cluster member limit is distinct from planting slots');
  assert.equal(countPlantingUnits(normalizeGarden({}, DEFAULT_SETTINGS)), 0);
  const garden = legacyGarden(3);
  garden.flowers[0].settings.hidden = true;
  garden.flowers[1].settings.transparency = 100;
  garden.flowers[2].flower.dead = true;
  assert.equal(countPlantingUnits(garden), 3);
  const before = structuredClone(garden);
  assert.throws(() => addFlower(garden, { kind: 'tulip' }, now), /名额已满，最多3个/);
  assert.deepEqual(garden, before);
});

test('a real planting sequence can exceed three physical records by freeing slots through co-planting', () => {
  let garden = normalizeGarden({}, DEFAULT_SETTINGS);
  for (const kind of ['sunflower', 'tulip', 'daisy']) {
    garden = addFlower(garden, { kind }, now);
    grown(garden, garden.activeFlowerId);
  }
  const [first, second, third] = garden.flowers.map((record) => record.id);
  garden = mergeClusters(garden, second, first, { seed: 6 });
  garden = mergeClusters(garden, third, first, { seed: 7 });
  assert.equal(countPlantingUnits(garden), 1);
  garden = addFlower(garden, { kind: 'lavender' }, now);
  assert.equal(garden.flowers.length, 4);
  assert.equal(countPlantingUnits(garden), 2);
  garden = addFlower(garden, { kind: 'cosmos' }, now);
  assert.equal(garden.flowers.length, 5);
  assert.equal(countPlantingUnits(garden), 3);
  assert.throws(() => addFlower(garden, { kind: 'rose' }, now), /名额已满/);
});

test('multiple clusters each occupy one slot, and a five-member cluster cannot absorb a sixth', () => {
  let garden = legacyGarden(5);
  garden = mergeClusters(garden, 'old-1', 'old-0', { seed: 1 });
  garden = mergeClusters(garden, 'old-3', 'old-2', { seed: 2 });
  assert.equal(garden.flowers.length, 5);
  assert.equal(garden.clusters.length, 2);
  assert.equal(countPlantingUnits(garden), 3);
  assert.throws(() => addFlower(garden, { kind: 'rose' }, now), /名额已满/);
  garden = groupFirst(legacyGarden(5), 5);
  assert.equal(countPlantingUnits(garden), 1);
  garden = addFlower(garden, { kind: 'sunflower' }, now);
  grown(garden, garden.activeFlowerId);
  assert.equal(garden.flowers.length, 6);
  assert.equal(countPlantingUnits(garden), 2);
  assert.equal(canCoPlant(garden, garden.activeFlowerId, 'old-0'), false);
  assert.throws(() => mergeClusters(garden, garden.activeFlowerId, 'old-0'), /才能合栽/);
});

test('a partial split can be available when splitting the entire group would exceed capacity', () => {
  const garden = groupFirst(legacyGarden(4), 3),
    before = structuredClone(garden);
  assert.equal(countPlantingUnits(garden), 2, 'one triple cluster and one independent flower');
  assert.deepEqual(splitAvailability(garden, 'old-1'), {
    allowed: true,
    resultingCount: 3,
    max: 3,
    reason: '',
  });
  const full = splitAvailability(garden, 'old-1', true);
  assert.equal(full.allowed, false);
  assert.equal(full.resultingCount, 4);
  assert.equal(full.max, 3);
  assert.match(full.reason, /拆分后会占用4个养花名额，最多3个/);
  assert.throws(() => splitCluster(garden, 'old-1', true), /拆分后会占用4个养花名额/);
  assert.deepEqual(garden, before, 'rejected full split cannot alter any record or setting');
  const partial = splitCluster(garden, 'old-1');
  assert.equal(countPlantingUnits(partial), 3);
  assert.equal(partial.clusters[0].memberIds.length, 2);
  assert.equal(splitAvailability(partial, 'old-0').allowed, false);
  assert.equal(splitAvailability(partial, 'old-0', true).allowed, false);
});

test('an isolated triple may split fully while an isolated five-member group may only split gradually', () => {
  const triple = groupFirst(legacyGarden(3), 3);
  assert.equal(splitAvailability(triple, 'old-0', true).allowed, true);
  assert.equal(countPlantingUnits(splitCluster(triple, 'old-0', true)), 3);
  let five = groupFirst(legacyGarden(5), 5);
  assert.equal(splitAvailability(five, 'old-0', true).allowed, false);
  assert.equal(splitAvailability(five, 'old-0', true).resultingCount, 5);
  assert.equal(splitAvailability(five, 'old-1').allowed, true);
  five = splitCluster(five, 'old-1');
  assert.equal(countPlantingUnits(five), 2);
  five = splitCluster(five, 'old-2');
  assert.equal(countPlantingUnits(five), 3);
  const before = structuredClone(five);
  assert.throws(() => splitCluster(five, 'old-3'), /拆分后会占用4个养花名额/);
  assert.deepEqual(five, before);
});

test('full capacity rejects partial and full splits even when the selected member owns the group', () => {
  const garden = groupFirst(legacyGarden(4), 2),
    before = structuredClone(garden);
  assert.equal(countPlantingUnits(garden), 3);
  for (const id of ['old-0', 'old-1'])
    for (const all of [false, true]) {
      assert.equal(splitAvailability(garden, id, all).resultingCount, 4);
      assert.equal(splitAvailability(garden, id, all).allowed, false);
      assert.throws(() => splitCluster(garden, id, all), /拆分后会占用4个养花名额/);
      assert.deepEqual(garden, before);
    }
});

test('legacy five-single saves retain every record and book entry, then can free slots by merging', () => {
  const original = legacyGarden(5),
    restored = normalizeGarden(JSON.parse(JSON.stringify(original)), DEFAULT_SETTINGS);
  assert.deepEqual(restored, original);
  assert.equal(restored.flowers.length, 5);
  assert.equal(restored.book.entries.length, 5);
  assert.equal(countPlantingUnits(restored), 5);
  assert.throws(() => addFlower(restored, { kind: 'tulip' }, now), /名额已满/);
  let garden = mergeClusters(restored, 'old-1', 'old-0', { seed: 1 });
  assert.equal(countPlantingUnits(garden), 4);
  assert.equal(splitAvailability(garden, 'old-0').allowed, false);
  assert.throws(() => splitCluster(garden, 'old-0'), /拆分后会占用5个养花名额/);
  garden = mergeClusters(garden, 'old-3', 'old-2', { seed: 2 });
  assert.equal(countPlantingUnits(garden), 3);
  assert.throws(() => addFlower(garden, { kind: 'tulip' }, now), /名额已满/);
  garden = mergeClusters(garden, 'old-4', 'old-0', { seed: 3 });
  assert.equal(countPlantingUnits(garden), 2);
  garden = addFlower(garden, { kind: 'tulip' }, now);
  assert.equal(countPlantingUnits(garden), 3);
  assert.equal(garden.flowers.length, 6);
  assert.equal(garden.book.entries.length, 6);
});

test('unknown and independent flower ids do not return misleading split availability', () => {
  const garden = groupFirst(legacyGarden(3), 2),
    before = structuredClone(garden);
  for (const all of [false, true]) {
    const missing = splitAvailability(garden, 'gone', all);
    assert.equal(missing.allowed, false);
    assert.equal(missing.resultingCount, 2);
    assert.equal(missing.max, 3);
    assert.match(missing.reason, /找不到/);
    assert.throws(() => splitCluster(garden, 'gone', all), /找不到/);
    const independent = splitAvailability(garden, 'old-2', all);
    assert.equal(independent.allowed, false);
    assert.equal(independent.resultingCount, 2);
    assert.match(independent.reason, /没有合栽/);
    assert.throws(() => splitCluster(garden, 'old-2', all), /没有合栽/);
  }
  assert.deepEqual(garden, before);
});

test('removal releases a slot only when the independent planting is actually gone', () => {
  let garden = groupFirst(legacyGarden(3), 3);
  garden = removeFlower(garden, 'old-0', now);
  assert.equal(countPlantingUnits(garden), 1);
  garden = removeFlower(garden, 'old-1', now);
  assert.equal(garden.clusters.length, 0);
  assert.equal(
    countPlantingUnits(garden),
    1,
    'the remaining independent flower still occupies its slot',
  );
  garden = removeFlower(garden, 'old-2', now);
  assert.equal(countPlantingUnits(garden), 0);
  assert.equal(garden.book.entries.length, 3);
});
