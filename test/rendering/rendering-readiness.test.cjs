const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'),
  path = require('node:path'),
  vm = require('node:vm');
const { pathToFileURL } = require('node:url');
const artwork = require('../../src/data/artwork.json');
const boundsModule = import('../../src/rendering/canvas-bounds.js');

// Execute the actual image-loader code with browser-like asynchronous onload
// events. An exception in an event handler does not reject its surrounding
// Promise automatically; that is the failure these tests must catch.
async function loadModule(file, { context = {}, canvasError = null } = {}) {
  const { canvasBounds } = await boundsModule;
  const filename = path.join(__dirname, '../../src/rendering', file),
    errors = [],
    warnings = [],
    imageURLs = [];
  const source = fs
    .readFileSync(filename, 'utf8')
    .replace(/^import\s+(?!\()[\s\S]*?;\s*$/gm, '')
    .replace(/\bexport\s+(?=(?:const|let|function|class)\b)/g, '')
    .replace(/\bimport\.meta\.url\b/g, JSON.stringify(pathToFileURL(filename).href));
  const document = {
    createElement() {
      return {
        width: 1,
        height: 1,
        getContext() {
          return {
            drawImage() {},
            getImageData(_x, _y, width, height) {
              if (canvasError) throw canvasError;
              return { data: new Uint8ClampedArray(width * height * 4) };
            },
          };
        },
      };
    },
  };
  const Image = class {
    constructor() {
      this.width = this.naturalWidth = 60;
      this.height = this.naturalHeight = 1000;
    }
    set src(url) {
      imageURLs.push(url);
      queueMicrotask(() => {
        try {
          this.onload();
        } catch (error) {
          errors.push(error);
        }
      });
    }
  };
  const result = vm.runInNewContext(
    source +
      '\n;({ready:typeof ready!=="undefined"?ready:motionReady,assets:typeof potAssets!=="undefined"?potAssets:typeof assets!=="undefined"?assets:null});',
    {
      document,
      Image,
      URL,
      artwork,
      artworkURL: async (file) => pathToFileURL(path.join(__dirname, '../..', file)).href,
      canvasBounds,
      bounds: canvasBounds,
      console: { warn: (...args) => warnings.push(args) },
      ...context,
    },
    { filename },
  );
  return { ...result, errors, warnings, imageURLs };
}

async function settle(promise) {
  let timer;
  try {
    return await Promise.race([
      promise.then(
        () => ({ state: 'resolved' }),
        (error) => ({ state: 'rejected', message: error.message }),
      ),
      new Promise((resolve) => {
        timer = setTimeout(() => resolve({ state: 'pending' }), 100);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

test('a decoded but malformed atlas rejects readiness instead of hanging the app', async () => {
  const loaded = await loadModule('atlas-sources.js'),
    result = await settle(loaded.ready);
  assert.equal(result.state, 'rejected');
  assert.match(result.message, /six separate plants/);
  assert.deepEqual(loaded.errors, [], 'onload errors must be passed into the readiness promise');
});

test('a decoded whole-plant source with unreadable pixels rejects readiness', async () => {
  const loaded = await loadModule('plant-sources.js', {
      canvasError: Error('Cannot read source pixels'),
      context: {
        motionReady: new Promise(() => {}),
        motionAssets: {},
        speciesList: ['sunflower', 'tulip', 'daisy', 'rose'].map((id) => ({ id, name: id })),
      },
    }),
    result = await settle(loaded.ready);
  assert.equal(result.state, 'rejected');
  assert.match(result.message, /Cannot read source pixels/);
  assert.deepEqual(loaded.errors, []);
});

test('unreadable optional pot images complete readiness and retain the original-soil fallback', async () => {
  const loaded = await loadModule('pot-renderer.js', {
    canvasError: Error('Cannot read pot pixels'),
    context: { sourcesReady: Promise.resolve(), assets: {}, rigs: {}, potPlantAnchors: {} },
  });
  assert.equal((await settle(loaded.ready)).state, 'resolved');
  assert.equal(Object.keys(loaded.assets).length, 0);
  assert.equal(loaded.warnings.length, 5);
  assert.deepEqual(loaded.errors, []);
});

test('asset decryption errors reject required images and preserve optional pot fallback', async () => {
  const artworkURL = async () => {
    throw Error('Artwork authentication failed');
  };
  const atlas = await loadModule('atlas-sources.js', { context: { artworkURL } });
  assert.deepEqual(await settle(atlas.ready), {
    state: 'rejected',
    message: 'Artwork authentication failed',
  });
  const pots = await loadModule('pot-renderer.js', {
    context: {
      artworkURL,
      sourcesReady: Promise.resolve(),
      assets: {},
      rigs: {},
      potPlantAnchors: {},
    },
  });
  assert.equal((await settle(pots.ready)).state, 'resolved');
  assert.equal(Object.keys(pots.assets).length, 0);
  assert.equal(pots.warnings.length, 5);
  assert.deepEqual(pots.imageURLs, []);
});

test('plant loading chooses atlas versus still by artwork id even when species order changes', async () => {
  const pixels = new Uint8ClampedArray(4 * 4 * 4);
  pixels[3] = 255;
  pixels[(4 * 4 - 1) * 4 + 3] = 255;
  const frame = {
    width: 4,
    height: 4,
    getContext: () => ({ getImageData: () => ({ data: pixels }) }),
  };
  const loaded = await loadModule('plant-sources.js', {
    context: {
      motionReady: Promise.resolve(),
      motionAssets: {
        sunflower: Array.from({ length: 3 }, () => ({
          frames: [frame],
          box: { l: 0, t: 0, r: 4, b: 4 },
          rootY: 3,
        })),
      },
      speciesList: ['rose', 'sunflower'].map((id) => ({ id, name: id })),
    },
  });
  assert.equal((await settle(loaded.ready)).state, 'resolved');
  assert.deepEqual(loaded.errors, []);
  for (const [index, stage] of ['seedling', 'bud', 'bloom'].entries()) {
    assert.equal(loaded.assets.rose[stage].sourcePath, artwork.stills.rose[stage]);
    assert.equal(
      loaded.assets.sunflower[stage].sourcePath,
      artwork.atlases.sunflower + ' neutral row ' + index,
    );
  }
  assert.deepEqual(
    loaded.imageURLs.sort(),
    Object.values(artwork.stills.rose)
      .map((file) => pathToFileURL(path.join(__dirname, '../..', file)).href)
      .sort(),
  );
});
