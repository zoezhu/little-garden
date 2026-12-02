const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

test('painting an unrigged growth sequence preserves the animated flowers beside it', async () => {
  const source = fs
    .readFileSync(path.join(__dirname, '../../src/rendering/plant-renderer.js'), 'utf8')
    .replace(/^import\s+[\s\S]*?;\s*$/gm, '')
    .replace(/^export /gm, '');
  const cropSource = { width: 384, height: 384 },
    flowerSource = { width: 1000, height: 1000 },
    assets = {
      corn: { emerging: { source: cropSource, static: true, width: 1000, height: 1000 } },
      sunflower: { bloom: { source: flowerSource, rig: {}, width: 1000, height: 1000 } },
    };
  const loaded = vm.runInNewContext(
    source + '\n({ready,paint,plantMeshAvailable,setAnimation(fn){animatedFrame=fn;}});',
    {
      assets,
      sourcesReady: Promise.resolve(),
      potsReady: Promise.resolve(),
      potAssets: {},
      GESTURE_DURATION: 4.8,
      growthProfile: (plant) => ({ stage: plant.kind === 'corn' ? 'emerging' : 'bloom' }),
      plantCamera: () => ({ factor: 0.2, x: 0, rootY: 170 }),
      sourceGround: () => 850,
      proportionedFrame: (frame) => frame,
      plantSource: (kind, stage) => assets[kind][stage].source,
      console: { warn() {} },
    },
  );
  await loaded.ready;
  let calls = 0;
  loaded.setAnimation((kind) => {
    assert.equal(kind, 'sunflower', 'unrigged artwork must not enter the mesh renderer');
    calls++;
    return flowerSource;
  });
  const draws = [];
  const context = Object.fromEntries(
    ['clearRect', 'save', 'restore', 'translate', 'rotate'].map((key) => [key, () => {}]),
  );
  context.drawImage = (...args) => draws.push(args);
  const canvas = { width: 220, height: 300, getContext: () => context };
  loaded.paint(canvas, { kind: 'corn', wilt: 0 });
  assert.equal(draws[0][0], cropSource);
  assert.equal(loaded.plantMeshAvailable('corn'), false);
  assert.equal(loaded.plantMeshAvailable('sunflower'), true);
  loaded.paint(canvas, { kind: 'sunflower', wilt: 0 }, 'soil', 1, 0.4, 'wave');
  assert.equal(calls, 1);
  assert.equal(draws[1][0], flowerSource);
  assert.equal(loaded.plantMeshAvailable('sunflower'), true);
});
