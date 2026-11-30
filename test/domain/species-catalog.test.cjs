const { test } = require('node:test');
const assert = require('node:assert/strict');
const {
  DAY,
  species,
  create,
  advance,
  stage,
  stagePlan,
} = require('../../src/domain/lifecycle.cjs');
const {
  MAX_FLOWERS,
  normalizeGarden,
  addFlower,
  removeFlower,
  selectedRecord,
} = require('../../src/domain/garden.cjs');

const catalogueReady = import('../../src/data/species.js');
const started = Date.UTC(2026, 0, 5, 9);
const defaults = { pot: 'soil', size: 160, top: true, hidden: false, reminders: 6 };
// Accepted app cycles are experience settings, not a fixed ratio of real cultivation time.
const expected = {
  sunflower: { name: '向日葵', days: 9, stages: [1, 5] },
  daisy: { name: '雏菊', days: 18, stages: [2, 15] },
  tulip: { name: '郁金香', days: 18, stages: [12, 16] },
  rose: { name: '微型月季', days: 9, stages: [2, 7] },
  hydrangea: { name: '绣球花', days: 30, stages: [3, 24] },
  lavender: { name: '薰衣草', days: 12, stages: [2, 9] },
  daffodil: { name: '洋水仙', days: 18, stages: [11, 15] },
  pansy: { name: '三色堇', days: 8, stages: [1, 6] },
  marigold: { name: '矮生万寿菊', days: 7, stages: [1, 5] },
  cosmos: { name: '波斯菊', days: 8, stages: [1, 6] },
  'saussurea-laniceps': { name: '绵头雪兔子', days: 60, stages: [7, 50] },
  'rheum-nobile': { name: '塔黄', days: 90, stages: [10, 75] },
  'meconopsis-grandis': { name: '大花绿绒蒿', days: 35, stages: [5, 28] },
  'androsace-tapete': { name: '垫状点地梅', days: 50, stages: [7, 42] },
  'gentiana-sino-ornata': { name: '华丽龙胆', days: 45, stages: [5, 37] },
  'oxalis-triangularis': { name: '紫叶酢浆草', days: 18, stages: [3, 13] },
  'convallaria-majalis': { name: '铃兰', days: 24, stages: [4, 19] },
  'albuca-spiralis': { name: '螺旋弹簧草', days: 35, stages: [5, 28] },
  'lithops-lesliei': { name: '生石花', days: 60, stages: [5, 50] },
  'mimosa-pudica': { name: '含羞草', days: 21, stages: [2, 15] },
};
const ids = Object.keys(expected);
const rootedAdditions = [
  'saussurea-laniceps',
  'rheum-nobile',
  'meconopsis-grandis',
  'androsace-tapete',
  'gentiana-sino-ornata',
  'oxalis-triangularis',
  'convallaria-majalis',
  'albuca-spiralis',
  'lithops-lesliei',
];
const empty = () => normalizeGarden({}, defaults);

test('the production catalogue exposes all twenty complete species without aliases or duplicates', async () => {
  const { speciesList } = await catalogueReady;
  assert.ok(Array.isArray(speciesList));
  assert.equal(speciesList.length, 20);
  assert.deepEqual(speciesList.map((item) => item.id).sort(), [...ids].sort());
  assert.deepEqual(Object.keys(species).sort(), [...ids].sort());
  for (const entry of speciesList) {
    const wanted = expected[entry.id];
    assert.equal(entry.name, wanted.name);
    assert.equal(entry.days, wanted.days);
    assert.deepEqual(entry.stages, wanted.stages);
    for (const key of ['english', 'personality', 'icon'])
      assert.ok(
        typeof entry[key] === 'string' && entry[key].trim(),
        `${entry.id}: ${key} is present`,
      );
  }
});

test('rooted additions establish before their first seedling milestone without seed-emergence records', () => {
  for (const kind of rootedAdditions) {
    assert.equal(species[kind].origin, '已生根小苗');
    assert.equal(species[kind].rootDays, expected[kind].stages[0]);
    assert.deepEqual(
      stagePlan(kind).map((step) => step.key),
      ['rooting', 'seedling', 'bud', 'bloom'],
    );
    const flower = create(kind, '', started);
    assert.equal(stage(flower), '扎根');
    advance(flower, started + expected[kind].stages[0] * DAY - 1, true);
    assert.equal(stage(flower), '扎根');
    advance(flower, started + expected[kind].stages[0] * DAY, true);
    assert.equal(stage(flower), '幼苗');
  }
});

test('mimosa grows from a seed through emergence and sprouting before its juvenile leaves', () => {
  assert.equal(species['mimosa-pudica'].origin, '种子');
  assert.equal(species['mimosa-pudica'].rootDays, undefined);
  assert.deepEqual(
    stagePlan('mimosa-pudica').map((step) => step.key),
    ['emerging', 'sprouting', 'seedling', 'bud', 'bloom'],
  );
  const flower = create('mimosa-pudica', '', started);
  assert.equal(stage(flower), '破土');
  advance(flower, started + 0.4 * DAY, true);
  assert.equal(stage(flower), '萌芽');
  advance(flower, started + 2 * DAY, true);
  assert.equal(stage(flower), '幼苗');
});

test('lifecycle data matches the defined sprout, bud and bloom times', () => {
  for (const [kind, wanted] of Object.entries(expected)) {
    assert.ok(Object.hasOwn(species, kind), `${kind}: a real supported species`);
    assert.equal(species[kind].name, wanted.name);
    assert.equal(species[kind].days, wanted.days);
    assert.deepEqual(species[kind].stages, wanted.stages);
    assert.ok(
      0 < species[kind].stages[0] &&
        species[kind].stages[0] < species[kind].stages[1] &&
        species[kind].stages[1] < species[kind].days,
    );
  }
});

test('each species can be created and advances to its own bud and full-bloom boundaries', () => {
  for (const [kind, { name, days, stages }] of Object.entries(expected)) {
    const flower = create(kind, '   ', started);
    assert.equal(flower.kind, kind);
    assert.equal(flower.name, name);
    assert.equal(flower.planted, started);
    assert.equal(flower.checked, started);
    assert.equal(flower.growth, 0);
    assert.equal(flower.bloomed, null);
    advance(flower, started + (stages[1] - 1e-5) * DAY, true);
    assert.notEqual(stage(flower), '花苞', `${kind}: not a bud prematurely`);
    assert.notEqual(stage(flower), '盛开', `${kind}: not blooming prematurely`);
    advance(flower, started + stages[1] * DAY, true);
    assert.equal(stage(flower), '花苞', `${kind}: visible bud on the accepted day`);
    advance(flower, started + (days - 1e-5) * DAY, true);
    assert.equal(stage(flower), '花苞');
    assert.equal(flower.bloomed, null);
    advance(flower, started + days * DAY, true);
    assert.equal(stage(flower), '盛开');
    assert.equal(flower.bloomed, started + days * DAY);
    advance(flower, started + (days + 60) * DAY, true);
    assert.equal(
      stage(flower),
      '盛开',
      `${kind}: continued companionship does not expire its bloom`,
    );
    assert.equal(flower.growth, days * DAY);
    assert.equal(flower.dead, false);
    assert.equal(flower.bloomed, started + days * DAY);
  }
});

test('every new species follows the same bounded absence and recovery lifecycle', () => {
  for (const kind of ids.slice(3)) {
    const flower = create(kind, '', started);
    // A Monday-to-Friday absence consists of four counted working days.
    advance(flower, started + 4 * DAY, false);
    assert.ok(flower.wilt > 0 && flower.wilt < 1, `${kind}: safely recoverable wilt`);
    assert.equal(flower.growth, 3 * DAY);
    assert.equal(flower.dead, false);
    const wilt = flower.wilt;
    advance(flower, started + 4 * DAY + 3600000, true);
    assert.ok(flower.wilt < wilt, `${kind}: companionship recovers its health`);
    assert.ok(Number.isFinite(flower.growth) && flower.growth <= expected[kind].days * DAY);
  }
});

test('all kinds can be planted alone with their own name and serializable saved state', () => {
  for (const kind of ids) {
    const initial = empty(),
      garden = addFlower(initial, { kind }, started),
      record = selectedRecord(garden);
    assert.equal(initial.flowers.length, 0);
    assert.equal(record.flower.kind, kind);
    assert.equal(record.flower.name, expected[kind].name);
    assert.equal(record.settings.hidden, false);
    assert.equal(record.settings.pot, 'soil');
    assert.deepEqual(normalizeGarden(JSON.parse(JSON.stringify(garden)), defaults), garden);
  }
});

test('three planting slots apply to every mixture and to three separate copies of one species', () => {
  assert.equal(MAX_FLOWERS, 3);
  for (let index = 0; index < ids.length; index++)
    for (const mixed of [false, true]) {
      let garden = empty();
      const kinds = Array.from(
        { length: MAX_FLOWERS },
        (_, slot) => ids[(index + (mixed ? slot : 0)) % ids.length],
      );
      for (const [slot, kind] of kinds.entries())
        garden = addFlower(garden, { kind, name: `第${slot + 1}株` }, started + slot);
      assert.equal(garden.flowers.length, MAX_FLOWERS);
      assert.equal(new Set(garden.flowers.map((record) => record.id)).size, MAX_FLOWERS);
      assert.deepEqual(
        garden.flowers.map((record) => record.flower.kind),
        kinds,
      );
      const before = structuredClone(garden);
      assert.throws(
        () => addFlower(garden, { kind: ids[(index + MAX_FLOWERS) % ids.length] }, started + 10),
        /名额已满，最多3个/,
      );
      assert.deepEqual(
        garden,
        before,
        `${kinds.join('/')}: rejected fourth planting cannot alter the existing three`,
      );
      const removed = removeFlower(garden, garden.flowers[1].id);
      const replaced = addFlower(
        removed,
        { kind: ids[(index + MAX_FLOWERS) % ids.length] },
        started + 10,
      );
      assert.equal(replaced.flowers.length, MAX_FLOWERS);
      assert.deepEqual(
        replaced.flowers.slice(0, MAX_FLOWERS - 1),
        before.flowers.filter((_, slot) => slot !== 1),
      );
    }
});

test('adding an expanded species never rewrites a current flower or its per-plant settings', () => {
  for (const kind of ids.slice(3)) {
    const first = addFlower(
      empty(),
      { kind: 'sunflower', name: '原来的花', pot: 'cream' },
      started,
    );
    first.flowers[0].flower.growth = 2.7 * DAY;
    first.flowers[0].settings.size = 280;
    first.flowers[0].position = { x: -40, y: 120, width: 280, height: 434 };
    first.flowers[0].flowerBounds = { left: 0.15, right: 0.85, top: 0.3, bottom: 0.98 };
    const before = structuredClone(first),
      added = addFlower(first, { kind, pot: 'clay' }, started + 3 * DAY);
    assert.deepEqual(first, before);
    assert.deepEqual(added.flowers[0], before.flowers[0]);
    assert.equal(selectedRecord(added).flower.kind, kind);
    assert.equal(selectedRecord(added).flower.growth, 0);
    assert.equal(selectedRecord(added).settings.pot, 'clay');
    assert.equal(added.flowers[0].settings.pot, 'cream');
  }
});

test('corrected schedules preserve previously opened legacy flowers while leaving young progress intact', () => {
  for (const [kind, oldDays] of [
    ['daisy', 12],
    ['tulip', 15],
    ['saussurea-laniceps', 18],
    ['rheum-nobile', 30],
    ['meconopsis-grandis', 16],
    ['androsace-tapete', 14],
    ['gentiana-sino-ornata', 18],
  ]) {
    const bloomed = started + oldDays * DAY;
    const legacy = {
      ...create(kind, '老朋友', started),
      growth: oldDays * DAY,
      checked: bloomed,
      lastSeen: bloomed,
      bloomed,
    };
    assert.equal(stage(legacy), '盛开', `${kind}: read-only status respects the old bloom marker`);
    const garden = normalizeGarden({ flower: legacy, settings: defaults }, defaults),
      record = selectedRecord(garden);
    advance(record.flower, bloomed + 1000, true);
    assert.equal(stage(record.flower), '盛开');
    assert.equal(record.flower.bloomed, bloomed);
    assert.equal(record.flower.growth, expected[kind].days * DAY);
    const young = {
      ...create(kind, '还在长', started),
      growth: 4 * DAY,
      checked: started + 4 * DAY,
      lastSeen: started + 4 * DAY,
    };
    const normalized = normalizeGarden({ flower: young, settings: defaults }, defaults);
    assert.equal(selectedRecord(normalized).flower.growth, 4 * DAY);
    assert.equal(selectedRecord(normalized).flower.bloomed, null);
  }
});
