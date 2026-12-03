// Real main process, preload, settings and renderer; never opens the user's garden.
// electron scripts/qa/plant-library-qa.cjs [--restore] [--archive=/absolute/app.asar]
const electron = require('electron');
const { app, BrowserWindow } = electron;
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const Module = require('node:module');
const assert = require('node:assert/strict');
const { qaDirectory } = require('../lib/release-paths.cjs');
const root = path.resolve(__dirname, '../..');
const archive = process.argv.find((argument) => argument.startsWith('--archive='));
const sourceRoot = archive ? path.resolve(archive.slice(10)) : root;
const restore = process.argv.includes('--restore');
const output = qaDirectory(root, 'plant-library' + (archive ? '-packaged' : ''));
fs.mkdirSync(output, { recursive: true });
const restartPath = path.join(output, 'restart.json');
const previous = restore ? JSON.parse(fs.readFileSync(restartPath)) : null;
const profile = previous?.profile || fs.mkdtempSync(path.join(os.tmpdir(), 'garden-library-qa-'));
assert.ok(profile.startsWith(path.join(os.tmpdir(), 'garden-library-qa-')));
const gardenPath = path.join(profile, 'garden.json');
const fixturePath = path.join(profile, 'signed-fixture.json');
const encryptedFixturePath = path.join(profile, 'fixture-image.bin');
const builtin = require(path.join(sourceRoot, 'src/data/plant-library-builtin.json'));
const { ASSET_BASE_URL, stableStringify, contentRevision, validateManifest } = require(
  path.join(sourceRoot, 'src/shared/plant-library-schema.cjs'),
);
const { DAY, create, stage } = require(path.join(sourceRoot, 'src/domain/lifecycle.cjs'));
const { DEFAULT_SETTINGS } = require(path.join(sourceRoot, 'src/domain/preferences.cjs'));
const { normalizeGarden } = require(path.join(sourceRoot, 'src/domain/garden.cjs'));
const { encryptAsset, decryptAsset } = require(
  path.join(sourceRoot, 'src/shared/plant-library-crypto.cjs'),
);
const newKind = 'qa-cucumber';
const oldId = 'library-original-corn';
const manifestURL =
  'https://raw.githubusercontent.com/zoezhu/little-garden/plant-library/manifest.json';

function makeFixture() {
  const manifest = structuredClone(builtin);
  manifest.format = 2;
  manifest.version = `${Number(builtin.version.split('.')[0]) + 1}.0.0`;
  manifest.publishedAt = new Date().toISOString();
  const corn = manifest.plants.find((plant) => plant.id === 'corn');
  const newcomer = structuredClone(corn);
  newcomer.id = newKind;
  newcomer.name = '检查黄瓜';
  newcomer.notes = '新增一个使用通用阶段图集的检查品种。';
  Object.assign(newcomer.definition.species, {
    id: newKind,
    name: newcomer.name,
    english: 'QA CUCUMBER',
  });
  newcomer.definition.pixel = {
    colors: { C: '#6d9557' },
    plant: ['...g...', '..ggg..', '.gCCg..', '..CCg..', '...g...'],
    top: 8,
  };
  const logicalPath = `assets/plants/sequences/${newKind}.png`;
  newcomer.definition.artwork.sequence.file = logicalPath;
  newcomer.files[0].path = logicalPath;
  newcomer.revision = contentRevision(newcomer.definition, newcomer.files);
  const growth = corn.definition.species;
  growth.days += 4;
  growth.stages = growth.stages.map((day) => day + 4);
  growth.growthStages = growth.growthStages.map((stage, index) => ({
    ...stage,
    day: index ? stage.day + 4 : stage.day,
  }));
  corn.notes = '调整新种玉米的阶段天数，已种植物沿用原来的成长时间。';
  corn.revision = contentRevision(corn.definition, corn.files);
  manifest.plants.push(newcomer);
  const originals = new Map(
    builtin.plants.flatMap((plant) => plant.files.map((file) => [file.sha256, file.path])),
  );
  const encrypted = new Map();
  for (const plant of manifest.plants)
    for (const file of plant.files) {
      if (!encrypted.has(file.sha256))
        encrypted.set(
          file.sha256,
          encryptAsset(fs.readFileSync(path.join(root, originals.get(file.sha256))), file),
        );
      const result = encrypted.get(file.sha256);
      file.encryption = result.encryption;
      file.url = ASSET_BASE_URL + result.encryption.sha256 + '.bin';
    }
  fs.writeFileSync(encryptedFixturePath, encrypted.get(newcomer.files[0].sha256).bytes);
  validateManifest(manifest, {
    builtin,
    appVersion: require(path.join(root, 'package.json')).version,
  });
  const pair = crypto.generateKeyPairSync('ed25519');
  const payload = stableStringify(manifest);
  return {
    version: manifest.version,
    publicKey: pair.publicKey.export({ type: 'spki', format: 'pem' }),
    envelope: {
      payload,
      signature: crypto.sign(null, Buffer.from(payload), pair.privateKey).toString('base64'),
    },
    file: newcomer.files[0],
    newCornDays: growth.days,
  };
}

if (!restore) {
  const now = Date.now();
  const flower = {
    ...create('corn', '旧玉米', now - 8 * DAY),
    checked: now,
    lastSeen: now,
    growth: 8 * DAY,
  };
  const settings = { ...DEFAULT_SETTINGS, top: false, reminders: 0 };
  const garden = normalizeGarden(
    {
      settings,
      activeFlowerId: oldId,
      flowers: [
        {
          id: oldId,
          flower,
          settings,
          position: { x: 160, y: 150, width: 160, height: 248 },
        },
      ],
    },
    DEFAULT_SETTINGS,
  );
  fs.writeFileSync(gardenPath, JSON.stringify(garden));
  fs.writeFileSync(fixturePath, JSON.stringify(makeFixture()), { mode: 0o600 });
}
const fixture = JSON.parse(fs.readFileSync(fixturePath));
const initialGarden = JSON.parse(fs.readFileSync(gardenPath));
const original = initialGarden.flowers.find((record) => record.id === oldId);
const imageBytes = fs.readFileSync(path.join(root, 'assets/plants/sequences/corn.png'));
assert.equal(crypto.createHash('sha256').update(imageBytes).digest('hex'), fixture.file.sha256);
const encryptedImage = fs.readFileSync(encryptedFixturePath);
assert.deepEqual(decryptAsset(encryptedImage, fixture.file), imageBytes);
app.setPath('userData', profile);
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.getLoginItemSettings = () => ({ openAtLogin: false });
app.setLoginItemSettings = () => assert.fail('Library QA never changes login settings');
let tray, settings;
let corruptNextImage = !restore;
const requests = [],
  errors = [],
  checks = [];
const originalNetFetch = electron.net.fetch.bind(electron.net);
const fakeNet = new Proxy(electron.net, {
  get(target, key) {
    if (key !== 'fetch') return Reflect.get(target, key);
    return async (url, options) => {
      const address = String(url);
      if (address.startsWith('file:')) return originalNetFetch(url, options);
      assert.ok(
        address === manifestURL || address === fixture.file.url,
        'QA must never contact a real remote service: ' + address,
      );
      requests.push(address);
      if (address === manifestURL) {
        const bytes = Buffer.from(JSON.stringify(fixture.envelope));
        return new Response(bytes, { headers: { 'content-length': String(bytes.length) } });
      }
      const bytes = Buffer.from(encryptedImage);
      if (corruptNextImage) {
        corruptNextImage = false;
        bytes[bytes.length - 1] ^= 1;
      }
      return new Response(bytes, { headers: { 'content-length': String(bytes.length) } });
    };
  },
});
const intercepted = new Proxy(electron, {
  get(target, key) {
    if (key === 'net') return fakeNet;
    if (key === 'Tray')
      return new Proxy(target.Tray, {
        construct(Target, args) {
          tray = new Target(...args);
          return tray;
        },
      });
    if (key === 'globalShortcut') return { register: () => true, unregisterAll() {} };
    if (key === 'dialog')
      return {
        showErrorBox(title, message) {
          errors.push(`${title}: ${message}`);
        },
      };
    return Reflect.get(target, key);
  },
});
const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === 'electron') return intercepted;
  if (request.endsWith('/plant-library-channel.json'))
    return { manifestURL, publicKey: fixture.publicKey };
  return originalLoad.call(this, request, parent, isMain);
};
app.on('web-contents-created', (_event, contents) => {
  contents.on('console-message', (event) => {
    if (event.level === 'error' || event.level === 3) errors.push(event.message);
  });
});
require(path.join(sourceRoot, 'src/main/app.cjs'));
const delay = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));
async function until(predicate, label, timeout = 30000) {
  const started = Date.now();
  while (Date.now() - started < timeout) {
    const result = await predicate();
    if (result) return result;
    await delay(80);
  }
  throw Error(label + ' timed out');
}
const windows = (page) =>
  BrowserWindow.getAllWindows().filter(
    (win) => !win.isDestroyed() && win.webContents.getURL().includes(`/${page}.html`),
  );
const run = (script, win = settings) => win.webContents.executeJavaScript(script);
const call = (action, data, win = settings) =>
  run(`window.bloom.call(${JSON.stringify(action)},${JSON.stringify(data)})`, win);
const state = () => call('state');
const imagesRequested = () => requests.filter((url) => url.startsWith(ASSET_BASE_URL)).length;
const hasNewKind = () =>
  run(`window.bloom.library.plants.some(plant=>plant.id===${JSON.stringify(newKind)})`);
const pass = (label) => {
  checks.push(label);
  console.log('PASS ' + label);
};
async function click(id) {
  assert.equal(await run(`document.querySelector('#${id}').disabled`), false, id + ' enabled');
  await run(`document.querySelector('#${id}').click()`);
}
async function capture(name, win = settings) {
  if (win === settings) {
    await delay(150);
    await run(
      'document.querySelector("#plant-library").scrollIntoView({block:"start",behavior:"instant"}); new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))',
      win,
    );
  }
  fs.writeFileSync(
    path.join(output, name),
    (await win.webContents.capturePage(undefined, { stayHidden: true, stayAwake: true })).toPNG(),
  );
}
async function painted(id) {
  return until(async () => {
    for (const win of windows('desktop-flower')) {
      if (win.webContents.isLoadingMainFrame() || !(await run('!!window.bloom', win))) continue;
      if ((await call('state', undefined, win)).recordId !== id) continue;
      const pixels = await run(
        `(()=>{const c=document.querySelector('#plant');const data=c.getContext('2d').getImageData(0,0,c.width,c.height).data;let count=0;for(let i=3;i<data.length;i+=4)if(data[i]>20)count++;return count;})()`,
        win,
      );
      if (win.isVisible() && pixels > 500) return win;
    }
    return null;
  }, 'nonempty visible desktop for ' + id);
}
function assertOldPlant(garden) {
  const record = garden.flowers.find((item) => item.id === oldId);
  assert.deepEqual(record.flower.growthDefinition, original.flower.growthDefinition);
  assert.equal(record.flower.name, original.flower.name);
  assert.equal(record.flower.planted, original.flower.planted);
  assert.equal(record.flower.bloomed, original.flower.bloomed);
  assert.equal(record.flower.wilt, original.flower.wilt);
  assert.ok(record.flower.growth >= original.flower.growth);
  assert.ok(record.flower.growth - original.flower.growth < 10 * 60 * 1000);
}

app.whenReady().then(async () => {
  const watchdog = setTimeout(() => app.exit(1), 120000);
  try {
    await until(() => tray, 'tray');
    tray.emit('click');
    settings = await until(() => windows('garden-window')[0], 'settings window');
    await until(
      async () =>
        !settings.webContents.isLoadingMainFrame() &&
        (await run('!!document.querySelector("#plant-library-check")?.onclick')),
      'library settings handlers',
    );
    const originalDesktop = await painted(oldId);
    assert.equal((await call('state', undefined, originalDesktop)).stage, stage(original.flower));
    await run('document.querySelector("[data-page=settings]").click()');
    assert.equal(await run('document.querySelector("#plant-library").hidden'), false);
    if (!restore) {
      await until(
        async () => (await state()).plantLibrary.available?.version === fixture.version,
        'automatic manifest check',
      );
      assert.equal(imagesRequested(), 0);
      assert.equal(await hasNewKind(), false);
      assert.equal(requests.filter((url) => url === manifestURL).length, 1);
      await click('plant-library-review');
      assert.equal(await run('document.querySelector("#plant-library-details").hidden'), false);
      assert.match(
        await run('document.querySelector("#plant-library-affected").textContent'),
        /旧玉米/,
      );
      await capture('01-review.png');
      assert.equal(imagesRequested(), 0);
      await click('plant-library-defer');
      await until(async () => !(await state()).plantLibrary.notification, 'deferred update');
      assert.equal(imagesRequested(), 0);
      await click('plant-library-auto-check');
      await until(async () => !(await state()).plantLibrary.autoCheck, 'automatic checks disabled');
      const beforeCheck = requests.length;
      await click('plant-library-check');
      await until(
        async () =>
          requests.length > beforeCheck && (await state()).plantLibrary.status === 'available',
        'manual manifest check',
      );
      assert.equal(imagesRequested(), 0);
      pass('automatic/manual checking, viewing and deferring never download plant images');

      await click('plant-library-review');
      await click('plant-library-download');
      await until(
        async () => (await state()).plantLibrary.status === 'error',
        'corrupt image rejected',
      );
      assert.equal(imagesRequested(), 1);
      assert.equal((await state()).plantLibrary.pendingVersion, null);
      assert.equal(await hasNewKind(), false);
      await painted(oldId);
      assert.match(
        await run('document.querySelector("#plant-library-error").textContent'),
        /校验|加密|解密|认证/,
      );
      pass('a damaged download leaves the current catalog and visible plant intact');

      await until(
        async () => !(await run('document.querySelector("#plant-library-download").disabled')),
        'download retry available',
      );
      await click('plant-library-download');
      await until(
        async () => (await state()).plantLibrary.pendingVersion === fixture.version,
        'validated content staged',
      );
      assert.equal(imagesRequested(), 2);
      assert.equal(await hasNewKind(), false);
      assert.equal(await run(`!!document.querySelector('[data-kind="${newKind}"]')`), false);
      assert.match(
        await run('document.querySelector("#plant-library-status").textContent'),
        /下次启动/,
      );
      assertOldPlant(JSON.parse(fs.readFileSync(gardenPath)));
      const cache = path.join(profile, 'plant-library/objects');
      assert.deepEqual(fs.readdirSync(cache), [fixture.file.sha256 + '.bin']);
      const cached = fs.readFileSync(path.join(cache, fixture.file.sha256 + '.bin'));
      assert.notDeepEqual(cached.subarray(0, 8), imageBytes.subarray(0, 8));
      assert.deepEqual(decryptAsset(cached, fixture.file, { verifyTransport: false }), imageBytes);
      pass('downloads and local caches contain only authenticated encrypted bytes');
      await capture('02-downloaded.png');
      fs.writeFileSync(restartPath, JSON.stringify({ profile }));
      pass('only explicit confirmation downloads content, which remains pending until restart');
    } else {
      assert.equal((await state()).plantLibrary.autoCheck, false);
      assert.equal((await state()).plantLibrary.currentVersion, fixture.version);
      assert.equal((await state()).plantLibrary.pendingVersion, null);
      assert.equal(await hasNewKind(), true);
      assertOldPlant(JSON.parse(fs.readFileSync(gardenPath)));
      assert.ok(
        fs
          .readdirSync(path.join(profile, 'plant-library/objects'))
          .every((name) => name.endsWith('.bin')),
        'rendering never writes decrypted PNGs to the cache',
      );
      const catalogCorn = await run(
        "window.bloom.library.plants.find(plant=>plant.id==='corn').definition.species.days",
      );
      assert.equal(catalogCorn, fixture.newCornDays);
      assert.notEqual(catalogCorn, original.flower.growthDefinition.days);
      await run(
        'document.querySelector("[data-page=status]").click();document.querySelector("#add-flower").click();document.querySelector("#category-crop").click()',
      );
      assert.equal(await run(`document.querySelector('[data-kind="${newKind}"]').hidden`), false);
      await run(
        `document.querySelector('[data-kind="${newKind}"]').click();document.querySelector('#plant').click()`,
      );
      const newcomer = await until(async () => {
        const current = await state();
        return current.flower?.kind === newKind && current;
      }, 'new downloaded species planted');
      const win = await painted(newcomer.activeFlowerId);
      assert.match(
        await run(`window.bloom.library.assets[${JSON.stringify(fixture.file.path)}]`),
        /^garden-asset:\/\/content\/[a-f0-9]{64}$/,
      );
      await capture('03-downloaded-plant.png', win);
      await delay(5500);
      assert.ok(
        fs
          .readdirSync(path.join(profile, 'plant-library/objects'))
          .every((name) => name.endsWith('.bin')),
        'displaying downloaded plants does not leave plaintext PNGs on disk',
      );
      assert.equal(
        requests.length,
        0,
        'disabled automatic checks survive restart and startup needs no network',
      );
      assertOldPlant(JSON.parse(fs.readFileSync(gardenPath)));
      pass(
        'restart activates the catalog, renders downloaded art and preserves original growth and preferences',
      );
    }
    assert.deepEqual(errors, []);
    fs.writeFileSync(
      path.join(output, restore ? 'restored.json' : 'results.json'),
      JSON.stringify({ passed: true, profile, checks, requests }, null, 2),
    );
    console.log('PASS plant library native QA');
    clearTimeout(watchdog);
    Module._load = originalLoad;
    app.quit();
  } catch (failure) {
    console.error(failure.stack);
    if (errors.length) console.error(errors);
    clearTimeout(watchdog);
    Module._load = originalLoad;
    app.exit(1);
  }
});
