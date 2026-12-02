const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'),
  path = require('node:path'),
  vm = require('node:vm');
const catalog = require('../../src/data/species.json').filter((kind) => !kind.growthStages);
const originalSource = fs.readFileSync(
  path.join(__dirname, '../../src/rendering/plant-renderer.js'),
  'utf8',
);
const source = originalSource
  .replace(/(^|\n)import\s+[\s\S]*?\sfrom\s+["'][^"']+["'];?/g, '\n')
  .replace(/^export /gm, '');

async function adapter() {
  const { growthProfile, DAY } = await import('../../src/rendering/growth-profile.js');
  const { plantCamera, sourceGround } = await import('../../src/rendering/plant-camera.js');
  const assets = Object.fromEntries(
    catalog.map((kind) => [
      kind.id,
      Object.fromEntries(
        ['seedling', 'bud', 'bloom'].map((stage, index) => [
          stage,
          {
            source: { kind: kind.id, stage, width: 1000, height: 1000 },
            width: 1000,
            height: 1000,
            box: { l: 200, t: 400 - index * 140, r: 800, b: 950 },
          },
        ]),
      ),
    ]),
  );
  // No GPU in this test. The real module's safe static-source path still uses
  // exactly the same production camera math as the animated renderer.
  const potted = [];
  const potDependencies = {
    ready: Promise.resolve(),
    potAssets: Object.fromEntries(
      ['clay', 'cream', 'black', 'enamel', 'pixel'].map((id) => [id, {}]),
    ),
    paintPotted: (...args) => {
      potted.push(args);
      return true;
    },
  };
  const potImports = originalSource.match(
    /import\s*\{([^}]+)\}\s*from\s*['"]\.\/pot-renderer\.js['"]/,
  );
  assert.ok(potImports, 'production painter imports the authored pot compositor');
  const injected = {};
  for (const specifier of potImports?.[1].split(',').filter((value) => value.trim()) || []) {
    const [name, local = name] = specifier.trim().split(/\s+as\s+/);
    injected[local] = potDependencies[name];
  }
  const loaded = await vm.runInNewContext(
    '(async()=>{' + source + '\n await ready;return {paint};})()',
    {
      assets,
      plantCamera,
      sourceGround,
      growthProfile,
      GESTURE_DURATION: 4.8,
      sourcesReady: Promise.resolve(),
      console: { warn() {} },
      plantSource: (kind, stage) => assets[kind][stage].source,
      proportionedFrame: (frame) => frame,
      ...injected,
    },
  );
  const { potPlantAnchors } = await import('../../src/rendering/pot-root-anchors.js');
  const potSource = fs
    .readFileSync(path.join(__dirname, '../../src/rendering/pot-renderer.js'), 'utf8')
    .replace(/^import\s+(?!\()[\s\S]*?;\s*$/gm, '')
    .replace(/^export /gm, '');
  const pending = new Promise(() => {});
  const pots = vm.runInNewContext(potSource + '\n;({potLayout,potAssets,matureWidths});', {
    artwork: require('../../src/data/artwork.json'),
    artworkURL: () => pending,
    sourcesReady: pending,
    Image: class {},
    assets,
    plantCamera,
    potPlantAnchors,
  });
  for (const id of Object.keys(potDependencies.potAssets))
    pots.potAssets[id] = {
      width: 1648,
      height: 1024,
      box: { l: 150, t: 130, r: 1491, b: 901 },
    };
  for (const kind of catalog) pots.matureWidths[kind.id] = 539;
  return { ...loaded, DAY, potted, potLayout: pots.potLayout };
}
function drawing(paint, flower, width = 560, height = 720, pot = 'soil', progress = 0, scale = 1) {
  const draws = [],
    pots = [];
  const ctx = {
    clearRect() {},
    save() {},
    restore() {},
    translate() {},
    rotate() {},
    beginPath() {},
    closePath() {},
    fill() {},
    moveTo(...p) {
      pots.push(['moveTo', ...p]);
    },
    lineTo(...p) {
      pots.push(['lineTo', ...p]);
    },
    quadraticCurveTo(...p) {
      pots.push(['curve', ...p]);
    },
    fillRect(...p) {
      pots.push(['rect', ...p]);
    },
    drawImage(image, ...coordinates) {
      draws.push({ stage: image.stage, coordinates });
    },
  };
  paint({ width, height, getContext: () => ctx }, flower, pot, scale, progress);
  assert.equal(draws.length, 1);
  return { stage: draws[0].stage, coordinates: draws[0].coordinates, pots };
}

test('real compositor camera does not read daily shape bounds or change scale with age', async () => {
  const { paint, DAY } = await adapter();
  for (const kind of catalog) {
    const reference = drawing(paint, { kind: kind.id, growth: 0, wilt: 0 });
    const byStage = new Map();
    for (let age = 0; age <= kind.days + 6; age++) {
      const flower = {
        kind: kind.id,
        growth: Math.min(age, kind.days) * DAY,
        wilt: 0,
        bloomed: age >= kind.days ? kind.days * DAY : null,
        checked: age * DAY,
      };
      const neutral = drawing(paint, flower);
      assert.equal(
        neutral.coordinates[2],
        reference.coordinates[2],
        kind.id + ': world scale is constant even across stage art',
      );
      assert.equal(neutral.coordinates[3], reference.coordinates[3]);
      assert.equal(
        neutral.coordinates[0],
        reference.coordinates[0],
        kind.id + ': no horizontal recentering as leaves grow',
      );
      if (byStage.has(neutral.stage))
        assert.deepEqual(
          neutral.coordinates,
          byStage.get(neutral.stage),
          kind.id + ': same stage has the same camera every day',
        );
      else byStage.set(neutral.stage, neutral.coordinates);
      for (const progress of [0, 0.2, 0.5, 0.8, 1])
        assert.deepEqual(
          drawing(paint, flower, 560, 720, 'soil', progress).coordinates,
          neutral.coordinates,
          kind.id + ': gesture cannot cause zoom',
        );
    }
  }
});

test('soil and every decorative pot preserve the same plant size in all stages and viewports', async () => {
  const { paint, DAY, potLayout } = await adapter();
  for (const kind of catalog)
    for (const growth of [0, kind.stages[1] * DAY, kind.days * DAY]) {
      const flower = { kind: kind.id, growth, wilt: 0 };
      for (const [width, height] of [
        [160, 248],
        [280, 434],
        [560, 720],
      ])
        for (const scale of [0.8, 1]) {
          const soil = drawing(paint, flower, width, height, 'soil', 0, scale);
          for (const id of ['clay', 'cream', 'black', 'enamel', 'pixel']) {
            const layout = potLayout(kind.id, soil.stage, id, width, height, scale);
            assert.equal(soil.coordinates[2], 1000 * layout.factor, kind.id + '/' + id);
            assert.equal(soil.coordinates[3], 1000 * layout.factor, kind.id + '/' + id);
          }
        }
    }
});

test('decorative pots delegate to the authored compositor without changing the plant clock', async () => {
  const { paint, DAY, potted } = await adapter();
  const ctx = {
    clearRect() {},
    save() {},
    restore() {},
    translate() {},
    rotate() {},
    drawImage() {
      throw Error('Potted plants must not use the old soil-plus-overlay painter');
    },
  };
  const canvas = { width: 560, height: 720, getContext: () => ctx };
  for (const pot of ['clay', 'cream', 'black', 'enamel', 'pixel']) {
    for (const kind of catalog)
      for (const age of [0, 1, kind.stages[1], kind.days, kind.days + 6]) {
        const flower = { kind: kind.id, growth: age * DAY, wilt: 0 },
          before = JSON.stringify(flower),
          count = potted.length;
        paint(canvas, flower, pot);
        assert.equal(potted.length, count + 1, kind.id + ': exactly one authored pot composition');
        assert.ok(potted.at(-1).includes(flower), kind.id + ': same untouched biological state');
        assert.ok(
          potted.at(-1).includes(pot),
          kind.id + ': selected material reaches the compositor',
        );
        assert.equal(JSON.stringify(flower), before, kind.id + ': painting never advances growth');
      }
  }
});
