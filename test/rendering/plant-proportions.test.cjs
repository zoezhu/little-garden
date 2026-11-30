const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function moduleSource(file) {
  return fs
    .readFileSync(path.join(__dirname, '../../src/rendering', file), 'utf8')
    .replace(/^import\s+[\s\S]*?;\s*$/gm, '')
    .replace(/^export /gm, '');
}

function canvasHarness() {
  const canvases = [];
  return {
    canvases,
    document: {
      createElement() {
        let matrix = { a: 1, d: 1, e: 0, f: 0 };
        const saved = [],
          calls = [],
          canvas = { width: 0, height: 0, calls };
        const ctx = {
          globalCompositeOperation: 'source-over',
          clearRect() {
            calls.length = 0;
          },
          save() {
            saved.push({ ...matrix });
          },
          restore() {
            matrix = saved.pop();
          },
          translate(x, y) {
            matrix.e += matrix.a * x;
            matrix.f += matrix.d * y;
          },
          scale(x, y) {
            matrix.a *= x;
            matrix.d *= y;
          },
          setTransform(a, _b, _c, d, e, f) {
            matrix = { a, d, e, f };
          },
          drawImage(image, ...args) {
            calls.push({
              method: 'draw',
              image,
              args,
              matrix: { ...matrix },
              mode: this.globalCompositeOperation,
            });
          },
          beginPath() {},
          rect(...args) {
            calls.push({ method: 'rect', args });
          },
          moveTo() {},
          lineTo() {},
          closePath() {},
          clip() {
            calls.push({ method: 'clip' });
          },
          fill() {
            calls.push({
              method: 'fill',
              mode: this.globalCompositeOperation,
              color: this.fillStyle,
            });
          },
        };
        canvas.getContext = () => ctx;
        canvases.push(canvas);
        return canvas;
      },
    },
  };
}

async function proportionHarness() {
  const { potPlantAnchors } = await import('../../src/rendering/pot-root-anchors.js');
  const harness = canvasHarness(),
    soil = { width: 1000, height: 1000, kind: 'fixed-soil' },
    soilCalls = [];
  const { proportionedFrame } = vm.runInNewContext(
    moduleSource('plant-proportions.js') + '\n;({proportionedFrame});',
    {
      document: harness.document,
      potPlantAnchors,
      soilSource(kind, stage) {
        soilCalls.push({ kind, stage });
        return soil;
      },
    },
  );
  return { ...harness, proportionedFrame, potPlantAnchors, soil, soilCalls };
}

test('uncorrected plant frames retain their exact pixels without another canvas pass', async () => {
  const h = await proportionHarness(),
    frame = Object.freeze({ width: 1000, height: 1000 });
  for (const kind of Object.keys(h.potPlantAnchors))
    for (const stage of ['seedling', 'bud', 'bloom'])
      for (const plantOnly of [false, true])
        assert.equal(h.proportionedFrame(frame, kind, stage, 1, plantOnly), frame);
  assert.equal(h.canvases.length, 0);
  assert.equal(h.soilCalls.length, 0);
});

test('stage correction scales only foliage about its authored root and leaves the mound fixed', async () => {
  const h = await proportionHarness();
  for (const [kind, stages] of Object.entries(h.potPlantAnchors))
    for (const [stage, anchor] of Object.entries(stages))
      for (const size of [1000, 1254])
        for (const scale of [0.5, 0.7, 0.9]) {
          const frame = Object.freeze({ width: size, height: size }),
            output = h.proportionedFrame(frame, kind, stage, scale),
            draws = output.calls.filter((call) => call.method === 'draw');
          assert.equal(draws.length, 2);
          assert.equal(draws[0].image, h.soil);
          assert.deepEqual(draws[0].matrix, { a: 1, d: 1, e: 0, f: 0 });
          assert.deepEqual(draws[0].args, [0, 0, size, size]);
          const plant = draws[1],
            rootX = (anchor.rootX * size) / 1000,
            rootY = (anchor.rootY * size) / 1000;
          assert.equal(plant.image, frame);
          assert.equal(plant.matrix.a, scale);
          assert.equal(plant.matrix.d, scale, 'foliage keeps its aspect ratio');
          assert.ok(Math.abs(rootX * scale + plant.matrix.e - rootX) < 1e-9);
          assert.ok(Math.abs(rootY * scale + plant.matrix.f - rootY) < 1e-9);
          const potted = h.proportionedFrame(frame, kind, stage, scale, true);
          assert.equal(potted, output, 'the bounded output canvas is reused');
          assert.equal(potted.calls.length, 1, 'potted foliage never includes old soil');
          assert.equal(potted.calls[0].image, frame);
          assert.deepEqual(potted.calls[0].matrix, plant.matrix);
        }
  assert.equal(h.canvases.length, 1);
});

test('soil removal uses opaque mask geometry so translucent foliage cannot leave a ghost', async () => {
  const { potPlantAnchors } = await import('../../src/rendering/pot-root-anchors.js');
  const h = canvasHarness(),
    source = Object.freeze({ width: 1000, height: 1000 });
  const { plantSource, soilSource } = vm.runInNewContext(
    moduleSource('plant-cutout.js') + '\n;({plantSource,soilSource});',
    { document: h.document, potPlantAnchors, assets: {} },
  );
  const plant = plantSource('rheum-nobile', 'seedling', source),
    soil = soilSource('rheum-nobile', 'seedling', source);
  assert.notEqual(plant, soil);
  assert.equal(soilSource('rheum-nobile', 'seedling', source), soil);
  assert.equal(plantSource('rheum-nobile', 'seedling', source), plant);
  assert.equal(soil.calls.filter((call) => call.method === 'draw').length, 1);
  assert.equal(soil.calls.find((call) => call.method === 'draw').image, source);
  assert.deepEqual(
    soil.calls.find((call) => call.method === 'fill'),
    {
      method: 'fill',
      mode: 'destination-out',
      color: '#000',
    },
  );
  assert.equal(
    plant.calls.some((call) => call.method === 'clip'),
    true,
  );
  assert.deepEqual(
    soil.calls.find((call) => call.method === 'rect').args,
    plant.calls.find((call) => call.method === 'rect').args,
    'soil and plant use complementary boundaries',
  );
});

test('exposed cushion ground is repaired behind existing soil using only lower ground texture', async () => {
  const { potPlantAnchors } = await import('../../src/rendering/pot-root-anchors.js');
  const h = canvasHarness(),
    source = Object.freeze({ width: 1000, height: 1000 });
  const { soilSource, exposedSoil } = vm.runInNewContext(
    moduleSource('plant-cutout.js') + '\n;({soilSource,exposedSoil});',
    { document: h.document, potPlantAnchors, assets: {} },
  );
  const soil = soilSource('androsace-tapete', 'seedling', source),
    draws = soil.calls.filter((call) => call.method === 'draw'),
    patch = exposedSoil['androsace-tapete/seedling'];
  assert.equal(draws.length, 2);
  assert.equal(draws[1].image, source, 'repair reuses the approved original texture');
  assert.equal(draws[1].mode, 'destination-over', 'visible original soil cannot be overwritten');
  assert.deepEqual(draws[1].args, [0, -patch.offsetY, 1000, 1000]);
  assert.ok(
    Math.min(...patch.polygon.map((point) => point[1])) + patch.offsetY >
      potPlantAnchors['androsace-tapete'].seedling.plantBottomY,
    'every sampled row is below the low foliage, preventing a second copy of its leaves',
  );
  assert.equal(soilSource('androsace-tapete', 'seedling', source), soil);
});
