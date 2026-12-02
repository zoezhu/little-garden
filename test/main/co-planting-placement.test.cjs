const { test } = require('node:test');
const assert = require('node:assert/strict');
const { singleDimensions } = require('../../src/shared/planting-geometry.js');
const {
  surfaceRect,
  rootOverlap,
  clusterDimensions,
  clusterPlacement,
  separatedPlacements,
} = require('../../src/main/co-planting-placement.cjs');

test('saved size tiers now render smaller without changing their identities or mapping twice', () => {
  for (const [tier, width, height] of [
    [160, 130, 202],
    [220, 160, 248],
    [280, 220, 341],
  ]) {
    assert.deepEqual(singleDimensions(tier), { width, height });
    assert.deepEqual(clusterDimensions(tier, 2, 55), {
      width: Math.round(width * (1.1 + 0.48 * 0.55 + 0.12)),
      height,
    });
  }
});

test('merge overlap uses the soil region below the bubble margin, not touching flower heads', () => {
  const bounds = { x: 100, y: 200, width: 220, height: 345 };
  const roots = { left: 0.2, top: 0.8, right: 0.8, bottom: 0.9 };
  const a = surfaceRect(bounds, roots);
  assert.deepEqual(a, { left: 144, top: 483, right: 276, bottom: 514 });
  assert.equal(rootOverlap(a, surfaceRect({ ...bounds, y: 100 }, roots)), 0);
  assert.equal(rootOverlap(a, surfaceRect({ ...bounds, x: 210 }, roots)), 0);
  assert.ok(rootOverlap(a, surfaceRect({ ...bounds, x: 115 }, roots)) > 0.8);
});

test('a single root zone can join a broad group but a narrow grazing overlap cannot', () => {
  const bed = { left: 0, top: 0, right: 400, bottom: 30 };
  assert.equal(rootOverlap({ left: 130, top: 2, right: 210, bottom: 28 }, bed), 1);
  assert.equal(rootOverlap({ left: 380, top: 0, right: 460, bottom: 30 }, bed), 0);
  assert.equal(rootOverlap({ left: 130, top: 25, right: 210, bottom: 50 }, bed), 0);
  assert.equal(rootOverlap(null, bed), 0);
});

test('increasing members expands the shared bed without shrinking the common plant height', () => {
  const two = clusterDimensions(220, 2),
    five = clusterDimensions(220, 5);
  assert.ok(five.width > two.width);
  assert.equal(five.height, two.height);
  for (const pot of ['soil', 'cream']) {
    const roots = { left: 300, top: 500, right: 400, bottom: 530 };
    const placed = clusterPlacement(roots, 220, 5, pot);
    assert.ok(Math.abs(placed.x + placed.width / 2 - 350) <= 0.5);
    assert.ok(
      Math.abs(placed.y + 35 + (placed.height - 35) * (pot === 'soil' ? 0.94 : 0.79) - 530) <= 0.5,
    );
  }
});

test('spacing changes horizontal room only and preserves the target soil anchor at both limits', () => {
  const target = { left: 300, top: 480, right: 500, bottom: 520 };
  for (const size of [160, 220, 280])
    for (let count = 2; count <= 5; count++) {
      const narrow = clusterDimensions(size, count, 25),
        compact = clusterDimensions(size, count, 40),
        normal = clusterDimensions(size, count, 100),
        wide = clusterDimensions(size, count, 160);
      assert.ok(
        narrow.width < compact.width && compact.width < normal.width && normal.width < wide.width,
      );
      assert.equal(narrow.height, normal.height);
      assert.equal(compact.height, normal.height);
      assert.equal(wide.height, normal.height);
      assert.deepEqual(clusterDimensions(size, count), normal, 'existing groups default to 100%');
      for (const pot of ['soil', 'cream', 'enamel'])
        for (const spacing of [25, 40, 50, 100, 160]) {
          const placed = clusterPlacement(target, size, count, pot, spacing);
          assert.ok(Math.abs(placed.x + placed.width / 2 - 400) <= 0.5);
          assert.ok(
            Math.abs(placed.y + 35 + (placed.height - 35) * (pot === 'soil' ? 0.94 : 0.79) - 520) <=
              0.5,
          );
        }
    }
});

test('invalid spacing cannot produce NaN dimensions or bypass the supported range', () => {
  for (const invalid of [NaN, Infinity, 'wide', null])
    assert.deepEqual(clusterDimensions(220, 3, invalid), clusterDimensions(220, 3));
  assert.deepEqual(clusterDimensions(220, 3, -100), clusterDimensions(220, 3, 25));
  assert.deepEqual(clusterDimensions(220, 3, 900), clusterDimensions(220, 3, 160));
});

test('splitting at the right edge fits separate windows without piling them against that edge', () => {
  const area = { x: -1280, y: 0, width: 1280, height: 900 },
    anchor = { x: -670, y: 400, width: 664, height: 341 },
    items = [
      { id: 'group', width: 559, height: 341 },
      { id: 'solo', width: 220, height: 341 },
    ];
  const positions = separatedPlacements(items, anchor, area);
  assert.ok(positions.group.x >= area.x);
  assert.ok(positions.solo.x + positions.solo.width <= 0);
  assert.ok(positions.solo.x - positions.group.x >= positions.group.width + 16);
  const five = separatedPlacements(
    Array.from({ length: 5 }, (_, i) => ({ id: String(i), width: 280, height: 434 })),
    anchor,
    area,
  );
  assert.equal(
    new Set(Object.values(five).map((p) => p.y)).size,
    2,
    'large plants wrap onto a second row',
  );
  for (const p of Object.values(five)) {
    assert.ok(p.x >= area.x && p.x + p.width <= 0);
    assert.ok(p.y >= area.y && p.y + p.height <= area.height);
  }
});
