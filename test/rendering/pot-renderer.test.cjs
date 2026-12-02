const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'),
  path = require('node:path'),
  crypto = require('node:crypto'),
  vm = require('node:vm');
const root = path.join(__dirname, '../..'),
  species = require('../../src/data/species.json').filter((kind) => !kind.growthStages);
const stages = ['seedling', 'bud', 'bloom'];

test('all ten original flowers have individually authored root masks in every stage', async () => {
  const { potPlantAnchors } = await import('../../src/rendering/pot-root-anchors.js');
  assert.deepEqual(Object.keys(potPlantAnchors).sort(), species.map((item) => item.id).sort());
  for (const kind of species)
    for (const stage of stages) {
      const key = kind.id + '/' + stage,
        anchor = potPlantAnchors[kind.id][stage];
      assert.ok(anchor, key);
      for (const name of ['rootX', 'rootY', 'soilCutY', 'plantBottomY'])
        assert.ok(
          Number.isFinite(anchor[name]) && anchor[name] >= 0 && anchor[name] <= 1000,
          key + ': ' + name,
        );
      assert.ok(
        anchor.soilCutY < anchor.rootY,
        key + ': mask retains an original stem below the mound edge',
      );
      assert.ok(anchor.plantBottomY >= anchor.rootY, key + ': plant bottom includes the root');
      assert.ok(anchor.rootPolygons.length > 0, key + ': at least one botanical root/leaf contour');
      assert.deepEqual(anchor.rootPolygon, anchor.rootPolygons[0]);
      for (const polygon of anchor.rootPolygons) {
        assert.ok(polygon.length >= 3, key + ': closed polygon needs at least three vertices');
        for (const point of polygon)
          assert.ok(
            point.length === 2 &&
              point.every((value) => Number.isFinite(value) && value >= 0 && value <= 1000),
            key + ': original source-space vertex',
          );
      }
      const polygon = anchor.rootPolygon,
        minX = Math.min(...polygon.map((point) => point[0])),
        maxX = Math.max(...polygon.map((point) => point[0])),
        minY = Math.min(...polygon.map((point) => point[1])),
        maxY = Math.max(...polygon.map((point) => point[1]));
      assert.ok(
        anchor.rootX >= minX &&
          anchor.rootX <= maxX &&
          anchor.rootY >= minY &&
          anchor.rootY <= maxY,
        key + ': root sits in the preserved original stem neighborhood',
      );
      assert.ok(
        !('growth' in anchor) && !('time' in anchor),
        key + ': decorative composition cannot affect the biological clock',
      );
    }
});

test('pot source uses authored transparent images, never the old geometric paint overlay', () => {
  const source = fs.readFileSync(path.join(root, 'src/rendering/plant-renderer.js'), 'utf8');
  assert.ok(
    source.includes('pot-renderer.js'),
    'production painter connects the authored pot module',
  );
  assert.ok(!source.includes("clay:'#b98262'"), 'old flat color placeholder is removed');
  assert.ok(
    !source.includes('ctx.clearRect(0,py,w,h-py)'),
    'old rectangular bottom erasure is removed',
  );
  const pots = fs.readFileSync(path.join(root, 'src/rendering/pot-renderer.js'), 'utf8');
  assert.ok(
    !pots.includes('assets/concepts/'),
    'production cannot depend on excluded review-only files',
  );
  assert.ok(
    !/Date\.now|Math\.random|setInterval|setTimeout/.test(pots),
    'pot rendering introduces no time/animation/growth loop',
  );
});

test('production pot PNGs exactly match the approved designs including the deeper enamel cup', () => {
  const approvedHashes = require('../fixtures/visual/approved-pots.json');
  const artwork = require('../../src/data/artwork.json');
  const hash = (buffer) => crypto.createHash('sha256').update(buffer).digest('hex');
  for (const [id, approvedHash] of Object.entries(approvedHashes)) {
    const file = path.join(root, artwork.pots[id]),
      bytes = fs.readFileSync(file);
    assert.equal(bytes.subarray(0, 8).toString('hex'), '89504e470d0a1a0a', id + ': PNG signature');
    assert.equal(bytes[25], 6, id + ': RGBA image with alpha channel');
    assert.ok(
      bytes.readUInt32BE(16) > 500 && bytes.readUInt32BE(20) > 400,
      id + ': original design resolution',
    );
    assert.equal(hash(bytes), approvedHash, id + ': exact approved artwork');
  }
});

test('plant-only masking retains native image resolution and separates 1000px versus 1254px caches', async () => {
  const { potPlantAnchors } = await import('../../src/rendering/pot-root-anchors.js');
  const source = fs
    .readFileSync(path.join(root, 'src/rendering/plant-cutout.js'), 'utf8')
    .replace(/(^|\n)import\s+[\s\S]*?\sfrom\s+["'][^"']+["'];?/g, '\n')
    .replace(/^export /gm, '');
  const original = Object.freeze({ width: 1000, height: 1000 }),
    native = Object.freeze({ width: 1254, height: 1254, naturalWidth: 1254, naturalHeight: 1254 });
  const created = [],
    document = {
      createElement(tag) {
        assert.equal(tag, 'canvas');
        const calls = [],
          canvas = { width: 0, height: 0, calls };
        const context = Object.fromEntries(
          [
            'scale',
            'beginPath',
            'rect',
            'moveTo',
            'lineTo',
            'closePath',
            'clip',
            'setTransform',
            'drawImage',
          ].map((method) => [method, (...args) => calls.push({ method, args })]),
        );
        canvas.getContext = () => context;
        created.push(canvas);
        return canvas;
      },
    };
  const { plantSource } = vm.runInNewContext(source + '\n;({plantSource});', {
    assets: { cosmos: { bloom: { source: original } } },
    potPlantAnchors,
    document,
  });
  const regular = plantSource('cosmos', 'bloom'),
    full = plantSource('cosmos', 'bloom', native);
  assert.notEqual(
    regular,
    full,
    'native texture must not reuse the resampled organic source cache',
  );
  assert.equal(regular.width, 1000);
  assert.equal(regular.height, 1000);
  assert.equal(full.width, 1254);
  assert.equal(full.height, 1254);
  assert.equal(plantSource('cosmos', 'bloom', original), regular);
  assert.equal(plantSource('cosmos', 'bloom', native), full);
  assert.equal(created.length, 2, 'each source resolution has one cached mask');
  const draw = full.calls.find((call) => call.method === 'drawImage');
  assert.equal(draw.args[0], native);
  assert.deepEqual(
    Array.from(draw.args.slice(1)),
    [0, 0, 1254, 1254],
    'the original Image is drawn at native size without a downsample',
  );
  const scale = full.calls.find((call) => call.method === 'scale');
  assert.deepEqual(
    Array.from(scale.args),
    [1.254, 1.254],
    'the hand-reviewed mask stays in 1000px botanical coordinates',
  );
});
