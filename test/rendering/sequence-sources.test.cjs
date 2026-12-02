const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { plantSources } = require('../../scripts/lib/artwork-files.cjs');

const layoutReady = import('../../src/rendering/sequence-layout.js');
function definition() {
  return {
    file: 'assets/plants/sequences/example.png',
    columns: 3,
    rows: 4,
    root: [15, 35],
    soilCutY: 33,
    frames: Array.from({ length: 12 }, (_, i) => ({ key: i === 11 ? 'bloom' : `stage_${i}` })),
  };
}

test('sequence layout pins every root while retaining one source scale across all twelve stages', async () => {
  const { sequenceLayout, sequenceBounds } = await layoutReady;
  const layout = sequenceLayout(definition(), 90, 160);
  assert.equal(layout.frames.length, 12);
  const pixels = new Uint8ClampedArray(90 * 160 * 4);
  const first = layout.frames[0],
    last = layout.frames.at(-1);
  for (const [frame, top] of [
    [first, 30],
    [last, 3],
  ]) {
    for (let y = top; y < 38; y++)
      pixels[((frame.rect[1] + y) * 90 + frame.rect[0] + 15) * 4 + 3] = 255;
  }
  for (const frame of layout.frames) {
    assert.equal(frame.x + frame.root[0] * layout.scale, 500);
    assert.equal(frame.y + frame.root[1] * layout.scale, 850);
    assert.equal(frame.anchor.rootX, 500);
    assert.equal(frame.anchor.rootY, 850);
    assert.ok(frame.anchor.soilCutY < 850);
  }
  const young = sequenceBounds(pixels, 90, first, layout.scale),
    adult = sequenceBounds(pixels, 90, last, layout.scale);
  assert.equal(young.b, adult.b, 'authored soil baselines do not shift with age');
  assert.ok(adult.b - adult.t > 4 * (young.b - young.t), 'seedlings keep their small size');
});

test('custom source rectangles and low fruit contours use local frame coordinates', async () => {
  const { sequenceLayout } = await layoutReady;
  const plan = definition();
  plan.frames[0] = {
    key: 'first',
    rect: [10, 8, 30, 40],
    root: [14, 34],
    soilCutY: 30,
    rootPolygons: [
      [
        [1, 30],
        [10, 30],
        [10, 37],
        [1, 37],
      ],
    ],
  };
  const { frames, scale } = sequenceLayout(plan, 90, 160),
    frame = frames[0];
  assert.deepEqual(frame.rect, [10, 8, 30, 40]);
  assert.equal(frame.anchor.rootPolygons[0][2][1], frame.y + 37 * scale);
  assert.ok(frame.anchor.plantBottomY > frame.anchor.rootY, 'fruit below root survives the mask');
});

test('transparent row padding cannot shrink the full growth sequence', async () => {
  const { sequenceLayout } = await layoutReady;
  const plan = definition(),
    bounds = plan.frames.map(() => ({ l: 5, t: 4, r: 25, b: 37 })),
    original = sequenceLayout(plan, 90, 160, bounds);
  plan.frames = plan.frames.map((frame) => ({
    ...frame,
    rect: [0, 0, 45, 60],
    root: [20, 45],
  }));
  const padded = sequenceLayout(
    plan,
    90,
    160,
    bounds.map((box) => ({ l: box.l + 5, t: box.t + 10, r: box.r + 5, b: box.b + 10 })),
  );
  assert.equal(padded.scale, original.scale);
  assert.ok(
    Math.abs(padded.frames[0].x + 10 * padded.scale - (original.frames[0].x + 5 * original.scale)) <
      1e-10,
  );
});

test('overlapping root and low-fruit contours cannot subtract holes from the plant mask', async () => {
  const { sequenceLayout } = await layoutReady;
  const plan = definition();
  plan.rootPolygons = [
    [
      [10, 30],
      [20, 30],
      [20, 37],
      [10, 37],
    ],
    [
      [12, 29],
      [12, 38],
      [24, 38],
      [24, 29],
    ],
  ];
  const { frames } = sequenceLayout(plan, 90, 160);
  for (const polygon of frames[0].anchor.rootPolygons) {
    const area = polygon.reduce((sum, [x, y], index) => {
      const [nextX, nextY] = polygon[(index + 1) % polygon.length];
      return sum + x * nextY - nextX * y;
    }, 0);
    assert.ok(area > 0, 'same winding as the foliage rectangle produces a union');
  }
});

test('only authored support roots are buried behind pots, leaving low fruit in front', async () => {
  const { sequenceLayout } = await layoutReady;
  const { sequences } = require('../../src/data/artwork.json');
  for (const [kind, definition] of Object.entries(sequences)) {
    const { frames } = sequenceLayout(definition, 1024, 1536);
    for (const { anchor } of frames)
      if (kind === 'corn') assert.deepEqual(anchor.buriedRootPolygons, anchor.rootPolygons);
      else assert.equal(anchor.buriedRootPolygons, undefined);
  }
});

test('malformed or empty sheet frames fail instead of creating invisible plants', async () => {
  const { sequenceLayout, sequenceBounds } = await layoutReady;
  for (const change of [
    (d) => {
      d.root = null;
    },
    (d) => {
      d.frames[1].key = d.frames[0].key;
    },
    (d) => {
      d.frames[0].rect = [0.5, 0, 30, 40];
    },
    (d) => {
      d.frames[0].rect = [80, 0, 30, 40];
    },
    (d) => {
      d.soilCutY = 39;
    },
    (d) => {
      d.rootPolygons = [
        [
          [NaN, 0],
          [1, 2],
          [3, 4],
        ],
      ];
    },
  ]) {
    const d = definition();
    change(d);
    assert.throws(() => sequenceLayout(d, 90, 160));
  }
  const { frames, scale } = sequenceLayout(definition(), 90, 160);
  assert.throws(() => sequenceBounds(new Uint8Array(90 * 160 * 4), 90, frames[0], scale), /Empty/);
});

async function loader() {
  const { sequenceLayout, sequenceBounds } = await layoutReady,
    canvases = [],
    pixels = new Uint8ClampedArray(90 * 160 * 4);
  for (let i = 3; i < pixels.length; i += 4) pixels[i] = 255;
  const document = {
    createElement() {
      const canvas = { width: 0, height: 0, draws: [] };
      canvas.getContext = () => ({
        drawImage: (...args) => canvas.draws.push(args),
        getImageData: () => ({ data: pixels }),
      });
      canvases.push(canvas);
      return canvas;
    },
  };
  const Image = class {
    constructor() {
      this.naturalWidth = 90;
      this.naturalHeight = 160;
    }
    set src(_value) {
      queueMicrotask(() => this.onload());
    }
  };
  const potPlantAnchors = {};
  const source = fs
    .readFileSync(path.join(__dirname, '../../src/rendering/sequence-sources.js'), 'utf8')
    .replace(/^import .*;$/gm, '')
    .replace(/^export /gm, '');
  const result = vm.runInNewContext(source + '\n({loadSequence});', {
    document,
    Image,
    sequenceLayout,
    sequenceBounds,
    potPlantAnchors,
    artworkURL: async (file) => file,
  });
  return { ...result, canvases, potPlantAnchors };
}

test('sheet decoding creates native frames only on demand with a bounded shared cache', async () => {
  const h = await loader(),
    one = await h.loadSequence('one', definition()),
    two = await h.loadSequence('two', definition());
  assert.equal(h.canvases.length, 2, 'initialization only creates temporary inspection canvases');
  assert.ok(
    h.canvases.every((canvas) => canvas.width === 0),
    'inspection backing stores released',
  );
  assert.equal(Object.keys(one).length, 12);
  const first = one.stage_0.source;
  assert.equal(first.width, 40, 'no 1000-square per-stage backing store');
  assert.equal(first, one.stage_0.source, 'repeated paints reuse the same frame');
  for (const asset of [...Object.values(one), ...Object.values(two)]) assert.ok(asset.source);
  assert.notEqual(first, one.stage_0.source, 'old unused frames leave the bounded cache');
  assert.equal(h.potPlantAnchors.one.bloom.rootY, 850);
  assert.equal(one.bloom.cameraScale, 1);
});

test('growth sheets participate in the same protected-artwork package manifest', () => {
  const artwork = { atlases: {}, stills: {}, sequences: { example: definition() } };
  assert.deepEqual(plantSources(artwork), [{ id: 'example/sequence', path: definition().file }]);
  assert.throws(
    () => plantSources({ ...artwork, atlases: { example: 'assets/old.png' } }),
    /multiple/,
  );
  const invalid = definition();
  invalid.frames.pop();
  assert.throws(() => plantSources({ ...artwork, sequences: { example: invalid } }), /grid/);
  invalid.frames.push({ key: 'wrong' });
  assert.throws(() => plantSources({ ...artwork, sequences: { example: invalid } }), /stages/);
});
