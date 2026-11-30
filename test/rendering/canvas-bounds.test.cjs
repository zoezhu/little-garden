const { test } = require('node:test');
const assert = require('node:assert/strict');
const moduleReady = import('../../src/rendering/canvas-bounds.js');

function canvas(width, height, alpha = []) {
  const pixels = new Uint8ClampedArray(width * height * 4),
    requests = [];
  for (const [x, y, value] of alpha) pixels[(y * width + x) * 4 + 3] = value;
  return {
    width,
    height,
    pixels,
    requests,
    getContext(...args) {
      requests.push(args);
      return {
        getImageData(x, y, w, h) {
          assert.deepEqual([x, y, w, h], [0, 0, width, height]);
          return { data: pixels };
        },
      };
    },
  };
}

test('transparent source bounds keep the original empty-canvas coordinates', async () => {
  const { canvasBounds } = await moduleReady;
  assert.deepEqual(canvasBounds(canvas(7, 5)), { l: 7, t: 5, r: 0, b: 0 });
});

test('source bounds ignore alpha 16 and use exclusive right/bottom edges without changing pixels', async () => {
  const { canvasBounds } = await moduleReady;
  const source = canvas(7, 5, [
      [0, 0, 16],
      [2, 1, 17],
      [5, 3, 255],
    ]),
    before = source.pixels.slice();
  assert.deepEqual(canvasBounds(source), { l: 2, t: 1, r: 6, b: 4 });
  assert.deepEqual(source.pixels, before);
  assert.deepEqual(canvasBounds(canvas(7, 5, [[6, 4, 17]])), { l: 6, t: 4, r: 7, b: 5 });
});

test('source bounds preserve each caller’s canvas readback options', async () => {
  const { canvasBounds } = await moduleReady;
  const atlas = canvas(1, 1),
    painting = canvas(1, 1),
    options = { willReadFrequently: true };
  canvasBounds(atlas);
  canvasBounds(painting, options);
  assert.deepEqual(atlas.requests, [['2d']]);
  assert.deepEqual(painting.requests, [['2d', options]]);
  assert.equal(painting.requests[0][1], options);
});
