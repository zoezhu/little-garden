const { test } = require('node:test');
const assert = require('node:assert/strict');
const loaded = Promise.all([
  import('../../src/rendering/interaction-motion.js'),
  import('../../src/rendering/plant-rig.js'),
  import('../../src/rendering/cosmos-bloom-rig.js'),
]).then(([motion, organic, continuous]) => ({
  ...motion,
  ...organic,
  continuous,
  configs: { ...organic.rigs, 'cosmos/bloom': { groundTop: 0.842, branches: continuous.branches } },
}));

test('active poses work across all anatomies and return exactly to rest', async () => {
  const { configs, interactionActions, interactionDurationMs, interactionPose, interactionShape } =
    await loaded;
  assert.equal(Object.keys(configs).length, 60);
  assert.equal(interactionActions.length, 3);
  for (const action of interactionActions) {
    assert.ok(interactionDurationMs(action) >= 2000 && interactionDurationMs(action) <= 3000);
    for (const [key, config] of Object.entries(configs)) {
      for (const progress of [-1, 0, 1, 2, Infinity, NaN])
        assert.deepEqual(
          interactionPose(config, action, progress),
          config.branches.map(() => 0),
          key + ': neutral boundary',
        );
      let largest = 0;
      for (let step = 1; step < 100; step++)
        for (const angle of interactionPose(config, action, step / 100)) {
          assert.ok(
            Number.isFinite(angle) && Math.abs(angle) < (18 * Math.PI) / 180,
            key + ': restrained local motion',
          );
          largest = Math.max(largest, Math.abs(angle));
        }
      const minimumDegrees = config.interactionProfile ? 1 : 4;
      if (config.interactionProfile === 'stone')
        assert.ok(
          config.branches.some(
            (_branch, index) => interactionShape(config, action, 0.4, index).width !== 1,
          ),
          key + '/' + action + ': the low fleshy plant responds without a waving stalk',
        );
      else
        assert.ok(
          largest > (minimumDegrees * Math.PI) / 180,
          key + '/' + action + ': visible response',
        );
      for (const progress of [0.0001, 0.9999])
        assert.ok(
          interactionPose(config, action, progress).every((angle) => Math.abs(angle) < 1e-7),
          key + ': no first or final frame snap',
        );
    }
  }
});

test('wave singles out one organ with two beats; nod targets the crown', async () => {
  const { configs, interactionPose } = await loaded;
  for (const [key, config] of Object.entries(configs)) {
    if (config.interactionProfile === 'stone') continue;
    const moving = new Set(),
      peaks = [];
    let before = 0,
      derivative = 0;
    for (let step = 0; step <= 100; step++) {
      const angles = interactionPose(config, 'wave', step / 100);
      assert.ok(
        angles.filter((angle) => Math.abs(angle) > 1e-8).length <= 1,
        key + ': no whole plant wave',
      );
      angles.forEach((angle, index) => {
        if (angle) moving.add(index);
      });
      const value = angles.reduce((sum, angle) => sum + Math.abs(angle), 0),
        delta = value - before;
      if (delta < 0 && derivative > 0) peaks.push(step);
      if (Math.abs(delta) > 1e-8) derivative = Math.sign(delta);
      before = value;
    }
    assert.equal(moving.size, 1, key + ': exactly one organ answers');
    assert.equal(peaks.length, 2, key + ': two distinct waves');
    const crowns = config.branches
      .map((branch, index) => ({ branch, index }))
      .filter(({ branch }) => typeof branch.channel === 'string')
      .sort((a, b) => a.branch.end[1] - b.branch.end[1]);
    if (crowns.length) {
      const nod = interactionPose(config, 'nod', 0.25);
      assert.notEqual(nod[crowns[0].index], 0, key + ': crown nods');
      const sequential = ['gentian', 'cushion', 'lily'].includes(config.interactionProfile);
      assert.equal(
        nod.filter(Boolean).length,
        sequential ? crowns.length : 1,
        key + ': only intended crowns answer a nod',
      );
    }
  }
});

test('leaf folding and fleshy responses use only the new authored profiles and settle exactly', async () => {
  const { rigs, interactionPose, interactionShape } = await loaded;
  for (const [key, config] of Object.entries(rigs))
    for (const [index, branch] of config.branches.entries()) {
      for (const action of ['wave', 'nod', 'peek', 'reminder']) {
        for (const progress of [0, 1, -1, 2, Infinity, NaN])
          assert.deepEqual(interactionShape(config, action, progress, index), {
            width: 1,
            length: 1,
          });
        const active = interactionShape(config, action, 0.4, index);
        if (!['oxalis', 'sensitive', 'stone'].includes(config.interactionProfile))
          assert.deepEqual(active, { width: 1, length: 1 }, key + ': old shape remains exact');
        if (branch.role === 'body') {
          assert.ok(active.width >= 1 && active.width < 1.025);
          assert.equal(interactionPose(config, 'wave', 0.4)[index], 0);
          assert.equal(interactionPose(config, 'nod', 0.4)[index], 0);
          assert.equal(interactionPose(config, 'peek', 0.4)[index], 0);
        }
      }
    }
  const sensitive = rigs['mimosa-pudica/bloom'],
    folded = sensitive.branches
      .map((_branch, index) => interactionShape(sensitive, 'wave', 0.4, index).width)
      .filter((width) => width < 1);
  assert.ok(folded.length >= 2, 'paired pinnae in one fan close together');
  assert.ok(
    folded.every((width) => width < 0.5),
    'a deliberate touch visibly closes leaflets',
  );
  const oxalis = rigs['oxalis-triangularis/bloom'];
  assert.ok(
    oxalis.branches.some(
      (_branch, index) => interactionShape(oxalis, 'wave', 0.4, index).width < 0.85,
    ),
    'purple leaflets fold softly rather than becoming a rubbery whole-plant sway',
  );
});

test('peek is staggered left and right and has a two-direction head response', async () => {
  const { rigs, interactionPose } = await loaded,
    config = rigs['sunflower/bloom'];
  const left = config.branches.findIndex((branch) => branch.id === 'left-leaf');
  const right = config.branches.findIndex((branch) => branch.id === 'right-leaf');
  const head = config.branches.findIndex((branch) => branch.channel === 'flower');
  const early = interactionPose(config, 'peek', 0.2),
    late = interactionPose(config, 'peek', 0.75);
  assert.notEqual(early[left], 0);
  assert.equal(early[right], 0);
  assert.equal(late[left], 0);
  assert.notEqual(late[right], 0);
  assert.ok(early[head] * late[head] < 0, 'head looks to each side once');
  const wave = interactionPose(config, 'wave', 0.25),
    nod = interactionPose(config, 'nod', 0.25);
  assert.notDeepEqual(wave, nod);
  assert.notDeepEqual(wave, early);
  assert.notDeepEqual(nod, early);
});

test('interaction keeps roots and soil anchored and can soften without changing timing', async () => {
  const { configs, interactionActions, interactionPose, weightFor, continuous } = await loaded;
  for (const [key, config] of Object.entries(configs))
    for (const action of interactionActions)
      for (const progress of [0.2, 0.4, 0.7, 0.9]) {
        const angles = interactionPose(config, action, progress),
          soft = interactionPose(config, action, progress, 0.45);
        for (const [index, branch] of config.branches.entries()) {
          assert.deepEqual(
            continuous.bendPoint(...branch.root, branch, angles[index]),
            branch.root,
            key + ': fixed organ attachment',
          );
          assert.ok(
            Math.abs(soft[index] - angles[index] * 0.45) < 1e-12,
            key + ': same gesture at lower strength',
          );
          for (const x of [100, 300, 500, 700, 900]) {
            if (key === 'cosmos/bloom')
              assert.ok(continuous.branchWeights(x, 842).every((weight) => weight === 0));
            else
              assert.equal(
                weightFor(branch, config, x, config.groundTop * 1000),
                0,
                key + ': soil is outside every moving mask',
              );
          }
        }
        assert.ok(interactionPose(config, action, progress, 0).every((value) => value === 0));
      }
});

test('alpine responses retain anatomical differences rather than sharing a scaled whole-plant sway', async () => {
  const { rigs, interactionPose } = await loaded;
  const poppy = rigs['meconopsis-grandis/bloom'];
  const cup = poppy.branches.findIndex((branch) => branch.id === 'blue-cup');
  assert.ok(interactionPose(poppy, 'nod', 0.26)[cup] > 0);
  assert.ok(
    interactionPose(poppy, 'nod', 0.75)[cup] < 0,
    'flexible flower stalk settles with one small rebound',
  );
  const gentian = rigs['gentiana-sino-ornata/bloom'];
  const early = interactionPose(gentian, 'nod', 0.08);
  const later = interactionPose(gentian, 'nod', 0.24);
  assert.equal(early.filter(Boolean).length, 1, 'central trumpet leads');
  assert.equal(later.filter(Boolean).length, 3, 'lateral trumpets follow separately');
  const cushion = rigs['androsace-tapete/bloom'];
  for (const progress of [0.2, 0.4, 0.6, 0.8])
    for (const action of ['wave', 'nod', 'peek'])
      assert.ok(
        interactionPose(cushion, action, progress).every((angle) => Math.abs(angle) < 0.04),
        'short cushion organs stay within small local excursions',
      );
  const tower = rigs['rheum-nobile/bloom'];
  const crown = tower.branches.findIndex((branch) => branch.id === 'ivory-bract-spire');
  assert.ok(
    Math.abs(interactionPose(tower, 'nod', 0.26)[crown]) < 0.03,
    'heavy spire stays nearly upright',
  );
});
