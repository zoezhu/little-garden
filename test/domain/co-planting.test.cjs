const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DAY, create } = require('../../src/domain/lifecycle.cjs');
const { normalizeGarden, removeFlower } = require('../../src/domain/garden.cjs');
const { DEFAULT_SETTINGS } = require('../../src/domain/preferences.cjs');
const { speciesList } = require('../../src/data/species.cjs');
const { loadGarden, saveGarden } = require('../../src/main/storage.cjs');
const {
  fullyGrown,
  clusterFor,
  canCoPlant,
  mergeClusters,
  setClusterSpacing,
  swapClusterMembers,
  splitCluster,
  validateClusters,
  profiles,
  heightBase,
} = require('../../src/domain/co-planting.cjs');

const now = Date.UTC(2026, 10, 30, 4);
function gardenOf(kinds = ['sunflower', 'tulip']) {
  // A saved-record fixture can deliberately exceed today's planting slots;
  // migration preserves those historical flowers instead of dropping them.
  return normalizeGarden(
    {
      flowers: kinds.map((kind, index) => ({
        id: `plant-${index}`,
        flower: {
          ...create(kind, `花${index}`, now - 90 * DAY),
          bloomed: now - 5 * DAY,
          checked: now,
          lastSeen: now,
          growth: 90 * DAY,
        },
        settings: { ...DEFAULT_SETTINGS, reminders: index % 2 ? 3 : 0 },
        position: { x: 100 + index * 240, y: 100, width: 220, height: 341 },
        clockQuestion: false,
      })),
    },
    DEFAULT_SETTINGS,
  );
}
const height = (appearance) => appearance.variation * appearance.stem;
const appearanceOnly = (appearance) => ({
  variation: appearance.variation,
  stem: appearance.stem,
  lean: appearance.lean,
});
const visualOrder = (cluster) =>
  [...cluster.memberIds].sort((a, b) => cluster.layout[a].x - cluster.layout[b].x);

test('swapping nonadjacent flowers only moves those two horizontal positions', () => {
  let garden = gardenOf(['sunflower', 'sunflower', 'tulip', 'lavender', 'rose']);
  garden = mergeClusters(garden, 'plant-1', 'plant-0', { seed: 81 });
  garden = mergeClusters(garden, 'plant-2', 'plant-0', { seed: 82 });
  garden = mergeClusters(garden, 'plant-4', 'plant-3', { seed: 83 });
  const group = clusterFor(garden, 'plant-0');
  group.flowerBounds = { left: 0.1, top: 0.1, right: 0.9, bottom: 0.9 };
  group.rootBounds = { left: 0.2, top: 0.8, right: 0.8, bottom: 0.9 };
  const before = structuredClone(garden),
    order = visualOrder(group),
    firstId = order[0],
    secondId = order[2],
    swapped = swapClusterMembers(garden, {
      flowerId: 'plant-1',
      clusterId: group.id,
      firstId,
      secondId,
      expectedOrder: order,
    }),
    expected = structuredClone(before),
    nextGroup = clusterFor(expected, 'plant-0');
  nextGroup.layout[firstId].x = group.layout[secondId].x;
  nextGroup.layout[secondId].x = group.layout[firstId].x;
  delete nextGroup.flowerBounds;
  delete nextGroup.rootBounds;
  assert.deepEqual(
    swapped,
    expected,
    'appearance, window owner, depth, spacing and other groups survive',
  );
  assert.deepEqual(garden, before, 'the original garden is not mutated');
  assert.deepEqual(visualOrder(clusterFor(swapped, 'plant-0')), [order[2], order[1], order[0]]);
  validateClusters(swapped);
});

test('swap refuses stale order, invalid members and stale scope without changing any plant', () => {
  const garden = mergeClusters(gardenOf(['sunflower', 'tulip', 'rose']), 'plant-0', 'plant-1', {
      seed: 84,
    }),
    group = garden.clusters[0],
    before = structuredClone(garden),
    target = {
      flowerId: 'plant-0',
      clusterId: group.id,
      firstId: 'plant-0',
      secondId: 'plant-1',
      expectedOrder: visualOrder(group),
    };
  for (const patch of [
    { flowerId: undefined },
    { flowerId: 'missing' },
    { flowerId: 'plant-2' },
    { clusterId: 'stale' },
    { firstId: 'plant-2' },
    { firstId: 'constructor' },
    { secondId: 'plant-0' },
    { secondId: null },
    { expectedOrder: undefined },
    { expectedOrder: ['plant-0', 'plant-0'] },
    { expectedOrder: [...target.expectedOrder].reverse() },
    { expectedOrder: [...target.expectedOrder, 'plant-2'] },
  ]) {
    assert.throws(() => swapClusterMembers(garden, { ...target, ...patch }));
    assert.deepEqual(garden, before);
  }
  assert.throws(() => swapClusterMembers(garden, null), /找不到/);
  const swapped = swapClusterMembers(garden, target);
  assert.throws(() => swapClusterMembers(swapped, target), /排列已经变化/);
  assert.throws(() => swapClusterMembers(splitCluster(garden, 'plant-0'), target), /合栽已经变化/);
});

test('a persisted swap can be undone without rolling back later spacing or individual settings', (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'bloom-order-domain-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const file = path.join(directory, 'garden.json'),
    garden = mergeClusters(gardenOf(), 'plant-0', 'plant-1', { seed: 85 }),
    group = garden.clusters[0],
    target = {
      flowerId: 'plant-0',
      clusterId: group.id,
      firstId: 'plant-0',
      secondId: 'plant-1',
      expectedOrder: visualOrder(group),
    };
  const swapped = swapClusterMembers(garden, target);
  saveGarden(file, swapped);
  let loaded = loadGarden(file, DEFAULT_SETTINGS);
  assert.deepEqual(loaded, swapped);
  loaded = setClusterSpacing(loaded, 'plant-0', group.id, 120);
  loaded.flowers[0].settings.reminders = 3;
  const undone = swapClusterMembers(loaded, {
    ...target,
    expectedOrder: visualOrder(loaded.clusters[0]),
  });
  assert.deepEqual(undone.clusters[0].layout, group.layout);
  assert.equal(undone.clusters[0].spacing, 120);
  assert.equal(undone.flowers[0].settings.reminders, 3);
});

test('eligibility waits until every flower finishes the five-day bloom settling period', () => {
  const garden = gardenOf();
  assert.equal(canCoPlant(garden, 'plant-0', 'plant-1'), true);
  const flower = garden.flowers[0].flower;
  flower.checked--;
  assert.equal(fullyGrown(garden.flowers[0]), false);
  flower.checked++;
  assert.equal(fullyGrown(garden.flowers[0]), true);
  for (const change of [{ dead: true }, { wilt: 0.1 }, { bloomed: null }, { checked: NaN }]) {
    const modified = structuredClone(garden);
    Object.assign(modified.flowers[0].flower, change);
    assert.equal(canCoPlant(modified, 'plant-0', 'plant-1'), false);
  }
  garden.flowers[1].clockQuestion = true;
  assert.equal(canCoPlant(garden, 'plant-0', 'plant-1'), false);
  assert.equal(canCoPlant(garden, 'missing', 'plant-1'), false);
  assert.equal(canCoPlant(garden, 'plant-0', 'plant-0'), false);
});

test('only matching carriers merge and the target supplies shared display settings', () => {
  const garden = gardenOf();
  garden.flowers[0].settings.pot = 'cream';
  assert.equal(canCoPlant(garden, 'plant-0', 'plant-1'), false);
  assert.throws(() => mergeClusters(garden, 'plant-0', 'plant-1'), /栽种方式相同/);
  garden.flowers[1].settings.pot = 'cream';
  Object.assign(garden.flowers[1].settings, { size: 280, transparency: 25, top: false });
  const snapshot = structuredClone(garden);
  const merged = mergeClusters(garden, 'plant-0', 'plant-1', { seed: 123 });
  assert.deepEqual(garden, snapshot, 'merge does not mutate the source garden');
  assert.deepEqual(merged.flowers, garden.flowers, 'records and all original settings survive');
  assert.deepEqual(merged.book, garden.book, 'no fake growth or flower-book events');
  const cluster = clusterFor(merged, 'plant-0');
  assert.equal(clusterFor(merged, 'plant-1'), cluster);
  assert.deepEqual(cluster.memberIds, ['plant-1', 'plant-0']);
  assert.deepEqual(cluster.settings, {
    pot: 'cream',
    size: 280,
    transparency: 25,
    top: false,
    pass: false,
  });
  assert.equal(Object.hasOwn(cluster.settings, 'reminders'), false);
  assert.equal(canCoPlant(merged, 'plant-0', 'plant-1'), false);
  validateClusters(merged);
});

test('random appearance is reproducible per seed, varies per composition, and is never redrawn on normalization', () => {
  const garden = gardenOf(['sunflower', 'sunflower']);
  const first = mergeClusters(garden, 'plant-0', 'plant-1', { seed: 42 });
  const same = mergeClusters(garden, 'plant-0', 'plant-1', { seed: 42 });
  const other = mergeClusters(garden, 'plant-0', 'plant-1', { seed: 57 });
  assert.deepEqual(first.clusters[0].layout, same.clusters[0].layout);
  assert.notDeepEqual(first.clusters[0].layout, other.clusters[0].layout);
  const heights = Object.values(first.clusters[0].layout).map(height);
  assert.ok(Math.abs(heights[0] - heights[1]) > 0.08, 'two sunflowers visibly differ in height');
  assert.deepEqual(normalizeGarden(JSON.parse(JSON.stringify(first)), DEFAULT_SETTINGS), first);
});

test('adding companions preserves existing appearance and every original identity', () => {
  const garden = gardenOf(['sunflower', 'tulip', 'daisy', 'lavender', 'cosmos']);
  let merged = mergeClusters(garden, 'plant-0', 'plant-1', { seed: 12 });
  const before = structuredClone(merged.clusters[0]);
  merged.clusters[0].flowerBounds = { left: 0.1, top: 0.1, right: 0.9, bottom: 0.9 };
  merged.clusters[0].rootBounds = { left: 0.2, top: 0.8, right: 0.8, bottom: 0.9 };
  merged = mergeClusters(merged, 'plant-2', 'plant-0', { seed: 39 });
  assert.equal(merged.clusters[0].id, before.id);
  for (const id of before.memberIds)
    assert.deepEqual(
      appearanceOnly(merged.clusters[0].layout[id]),
      appearanceOnly(before.layout[id]),
    );
  assert.equal(merged.clusters[0].flowerBounds, undefined);
  assert.equal(merged.clusters[0].rootBounds, undefined);
  merged = mergeClusters(merged, 'plant-3', 'plant-4', { seed: 7 });
  assert.equal(merged.clusters.length, 2);
  merged = mergeClusters(merged, 'plant-3', 'plant-0', { seed: 99 });
  assert.equal(merged.clusters.length, 1);
  assert.equal(merged.clusters[0].memberIds.length, 5);
  assert.deepEqual(merged.flowers, garden.flowers);
  validateClusters(merged);
  const sixth = gardenOf(Array(6).fill('tulip'));
  sixth.clusters = structuredClone(merged.clusters);
  assert.equal(canCoPlant(sixth, 'plant-5', 'plant-0'), false);
});

test('five identical flowers keep distinct bounded heights; compact plants never grow long stems', () => {
  for (const kind of ['sunflower', 'androsace-tapete', 'lithops-lesliei']) {
    let garden = gardenOf(Array(5).fill(kind));
    garden = mergeClusters(garden, 'plant-0', 'plant-1', { seed: 1234 });
    for (let index = 2; index < 5; index++)
      garden = mergeClusters(garden, `plant-${index}`, 'plant-0', { seed: 100 + index });
    const layout = Object.values(garden.clusters[0].layout);
    const heights = layout.map(height).sort((a, b) => a - b);
    const amplitude = profiles[kind].variation;
    assert.ok(heights[0] >= 1 - amplitude - 1e-9 && heights[4] <= 1 + amplitude + 1e-9);
    assert.ok(heights[4] - heights[0] > amplitude, 'the group is not five almost-identical copies');
    for (let i = 1; i < heights.length; i++) assert.ok(heights[i] - heights[i - 1] > 0.012);
    if (kind !== 'sunflower') assert.ok(layout.every((item) => item.stem === 1 && item.lean === 0));
    assert.ok(new Set(layout.map((item) => item.x)).size === 5);
    validateClusters(garden);
  }
});

test('split one or all restores individual preferences and places root areas apart', () => {
  let garden = gardenOf(['sunflower', 'tulip', 'daisy']);
  const individual = structuredClone(garden.flowers);
  garden = mergeClusters(garden, 'plant-0', 'plant-1', { seed: 16 });
  garden = mergeClusters(garden, 'plant-2', 'plant-0', { seed: 17 });
  garden.clusters[0].position = { x: 200, y: 140, width: 453, height: 341 };
  const oldLayout = structuredClone(garden.clusters[0].layout);
  Object.assign(garden.clusters[0].settings, { pot: 'clay', size: 280 });
  garden.flowers[2].settings.hidden = true;
  individual[2].settings.hidden = true;
  const split = splitCluster(garden, 'plant-2');
  assert.equal(split.clusters.length, 1);
  assert.deepEqual(split.clusters[0].layout, {
    'plant-0': oldLayout['plant-0'],
    'plant-1': oldLayout['plant-1'],
  });
  assert.equal(clusterFor(split, 'plant-2'), null);
  assert.ok(split.flowers[2].position.x >= 200 + 453 + 20);
  for (const [index, record] of split.flowers.entries()) {
    assert.deepEqual(record.settings, individual[index].settings);
    assert.deepEqual(record.flower, individual[index].flower);
  }
  const apart = splitCluster(split, 'plant-0');
  assert.equal(apart.clusters.length, 0, 'one remaining flower cannot be a group');
  const firstTwo = apart.flowers.slice(0, 2).sort((a, b) => a.position.x - b.position.x);
  assert.ok(firstTwo[1].position.x >= firstTwo[0].position.x + firstTwo[0].position.width + 20);
  const all = splitCluster(garden, 'plant-0', true);
  assert.equal(all.clusters.length, 0);
  assert.deepEqual(
    all.flowers.map((record) => record.settings),
    individual.map((record) => record.settings),
  );
  assert.equal(garden.clusters.length, 1, 'splitting does not mutate the input');
  assert.throws(() => splitCluster(all, 'plant-0'), /没有合栽/);
});

test('removing one member keeps the remaining group, then dissolves a singleton without losing history', () => {
  let garden = gardenOf(['sunflower', 'tulip', 'daisy']);
  garden = mergeClusters(garden, 'plant-0', 'plant-1', { seed: 15 });
  garden = mergeClusters(garden, 'plant-2', 'plant-0', { seed: 22 });
  garden = removeFlower(garden, 'plant-1', now);
  assert.deepEqual(garden.clusters[0].memberIds, ['plant-0', 'plant-2']);
  validateClusters(garden);
  garden = removeFlower(garden, 'plant-0', now);
  assert.deepEqual(garden.clusters, []);
  assert.equal(garden.flowers[0].id, 'plant-2');
  assert.equal(garden.book.entries.length, 3, 'all original plantings remain in the book');
});

test('saved groups survive real disk reload with identical seeded appearance and settings', (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'bloom-cluster-domain-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const file = path.join(directory, 'garden.json');
  const garden = mergeClusters(gardenOf(), 'plant-0', 'plant-1', { seed: 19 });
  saveGarden(file, garden);
  const restored = loadGarden(file, DEFAULT_SETTINGS);
  assert.deepEqual(restored, garden);
  const corrupted = structuredClone(garden);
  corrupted.clusters[0].layout['plant-0'].variation = 8;
  const serialized = JSON.stringify(corrupted);
  fs.writeFileSync(file, serialized);
  assert.throws(() => loadGarden(file, DEFAULT_SETTINGS), /合栽成员或外观无效/);
  assert.equal(
    fs.readFileSync(file, 'utf8'),
    serialized,
    'invalid input remains untouched for recovery',
  );
});

test('malformed group membership and invalid geometry fail validation instead of dropping records', () => {
  const valid = mergeClusters(gardenOf(['sunflower', 'tulip', 'daisy']), 'plant-0', 'plant-1', {
    seed: 3,
  });
  for (const corrupt of [
    (value) => {
      value.clusters = {};
    },
    (value) => {
      value.clusters[0].memberIds.push('missing');
    },
    (value) => {
      value.clusters[0].memberIds[1] = value.clusters[0].memberIds[0];
    },
    (value) => {
      value.clusters.push(structuredClone(value.clusters[0]));
    },
    (value) => {
      value.clusters[0].seed = NaN;
    },
    (value) => {
      value.clusters[0].settings.pot = 'unknown';
    },
    (value) => {
      value.clusters[0].settings.transparency = 101;
    },
    (value) => {
      value.clusters[0].position.width = 0;
    },
    (value) => {
      value.clusters[0].rootBounds = { left: 0.8, right: 0.2, top: 0.8, bottom: 0.9 };
    },
  ]) {
    const invalid = structuredClone(valid);
    corrupt(invalid);
    assert.throws(() => validateClusters(invalid), /合栽/);
  }
  const crossGroup = structuredClone(valid);
  const duplicate = structuredClone(valid.clusters[0]);
  duplicate.id = 'another-group';
  crossGroup.clusters.push(duplicate);
  assert.throws(() => validateClusters(crossGroup), /合栽成员/);
});

test('every species has documented calibration and shared mapping preserves physical height order', () => {
  assert.deepEqual(Object.keys(profiles).sort(), speciesList.map((kind) => kind.id).sort());
  for (const profile of Object.values(profiles)) {
    assert.ok(profile.heightCm[0] > 0 && profile.heightCm[1] >= profile.heightCm[0]);
    assert.ok(['upright', 'bushy', 'cushion', 'succulent'].includes(profile.habit));
    assert.ok(profile.variation > 0 && profile.variation < 0.2);
    assert.match(profile.sourceUrl, /^https:\/\//);
    assert.ok(profile.calibration);
  }
  assert.ok(heightBase('sunflower') > heightBase('tulip'));
  assert.ok(heightBase('tulip') > heightBase('daisy'));
  assert.ok(heightBase('daisy') > heightBase('lithops-lesliei'));
  assert.ok(heightBase('rheum-nobile') > heightBase('saussurea-laniceps'));
  assert.ok(heightBase('coffee') > heightBase('blueberry'));
  assert.ok(heightBase('cape-gooseberry') > heightBase('pineapple'));
  assert.ok(heightBase('red-okra') > heightBase('blueberry'));
  assert.ok(heightBase('corn') > heightBase('coffee'));
});

test('group references reject ids that would be repaired or made ambiguous during migration', () => {
  const garden = mergeClusters(gardenOf(), 'plant-0', 'plant-1', { seed: 2 });
  for (const invalidId of [1, '', '  ']) {
    const malformed = structuredClone(garden),
      group = malformed.clusters[0];
    malformed.flowers[0].id = invalidId;
    group.memberIds[group.memberIds.indexOf('plant-0')] = invalidId;
    group.layout[invalidId] = group.layout['plant-0'];
    delete group.layout['plant-0'];
    assert.throws(() => validateClusters(malformed), /合栽成员/);
    assert.throws(() => normalizeGarden(malformed, DEFAULT_SETTINGS), /合栽成员/);
  }
  const ambiguous = structuredClone(garden);
  ambiguous.flowers.push(structuredClone(ambiguous.flowers[0]));
  assert.throws(() => validateClusters(ambiguous), /合栽成员/);
  const dangling = structuredClone(garden);
  dangling.flowers.splice(0, 1);
  assert.throws(() => normalizeGarden(dangling, DEFAULT_SETTINGS), /合栽成员/);
});

test('opaque legacy ids cannot be mistaken for inherited appearance properties', () => {
  const garden = gardenOf();
  garden.flowers[0].id = 'constructor';
  garden.flowers[1].id = '__proto__';
  garden.activeFlowerId = 'constructor';
  const merged = mergeClusters(garden, 'constructor', '__proto__', { seed: 11 });
  assert.ok(Object.hasOwn(merged.clusters[0].layout, 'constructor'));
  assert.ok(Object.hasOwn(merged.clusters[0].layout, '__proto__'));
  validateClusters(merged);
  const loaded = normalizeGarden(JSON.parse(JSON.stringify(merged)), DEFAULT_SETTINGS);
  assert.deepEqual(loaded.clusters, merged.clusters);
});

test('upright height separation remains visible for two through five peers across saved joins', () => {
  for (let seed = 1; seed <= 32; seed++) {
    let garden = gardenOf(Array(5).fill('sunflower'));
    for (let index = 1; index < 5; index++) {
      garden = mergeClusters(garden, `plant-${index}`, 'plant-0', { seed: seed * 37 + index });
      const heights = Object.values(garden.clusters[0].layout)
          .map(height)
          .sort((a, b) => a - b),
        minimum = [0, 0, 0.12, 0.085, 0.06, 0.05][index + 1];
      for (let peer = 1; peer < heights.length; peer++)
        assert.ok(
          heights[peer] - heights[peer - 1] >= minimum - 1e-9,
          `${index + 1} peers with seed ${seed} need a visible gap`,
        );
    }
  }
});

test('too-close saved peers are re-spaced without reversing their established height order', () => {
  let garden = gardenOf(['sunflower', 'sunflower', 'sunflower', 'tulip']);
  garden = mergeClusters(garden, 'plant-1', 'plant-0', { seed: 16 });
  garden = mergeClusters(garden, 'plant-2', 'plant-0', { seed: 17 });
  const group = garden.clusters[0];
  for (const [id, target] of [
    ['plant-0', 1.0653],
    ['plant-1', 0.86],
    ['plant-2', 0.9901],
  ]) {
    group.layout[id].variation = 1 + (target - 1) * 0.23;
    group.layout[id].stem = target / group.layout[id].variation;
  }
  const before = group.memberIds.toSorted(
    (a, b) => height(group.layout[a]) - height(group.layout[b]),
  );
  const joined = mergeClusters(garden, 'plant-3', 'plant-0', { seed: 18 }),
    layout = joined.clusters[0].layout,
    after = [...group.memberIds].sort((a, b) => height(layout[a]) - height(layout[b]));
  assert.deepEqual(after, before);
  for (let index = 1; index < after.length; index++)
    assert.ok(height(layout[after[index]]) - height(layout[after[index - 1]]) >= 0.085 - 1e-9);
  for (const id of group.memberIds)
    assert.ok(
      Math.abs(height(layout[id]) - height(group.layout[id])) < 0.02,
      'repair needs only a small correction for the observed QA layout',
    );
});

test('saved horizontal randomness is reproducible, bounded, and keeps existing member order', () => {
  const original = gardenOf(['sunflower', 'tulip', 'daisy', 'lavender', 'cosmos']);
  let garden = mergeClusters(original, 'plant-1', 'plant-0', { seed: 40 });
  for (let index = 2; index < 5; index++) {
    const before = Object.entries(garden.clusters[0].layout)
      .sort((a, b) => a[1].x - b[1].x)
      .map(([id]) => id);
    const joined = mergeClusters(garden, `plant-${index}`, 'plant-0', { seed: 40 + index });
    const repeat = mergeClusters(garden, `plant-${index}`, 'plant-0', { seed: 40 + index });
    assert.deepEqual(joined.clusters[0].layout, repeat.clusters[0].layout);
    const ordered = Object.entries(joined.clusters[0].layout).sort((a, b) => a[1].x - b[1].x);
    assert.deepEqual(
      ordered.map(([id]) => id).filter((id) => before.includes(id)),
      before,
    );
    const gaps = ordered.slice(1).map((entry, i) => entry[1].x - ordered[i][1].x);
    assert.ok(gaps.every((gap) => gap >= (0.76 / index) * 0.79));
    assert.ok(Math.max(...gaps) - Math.min(...gaps) > 0.001, 'spacing is not a rigid equal grid');
    assert.ok(ordered[0][1].x >= 0.1 && ordered.at(-1)[1].x <= 0.9);
    garden = joined;
  }
});

test('spacing changes only the named cluster geometry, never its random appearance or individual records', () => {
  let garden = gardenOf(['sunflower', 'tulip', 'daisy', 'lavender']);
  garden = mergeClusters(garden, 'plant-1', 'plant-0', { seed: 1 });
  garden = mergeClusters(garden, 'plant-3', 'plant-2', { seed: 2 });
  const cluster = clusterFor(garden, 'plant-0');
  assert.equal(cluster.spacing, 55, 'two independent flowers create a compact group');
  cluster.flowerBounds = { left: 0.1, top: 0.1, right: 0.9, bottom: 0.9 };
  cluster.rootBounds = { left: 0.2, top: 0.8, right: 0.8, bottom: 0.9 };
  const before = structuredClone(garden),
    adjusted = setClusterSpacing(garden, 'plant-1', cluster.id, 155),
    after = clusterFor(adjusted, 'plant-0');
  assert.deepEqual(garden, before, 'the source is unchanged');
  assert.equal(after.spacing, 155);
  assert.equal(after.flowerBounds, undefined);
  assert.equal(after.rootBounds, undefined);
  const expected = { ...cluster, spacing: 155 };
  delete expected.flowerBounds;
  delete expected.rootBounds;
  assert.deepEqual(after, expected, 'only spacing and stale bounds can change');
  assert.deepEqual(after.layout, cluster.layout);
  assert.equal(after.seed, cluster.seed);
  assert.deepEqual(adjusted.flowers, before.flowers);
  assert.deepEqual(adjusted.book, before.book);
  assert.deepEqual(clusterFor(adjusted, 'plant-2'), clusterFor(before, 'plant-2'));
});

test('repeated spacing submissions preserve reported geometry, including the implicit legacy default', () => {
  for (const spacing of [undefined, 25, 40, 50, 55, 100, 160]) {
    const garden = mergeClusters(gardenOf(), 'plant-0', 'plant-1', { seed: 73 }),
      cluster = garden.clusters[0];
    if (spacing === undefined) delete cluster.spacing;
    else cluster.spacing = spacing;
    cluster.flowerBounds = { left: 0.1, top: 0.1, right: 0.9, bottom: 0.9 };
    cluster.rootBounds = { left: 0.2, top: 0.8, right: 0.8, bottom: 0.9 };
    const before = structuredClone(garden),
      adjusted = setClusterSpacing(garden, 'plant-0', cluster.id, spacing ?? 100);
    assert.notEqual(adjusted, garden, 'the setter still returns an independent copy');
    assert.deepEqual(garden, before, 'the source is unchanged');
    assert.deepEqual(adjusted.clusters[0], { ...cluster, spacing: spacing ?? 100 });
    assert.deepEqual(setClusterSpacing(adjusted, 'plant-1', cluster.id, spacing ?? 100), adjusted);
  }
});

test('changing a legacy reference-spacing group to the compact default invalidates its bounds', () => {
  const garden = mergeClusters(gardenOf(), 'plant-0', 'plant-1', { seed: 73 }),
    cluster = garden.clusters[0];
  delete cluster.spacing;
  cluster.flowerBounds = { left: 0.1, top: 0.1, right: 0.9, bottom: 0.9 };
  cluster.rootBounds = { left: 0.2, top: 0.8, right: 0.8, bottom: 0.9 };
  const before = structuredClone(garden),
    compact = setClusterSpacing(garden, 'plant-0', cluster.id, 55);
  assert.equal(compact.clusters[0].spacing, 55);
  assert.equal(compact.clusters[0].flowerBounds, undefined);
  assert.equal(compact.clusters[0].rootBounds, undefined);
  assert.deepEqual(compact.clusters[0].layout, cluster.layout);
  assert.deepEqual(garden, before);
});

test('spacing is persisted exactly across disk reload and absent legacy spacing stays absent', (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'bloom-spacing-domain-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const file = path.join(directory, 'garden.json');
  let garden = mergeClusters(gardenOf(), 'plant-0', 'plant-1', { seed: 73 });
  const clusterId = garden.clusters[0].id;
  for (const spacing of [25, 26, 40, 50, 55, 99, 100, 160]) {
    garden = setClusterSpacing(garden, 'plant-0', clusterId, spacing);
    saveGarden(file, garden);
    assert.deepEqual(loadGarden(file, DEFAULT_SETTINGS), garden);
  }
  delete garden.clusters[0].spacing;
  saveGarden(file, garden);
  const legacy = loadGarden(file, DEFAULT_SETTINGS);
  assert.equal(Object.hasOwn(legacy.clusters[0], 'spacing'), false);
  assert.deepEqual(legacy, garden);
  garden.clusters[0].spacing = 160.5;
  const invalidBytes = JSON.stringify(garden);
  fs.writeFileSync(file, invalidBytes);
  assert.throws(() => loadGarden(file, DEFAULT_SETTINGS), /合栽间距无效/);
  assert.equal(fs.readFileSync(file, 'utf8'), invalidBytes);
});

test('invalid spacing or stale targets cannot change the garden or fall back to the active flower', () => {
  let garden = gardenOf(['sunflower', 'tulip', 'daisy', 'lavender']);
  garden = mergeClusters(garden, 'plant-1', 'plant-0', { seed: 5 });
  garden = mergeClusters(garden, 'plant-3', 'plant-2', { seed: 6 });
  const group = clusterFor(garden, 'plant-0'),
    other = clusterFor(garden, 'plant-2'),
    before = structuredClone(garden);
  for (const spacing of [24, 161, 100.5, NaN, Infinity, -Infinity, '100', null, undefined]) {
    assert.throws(
      () => setClusterSpacing(garden, 'plant-0', group.id, spacing),
      /间距需为25%至160%的整数/,
    );
    const invalid = structuredClone(garden);
    clusterFor(invalid, 'plant-0').spacing = spacing;
    assert.throws(() => validateClusters(invalid), /合栽间距无效/);
  }
  for (const flowerId of ['missing', '', null, undefined, 0])
    assert.throws(() => setClusterSpacing(garden, flowerId, group.id, 120), /找不到/);
  for (const clusterId of ['missing', '', null, undefined, other.id])
    assert.throws(() => setClusterSpacing(garden, 'plant-0', clusterId, 120), /合栽已经变化/);
  const split = splitCluster(garden, 'plant-0', true);
  assert.throws(() => setClusterSpacing(split, 'plant-0', group.id, 120), /合栽已经变化/);
  assert.deepEqual(garden, before);
});

test('adding a flower preserves every existing group spacing, including implicit legacy 100%', () => {
  for (const spacing of [undefined, 25, 40, 50, 55, 100, 160]) {
    const garden = mergeClusters(gardenOf(['sunflower', 'tulip', 'daisy']), 'plant-1', 'plant-0', {
      seed: 1,
    });
    if (spacing === undefined) delete garden.clusters[0].spacing;
    else garden.clusters[0].spacing = spacing;
    const before = structuredClone(garden),
      intoGroup = mergeClusters(garden, 'plant-2', 'plant-0', { seed: 2 }),
      intoSingle = mergeClusters(garden, 'plant-0', 'plant-2', { seed: 2 });
    assert.equal(intoGroup.clusters[0].spacing, spacing ?? 100, 'the target group retains spacing');
    assert.equal(
      intoSingle.clusters[0].spacing,
      spacing ?? 100,
      'the source group retains spacing',
    );
    assert.deepEqual(garden, before);
  }
});

test('joining and partial splitting preserve the selected carrier spacing with explicit legacy precedence', () => {
  const original = gardenOf(['sunflower', 'tulip', 'daisy', 'lavender']);
  let groups = mergeClusters(original, 'plant-1', 'plant-0', { seed: 1 });
  const sourceId = groups.clusters[0].id;
  groups = setClusterSpacing(groups, 'plant-0', sourceId, 145);
  const intoSingle = mergeClusters(groups, 'plant-0', 'plant-2', { seed: 2 });
  assert.equal(
    clusterFor(intoSingle, 'plant-0').spacing,
    145,
    'a source group keeps its spacing when joining a single',
  );
  const intoGroup = mergeClusters(groups, 'plant-2', 'plant-0', { seed: 3 });
  assert.equal(clusterFor(intoGroup, 'plant-0').spacing, 145);
  const partial = splitCluster(intoGroup, 'plant-2');
  assert.equal(clusterFor(partial, 'plant-0').spacing, 145);
  groups = mergeClusters(groups, 'plant-3', 'plant-2', { seed: 4 });
  const targetId = clusterFor(groups, 'plant-2').id;
  groups = setClusterSpacing(groups, 'plant-2', targetId, 75);
  const joined = mergeClusters(groups, 'plant-0', 'plant-2', { seed: 5 });
  assert.equal(
    joined.clusters[0].spacing,
    75,
    'the target group wins when both have an explicit spacing',
  );
  delete clusterFor(groups, 'plant-2').spacing;
  const intoLegacy = mergeClusters(groups, 'plant-0', 'plant-2', { seed: 6 });
  assert.equal(
    intoLegacy.clusters[0].spacing,
    100,
    'a legacy target is already a default-spacing group, not an absent group',
  );
});
