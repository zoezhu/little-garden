const { test } = require('node:test');
const assert = require('node:assert/strict');

const flatten = (pose) => [
  ...pose.leafAngles,
  ...pose.petalAngles,
  ...pose.petalForeshorten,
  pose.headAngle,
  pose.budAngle,
  pose.headLift,
];
const energy = (pose) =>
  Math.max(
    ...pose.leafAngles.map(Math.abs),
    ...pose.petalAngles.map(Math.abs),
    Math.abs(pose.headAngle),
    Math.abs(pose.budAngle),
  );

test('cutout gesture has exact neutral endpoints and no implicit looping', async () => {
  const { GESTURE_DURATION, motionAt } = await import('../../src/rendering/gesture-poses.js');
  assert.equal(GESTURE_DURATION, 4.8);
  const neutral = motionAt(0);
  assert.deepEqual(neutral.leafAngles, [0, 0, 0, 0]);
  assert.deepEqual(neutral.petalAngles, Array(8).fill(0));
  assert.deepEqual(neutral.petalForeshorten, Array(8).fill(1));
  for (const time of [-Infinity, -1, 0, 4.8, 5, 100, Infinity, NaN]) {
    assert.deepEqual(motionAt(time), neutral, `neutral at ${time}`);
  }
  assert.deepEqual(motionAt(0.5, { intensity: 0 }), neutral);
  assert.deepEqual(motionAt(0.5, { intensity: -3 }), neutral);
  const mutable = motionAt(0);
  mutable.leafAngles[0] = 100;
  assert.equal(motionAt(0).leafAngles[0], 0, 'poses never share mutable arrays');
});

test('all cutout transforms remain finite and within designed rigid-part bounds', async () => {
  const { motionAt } = await import('../../src/rendering/gesture-poses.js');
  for (const intensity of [undefined, 1, 1.4, 100, Infinity, NaN]) {
    for (let frame = 0; frame <= 1152; frame++) {
      const pose = motionAt(frame / 240, { intensity });
      assert.ok(flatten(pose).every(Number.isFinite));
      assert.ok(pose.leafAngles.every((angle) => Math.abs(angle) <= 35.001));
      assert.ok(pose.petalAngles.every((angle) => Math.abs(angle) <= 8.681));
      assert.ok(pose.petalForeshorten.every((scale) => scale >= 0.93699 && scale <= 1));
      assert.ok(Math.abs(pose.headAngle) <= 1.681);
      assert.ok(Math.abs(pose.budAngle) <= 12.601);
      assert.ok(Math.abs(pose.headLift) <= 0.004201);
    }
  }
});

test('large rhythmic gesture has slow onset and low speed without sharp reversals', async () => {
  const { motionAt } = await import('../../src/rendering/gesture-poses.js');
  const step = 1 / 1000;
  let last = flatten(motionAt(0)),
    lastVelocity = last.map(() => 0);
  for (let i = 1; i <= 4800; i++) {
    const current = flatten(motionAt(i * step));
    const velocity = current.map((value, index) => (value - last[index]) / step);
    assert.ok(Math.max(...velocity.map(Math.abs)) < 28, 'large excursion still moves slowly');
    assert.ok(
      Math.max(...velocity.map((value, index) => Math.abs(value - lastVelocity[index]))) < 0.055,
      'low acceleration without jerky authored-key transitions',
    );
    last = current;
    lastVelocity = velocity;
  }
  assert.ok(energy(motionAt(0.001)) < 0.01, 'gentle anticipation starts at rest');
  assert.ok(energy(motionAt(0.35)) < 0.35, 'no fast initial flick');
  assert.ok(energy(motionAt(0.5)) < 1.5, 'builds gradually instead of starting at full speed');
  assert.ok(energy(motionAt(4.79)) < 0.005, 'settles before gesture boundary');
});

test('amplitude is restored and clearly visible at desktop size, with staggered follow-through', async () => {
  const { motionAt } = await import('../../src/rendering/gesture-poses.js');
  const samples = Array.from({ length: 481 }, (_, index) => motionAt(index / 100));
  const peaks = [0, 1, 2, 3].map((index) =>
    Math.max(...samples.map((p) => Math.abs(p.leafAngles[index]))),
  );
  assert.ok(
    peaks.every((peak) => peak >= 18 && peak <= 25.01),
    'do not hide motion by reducing amplitude',
  );
  // A 24 px leaf at 160 px plant size travels about 7.6–10.1 px.
  assert.ok(24 * Math.sin((Math.min(...peaks) * Math.PI) / 180) > 7);
  assert.ok(24 * Math.sin((Math.max(...peaks) * Math.PI) / 180) > 10);
  const rightPeak = samples.findIndex((p) => Math.abs(p.leafAngles[1]) === peaks[1]);
  for (let a = 0; a < 8; a++)
    for (let b = a + 1; b < 8; b++) {
      assert.notDeepEqual(
        samples.map((p) => p.petalAngles[a]),
        samples.map((p) => p.petalAngles[b]),
      );
    }
  assert.ok(
    samples.some((p) => Math.max(...p.petalAngles) - Math.min(...p.petalAngles) > 9),
    'petals still respond independently instead of rotating as one wheel',
  );
  const leafPeak = samples.findIndex((p) => p.leafAngles[0] === peaks[0]);
  const petalPeak = samples.reduce(
    (best, p, i) =>
      Math.abs(p.petalAngles[0]) > Math.abs(samples[best].petalAngles[0]) ? i : best,
    0,
  );
  assert.ok(rightPeak > leafPeak + 8, 'leaves respond in slightly different phases');
  assert.ok(petalPeak > leafPeak + 15, 'petals follow the leaves rather than all jolting together');
});

test('lower frequency means exactly one broad rise and return per gesture, not many small shakes', async () => {
  const { motionAt } = await import('../../src/rendering/gesture-poses.js');
  const windowPeak = (start, end) =>
    Math.max(
      ...Array.from({ length: Math.round((end - start) * 100) + 1 }, (_, i) =>
        energy(motionAt(start + i / 100)),
      ),
    );
  assert.ok(windowPeak(0, 0.5) < 1.5);
  assert.ok(windowPeak(1.8, 2.4) === 25);
  assert.ok(windowPeak(4.2, 4.8) < 2);
  for (const channel of ['leafAngles', 'petalAngles'])
    for (let part = 0; part < motionAt(0)[channel].length; part++) {
      const directions = [];
      let previous = 0;
      for (let i = 1; i <= 480; i++) {
        const value = Math.abs(motionAt(i / 100)[channel][part]),
          change = value - previous;
        if (Math.abs(change) > 0.001) {
          const direction = Math.sign(change);
          if (directions.at(-1) !== direction) directions.push(direction);
        }
        previous = value;
      }
      assert.deepEqual(
        directions,
        [1, -1],
        `${channel}/${part}: just one low-frequency rise and fall`,
      );
    }
  assert.equal(
    motionAt(1.95).leafAngles[0],
    motionAt(2.05).leafAngles[0],
    'brief suspended crest gives room to observe',
  );
  const normal = motionAt(0.61),
    quiet = motionAt(0.61, { intensity: 0.5 });
  normal.leafAngles.forEach((angle, i) => assert.equal(quiet.leafAngles[i], angle / 2));
  normal.petalForeshorten.forEach((scale, i) =>
    assert.ok(Math.abs(1 - quiet.petalForeshorten[i] - (1 - scale) / 2) < 1e-12),
  );
});
