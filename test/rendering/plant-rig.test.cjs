const { test } = require('node:test');
const assert = require('node:assert/strict');
const moduleReady = import('../../src/rendering/plant-rig.js');
const kinds = [
  'sunflower',
  'tulip',
  'daisy',
  'rose',
  'hydrangea',
  'lavender',
  'daffodil',
  'pansy',
  'marigold',
  'cosmos',
  'saussurea-laniceps',
  'rheum-nobile',
  'meconopsis-grandis',
  'androsace-tapete',
  'gentiana-sino-ornata',
  'oxalis-triangularis',
  'convallaria-majalis',
  'albuca-spiralis',
  'lithops-lesliei',
  'mimosa-pudica',
];
const stages = ['seedling', 'bud', 'bloom'];
const distance = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);

test('all other flower stages have individual anatomy; approved cosmos bloom is not overridden', async () => {
  const { rigs } = await moduleReady;
  const expected = kinds
    .flatMap((kind) => stages.map((stage) => `${kind}/${stage}`))
    .filter((key) => key !== 'cosmos/bloom');
  assert.deepEqual(Object.keys(rigs).sort(), expected.sort());
  for (const [key, config] of Object.entries(rigs)) {
    assert.ok(
      config.groundTop > 0.6 && config.groundTop < 1,
      `${key}: groundTop must be a normalized fraction`,
    );
    assert.ok(config.branches.length >= 2, `${key}: separate organs must have authored control`);
    assert.equal(
      new Set(config.branches.map((branch) => branch.id)).size,
      config.branches.length,
      `${key}: unique branch ids`,
    );
    for (const branch of config.branches) {
      assert.ok(
        distance(branch.root, branch.end) > 15,
        `${key}/${branch.id}: meaningful bend length`,
      );
      assert.ok(branch.region.length >= 3);
      for (const point of [branch.root, branch.end, ...branch.region])
        assert.ok(point.length === 2 && point.every(Number.isFinite));
      assert.ok([0, 1, 2, 3, 'bud', 'flower'].includes(branch.channel));
      assert.ok(Number.isFinite(branch.gain ?? 1) && (branch.gain ?? 1) !== 0);
      assert.ok((branch.delay ?? 0) >= 0 && (branch.delay ?? 0) < 0.3);
      for (let i = 0; i < branch.region.length; i++)
        assert.ok(distance(branch.region[i], branch.region[(i + 1) % branch.region.length]) > 0);
    }
  }
});

test('all stages retain exact neutral endpoints and fixed soil during the gesture', async () => {
  const { rigs, poseFor, transformFor, GESTURE_DURATION } = await moduleReady;
  assert.equal(GESTURE_DURATION, 4.8);
  for (const [key, config] of Object.entries(rigs)) {
    for (const seconds of [-1, 0, 4.8, 5, 13, Infinity, NaN]) {
      assert.deepEqual(
        poseFor(config, seconds),
        config.branches.map(() => 0),
        `${key} neutral angles`,
      );
      for (const point of config.branches.flatMap((branch) => [branch.root, branch.end]))
        assert.deepEqual(transformFor(config, ...point, seconds), point, `${key} neutral painting`);
    }
    for (let step = 0; step <= 48; step++)
      for (let x = 100; x <= 900; x += 100) {
        const point = [x, config.groundTop * 1000];
        assert.deepEqual(
          transformFor(config, ...point, step / 10),
          point,
          `${key} soil at ${step / 10}s`,
        );
      }
  }
});

test('each organ has one slow rise and return, including delayed secondary branches', async () => {
  const { rigs, poseFor } = await moduleReady;
  for (const [key, config] of Object.entries(rigs))
    for (const [index, branch] of config.branches.entries()) {
      let previous = 0,
        peak = 0,
        peakTime = 0;
      const directions = [];
      for (let step = 0; step <= 480; step++) {
        const value = Math.abs(poseFor(config, step / 100)[index]);
        assert.ok(Number.isFinite(value), `${key}/${branch.id}: finite angle`);
        if (value > peak) {
          peak = value;
          peakTime = step / 100;
        }
        const delta = value - previous;
        if (Math.abs(delta) > 1e-7 && directions.at(-1) !== Math.sign(delta))
          directions.push(Math.sign(delta));
        previous = value;
      }
      assert.deepEqual(directions, [1, -1], `${key}/${branch.id}: no extra shaking cycles`);
      assert.ok(
        peakTime >= 1.7 && peakTime <= 2.6,
        `${key}/${branch.id}: unhurried crest at ${peakTime}s`,
      );
      if (branch.role === 'body')
        assert.ok(peak > 0 && peak < 0.005, `${key}/${branch.id}: fleshy body stays nearly still`);
      else assert.ok(peak > 0.02, `${key}/${branch.id}: meaningful excursion`);
      assert.ok(
        Math.abs(poseFor(config, 0.25)[index]) < peak * 0.005,
        `${key}/${branch.id}: no sudden start`,
      );
      assert.ok(
        Math.abs(poseFor(config, 4.79)[index]) < 1e-5,
        `${key}/${branch.id}: no final-frame snap`,
      );
    }
});

test('authored masks are finite and branch roots remain anchored in isolation', async () => {
  const { rigs, weightFor, transformFor } = await moduleReady;
  for (const [key, config] of Object.entries(rigs))
    for (const branch of config.branches) {
      const isolated = { ...config, branches: [branch] };
      for (const seconds of [0.8, 2.1, 3.5, 4.7])
        assert.ok(
          distance(transformFor(isolated, ...branch.root, seconds), branch.root) < 1e-9,
          `${key}/${branch.id}: root continuity`,
        );
      for (let y = 100; y <= 900; y += 80)
        for (let x = 100; x <= 900; x += 80) {
          const weight = weightFor(branch, config, x, y);
          assert.ok(
            Number.isFinite(weight) && weight >= 0 && weight <= 1,
            `${key}/${branch.id}: mask range`,
          );
          assert.ok(transformFor(isolated, x, y, 2.1).every(Number.isFinite));
        }
    }
});

test('expanded envelopes keep painted leaf tips inside the moving organ', async () => {
  const { rigs, weightFor } = await moduleReady;
  const samples = [
    ['sunflower/bud', 'left-leaf', [211, 669]],
    ['sunflower/bloom', 'right-leaf', [687, 781]],
    ['tulip/seedling', 'right-blade', [648, 629]],
    ['tulip/bud', 'right-blade', [649, 544]],
    ['tulip/bloom', 'right-blade', [663, 560]],
    ['cosmos/seedling', 'right-feather', [652, 577]],
  ];
  for (const [key, id, point] of samples) {
    const config = rigs[key],
      branch = config.branches.find((item) => item.id === id);
    assert.ok(
      weightFor(branch, config, ...point) > 0.99,
      `${key}/${id}: painted tip must not be frozen or feathered`,
    );
  }
});

test('close young leaves are not driven a second time by neighbouring buds or cotyledons', async () => {
  const { rigs, weightFor } = await moduleReady;
  for (const [key, id, point] of [
    ['sunflower/seedling', 'new-leaf', [514, 529]],
    ['cosmos/bud', 'left-feather', [537, 480]],
    ['cosmos/seedling', 'left-feather', [421.875, 597.656]],
    ['cosmos/bud', 'right-feather', [660.156, 496.094]],
  ]) {
    const config = rigs[key];
    for (const branch of config.branches)
      assert.equal(
        weightFor(branch, config, ...point),
        branch.id === id ? 1 : 0,
        `${key}/${branch.id}: exactly one anatomical owner for ${point}`,
      );
  }
  const config = rigs['cosmos/bud'];
  for (const branch of config.branches) {
    const weight = weightFor(branch, config, 640.625, 468.75);
    if (branch.id === 'side-bud')
      assert.ok(weight > 0.99, 'side bud retains its whole connecting stem');
    else
      assert.equal(weight, 0, 'feather leaves cannot pull the neighbouring bud stem into a Z bend');
  }
});

test('adjacent alpine bracts, flower cups and leaf tips have one anatomical owner', async () => {
  const { rigs, weightFor } = await moduleReady;
  // These painted points exposed cross-organ pulls in the renderer audit.
  // A later envelope edit must not make two stems pull the same visible pixel.
  for (const [key, owner, point] of [
    ['rheum-nobile/bud', 'folded-bract-spire', [421.875, 546.875]],
    ['rheum-nobile/bloom', 'ivory-bract-spire', [363.28125, 546.875]],
    ['gentiana-sino-ornata/bloom', 'left-flower', [359.375, 296.875]],
    ['gentiana-sino-ornata/bloom', 'right-flower', [730.46875, 347.65625]],
    ['gentiana-sino-ornata/seedling', 'left-young-shoot', [445.3125, 640.625]],
    ['meconopsis-grandis/bud', 'right-lanceolate-leaf', [718.75, 589.84375]],
  ]) {
    const config = rigs[key];
    for (const branch of config.branches) {
      const weight = weightFor(branch, config, ...point);
      if (branch.id === owner) assert.ok(weight > 0, key + ': intended organ retains the pixel');
      else assert.equal(weight, 0, key + '/' + branch.id + ': cannot pull its neighbour');
    }
  }
});
