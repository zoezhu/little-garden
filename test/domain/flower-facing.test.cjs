const { test } = require('node:test');
const assert = require('node:assert/strict');
const { DAY, species } = require('../../src/domain/lifecycle.cjs');
const artwork = require('../../src/data/artwork.cjs');
const { flowerFacing } = require('../../src/domain/flower-facing.cjs');

const approved = {
  sunflower: ['front', 'front', 'right'],
  tulip: ['front', 'front', 'front'],
  daisy: ['front', 'front', 'front'],
  rose: ['front', 'front', 'left'],
  hydrangea: ['front', 'front', 'front'],
  lavender: ['front', 'front', 'front'],
  daffodil: ['front', 'right', 'right'],
  pansy: ['front', 'left', 'front'],
  marigold: ['front', 'front', 'front'],
  cosmos: ['front', 'left', 'front'],
  'saussurea-laniceps': ['front', 'front', 'front'],
  'rheum-nobile': ['front', 'front', 'front'],
  'meconopsis-grandis': ['front', 'left', 'front'],
  'androsace-tapete': ['front', 'front', 'front'],
  'gentiana-sino-ornata': ['front', 'front', 'front'],
  'oxalis-triangularis': ['front', 'front', 'front'],
  'convallaria-majalis': ['front', 'right', 'right'],
  'albuca-spiralis': ['front', 'front', 'front'],
  'lithops-lesliei': ['front', 'front', 'front'],
  'mimosa-pudica': ['front', 'front', 'front'],
};
const stages = ['seedling', 'bud', 'bloom'];
const crops = [
  'tomato',
  'strawberry',
  'chili',
  'wheat',
  'rice',
  'corn',
  'pumpkin',
  'eggplant',
  'pea',
  'cotton',
  'pineapple',
  'cape-gooseberry',
  'blueberry',
  'red-okra',
  'coffee',
];

function stageFlowers(kind) {
  const schedule = species[kind];
  return schedule.growthStages
    ? schedule.growthStages.map(({ key, day }) => ({ kind, growth: day * DAY, stage: key }))
    : stages.map((stage) => ({
        kind,
        growth:
          stage === 'seedling' ? 0 : (stage === 'bud' ? schedule.stages[1] : schedule.days) * DAY,
        stage,
      }));
}

test('all approved flower stages have explicit native directions', () => {
  assert.deepEqual(Object.keys(artwork.facing).sort(), Object.keys(species).sort());
  for (const [kind, directions] of Object.entries(approved)) {
    assert.deepEqual(Object.keys(artwork.facing[kind]).sort(), [...stages].sort());
    for (const [index, stage] of stages.entries()) {
      const flower = {
        kind,
        growth:
          stage === 'seedling'
            ? 0
            : (stage === 'bud' ? species[kind].stages[1] : species[kind].days) * DAY,
      };
      assert.equal(artwork.facing[kind][stage], directions[index], kind + '/' + stage);
      const left = flowerFacing(flower, 'auto', 'left');
      const right = flowerFacing(flower, 'auto', 'right');
      assert.equal(left.visualStage, stage);
      assert.equal(left.nativeFacing, directions[index]);
      assert.equal(right.nativeFacing, directions[index]);
      if (directions[index] === 'front') {
        assert.equal(left.mirrored, false, kind + '/' + stage + ' remains front-facing');
        assert.deepEqual(left, right);
      } else {
        assert.equal(left.facing, 'left');
        assert.equal(right.facing, 'right');
        assert.equal(left.mirrored, directions[index] === 'right');
        assert.equal(right.mirrored, directions[index] === 'left');
      }
    }
  }
});

test('all fifteen crops preserve their front-facing artwork through all twelve stages', () => {
  assert.deepEqual(
    Object.keys(species)
      .filter((kind) => species[kind].growthStages)
      .sort(),
    [...crops].sort(),
  );
  for (const kind of crops) {
    const flowers = stageFlowers(kind);
    assert.equal(flowers.length, 12, kind);
    assert.deepEqual(
      Object.keys(artwork.facing[kind]).sort(),
      flowers.map(({ stage }) => stage).sort(),
      kind,
    );
    for (const flower of flowers) {
      const message = `${kind}/${flower.stage}`;
      assert.equal(artwork.facing[kind][flower.stage], 'front', message);
      const expected = {
        visualStage: flower.stage,
        nativeFacing: 'front',
        facing: 'front',
        mirrored: false,
      };
      assert.deepEqual(flowerFacing(flower, 'auto', 'left'), expected, message);
      assert.deepEqual(flowerFacing(flower, 'auto', 'right'), expected, message);
    }
  }
});

test('the originally left-facing rose turns inward without applying the sunflower rule', () => {
  const rose = { kind: 'rose', growth: species.rose.days * DAY };
  assert.deepEqual(flowerFacing(rose, 'auto', 'left'), {
    visualStage: 'bloom',
    nativeFacing: 'left',
    facing: 'left',
    mirrored: false,
  });
  assert.equal(flowerFacing(rose, 'auto', 'right').mirrored, true);
  const sunflower = { kind: 'sunflower', growth: species.sunflower.days * DAY };
  assert.equal(flowerFacing(sunflower, 'auto', 'left').mirrored, true);
  assert.equal(flowerFacing(sunflower, 'auto', 'right').mirrored, false);
});

test('native direction follows stage changes instead of permanently labeling the whole species', () => {
  const flower = { kind: 'pansy', growth: 0 };
  assert.equal(flowerFacing(flower, 'auto', 'right').mirrored, false);
  flower.growth = species.pansy.stages[1] * DAY;
  assert.equal(flowerFacing(flower, 'auto', 'right').mirrored, true);
  flower.growth = species.pansy.days * DAY;
  assert.equal(flowerFacing(flower, 'auto', 'right').mirrored, false);
  const preservedBloom = { kind: 'sunflower', growth: 0, bloomed: 0, wilt: 1, dead: true };
  assert.equal(flowerFacing(preservedBloom, 'auto', 'left').visualStage, 'bloom');
  assert.equal(flowerFacing(preservedBloom, 'auto', 'left').mirrored, true);
});

test('visual stage selection agrees with the real renderer at every threshold and on old saves', async () => {
  const { growthProfile } = await import('../../src/rendering/growth-profile.js');
  for (const [kind, schedule] of Object.entries(species)) {
    for (const growth of [
      undefined,
      NaN,
      Infinity,
      -DAY,
      0,
      schedule.stages[1] * DAY - 1,
      schedule.stages[1] * DAY,
      schedule.days * DAY - 1,
      schedule.days * DAY,
      schedule.days * DAY + DAY,
      ...(schedule.growthStages || []).flatMap(({ day }) => [day * DAY - 1, day * DAY]),
    ]) {
      for (const bloomed of [null, 0, 123456, NaN]) {
        const flower = { kind, growth, bloomed };
        assert.equal(flowerFacing(flower).visualStage, growthProfile(flower).stage);
      }
    }
  }
});

test('manual original and mirrored choices override every stage while legacy left/right preserve intent', () => {
  for (const kind of [...Object.keys(approved), ...crops])
    for (const flower of stageFlowers(kind)) {
      assert.equal(flowerFacing(flower, 'original', 'left').mirrored, false);
      assert.equal(flowerFacing(flower, 'mirrored', 'right').mirrored, true);
      for (const mode of ['left', 'right']) {
        const result = flowerFacing(flower, mode);
        if (result.nativeFacing === 'front') {
          assert.equal(result.mirrored, mode === 'left');
          assert.equal(result.facing, 'front');
        } else assert.equal(result.facing, mode);
      }
    }
});

test('unknown species, missing or invalid metadata are safely front-facing and invalid targets use right', () => {
  for (const flower of [undefined, null, { kind: 'unknown', growth: 100 * DAY }]) {
    const result = flowerFacing(flower, 'auto', 'left');
    assert.equal(result.nativeFacing, 'front');
    assert.equal(result.facing, 'front');
    assert.equal(result.mirrored, false);
  }
  const rose = { kind: 'rose', growth: species.rose.days * DAY };
  assert.equal(flowerFacing(rose, 'auto', 'invalid').facing, 'right');
  const prior = artwork.facing.rose.bloom;
  try {
    for (const missing of [undefined, null, 'sideways']) {
      artwork.facing.rose.bloom = missing;
      assert.equal(flowerFacing(rose, 'auto', 'right').nativeFacing, 'front');
      assert.equal(flowerFacing(rose, 'auto', 'right').mirrored, false);
    }
  } finally {
    artwork.facing.rose.bloom = prior;
  }
});
