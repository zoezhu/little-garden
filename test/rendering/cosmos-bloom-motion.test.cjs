const { test } = require('node:test');
const assert = require('node:assert/strict');
const rig = import('../../src/rendering/cosmos-bloom-rig.js');
const distance = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);

// These include measured alpha>=100 sepal pixels which the original broad
// flower mask accidentally also covers. They must retain v1's trajectory,
// even when the main flower receives a larger excursion.
const protectedPoints = [
  [351, 327],
  [349, 328],
  [350, 328],
  [348, 329],
  [349, 329],
  [347, 330],
  [348, 330],
  [349, 330],
  [346, 331],
  [347, 331],
  [348, 331],
  [345, 332],
  [260, 375],
  [280, 385],
  [305, 400],
  [332, 442],
  [365, 460],
  [400, 478],
  [433, 520],
  [454, 552],
  [339, 516],
  [365, 530],
  [416, 525],
  [420, 541],
  [573, 635],
  [628, 680],
  [658, 716],
  [554, 688],
  [530, 766],
  [420, 748],
  [448, 787],
  [480, 787],
  [514, 824],
  [490, 620],
  [520, 790],
  [520, 850],
  [550, 910],
  [400, 930],
];
const flowerPoints = [
  [575, 282],
  [550, 80],
  [830, 350],
  [700, 490],
  [350, 230],
];

test('stronger flower leaves the approved bud, sepal tip, leaves, main stem and soil trajectories unchanged', async () => {
  const { poseAt, branchWeights, transformPoint, FLOWER_MOTION_GAIN } = await rig;
  assert.equal(FLOWER_MOTION_GAIN, 4.5);
  for (let frame = 0; frame < 144; frame++) {
    const seconds = (frame / 143) * 4.8,
      angles = poseAt(seconds);
    for (const point of protectedPoints) {
      const weights = branchWeights(...point);
      const baseline = transformPoint(...point, angles, weights, { flowerGain: 1 });
      const current = transformPoint(...point, angles, weights, { flowerGain: FLOWER_MOTION_GAIN });
      assert.deepEqual(current, baseline, `${point} changed at ${seconds} s`);
    }
  }
});

test('the boost envelope excludes the solid green sepal pixels shared by the old flower mask', async () => {
  const { branches, branchWeights, flowerBoostWeight } = await rig;
  const flower = branches.findIndex((branch) => branch.id === 'flower');
  assert.ok(flower >= 0);
  for (const point of protectedPoints.slice(0, 12)) {
    assert.ok(
      branchWeights(...point)[flower] > 0.9,
      'this regression sample must exercise the shared original mask',
    );
    assert.equal(
      flowerBoostWeight(...point),
      0,
      `sepal ${point} must not receive the extra flower gain`,
    );
  }
});

test('the flower center and outer petals receive a clearly larger excursion', async () => {
  const { poseAt, transformPoint, flowerBoostWeight } = await rig;
  const angles = poseAt(2.1);
  for (const point of flowerPoints) {
    assert.equal(flowerBoostWeight(...point), 1, `flower interior ${point} must receive full gain`);
    const baseline = transformPoint(...point, angles, undefined, { flowerGain: 1 });
    const current = transformPoint(...point, angles);
    const ratio = distance(point, current) / distance(point, baseline);
    assert.ok(ratio > 4.4 && ratio < 4.6, `flower ${point} excursion ratio ${ratio}`);
    assert.ok(distance(current, baseline) > 15, `flower ${point} gain is too small to see`);
  }
  const center = flowerPoints[0];
  assert.ok(
    distance(center, transformPoint(...center, angles)) * 0.16 > 3.5,
    'flower center moves visibly even at 160 px plant size',
  );
});

test('larger flower remains rigid in its distal painted area rather than stretching the petals', async () => {
  const { poseAt, transformPoint } = await rig;
  for (let frame = 0; frame < 144; frame++) {
    const angles = poseAt((frame / 143) * 4.8);
    const current = flowerPoints.map((point) => transformPoint(...point, angles));
    for (let a = 0; a < flowerPoints.length; a++)
      for (let b = a + 1; b < flowerPoints.length; b++) {
        assert.ok(
          Math.abs(distance(current[a], current[b]) - distance(flowerPoints[a], flowerPoints[b])) <
            1e-8,
          `flower shape stretched between points ${a} and ${b}, frame ${frame}`,
        );
      }
  }
});

test('flower gain preserves the original master timing and one slow rise and return', async () => {
  const { branches, poseAt, transformPoint, FLOWER_MOTION_GAIN } = await rig;
  const { motionAt, GESTURE_DURATION } = await import('../../src/rendering/gesture-poses.js');
  assert.equal(GESTURE_DURATION, 4.8);
  const center = flowerPoints[0],
    directions = [];
  let previous = 0,
    peak = { frame: 0, value: 0 },
    baselinePeak = { frame: 0, value: 0 };
  for (let frame = 0; frame <= 480; frame++) {
    const seconds = frame / 100,
      angles = poseAt(seconds),
      master = motionAt(seconds);
    for (let index = 0; index < branches.length; index++) {
      const channel = branches[index].channel;
      const expected =
        channel === 'flower'
          ? master.headAngle
          : channel === 'bud'
            ? master.budAngle
            : master.leafAngles[channel];
      assert.equal(
        angles[index],
        (expected * Math.PI) / 180,
        `${channel} master track must remain v1`,
      );
    }
    const value = distance(center, transformPoint(...center, angles));
    const base = distance(center, transformPoint(...center, angles, undefined, { flowerGain: 1 }));
    if (value > peak.value) peak = { frame, value };
    if (base > baselinePeak.value) baselinePeak = { frame, value: base };
    const delta = value - previous;
    if (Math.abs(delta) > 0.0001 && directions.at(-1) !== Math.sign(delta))
      directions.push(Math.sign(delta));
    previous = value;
  }
  assert.deepEqual(directions, [1, -1], 'no new high-frequency shakes');
  assert.equal(
    peak.frame,
    baselinePeak.frame,
    'peak timing cannot change when only increasing excursion',
  );
  assert.ok(Math.abs(1.2 * FLOWER_MOTION_GAIN - 5.4) < 1e-12, 'flower peak is 5.4 degrees');
  assert.deepEqual(
    transformPoint(...center, poseAt(0.25)),
    center,
    'same quiet anticipation before onset',
  );
});

test('both gain settings retain exact neutral endpoints and never start an implicit loop', async () => {
  const { poseAt, transformPoint } = await rig;
  for (const seconds of [-1, 0, 4.8, 5, 13, Infinity, NaN]) {
    for (const flowerGain of [1, 4.5]) {
      for (const point of [...protectedPoints, ...flowerPoints]) {
        assert.deepEqual(
          transformPoint(...point, poseAt(seconds), undefined, { flowerGain }),
          point,
          `neutral ${point} at ${seconds}, gain ${flowerGain}`,
        );
      }
    }
  }
});
