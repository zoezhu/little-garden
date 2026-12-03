const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

async function harness() {
  const geometry = await import('../../src/shared/planting-geometry.js');
  const frames = [];
  function canvas() {
    const image = { width: 1000, height: 1000, pixels: null, draws: [] };
    const context = {
      clearRect() {
        image.pixels = null;
      },
      drawImage(source) {
        image.pixels = source.pixels;
        image.draws.push(source);
      },
      save() {},
      restore() {},
      translate() {},
      rotate() {},
      scale() {},
      beginPath() {},
      rect() {},
      clip() {},
    };
    image.getContext = () => context;
    return image;
  }
  const painting = canvas(),
    context = {
      ...geometry,
      document: { createElement: canvas },
      plantCatalog: { profiles: { sunflower: { heightCm: [180, 220] } } },
      spacingConfig: require('../../src/data/co-planting-spacing.json'),
      assets: { sunflower: {} },
      plantSource: () => painting,
      soilSource: () => painting,
      canvasBounds: () => ({ l: 200, t: 100, r: 800, b: 950 }),
      potPlantAnchors: { sunflower: { bloom: { rootX: 500, rootY: 900 } } },
      potAssets: {},
      plantMeshAvailable: () => true,
      growthProfile: () => ({ stage: 'bloom' }),
      plantFrame(flower, options) {
        const pixels = JSON.stringify([flower.kind, options]);
        frames.push(pixels);
        return { pixels };
      },
      clusterSoil: () => ({ canvas: painting, bounds: { l: 0, t: 0, r: 100, b: 20 } }),
    },
    source = fs
      .readFileSync(path.join(__dirname, '../../src/rendering/co-planting-renderer.js'), 'utf8')
      .replace(/^import\s+(?!\()[\s\S]*?;\s*$/gm, '')
      .replace(/^export\s*\{[^}]+\}\s*from\s*[^;]+;\s*$/gm, '')
      .replace(/^export /gm, '');
  vm.createContext(context);
  vm.runInContext(
    source +
      '\nglobalThis.draw = paintCluster;' +
      '\nglobalThis.retained = canvas => snapshotsByCanvas.get(canvas)?.size ?? 0;',
    context,
  );
  return { canvas, frames, draw: context.draw, retained: context.retained };
}

function group(ids = ['first', 'second'], stem = 1) {
  return {
    spacing: 55,
    seed: 1,
    settings: { size: 160, pot: 'soil' },
    memberIds: ids,
    members: ids.map((id) => ({ id, flower: { kind: 'sunflower' } })),
    layout: Object.fromEntries(
      ids.map((id, index) => [id, { stem, variation: 1, x: index, depth: 0.5, lean: 0 }]),
    ),
  };
}

test('replacing group members releases their large snapshots while retaining current members', async () => {
  const h = await harness(),
    surface = h.canvas(),
    first = h.draw(surface, group(['persistent', 'departed'])),
    resident = first.members.find((member) => member.id === 'persistent').image,
    departed = first.members.find((member) => member.id === 'departed').image;
  for (let index = 0; index < 100; index++) {
    const scene = h.draw(surface, group(['persistent', `replacement-${index}`]));
    assert.equal(h.retained(surface), 2, 'only the two current 1000px images stay cached');
    assert.equal(scene.members.find((member) => member.id === 'persistent').image, resident);
  }
  const returned = h.draw(surface, group(['persistent', 'departed']));
  assert.notEqual(returned.members.find((member) => member.id === 'departed').image, departed);
  assert.equal(h.draw(surface, null).members.length, 0);
  assert.equal(h.retained(surface), 0, 'an emptied surface releases all snapshots');
});

test('rendering the same plant IDs on another canvas cannot overwrite an existing scene', async () => {
  const h = await harness(),
    first = h.draw(h.canvas(), group()),
    before = first.members.map((member) => member.image.pixels),
    second = h.draw(h.canvas(), group(undefined, 1.1));
  for (let index = 0; index < first.members.length; index++) {
    assert.notEqual(first.members[index].image, second.members[index].image);
    assert.equal(first.members[index].image.pixels, before[index]);
    assert.notEqual(second.members[index].image.pixels, before[index]);
  }
});

test('stable repaints reuse snapshots and a finished interaction restores only its active member', async () => {
  const h = await harness(),
    surface = h.canvas(),
    cluster = group(),
    first = h.draw(surface, cluster),
    neutral = first.members.map((member) => member.image.pixels);
  assert.equal(h.frames.length, 2);
  h.draw(surface, cluster);
  assert.equal(h.frames.length, 2, 'an unchanged group needs no fresh plant frames');
  h.draw(surface, cluster, { activeId: 'first', progress: 0.5, interaction: 'wave' });
  assert.equal(h.frames.length, 3);
  assert.notEqual(first.members[0].image.pixels, neutral[0]);
  h.draw(surface, cluster);
  assert.equal(h.frames.length, 4);
  assert.deepEqual(
    Array.from(first.members, (member) => member.image.pixels),
    Array.from(neutral),
  );
  h.draw(surface, cluster);
  assert.equal(h.frames.length, 4);
});

test('back roots are covered before foreground fruit is painted', async () => {
  const h = await harness(),
    surface = h.canvas(),
    scene = h.draw(surface, group()),
    [back, front] = scene.members;
  assert.equal(surface.draws[1], back.image);
  assert.notEqual(surface.draws[2], front.image, 'the back stem receives its soil cover first');
  assert.equal(surface.draws[3], front.image, 'foreground foliage covers the entire back patch');
});

test('hiding members changes only their painting and preserves the full saved composition', async () => {
  const h = await harness(),
    surface = h.canvas(),
    cluster = group(['first', 'second', 'third']);
  cluster.layout.first.variation = 1.5;
  cluster.layout.second.x = 0.5;
  cluster.layout.third.x = 1;
  const original = h.draw(surface, cluster),
    before = original.members.find((member) => member.id === 'second');
  cluster.members[0].shown = false;
  cluster.members[2].settings = { hidden: true };
  const partial = h.draw(surface, cluster);
  assert.deepEqual(
    Array.from(partial.members, (member) => member.id),
    ['second'],
  );
  assert.equal(h.retained(surface), 1, 'hidden plants release their large snapshots');
  const [after] = partial.members;
  for (const key of ['root', 'height', 'factor', 'bounds'])
    assert.deepEqual(after[key], before[key], `remaining ${key} stays stable`);
  assert.deepEqual(partial.rootBounds, original.rootBounds, 'the shared container stays in place');
  cluster.members[1].shown = false;
  assert.equal(h.draw(surface, cluster).members.length, 0);
  assert.equal(h.draw(surface, cluster).rootBounds, null);
  assert.equal(h.retained(surface), 0);
  cluster.members[0].shown = true;
  const restored = h.draw(surface, cluster);
  assert.deepEqual(
    Array.from(restored.members, (member) => member.id),
    ['first'],
  );
  assert.deepEqual(restored.members[0].root, original.members[0].root);
});
