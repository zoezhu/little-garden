const { test } = require('node:test');
const assert = require('node:assert/strict');
const { DAY, species, create, advance } = require('../../src/domain/lifecycle.cjs');

const moduleReady = import('../../src/rendering/growth-profile.js');
const started = Date.UTC(2026, 0, 5, 9);
// Independent expected values from the flower timing table accepted by the
// user, not derived from the implementation's catalogue (a shared typo must fail).
const expectedSchedules = {
  sunflower: { bud: 5, bloom: 9 },
  daisy: { bud: 15, bloom: 18 },
  tulip: { bud: 16, bloom: 18 },
  rose: { bud: 7, bloom: 9 },
  hydrangea: { bud: 24, bloom: 30 },
  lavender: { bud: 9, bloom: 12 },
  daffodil: { bud: 15, bloom: 18 },
  pansy: { bud: 6, bloom: 8 },
  marigold: { bud: 5, bloom: 7 },
  cosmos: { bud: 6, bloom: 8 },
  'saussurea-laniceps': { bud: 50, bloom: 60 },
  'rheum-nobile': { bud: 75, bloom: 90 },
  'meconopsis-grandis': { bud: 28, bloom: 35 },
  'androsace-tapete': { bud: 42, bloom: 50 },
  'gentiana-sino-ornata': { bud: 37, bloom: 45 },
  'oxalis-triangularis': { bud: 13, bloom: 18 },
  'convallaria-majalis': { bud: 19, bloom: 24 },
  'albuca-spiralis': { bud: 28, bloom: 35 },
  'lithops-lesliei': { bud: 50, bloom: 60 },
  'mimosa-pudica': { bud: 15, bloom: 21 },
};
const dimensions = [
  'layoutScale',
  'stemScale',
  'leafLength',
  'leafWidth',
  'headLength',
  'headWidth',
  'bodyLength',
  'bodyWidth',
];
const leaf = { id: 'left-leaf', channel: 0 };
const flowerHead = { id: 'main-flower', channel: 'flower' };
const budHead = { id: 'bud', channel: 'bud' };
const near = (actual, expected, message, tolerance = 1e-9) =>
  assert.ok(Math.abs(actual - expected) <= tolerance, `${message}: ${actual} vs ${expected}`);

function at(kind, days, afterBloom = 0) {
  const end = expectedSchedules[kind].bloom;
  return {
    ...create(kind, '慢慢长', started),
    growth: Math.min(days, end) * DAY,
    checked: started + (days + afterBloom) * DAY,
    lastSeen: started + (days + afterBloom) * DAY,
    bloomed: days >= end ? started + end * DAY : null,
  };
}

test('all visual growth schedules match the accepted lifecycle timing table', async () => {
  const { schedules, growthProfile } = await moduleReady;
  assert.deepEqual(
    Object.fromEntries(Object.keys(expectedSchedules).map((kind) => [kind, schedules[kind]])),
    expectedSchedules,
  );
  for (const [kind, schedule] of Object.entries(expectedSchedules)) {
    assert.equal(schedule.bud, species[kind].stages[1]);
    assert.equal(schedule.bloom, species[kind].days);
    for (const [days, stage] of [
      [0, 'seedling'],
      [schedule.bud - 1e-5, 'seedling'],
      [schedule.bud, 'bud'],
      [schedule.bloom - 1e-5, 'bud'],
      [schedule.bloom, 'bloom'],
    ]) {
      const profile = growthProfile(at(kind, days));
      assert.equal(profile.kind, kind);
      assert.equal(profile.stage, stage, `${kind} at ${days} days`);
      assert.ok(profile.progress >= 0 && profile.progress <= 1);
      assert.equal(
        profile.layoutScale,
        0.56,
        `${kind}/${stage}: changing stage never enlarges display framing`,
      );
    }
  }
});

test('each growing day changes plant proportions, not just a date label or whole-window scale', async () => {
  const { growthProfile } = await moduleReady;
  for (const [kind, schedule] of Object.entries(expectedSchedules)) {
    for (const [from, to, stage] of [
      [0, schedule.bud, 'seedling'],
      [schedule.bud, schedule.bloom, 'bud'],
    ]) {
      let previous = growthProfile(at(kind, from));
      for (let day = from + 1; day < to; day++) {
        const next = growthProfile(at(kind, day));
        assert.equal(next.stage, stage);
        assert.equal(
          next.layoutScale,
          previous.layoutScale,
          `${kind}/${stage}: display framing stays fixed within the stage`,
        );
        assert.ok(
          dimensions.some((key) => Math.abs(next[key] - previous[key]) > 1e-6),
          `${kind}/${stage}: day ${day} has a genuinely different shape`,
        );
        for (const key of dimensions)
          assert.ok(
            next[key] >= previous[key] - 1e-10,
            `${kind}/${stage}: ${key} grows rather than oscillates`,
          );
        previous = next;
      }
    }
  }
});

test('a living stone gains fullness without a stem, leaf sway or growing beyond maturity', async () => {
  const { growthProfile, organGrowth } = await moduleReady;
  const body = { id: 'left-fleshy-body', channel: 0, role: 'body' };
  const young = growthProfile(at('lithops-lesliei', 0));
  const older = growthProfile(at('lithops-lesliei', 25));
  assert.equal(young.stemScale, 1);
  assert.equal(older.stemScale, 1);
  assert.ok(organGrowth(body, young).width < organGrowth(body, older).width);
  for (const age of [60, 65, 360]) {
    const mature = growthProfile(at('lithops-lesliei', age));
    assert.ok(mature.poseAmount <= 0.2);
    assert.deepEqual(organGrowth(body, mature), { length: 1, width: 1, angle: 0 });
  }
});

test('fractional growth is continuous instead of waiting for a midnight or integer-day switch', async () => {
  const { growthProfile } = await moduleReady;
  for (const [kind, schedule] of Object.entries(expectedSchedules)) {
    for (const days of [
      schedule.bud * 0.45,
      schedule.bud + (schedule.bloom - schedule.bud) * 0.45,
    ]) {
      const before = growthProfile(at(kind, days)),
        after = growthProfile(at(kind, days + 1 / 24));
      assert.ok(
        dimensions.some((key) => Math.abs(after[key] - before[key]) > 1e-9),
        `${kind}: an hour of real growth changes the pose`,
      );
      const left = growthProfile(at(kind, days - 1e-6)),
        right = growthProfile(at(kind, days + 1e-6));
      for (const key of dimensions)
        assert.ok(
          Math.abs(right[key] - left[key]) < 1e-4,
          `${kind}/${key}: no discrete jump inside a stage`,
        );
    }
  }
});

test('bloom opens over three more visual days, then reaches a bounded mature size', async () => {
  const { growthProfile, organGrowth } = await moduleReady;
  for (const [kind, { bloom }] of Object.entries(expectedSchedules)) {
    let previous = growthProfile(at(kind, bloom));
    for (let day = 1; day <= 3; day++) {
      const next = growthProfile(at(kind, bloom, day));
      assert.equal(next.stage, 'bloom');
      assert.ok(next.progress > previous.progress, `${kind}: opening day ${day} advances`);
      assert.ok(
        next.headWidth > previous.headWidth,
        `${kind}: opening day ${day} widens the corolla`,
      );
      previous = next;
    }
    near(previous.progress, 1, `${kind}: opening ends after three days`);
    for (const day of [4, 7, 30, 365, 3650]) {
      const mature = growthProfile(at(kind, bloom, day));
      for (const key of dimensions)
        near(mature[key], previous[key], `${kind}: ${key} does not grow forever`);
      const organ = organGrowth(flowerHead, mature);
      for (const value of Object.values(organ)) assert.ok(Number.isFinite(value));
      assert.ok(
        organ.length >= 0.9 && organ.length <= 1.1,
        `${kind}: mature length remains bounded`,
      );
      assert.ok(organ.width >= 0.9 && organ.width <= 1.1, `${kind}: mature width remains bounded`);
      assert.ok(
        Math.abs(organ.angle) < 0.1,
        `${kind}: daily posture is gentle, not another shaking animation`,
      );
    }
  }
});

test('growth calculation is deterministic, clock-free and does not mutate a flower or lifecycle state', async () => {
  const { growthProfile } = await moduleReady;
  const realNow = Date.now;
  try {
    Date.now = () => {
      throw Error('A render profile must use the supplied save state, not the wall clock');
    };
    for (const [kind, { bud, bloom }] of Object.entries(expectedSchedules))
      for (const days of [0, bud / 2, bud, (bud + bloom) / 2, bloom, bloom + 2, bloom + 30]) {
        const source = at(kind, days),
          before = structuredClone(source),
          frozen = Object.freeze(source);
        assert.deepEqual(growthProfile(frozen), growthProfile(frozen));
        assert.deepEqual(frozen, before, `${kind}: no save mutation`);
      }
  } finally {
    Date.now = realNow;
  }
});

test('all visual stages yield finite normalized growth profiles and organ transforms', async () => {
  const { growthProfile, organGrowth, stemPoint } = await moduleReady;
  for (const [kind, { bud, bloom }] of Object.entries(expectedSchedules))
    for (const days of [
      0,
      bud / 4,
      bud - 1e-6,
      bud,
      (bud + bloom) / 2,
      bloom - 1e-6,
      bloom,
      bloom + 1.5,
      bloom + 3,
    ]) {
      const profile = growthProfile(at(kind, days));
      for (const key of [...dimensions, 'progress', 'poseDays', 'poseAmount'])
        assert.ok(Number.isFinite(profile[key]), `${kind}/${profile.stage}/${key} is finite`);
      for (const key of dimensions)
        assert.ok(
          profile[key] > 0 && profile[key] <= 1.1,
          `${kind}/${profile.stage}/${key} has a sensible bound`,
        );
      for (const branch of [leaf, flowerHead, budHead])
        for (const value of Object.values(organGrowth(branch, profile)))
          assert.ok(Number.isFinite(value));
      for (const point of [
        [0, 0],
        [500, 200],
        [500, 775],
        [1000, 1000],
      ])
        assert.ok(stemPoint(...point, 0.775, profile).every(Number.isFinite));
    }
});

test('growth organ classification respects the actual young leaves rather than their animation channel', async () => {
  const { growthProfile, organGrowth } = await moduleReady;
  for (const [kind, id, channel] of [
    ['sunflower', 'new-leaf', 'bud'],
    ['tulip', 'folded-crown', 'flower'],
  ]) {
    const profile = growthProfile(at(kind, 1));
    const youngLeaf = organGrowth({ id, channel }, profile),
      ordinaryLeaf = organGrowth(leaf, profile);
    near(youngLeaf.length, ordinaryLeaf.length, `${kind}/${id}: true leaf length`);
    near(youngLeaf.width, ordinaryLeaf.width, `${kind}/${id}: true leaf width`);
    near(youngLeaf.length, profile.leafLength, `${kind}/${id}: leaf profile length`);
    near(youngLeaf.width, profile.leafWidth, `${kind}/${id}: leaf profile width`);
  }
});

test('omitting a growth profile keeps the approved original drawing and gesture coordinates unchanged', async () => {
  const { organGrowth, stemPoint } = await moduleReady;
  for (const branch of [
    leaf,
    flowerHead,
    budHead,
    { id: 'new-leaf', channel: 'bud' },
    { id: 'folded-crown', channel: 'flower' },
  ]) {
    assert.deepEqual(organGrowth(branch, null), { length: 1, width: 1, angle: 0 });
  }
  for (const point of [
    [0, 0],
    [200, 450],
    [500, 775],
    [900, 1000],
  ])
    assert.deepEqual(stemPoint(...point, 0.775, null), point);
});

test('soil is locked and stem growth joins its fixed ground with a continuous first derivative', async () => {
  const { growthProfile, stemPoint } = await moduleReady;
  const ground = 0.775,
    lock = ground * 1000 - 8,
    epsilon = 0.001;
  for (const [kind, { bud, bloom }] of Object.entries(expectedSchedules))
    for (const days of [0, bud / 2, bud, (bud + bloom) / 2, bloom, bloom + 1.5]) {
      const profile = growthProfile(at(kind, days));
      for (const x of [0, 250, 500, 750, 1000]) {
        for (const y of [lock, ground * 1000, 900, 1000])
          assert.deepEqual(
            stemPoint(x, y, ground, profile),
            [x, y],
            `${kind}/${profile.stage}: fixed soil`,
          );
        const anchor = stemPoint(x, lock, ground, profile),
          above = stemPoint(x, lock - epsilon, ground, profile),
          below = stemPoint(x, lock + epsilon, ground, profile);
        near(
          (anchor[0] - above[0]) / epsilon,
          (below[0] - anchor[0]) / epsilon,
          `${kind}: horizontal C1 at soil`,
          0.001,
        );
        near(
          (anchor[1] - above[1]) / epsilon,
          (below[1] - anchor[1]) / epsilon,
          `${kind}: vertical C1 at soil`,
          0.001,
        );
      }
    }
});

test('visual opening never changes the existing full-bloom growth cap or bloom timestamp', async () => {
  const { growthProfile } = await moduleReady;
  for (const [kind, { bloom }] of Object.entries(expectedSchedules)) {
    const flower = create(kind, '慢慢长', started);
    advance(flower, started + bloom * DAY, true);
    const firstBloom = flower.bloomed;
    for (let day = 1; day <= 5; day++) {
      advance(flower, started + (bloom + day) * DAY, true);
      const before = structuredClone(flower);
      growthProfile(flower);
      assert.deepEqual(flower, before);
      assert.equal(flower.growth, bloom * DAY);
      assert.equal(flower.bloomed, firstBloom);
      assert.equal(flower.dead, false);
    }
  }
});

test('already-bloomed legacy plants do not visually return to a younger stage', async () => {
  const { growthProfile } = await moduleReady;
  for (const [kind, previousBloomDay] of [
    ['daisy', 12],
    ['tulip', 15],
    ['saussurea-laniceps', 18],
    ['rheum-nobile', 30],
    ['meconopsis-grandis', 16],
    ['androsace-tapete', 14],
    ['gentiana-sino-ornata', 18],
  ]) {
    const bloomed = started + previousBloomDay * DAY;
    const legacy = Object.freeze({
      ...create(kind, '老朋友', started),
      growth: previousBloomDay * DAY,
      checked: bloomed + DAY,
      bloomed,
      lastSeen: bloomed + DAY,
    });
    const before = structuredClone(legacy),
      profile = growthProfile(legacy);
    assert.equal(
      profile.stage,
      'bloom',
      `${kind}: the old bloom marker takes precedence over the corrected schedule`,
    );
    assert.ok(
      profile.progress > 0 && profile.progress < 1,
      `${kind}: its actual flower-opening age is retained`,
    );
    assert.deepEqual(legacy, before, `${kind}: rendering does not rewrite the old save`);
  }
});

test('alpine growth respects compact cushions, rosettes and a distinct upright spire', async () => {
  const { growthProfile } = await moduleReady;
  const cushion = growthProfile(at('androsace-tapete', 0));
  const rosette = growthProfile(at('saussurea-laniceps', 0));
  const spire = growthProfile(at('rheum-nobile', expectedSchedules['rheum-nobile'].bud));
  assert.ok(
    cushion.stemScale >= 0.97,
    'the cushion cannot be squashed into a tall-stem seedling profile',
  );
  assert.ok(
    rosette.stemScale >= 0.9,
    'the woolly basal rosette keeps its low, spreading architecture',
  );
  assert.ok(spire.stemScale < rosette.stemScale, 'the bract spire has a distinct extension range');
  for (const kind of [
    'androsace-tapete',
    'saussurea-laniceps',
    'rheum-nobile',
    'meconopsis-grandis',
    'gentiana-sino-ornata',
  ])
    for (const days of [0, expectedSchedules[kind].bud, expectedSchedules[kind].bloom])
      assert.equal(
        growthProfile(at(kind, days)).layoutScale,
        0.56,
        'changing anatomy cannot change display scale',
      );
});

test('young alpine plants grow within fixed framing without changing the ten reference species', async () => {
  const { growthProfile } = await moduleReady;
  for (const [kind, schedule] of Object.entries(expectedSchedules)) {
    const alpine = [
      'saussurea-laniceps',
      'rheum-nobile',
      'meconopsis-grandis',
      'androsace-tapete',
      'gentiana-sino-ornata',
    ].includes(kind);
    let previous = 0;
    for (const day of [
      0,
      schedule.bud / 2,
      schedule.bud - 1e-5,
      schedule.bud,
      (schedule.bud + schedule.bloom) / 2,
      schedule.bloom - 1e-5,
      schedule.bloom,
    ]) {
      const profile = growthProfile(at(kind, day));
      assert.equal(profile.layoutScale, 0.56, `${kind}: the desktop camera stays fixed`);
      assert.ok(profile.plantScale >= previous && profile.plantScale <= 1);
      if (!alpine || day === schedule.bloom)
        assert.equal(profile.plantScale, 1, `${kind}: approved original or mature scale`);
      else if (day < schedule.bud)
        assert.ok(
          profile.plantScale < 1,
          `${kind}: a young plant is smaller than its full artwork`,
        );
      previous = profile.plantScale;
    }
    if (alpine) {
      const flower = at(kind, 1);
      flower.bloomed = started;
      assert.equal(growthProfile(flower).plantScale, 1, 'old blooms keep their mature proportions');
    }
  }
});
