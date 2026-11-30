const { test } = require('node:test'),
  assert = require('node:assert/strict'),
  { place } = require('../../src/main/window-placement.cjs');
const displays = [{ bounds: { x: 0, y: 0, width: 1000, height: 800 } }],
  shape = { left: 0.3, right: 0.7, top: 0.5, bottom: 0.9 };
test('transparent margins may leave either side of screen', () => {
  assert.equal(place({ x: -100, y: 100, width: 200, height: 300 }, shape, displays).x, -60);
  assert.equal(place({ x: 950, y: 100, width: 200, height: 300 }, shape, displays).x, 860);
});
test('visible bottom reaches physical screen edge without inset', () => {
  const b = place({ x: 500, y: 750, width: 200, height: 300 }, shape, displays);
  assert.ok(Math.abs(b.y + 35 + 265 * 0.9 - 800) <= 0.5);
});
test('positions already at edge stay put and second monitor uses its bounds', () => {
  const b = { x: -60, y: 100, width: 200, height: 300 };
  assert.deepEqual(place(b, shape, displays), b);
  assert.equal(
    place({ x: -1200, y: 100, width: 200, height: 300 }, shape, [
      ...displays,
      { bounds: { x: -1000, y: 0, width: 1000, height: 800 } },
    ]).x,
    -1060,
  );
});
test('temporarily missing displays preserve placement until a screen is available', () => {
  const bounds = { x: -60, y: 100, width: 200, height: 300 },
    before = structuredClone(bounds);
  assert.deepEqual(place(bounds, shape, []), bounds);
  assert.deepEqual(bounds, before);
  assert.deepEqual(place(bounds, shape, displays), before);
});
