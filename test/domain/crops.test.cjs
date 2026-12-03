const { test } = require('node:test');
const assert = require('node:assert/strict');
const { speciesList } = require('../../src/data/species.cjs');
const { DAY, create, advance, stage, stagePlan } = require('../../src/domain/lifecycle.cjs');
const { flowerFacing } = require('../../src/domain/flower-facing.cjs');
const { advanceFlowerRecord } = require('../../src/domain/flower-book.cjs');
const { addFlower, normalizeGarden, countPlantingUnits } = require('../../src/domain/garden.cjs');
const {
  canCoPlant,
  mergeClusters,
  splitCluster,
  fullyGrown,
  validateClusters,
} = require('../../src/domain/co-planting.cjs');
const { DEFAULT_SETTINGS } = require('../../src/domain/preferences.cjs');

const started = Date.UTC(2026, 0, 5, 9);
const expectedDays = {
  tomato: [0, 2, 4, 6, 9, 12, 14, 17, 20, 24, 27, 30],
  strawberry: [0, 2, 4, 7, 11, 15, 18, 21, 24, 28, 31, 35],
  chili: [0, 2, 4, 7, 11, 15, 19, 23, 27, 33, 37, 42],
  wheat: [0, 2, 4, 6, 9, 12, 16, 19, 21, 23, 29, 33],
  rice: [0, 2, 4, 7, 11, 16, 21, 25, 27, 30, 38, 42],
  corn: [0, 2, 4, 7, 10, 14, 18, 21, 24, 28, 33, 40],
  pumpkin: [0, 2, 4, 7, 10, 14, 17, 20, 24, 30, 35, 40],
  eggplant: [0, 2, 4, 7, 11, 15, 18, 21, 25, 30, 35, 40],
  pea: [0, 2, 4, 6, 9, 12, 14, 17, 20, 23, 26, 30],
  cotton: [0, 2, 4, 7, 11, 15, 19, 22, 24, 30, 38, 45],
  pineapple: [0, 2, 4, 7, 11, 16, 21, 26, 31, 36, 42, 48],
  'cape-gooseberry': [0, 2, 4, 7, 11, 15, 18, 21, 25, 30, 35, 40],
  blueberry: [0, 2, 4, 7, 10, 13, 16, 20, 24, 28, 32, 36],
  'red-okra': [0, 2, 4, 6, 9, 12, 15, 18, 22, 26, 30, 34],
  coffee: [0, 2, 4, 7, 11, 15, 19, 24, 29, 34, 40, 46],
};
const crops = speciesList.filter((entry) => entry.category === 'crop');
const rootedCrops = new Set(['pineapple', 'blueberry', 'coffee']);
const empty = () => normalizeGarden({}, DEFAULT_SETTINGS);
const terminalLabel = (kind) => (kind === 'cotton' ? '吐絮' : '成熟');

test('the catalogue has fifteen complete crops beside the existing twenty flowers', () => {
  assert.equal(speciesList.length, 35);
  assert.equal(new Set(speciesList.map((entry) => entry.id)).size, speciesList.length);
  assert.deepEqual(crops.map((entry) => entry.id).sort(), Object.keys(expectedDays).sort());
  for (const kind of crops) {
    assert.deepEqual(
      kind.growthStages.map((step) => step.day),
      expectedDays[kind.id],
    );
    assert.equal(kind.growthStages.length, 12);
    assert.equal(new Set(kind.growthStages.map((step) => step.key)).size, 12);
    assert.equal(kind.growthStages.at(-1).key, 'bloom');
    assert.equal(kind.growthStages.at(-1).label, terminalLabel(kind.id));
    assert.equal(kind.days, expectedDays[kind.id].at(-1));
    assert.equal(kind.origin, rootedCrops.has(kind.id) ? '已生根小苗' : '种子');
    assert.ok(kind.stages[0] > 0 && kind.stages[0] < kind.stages[1]);
    assert.ok(kind.stages[1] < kind.days);
    for (const [index, step] of kind.growthStages.entries()) {
      assert.ok(step.label.trim());
      if (index) assert.ok(step.day - kind.growthStages[index - 1].day >= 2);
    }
    for (const field of ['name', 'english', 'personality', 'icon'])
      assert.ok(typeof kind[field] === 'string' && kind[field].trim());
    for (const field of ['genus', 'taxon', 'habitat']) assert.ok(kind.botany[field].trim());
    assert.equal(kind.botany.introductions.length, 3);
  }
});

test('rooted crops begin at establishment without seed-emergence milestones', () => {
  for (const kind of rootedCrops) {
    const plant = create(kind, '', started);
    const plan = stagePlan(kind);
    assert.equal(stage(plant), '定植');
    assert.equal(flowerFacing(plant).visualStage, 'rooting');
    assert.equal(plan[0].growth, 0);
    assert.equal(
      plan.some((step) => ['emerging', 'sprouting', 'cotyledons'].includes(step.key)),
      false,
    );
    advance(plant, started + 2 * DAY - 1, true);
    assert.equal(stage(plant), '定植');
    advance(plant, started + 2 * DAY, true);
    assert.equal(stage(plant), plan[1].label);
  }
});

test('every crop crosses all twelve stage boundaries without early transitions', () => {
  for (const kind of crops) {
    const flower = create(kind.id, '', started);
    const plan = stagePlan(kind.id);
    assert.equal(stage(flower), plan[0].label);
    assert.equal(flowerFacing(flower).visualStage, plan[0].key);
    for (let index = 1; index < plan.length; index++) {
      const step = plan[index];
      advance(flower, started + step.growth - 1, true);
      assert.equal(stage(flower), plan[index - 1].label, `${kind.id}: before ${step.key}`);
      assert.equal(flowerFacing(flower).visualStage, plan[index - 1].key);
      assert.equal(flower.bloomed, null);
      advance(flower, started + step.growth, true);
      assert.equal(stage(flower), step.label, `${kind.id}: reaches ${step.key}`);
      assert.equal(flowerFacing(flower).visualStage, step.key);
    }
    assert.equal(flower.bloomed, started + kind.days * DAY);
    const maturedAt = flower.bloomed;
    advance(flower, started + (kind.days + 90) * DAY, true);
    assert.equal(stage(flower), terminalLabel(kind.id));
    assert.equal(flower.growth, kind.days * DAY);
    assert.equal(flower.bloomed, maturedAt);
    assert.equal(flower.dead, false);
  }
});

test('crops use the same absence, recovery and saved record shape as flowers', () => {
  const expectedKeys = Object.keys(create('sunflower', '', started)).sort();
  for (const kind of crops) {
    const plant = create(kind.id, '', started);
    assert.deepEqual(Object.keys(plant).sort(), expectedKeys);
    assert.equal(plant.category, undefined, 'picker category is not a saved planting mode');
    advance(plant, started + 4 * DAY, false);
    assert.equal(plant.growth, 3 * DAY);
    assert.ok(plant.wilt > 0 && plant.wilt < 1);
    const wilt = plant.wilt;
    advance(plant, started + 4 * DAY + 3600000, true);
    assert.ok(plant.wilt < wilt);
    assert.equal(plant.dead, false);
    const before = structuredClone(plant);
    advance(plant, started, true);
    assert.deepEqual(plant, before);
    const garden = addFlower(empty(), { kind: kind.id, pot: 'cream' }, started);
    assert.deepEqual(normalizeGarden(JSON.parse(JSON.stringify(garden)), DEFAULT_SETTINGS), garden);
  }
});

test('a saved maturity marker never regresses a crop into earlier growth', () => {
  for (const kind of crops) {
    const plant = { ...create(kind.id, '', started), bloomed: started, growth: 0 };
    assert.equal(stage(plant), terminalLabel(kind.id));
    assert.equal(flowerFacing(plant).visualStage, 'bloom');
    advance(plant, started + DAY, true);
    assert.equal(plant.growth, kind.days * DAY);
    assert.equal(plant.bloomed, started);
    plant.wilt = 0.8;
    assert.equal(stage(plant), '正在休养');
    plant.dead = true;
    assert.equal(stage(plant), '枯枝');
  }
});

test('the shared plant book records each crop milestone once with its true crossing time', () => {
  for (const kind of crops) {
    const garden = addFlower(empty(), { kind: kind.id }, started);
    const record = garden.flowers[0];
    advanceFlowerRecord(garden, record, started + kind.days * DAY, true);
    const entry = garden.book.entries[0];
    const plan = stagePlan(kind.id);
    assert.deepEqual(
      entry.events.map((event) => event.stage),
      plan.map((step) => step.key),
    );
    assert.deepEqual(
      entry.events.map((event) => event.label),
      plan.map((step) => step.label),
    );
    assert.deepEqual(
      entry.events.map((event) => event.at),
      plan.map((step) => started + step.growth),
    );
    advanceFlowerRecord(garden, record, started + (kind.days + 10) * DAY, true);
    assert.equal(entry.events.length, 12);
    assert.equal(entry.currentStage, terminalLabel(kind.id));
  }
});

test('flowers and crops share planting capacity, mixed clusters and split limits', () => {
  let garden = empty();
  for (const kind of ['sunflower', 'corn', 'pumpkin', 'tulip', 'cotton'])
    garden = addFlower(garden, { kind }, started);
  assert.equal(countPlantingUnits(garden), 5);
  assert.throws(() => addFlower(garden, { kind: 'pea' }, started), /名额已满/);
  for (const record of garden.flowers) {
    advanceFlowerRecord(garden, record, started + 100 * DAY, true);
    assert.equal(fullyGrown(record), false, 'same settling period as a flower');
    advanceFlowerRecord(garden, record, started + 105 * DAY, true);
    assert.equal(fullyGrown(record), true);
  }
  const [flowerId, cornId] = garden.flowers.map((record) => record.id);
  assert.equal(canCoPlant(garden, flowerId, cornId), true);
  const originals = structuredClone(garden.flowers);
  garden = mergeClusters(garden, flowerId, cornId, { seed: 1001 });
  assert.equal(countPlantingUnits(garden), 4);
  assert.deepEqual(garden.flowers, originals);
  validateClusters(garden);
  const split = splitCluster(garden, flowerId);
  assert.equal(countPlantingUnits(split), 5);
  assert.equal(split.clusters.length, 0);
  garden = addFlower(garden, { kind: 'pea' }, started + 105 * DAY);
  assert.equal(countPlantingUnits(garden), 5);
  const before = structuredClone(garden);
  assert.throws(() => splitCluster(garden, cornId), /拆分后会占用6个/);
  assert.deepEqual(garden, before);
});
