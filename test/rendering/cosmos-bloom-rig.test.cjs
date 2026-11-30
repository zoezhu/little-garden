const { test } = require('node:test');
const assert = require('node:assert/strict');

const rig = import('../../src/rendering/cosmos-bloom-rig.js');
const distance = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const subtract = (a, b) => [a[0] - b[0], a[1] - b[1]];
const unit = (a) => {
  const length = Math.hypot(...a);
  return a.map((value) => value / length);
};
const close = (actual, expected, tolerance, label) =>
  assert.ok(distance(actual, expected) <= tolerance, `${label}: ${actual} versus ${expected}`);

function basis(branch) {
  const [dx, dy] = subtract(branch.end, branch.root),
    length = Math.hypot(dx, dy);
  const u = [dx / length, dy / length],
    n = [-u[1], u[0]];
  return {
    length,
    u,
    n,
    point: (q, v = 0) => [
      branch.root[0] + u[0] * q + n[0] * v,
      branch.root[1] + u[1] * q + n[1] * v,
    ],
  };
}

test('continuous painting is exactly at rest at 0 and 4.8 seconds, including invalid/outside times', async () => {
  const { branches, poseAt, transformPoint } = await rig;
  const points = branches.flatMap((branch) => [branch.root, branch.end, ...branch.region]);
  for (let y = 0; y <= 1000; y += 20) for (let x = 0; x <= 1000; x += 20) points.push([x, y]);
  for (const time of [-Infinity, -1, 0, 4.8, 5, 100, Infinity, NaN]) {
    const angles = poseAt(time);
    assert.deepEqual(angles, Array(branches.length).fill(0), `neutral angles at ${time}`);
    for (const point of points)
      assert.deepEqual(transformPoint(...point, angles), point, `exact neutral point at ${time}`);
  }
});

test('every anatomical attachment remains exactly pinned under the actual weighted transform', async () => {
  const { branches, poseAt, bendPoint, transformPoint } = await rig;
  for (let frame = 0; frame <= 144; frame++) {
    const angles = poseAt((frame / 144) * 4.8);
    for (let index = 0; index < branches.length; index++) {
      const branch = branches[index];
      assert.deepEqual(
        bendPoint(...branch.root, branch, angles[index]),
        branch.root,
        `${branch.id} direct root`,
      );
      // Check the path used by the renderer, not just each isolated branch's
      // formula: overlapping authored influences must not move a shared root.
      assert.deepEqual(
        transformPoint(...branch.root, angles),
        branch.root,
        `${branch.id} actual root at frame ${frame}`,
      );
    }
  }
});

test('the soil band and ground anchor never move at any pose', async () => {
  const { branchAt, poseAt, transformPoint } = await rig;
  for (const time of [0, 0.5, 1, 1.9, 2.05, 2.2, 3.5, 4.55, 4.8]) {
    const angles = poseAt(time);
    for (let y = 842; y <= 1000; y += 2)
      for (let x = 0; x <= 1000; x += 5) {
        assert.equal(branchAt(x, y), -1, `ground (${x}, ${y}) has no moving owner`);
        assert.deepEqual(transformPoint(x, y, angles), [x, y]);
      }
  }
});

test('flexible ends meet the distal organ with continuous position and tangent direction', async () => {
  const { branches, bendPoint } = await rig;
  const epsilon = 1e-3;
  for (const branch of branches) {
    const { length, u, point } = basis(branch);
    for (const angle of [-25, -9, 1.2, 9, 18.5, 23.5, 25].map((value) => (value * Math.PI) / 180)) {
      const end = bendPoint(...point(length), branch, angle);
      const rotatedTangent = [
        u[0] * Math.cos(angle) - u[1] * Math.sin(angle),
        u[1] * Math.cos(angle) + u[0] * Math.sin(angle),
      ];
      for (const normalOffset of [-5, 0, 5]) {
        const at = bendPoint(...point(length, normalOffset), branch, angle);
        const before = bendPoint(...point(length - epsilon, normalOffset), branch, angle);
        const after = bendPoint(...point(length + epsilon, normalOffset), branch, angle);
        assert.ok(
          distance(before, at) < epsilon * 1.1,
          `${branch.id}: no positional gap before distal joint`,
        );
        assert.ok(
          distance(after, at) < epsilon * 1.1,
          `${branch.id}: no positional gap after distal joint`,
        );
        close(unit(subtract(at, before)), rotatedTangent, 1e-5, `${branch.id} incoming tangent`);
        close(unit(subtract(after, at)), rotatedTangent, 1e-5, `${branch.id} outgoing tangent`);
      }
      // A point just outside the flexible segment belongs to an exact rigid
      // continuation of that same segment, not a separately guessed pivot.
      const projected = bendPoint(...point(length + 20), branch, angle);
      close(
        projected,
        [end[0] + 20 * rotatedTangent[0], end[1] + 20 * rotatedTangent[1]],
        1e-9,
        `${branch.id} rigid continuation`,
      );
      const root = bendPoint(...point(0), branch, angle);
      const nearRoot = bendPoint(...point(epsilon), branch, angle);
      close(root, branch.root, 1e-10, `${branch.id} continuous root position`);
      close(unit(subtract(nearRoot, root)), u, 1e-5, `${branch.id} unrotated root tangent`);
    }
  }
});

test('bending retains stem arc length and cross-section width instead of rubber stretching', async () => {
  const { branches, bendPoint } = await rig;
  for (const branch of branches) {
    const { length, point } = basis(branch);
    for (const angle of [-25, 9, 25].map((value) => (value * Math.PI) / 180)) {
      let measured = 0,
        previous = bendPoint(...point(0), branch, angle);
      for (let step = 1; step <= 1000; step++) {
        const next = bendPoint(...point((length * step) / 1000), branch, angle);
        measured += distance(previous, next);
        previous = next;
      }
      assert.ok(
        Math.abs(measured - length) < length * 1e-7,
        `${branch.id}: centerline arc length must stay constant`,
      );
      for (const fraction of [0, 0.1, 0.25, 0.5, 0.75, 0.9, 1]) {
        const left = bendPoint(...point(length * fraction, -4), branch, angle);
        const right = bendPoint(...point(length * fraction, 4), branch, angle);
        assert.ok(
          Math.abs(distance(left, right) - 8) < 1e-9,
          `${branch.id}: drawn stem width must stay constant`,
        );
      }
    }
  }
});

test('distal leaves and bud keep exact internal distances, angles and orientation', async () => {
  const { branches, poseAt, bendPoint } = await rig;
  for (let frame = 0; frame <= 144; frame++) {
    const angles = poseAt((frame / 144) * 4.8);
    for (let index = 0; index < branches.length; index++) {
      const branch = branches[index],
        { length, point } = basis(branch);
      const points = [
        point(length + 2, -8),
        point(length + 50, 12),
        point(length + 110, -24),
        point(length + 65, 28),
      ];
      const transformed = points.map((p) => bendPoint(...p, branch, angles[index]));
      for (let a = 0; a < points.length; a++)
        for (let b = a + 1; b < points.length; b++) {
          assert.ok(
            Math.abs(distance(points[a], points[b]) - distance(transformed[a], transformed[b])) <
              1e-8,
            `${branch.id} distal point distance changed at frame ${frame}`,
          );
        }
      const area = (p) =>
        (p[1][0] - p[0][0]) * (p[2][1] - p[0][1]) - (p[1][1] - p[0][1]) * (p[2][0] - p[0][0]);
      assert.ok(
        Math.abs(area(points) - area(transformed)) < 1e-8,
        `${branch.id} distal texture folds or changes area`,
      );
    }
  }
});

test('actual weighted distal centerlines retain distances and meet the flexible ends without a positional jump', async () => {
  const { branches, poseAt, transformPoint } = await rig;
  for (let frame = 0; frame <= 144; frame++) {
    const angles = poseAt((frame / 144) * 4.8);
    for (const branch of branches) {
      const { length, point } = basis(branch),
        epsilon = 1e-3;
      const before = transformPoint(...point(length - epsilon), angles);
      const at = transformPoint(...point(length), angles);
      const after = transformPoint(...point(length + epsilon), angles);
      assert.ok(
        distance(before, at) < epsilon * 1.1,
        `${branch.id}: weighted incoming connection has a jump`,
      );
      assert.ok(
        distance(after, at) < epsilon * 1.1,
        `${branch.id}: weighted outgoing connection has a jump`,
      );
      close(
        unit(subtract(at, before)),
        unit(subtract(after, at)),
        1e-4,
        `${branch.id}: weighted join tangent`,
      );
      const points = [20, 40, 60].map((offset) => point(length + offset));
      const transformed = points.map((p) => transformPoint(...p, angles));
      for (let a = 0; a < points.length; a++)
        for (let b = a + 1; b < points.length; b++) {
          assert.ok(
            Math.abs(distance(points[a], points[b]) - distance(transformed[a], transformed[b])) <
              1e-8,
            `${branch.id}: actual weighted distal centerline stretches at frame ${frame}`,
          );
        }
    }
  }
});

test('continuous rig preserves the approved 25-degree low-frequency gesture rather than hiding motion', async () => {
  const { branches, poseAt } = await rig;
  const { motionAt, GESTURE_DURATION } = await import('../../src/rendering/gesture-poses.js');
  assert.equal(GESTURE_DURATION, 4.8);
  const radiansToDegrees = (value) => (value * 180) / Math.PI;
  const samples = Array.from({ length: 4801 }, (_, i) => poseAt(i / 1000));
  let globalPeak = 0;
  for (let index = 0; index < branches.length; index++) {
    const branch = branches[index],
      directions = [];
    let previous = 0,
      speed = 0;
    for (let frame = 0; frame < samples.length; frame++) {
      const current = radiansToDegrees(samples[frame][index]),
        source = motionAt(frame / 1000);
      const expected =
        branch.channel === 'bud'
          ? source.budAngle
          : branch.channel === 'flower'
            ? source.headAngle
            : source.leafAngles[branch.channel];
      assert.ok(
        Math.abs(current - expected) < 1e-12,
        `${branch.id}: authored timing/amplitude changed`,
      );
      globalPeak = Math.max(globalPeak, Math.abs(current));
      if (frame) speed = Math.max(speed, Math.abs(current - previous) * 1000);
      const change = Math.abs(current) - Math.abs(previous);
      if (Math.abs(change) > 0.0001 && directions.at(-1) !== Math.sign(change))
        directions.push(Math.sign(change));
      previous = current;
    }
    assert.ok(speed < 28, `${branch.id}: no fast flick`);
    assert.deepEqual(
      directions,
      [1, -1],
      `${branch.id}: one broad rise and return, not repeated shaking`,
    );
  }
  assert.ok(Math.abs(globalPeak - 25) < 1e-12, 'retain the clearly visible 25-degree peak');
  assert.ok(
    Math.max(...poseAt(0.35).map((value) => Math.abs(radiansToDegrees(value)))) < 0.35,
    'gentle onset',
  );
  assert.ok(
    Math.max(...poseAt(0.5).map((value) => Math.abs(radiansToDegrees(value)))) < 1.5,
    'motion must not start fast',
  );
  const leadingLeaf = branches.findIndex((branch) => branch.channel === 0);
  assert.notEqual(leadingLeaf, -1, 'leading leaf channel exists');
  assert.equal(
    poseAt(1.95)[leadingLeaf],
    poseAt(2.05)[leadingLeaf],
    'keep the brief suspended crest',
  );
});
