const { test } = require('node:test');
const assert = require('node:assert/strict');
const modules = Promise.all([
  import('../../src/rendering/growth-profile.js'),
  import('../../src/rendering/plant-rig.js'),
  import('../../src/rendering/cosmos-bloom-rig.js'),
]);
const distance = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const near = (actual, expected, message, tolerance = 1e-7) =>
  assert.ok(Math.abs(actual - expected) <= tolerance, `${message}: ${actual} vs ${expected}`);
const pointNear = (actual, expected, message, tolerance = 1e-7) =>
  near(distance(actual, expected), 0, message, tolerance);
const triangleArea = ([a, b, c]) =>
  Math.abs((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])) / 2;
const baseProfile = () => ({
  stemScale: 1,
  leafLength: 1,
  leafWidth: 1,
  headLength: 1,
  headWidth: 1,
  poseDays: 0,
  poseAmount: 0,
});
function axis(branch) {
  const [x, y] = branch.root,
    dx = branch.end[0] - x,
    dy = branch.end[1] - y,
    length = Math.hypot(dx, dy),
    ux = dx / length,
    uy = dy / length;
  return { length, ux, uy, point: (q, v = 0) => [x + ux * q - uy * v, y + uy * q + ux * v] };
}
const allRigs = (rigging, approved) => ({
  ...rigging.rigs,
  'cosmos/bloom': { groundTop: 0.842, branches: approved.branches },
});

// A fully owned distal organ: its local tissue grows independently, then its
// attachment moves with the stem. The renderer uses the same pure helpers.
function organPoint(point, branch, ground, profile, growth) {
  const a = axis(branch),
    q = (point[0] - branch.root[0]) * a.ux + (point[1] - branch.root[1]) * a.uy;
  const v = -(point[0] - branch.root[0]) * a.uy + (point[1] - branch.root[1]) * a.ux;
  const [grownQ, grownV] = growth.organCoordinates(
    q,
    v,
    a.length,
    growth.organGrowth(branch, profile),
  );
  const local = a.point(grownQ, grownV),
    attached = growth.stemAttachedPoint(...point, branch, ground, profile);
  return [local[0] + attached[0] - point[0], local[1] + attached[1] - point[1]];
}

test('stem growth translates each complete distal organ without stretching its texture or silhouette', async () => {
  const [growth, rigging, approved] = await modules;
  assert.equal(typeof growth.stemAttachedPoint, 'function');
  for (const [key, config] of Object.entries(allRigs(rigging, approved)))
    for (const branch of config.branches) {
      const a = axis(branch),
        points = [
          a.point(a.length + 24, -7),
          a.point(a.length + 54, -7),
          a.point(a.length + 24, 11),
        ];
      const originalArea = triangleArea(points);
      for (const scale of [0.54, 0.632, 0.8, 0.9, 1]) {
        const profile = { ...baseProfile(), stemScale: scale };
        const moved = points.map((point) =>
          growth.stemAttachedPoint(...point, branch, config.groundTop, profile),
        );
        for (let i = 0; i < 3; i++)
          for (let j = i + 1; j < 3; j++)
            near(
              distance(moved[i], moved[j]),
              distance(points[i], points[j]),
              `${key}/${branch.id}: stem ${scale} leaves distal distances unchanged`,
            );
        near(
          triangleArea(moved),
          originalArea,
          `${key}/${branch.id}: stem ${scale} leaves distal texture area unchanged`,
        );
        const delta = [moved[0][0] - points[0][0], moved[0][1] - points[0][1]];
        for (let i = 1; i < 3; i++)
          pointNear(
            [moved[i][0] - points[i][0], moved[i][1] - points[i][1]],
            delta,
            `${key}/${branch.id}: one translation for the whole organ`,
          );
      }
    }
});

test('leaf length and width have independent measurable effects, unaffected by stem height', async () => {
  const [growth, rigging, approved] = await modules;
  for (const [key, config] of Object.entries(allRigs(rigging, approved)))
    for (const branch of config.branches) {
      const classified = growth.organGrowth(branch, {
        ...baseProfile(),
        leafLength: 0.81,
        leafWidth: 0.73,
        headLength: 0.95,
        headWidth: 0.96,
      });
      if (classified.length !== 0.81) continue;
      const a = axis(branch),
        points = [
          a.point(a.length + 24, -7),
          a.point(a.length + 54, -7),
          a.point(a.length + 24, 11),
        ];
      for (const [length, width] of [
        [1, 1],
        [0.81, 1],
        [1, 0.73],
        [0.81, 0.73],
      ])
        for (const stemScale of [0.54, 0.632, 0.9, 1]) {
          const profile = {
            ...baseProfile(),
            stemScale,
            leafLength: length,
            leafWidth: width,
            headLength: 0.61,
            headWidth: 0.62,
          };
          const moved = points.map((point) =>
            organPoint(point, branch, config.groundTop, profile, growth),
          );
          near(
            distance(moved[0], moved[1]),
            30 * length,
            `${key}/${branch.id}: only leafLength changes longitudinal size`,
          );
          near(
            distance(moved[0], moved[2]),
            18 * width,
            `${key}/${branch.id}: only leafWidth changes transverse size`,
          );
          near(
            triangleArea(moved),
            270 * length * width,
            `${key}/${branch.id}: no extra stemScale factor in leaf area`,
          );
        }
    }
});

test('bud and flower dimensions are not scaled by stem growth or unrelated leaf growth', async () => {
  const [growth, rigging, approved] = await modules;
  for (const [key, config] of Object.entries(allRigs(rigging, approved)))
    for (const branch of config.branches) {
      const classified = growth.organGrowth(branch, {
        ...baseProfile(),
        leafLength: 0.81,
        leafWidth: 0.73,
        headLength: 0.95,
        headWidth: 0.96,
      });
      if (classified.length !== 0.95) continue;
      const a = axis(branch),
        points = [
          a.point(a.length + 24, -7),
          a.point(a.length + 54, -7),
          a.point(a.length + 24, 11),
        ];
      for (const stemScale of [0.54, 0.632, 0.9, 1]) {
        const profile = {
          ...baseProfile(),
          stemScale,
          leafLength: 0.61,
          leafWidth: 0.62,
          headLength: 0.95,
          headWidth: 0.96,
        };
        const moved = points.map((point) =>
          organPoint(point, branch, config.groundTop, profile, growth),
        );
        near(
          distance(moved[0], moved[1]),
          30 * 0.95,
          `${key}/${branch.id}: head length remains independent`,
        );
        near(
          distance(moved[0], moved[2]),
          18 * 0.96,
          `${key}/${branch.id}: head width remains independent`,
        );
        near(
          triangleArea(moved),
          270 * 0.95 * 0.96,
          `${key}/${branch.id}: head texture is not vertically squeezed by the stem`,
        );
      }
    }
});

test('stem-attached roots and ends meet their corresponding bare-stem positions exactly', async () => {
  const [growth, rigging, approved] = await modules;
  for (const [key, config] of Object.entries(allRigs(rigging, approved)))
    for (const branch of config.branches)
      for (const scale of [0.54, 0.632, 0.9, 1]) {
        const profile = { ...baseProfile(), stemScale: scale };
        for (const [name, point] of [
          ['root', branch.root],
          ['end', branch.end],
        ]) {
          pointNear(
            growth.stemAttachedPoint(...point, branch, config.groundTop, profile),
            growth.stemPoint(...point, config.groundTop, profile),
            `${key}/${branch.id}: ${name} stays connected at stem ${scale}`,
          );
        }
      }
});

test('attachment displacement is C1 continuous across the root and the flexible-to-distal junction', async () => {
  const [growth, rigging, approved] = await modules,
    epsilon = 1e-4;
  for (const [key, config] of Object.entries(allRigs(rigging, approved)))
    for (const branch of config.branches) {
      const a = axis(branch),
        profile = { ...baseProfile(), stemScale: 0.54 };
      for (const q of [0, a.length]) {
        const before = growth.stemAttachedPoint(
          ...a.point(q - epsilon),
          branch,
          config.groundTop,
          profile,
        );
        const at = growth.stemAttachedPoint(...a.point(q), branch, config.groundTop, profile);
        const after = growth.stemAttachedPoint(
          ...a.point(q + epsilon),
          branch,
          config.groundTop,
          profile,
        );
        const left = [(at[0] - before[0]) / epsilon, (at[1] - before[1]) / epsilon],
          right = [(after[0] - at[0]) / epsilon, (after[1] - at[1]) / epsilon];
        pointNear(left, right, `${key}/${branch.id}: no tangent jump at q=${q}`, 1e-3);
        pointNear(left, [a.ux, a.uy], `${key}/${branch.id}: unchanged tangent at attachment`, 1e-3);
      }
    }
});

test('stem height changes bare-stem length but never its horizontal cross-section or ground anchor', async () => {
  const [growth] = await modules,
    ground = 0.85;
  let previousLength = 0;
  for (const scale of [0.54, 0.632, 0.8, 0.9, 1]) {
    const profile = { ...baseProfile(), stemScale: scale };
    const upper = growth.stemPoint(500, 450, ground, profile),
      lower = growth.stemPoint(500, 550, ground, profile);
    near(distance(upper, lower), 100 * scale, 'bare stem elongates by the intended stem factor');
    assert.ok(distance(upper, lower) > previousLength);
    previousLength = distance(upper, lower);
    for (const y of [450, 550, 750, 842, 850, 950]) {
      const left = growth.stemPoint(496, y, ground, profile),
        right = growth.stemPoint(504, y, ground, profile);
      near(distance(left, right), 8, `stem width remains 8 px at y=${y}`);
    }
    for (const point of [
      [500, 842],
      [500, 850],
      [350, 950],
      [650, 1000],
    ])
      assert.deepEqual(growth.stemPoint(...point, ground, profile), point);
  }
});

test('soil has no organ ownership and remains fixed for all thirty growth rigs', async () => {
  const [growth, rigging, approved] = await modules;
  for (const [key, config] of Object.entries(allRigs(rigging, approved)))
    for (const scale of [0.54, 0.9, 1]) {
      const profile = { ...baseProfile(), stemScale: scale };
      for (const x of [0, 250, 500, 750, 1000])
        for (const y of [config.groundTop * 1000, 950, 1000]) {
          const weights =
            key === 'cosmos/bloom'
              ? approved.branchWeights(x, y)
              : config.branches.map((branch) => rigging.weightFor(branch, config, x, y));
          assert.ok(
            weights.every((weight) => weight === 0),
            `${key}: soil cannot inherit an organ's attachment motion`,
          );
          assert.deepEqual(growth.stemPoint(x, y, config.groundTop, profile), [x, y]);
        }
    }
});

test('null growth and unit stem growth are exact identities for every anatomical attachment', async () => {
  const [growth, rigging, approved] = await modules;
  for (const [key, config] of Object.entries(allRigs(rigging, approved)))
    for (const branch of config.branches) {
      const a = axis(branch),
        samples = [
          branch.root,
          branch.end,
          a.point(-5, 7),
          a.point(a.length / 2, -6),
          a.point(a.length + 40, 15),
        ];
      for (const point of samples)
        for (const profile of [null, baseProfile()])
          assert.deepEqual(
            growth.stemAttachedPoint(...point, branch, config.groundTop, profile),
            point,
            `${key}/${branch.id}: original drawing remains exact`,
          );
    }
});

test('null growth keeps the previously approved organic and cosmos gesture trajectories unchanged', async () => {
  const [growth, rigging, approved] = await modules;
  for (const [key, config] of Object.entries(allRigs(rigging, approved)))
    for (const time of [0, 0.8, 2.1, 3.5, 4.8]) {
      const angles = key === 'cosmos/bloom' ? approved.poseAt(time) : rigging.poseFor(config, time);
      for (const point of config.branches.flatMap((branch) => [
        branch.root,
        branch.end,
        axis(branch).point(axis(branch).length + 25, 8),
      ])) {
        const [x, y] = point,
          weights =
            key === 'cosmos/bloom'
              ? approved.branchWeights(x, y)
              : config.branches.map((branch) => rigging.weightFor(branch, config, x, y));
        const bare = growth.stemPoint(x, y, config.groundTop, null);
        let nx = bare[0],
          ny = bare[1];
        for (const [index, branch] of config.branches.entries()) {
          if (!weights[index]) continue;
          const moved = approved.bendPoint(x, y, branch, angles[index]);
          if (key === 'cosmos/bloom' && branch.channel === 'flower' && angles[index]) {
            const boost = approved.flowerBoostWeight(x, y),
              amplified = approved.bendPoint(
                x,
                y,
                branch,
                angles[index] * approved.FLOWER_MOTION_GAIN,
              );
            moved[0] += (amplified[0] - moved[0]) * boost;
            moved[1] += (amplified[1] - moved[1]) * boost;
          }
          const attached = growth.stemAttachedPoint(x, y, branch, config.groundTop, null);
          nx += (moved[0] + attached[0] - x - bare[0]) * weights[index];
          ny += (moved[1] + attached[1] - y - bare[1]) * weights[index];
        }
        const expected =
          key === 'cosmos/bloom'
            ? approved.transformPoint(x, y, angles, weights)
            : rigging.transformFor(config, x, y, time);
        pointNear([nx, ny], expected, `${key}: exact old path at ${time}s`);
      }
    }
});
