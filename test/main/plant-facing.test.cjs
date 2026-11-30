const { test } = require('node:test');
const assert = require('node:assert/strict');
const { resolveFacing, facingShape } = require('../../src/main/plant-facing.cjs');

const displays = [{ bounds: { x: 0, y: 0, width: 1000, height: 800 } }];
const boundsAt = (x, y = 500) => ({ x, y, width: 200, height: 300 });

test('automatic facing points inward and retains either direction in the middle band', () => {
  assert.equal(resolveFacing({ bounds: boundsAt(40), displays, previous: 'left' }), 'right');
  assert.equal(resolveFacing({ bounds: boundsAt(780), displays }), 'left');
  for (const previous of ['left', 'right'])
    for (const x of [350, 400, 450])
      assert.equal(resolveFacing({ bounds: boundsAt(x), displays, previous }), previous);
});

test('automatic facing uses the nearest physical monitor and its own work area', () => {
  const screens = [
    ...displays,
    {
      bounds: { x: -1600, y: -200, width: 1600, height: 1000 },
      workArea: { x: -1500, y: -160, width: 1500, height: 960 },
    },
    { bounds: { x: 1000, y: 800, width: 1200, height: 900 } },
  ];
  const original = structuredClone(screens);
  assert.equal(resolveFacing({ bounds: boundsAt(-1500), displays: screens }), 'right');
  assert.equal(resolveFacing({ bounds: boundsAt(-220), displays: screens }), 'left');
  assert.equal(resolveFacing({ bounds: boundsAt(1050, 1100), displays: screens }), 'right');
  assert.equal(resolveFacing({ bounds: boundsAt(1900, 1100), displays: screens }), 'left');
  assert.equal(
    resolveFacing({ bounds: boundsAt(-940), displays: screens, previous: 'left' }),
    'right',
    'the work-area center, rather than the combined desktop center, determines facing',
  );
  assert.deepEqual(screens, original);
});

test('the fixed root anchor stays stable despite transparent margins and mirroring', () => {
  const shape = { left: 0.1, right: 0.3, top: 0.3, bottom: 0.9 };
  const screens = [{ bounds: { x: -1000, y: 0, width: 1000, height: 800 } }, ...displays];
  assert.equal(
    resolveFacing({ bounds: boundsAt(-120), shape, displays: screens, previous: 'right' }),
    'left',
    'the root remains on the left monitor even if the outline crosses its seam',
  );
  assert.equal(
    resolveFacing({ bounds: boundsAt(780), shape, displays, previous: 'right' }),
    'left',
  );
  assert.equal(resolveFacing({ bounds: boundsAt(40), shape, displays, previous: 'left' }), 'right');
});

test('facing shape mirrors only the horizontal outline and never changes the saved canonical shape', () => {
  const shape = { left: 0.2, right: 0.7, top: 0.1, bottom: 0.9 },
    before = structuredClone(shape);
  const left = facingShape(shape, true);
  assert.deepEqual(left, { left: 1 - shape.right, right: 1 - shape.left, top: 0.1, bottom: 0.9 });
  const right = facingShape(shape, false);
  assert.deepEqual(right, shape);
  assert.notEqual(right, shape);
  assert.deepEqual(shape, before);
  for (const missing of [undefined, null, {}, { ...shape, left: -1 }])
    assert.equal(facingShape(missing, true), undefined);
});

test('repeated decisions remain stable for asymmetrical artwork near centers and display seams', () => {
  const screens = [{ bounds: { x: -1000, y: 0, width: 1000, height: 800 } }, ...displays];
  for (const width of [160, 220, 280, 800])
    for (const x of [-1150, -700, -520, -120, 0, 300, 400, 500, 900])
      for (const previous of ['left', 'right'])
        for (const horizontal of [0.15, 0.5, 0.85]) {
          const input = {
            bounds: { ...boundsAt(x), width },
            shape: { left: horizontal - 0.1, right: horizontal + 0.1, top: 0.1, bottom: 0.9 },
            displays: screens,
            previous,
          };
          const first = resolveFacing(input);
          assert.equal(resolveFacing({ ...input, previous: first }), first);
        }
});

test('manual facing overrides position and missing or malformed screen data preserves a safe direction', () => {
  for (const mode of ['left', 'right'])
    assert.equal(
      resolveFacing({ mode, bounds: boundsAt(400), displays: [], previous: 'left' }),
      mode,
    );
  assert.equal(resolveFacing({ bounds: boundsAt(50), displays: [], previous: 'left' }), 'left');
  for (const bounds of [null, {}, boundsAt(NaN), { ...boundsAt(0), width: 0 }])
    assert.equal(resolveFacing({ bounds, displays, previous: 'left' }), 'left');
  assert.equal(resolveFacing({ bounds: boundsAt(0), displays: [null, { bounds: {} }] }), 'right');
  assert.equal(resolveFacing({ previous: 'invalid' }), 'right');
  assert.equal(resolveFacing({ bounds: boundsAt(780), displays, shape: { left: -1 } }), 'left');
});
