const { test } = require('node:test');
const assert = require('node:assert/strict');
const species = require('../../src/data/species.json');

const moduleReady = import('../../src/renderer/garden/pixel-flowers.js');

function paint(kind) {
  const pixels = new Map();
  const context = {
    save() {},
    restore() {},
    setTransform() {},
    clearRect() {
      pixels.clear();
    },
    fillRect(x, y, width, height) {
      assert.match(this.fillStyle, /^#[0-9a-f]{6}$/i, `${kind}: a real palette color`);
      assert.ok(x >= 0 && y >= 0 && x + width <= 144 && y + height <= 144);
      assert.equal(width, 6);
      assert.equal(height, 6);
      pixels.set(`${x},${y}`, this.fillStyle);
    },
  };
  const canvas = { width: 144, height: 144, getContext: () => context };
  return { canvas, pixels, context };
}

test('every selectable species has its own crisp pixel preview instead of a fallback sunflower', async () => {
  const { paintPixelFlower } = await moduleReady;
  const signatures = new Set();
  for (const { id } of species) {
    const { canvas, pixels, context } = paint(id);
    paintPixelFlower(canvas, id);
    assert.equal(context.imageSmoothingEnabled, false);
    assert.ok(pixels.size > 50, `${id}: a visible preview`);
    const colors = new Set(pixels.values());
    assert.ok(colors.size >= 4 && colors.size <= 8, `${id}: a small flat palette`);
    const signature = JSON.stringify([...pixels]);
    assert.equal(signatures.has(signature), false, `${id}: distinct species art`);
    signatures.add(signature);
  }
});

test('alpine silhouettes retain a low cushion, compact snow rosette and tall bract tower', async () => {
  const { paintPixelFlower } = await moduleReady;
  const top = {};
  for (const kind of ['androsace-tapete', 'saussurea-laniceps', 'rheum-nobile']) {
    const { canvas, pixels } = paint(kind);
    paintPixelFlower(canvas, kind);
    top[kind] = Math.min(...[...pixels.keys()].map((key) => Number(key.split(',')[1])));
    assert.equal(pixels.get('24,138'), '#af9574', `${kind}: same soil baseline`);
  }
  assert.ok(top['androsace-tapete'] >= 72, 'cushion stays near the soil');
  assert.ok(top['saussurea-laniceps'] > top['rheum-nobile'], 'snow rosette is shorter than tower');
  assert.ok(top['androsace-tapete'] > top['saussurea-laniceps'], 'cushion has no tall flower stem');
});

test('installed pixel updates override bundled crop and legacy flower previews', async () => {
  const { paintPixelFlower } = await moduleReady;
  const { plantCatalog } = await import('../../src/data/plant-library.js');
  for (const kind of ['blueberry', 'sunflower']) {
    const before = paint(kind);
    paintPixelFlower(before.canvas, kind);
    const original = plantCatalog.pixels[kind];
    try {
      plantCatalog.pixels[kind] = {
        colors: { X: '#345678' },
        plant: ['X'],
        top: 1,
      };
      const updated = paint(kind);
      paintPixelFlower(updated.canvas, kind);
      assert.equal(updated.pixels.get('66,6'), '#345678');
      assert.notDeepEqual(updated.pixels, before.pixels);
    } finally {
      if (original) plantCatalog.pixels[kind] = original;
      else delete plantCatalog.pixels[kind];
    }
    const restored = paint(kind);
    paintPixelFlower(restored.canvas, kind);
    assert.deepEqual(restored.pixels, before.pixels);
  }
});

test('unknown plants retain the existing sunflower fallback', async () => {
  const { paintPixelFlower } = await moduleReady;
  const fallback = paint('missing'),
    sunflower = paint('sunflower');
  paintPixelFlower(fallback.canvas, 'missing');
  paintPixelFlower(sunflower.canvas, 'sunflower');
  assert.deepEqual(fallback.pixels, sunflower.pixels);
});
