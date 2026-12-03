const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { deflateSync } = require('node:zlib');
const { createPlantLibrary } = require('../../src/main/plant-library.cjs');
const { contentRevision, ASSET_BASE_URL } = require('../../src/shared/plant-library-schema.cjs');
const { encryptAsset, decryptAsset } = require('../../src/shared/plant-library-crypto.cjs');

const manifestURL =
  'https://raw.githubusercontent.com/zoezhu/little-garden/plant-library/manifest.json';
const sha = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');
const clone = (value) => structuredClone(value);

function png(color) {
  function chunk(type, data) {
    const body = Buffer.concat([Buffer.from(type), data]);
    let crc = 0xffffffff;
    for (const byte of body) {
      crc ^= byte;
      for (let bit = 0; bit < 8; bit++) crc = crc & 1 ? 0xedb88320 ^ (crc >>> 1) : crc >>> 1;
    }
    const result = Buffer.alloc(data.length + 12);
    result.writeUInt32BE(data.length, 0);
    body.copy(result, 4);
    result.writeUInt32BE((crc ^ 0xffffffff) >>> 0, result.length - 4);
    return result;
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(2, 0);
  header.writeUInt32BE(4, 4);
  header[8] = 8;
  header[9] = 6;
  const rows = Buffer.concat(
    Array.from({ length: 4 }, () => Buffer.from([0, color, 80, 50, 255, color, 80, 50, 255])),
  );
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(rows)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

function entry(id, bytes, name = id) {
  const file = {
    path: `assets/plants/sequences/${id}.png`,
    url: `${ASSET_BASE_URL}${sha(bytes)}.png`,
    sha256: sha(bytes),
    bytes: bytes.length,
  };
  const definition = {
    species: {
      id,
      name,
      english: id.toUpperCase(),
      personality: '安静',
      icon: '🌱',
      days: 2,
      stages: [0, 1],
      origin: '种子',
      category: 'crop',
      botany: {
        genus: '测试属',
        taxon: 'Test plant',
        habitat: '庭院',
        introductions: ['观察成长。'],
      },
      growthStages: [
        { key: 'seedling', label: '幼苗', day: 0 },
        { key: 'bloom', label: '成熟', day: 2 },
      ],
    },
    artwork: {
      type: 'sequence',
      sequence: {
        file: file.path,
        columns: 1,
        rows: 2,
        root: [1, 1],
        soilCutY: 0.5,
        frames: [{ key: 'seedling' }, { key: 'bloom' }],
      },
    },
    profile: { heightCm: [10, 20], habit: 'upright', spread: 0.5, variation: 0.1 },
    bubbleCopy: {
      daily: ['歇一会儿。'],
      greeting: { wave: ['你好。'], nod: ['你好。'], peek: ['你好。'] },
      recovering: { wave: '休息。', nod: '休息。', peek: '休息。' },
      ended: '保留记录。',
      preview: { seedling: '幼苗。', bud: '花苞。', bloom: '成熟。' },
    },
  };
  return {
    id,
    name,
    notes: '调整画稿。',
    minAppVersion: '1.1.0',
    definition,
    files: [file],
    revision: contentRevision(definition, [file]),
  };
}

function manifest(version, plants) {
  return {
    format: 1,
    version,
    minAppVersion: '1.1.0',
    publishedAt: '2026-12-02T00:00:00Z',
    plants,
  };
}

function fixture(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'garden-library-test-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const keys = crypto.generateKeyPairSync('ed25519');
  const publicKey = keys.publicKey.export({ type: 'spki', format: 'pem' });
  const builtin = manifest('1.0.0', [entry('alpha', png(30), '原来的植物')]);
  const requests = [],
    images = new Map();
  images.set(builtin.plants[0].files[0].url, png(30));
  let online = null,
    failure = null,
    garden = { flowers: [] };
  const options = {
    directory,
    manifestURL,
    publicKey,
    appVersion: '1.1.0',
    builtin,
    getGarden: () => garden,
    fetch: async (url, config) => {
      requests.push({ url, config });
      if (failure) throw failure;
      const bytes = url === manifestURL ? Buffer.from(JSON.stringify(online)) : images.get(url);
      if (!bytes) return new Response('', { status: 404 });
      return new Response(bytes, { headers: { 'content-length': String(bytes.length) } });
    },
  };
  const clients = [];
  function client(extra = {}) {
    const library = createPlantLibrary({ ...options, ...extra });
    clients.push(library);
    return library;
  }
  t.after(() => clients.forEach((library) => library.dispose()));
  function publish(data) {
    const payload = JSON.stringify(data);
    online = {
      payload,
      signature: crypto.sign(null, Buffer.from(payload), keys.privateKey).toString('base64'),
    };
  }
  function plant(id, color, name) {
    const bytes = png(color),
      definition = entry(id, bytes, name);
    images.set(definition.files[0].url, bytes);
    return definition;
  }
  return {
    directory,
    builtin,
    requests,
    images,
    fetch: options.fetch,
    client,
    publish,
    plant,
    setGarden(value) {
      garden = value;
    },
    fail(value) {
      failure = value;
    },
    tamper() {
      online.payload += ' ';
    },
  };
}

function encryptedManifest(f, data) {
  const encrypted = clone(data);
  encrypted.format = 2;
  for (const plant of encrypted.plants)
    for (const file of plant.files) {
      const sealed = encryptAsset(f.images.get(file.url), file);
      file.encryption = sealed.encryption;
      file.url = ASSET_BASE_URL + sealed.encryption.sha256 + '.bin';
      f.images.set(file.url, sealed.bytes);
    }
  return encrypted;
}

function cacheAsLegacy(f, file, bytes) {
  const directory = path.join(f.directory, 'objects');
  fs.mkdirSync(directory, { recursive: true });
  fs.writeFileSync(path.join(directory, file.sha256 + '.png'), bytes);
  fs.rmSync(path.join(directory, file.sha256 + '.bin'), { force: true });
}

test('checking fetches only a signed manifest and lists affected hidden plants without downloading artwork', async (t) => {
  const f = fixture(t),
    library = f.client();
  const updated = f.plant('alpha', 80, '更新植物'),
    added = f.plant('beta', 90, '新增植物');
  f.setGarden({
    flowers: [
      { id: 'old-one', flower: { kind: 'alpha', name: '小花' }, settings: { hidden: true } },
    ],
  });
  f.publish(manifest('1.0.1', [updated, added]));
  const initial = library.initializeSync();
  assert.equal(initial.plants[0].definition.species.name, '原来的植物');
  const state = await library.check();
  assert.equal(state.status, 'available');
  assert.equal(state.autoCheck, true);
  assert.deepEqual(
    state.available.added.map((plant) => plant.id),
    ['beta'],
  );
  assert.deepEqual(
    state.available.updated.map((plant) => plant.id),
    ['alpha'],
  );
  assert.deepEqual(state.available.affected, [{ id: 'old-one', name: '小花', kind: 'alpha' }]);
  assert.deepEqual(
    f.requests.map((request) => request.url),
    [manifestURL],
  );
  assert.equal(fs.existsSync(path.join(f.directory, 'objects')), false);
  assert.equal(
    JSON.stringify(state).includes(f.directory),
    false,
    'renderer state contains no disk paths',
  );
  assert.deepEqual(library.bootstrap(), initial, 'checking cannot activate a remote catalog');
});

test('only explicit confirmed download stages content, and activation waits for the next startup', async (t) => {
  const f = fixture(t),
    library = f.client();
  const updated = f.plant('alpha', 80, '更新植物'),
    added = f.plant('beta', 90, '新增植物');
  f.publish(manifest('1.0.1', [updated, added]));
  await library.check();
  const before = library.bootstrap();
  const ready = await library.download({ version: '1.0.1' });
  assert.equal(ready.status, 'ready');
  assert.equal(ready.pendingVersion, '1.0.1');
  assert.equal(ready.currentVersion, '1.0.0');
  assert.deepEqual(library.bootstrap(), before);
  assert.equal(f.requests.length, 3);
  assert.ok(f.requests.every((request) => request.config.redirect === 'error'));
  f.fail(Error('offline'));
  const restarted = f.client();
  const active = restarted.initializeSync();
  assert.deepEqual(
    active.plants.map((plant) => plant.id),
    ['alpha', 'beta'],
  );
  assert.equal(active.plants[0].name, '更新植物');
  assert.equal(active.currentVersion, '1.0.1');
  assert.equal(restarted.snapshot().pendingVersion, null);
  assert.equal(f.requests.length, 3, 'startup uses cached content without a network request');
  assert.deepEqual(restarted.readAsset(added.files[0].path), png(90));
  assert.ok(active.assets[added.files[0].path].endsWith('.bin'));
  assert.notDeepEqual(fs.readFileSync(active.assets[added.files[0].path]), png(90));
});

test('declining clears the badge while keeping update details and enabling a later confirmation', async (t) => {
  const f = fixture(t),
    library = f.client();
  f.publish(manifest('1.0.1', [f.plant('alpha', 80)]));
  const update = await library.check();
  assert.equal(update.notification, true);
  const deferred = library.defer();
  assert.equal(deferred.status, 'available');
  assert.equal(deferred.notification, false);
  assert.deepEqual(deferred.available, update.available);
  assert.equal(f.requests.length, 1);
  assert.equal((await library.check()).notification, false);
  assert.equal((await library.download({ version: '1.0.1' })).status, 'ready');
});

test('turning off automatic checking persists across restart; manual checks still work', async (t) => {
  const f = fixture(t),
    tasks = new Map();
  const timers = {
    setTimeout(callback, delay) {
      const id = {};
      tasks.set(id, { callback, delay });
      return id;
    },
    clearTimeout(id) {
      tasks.delete(id);
    },
  };
  const library = f.client({ timers, now: () => 1796169600000 });
  library.start();
  assert.equal(tasks.size, 1);
  library.setAutoCheck(false);
  assert.equal(tasks.size, 0);
  assert.equal(f.requests.length, 0);
  f.publish(f.builtin);
  assert.equal((await library.check()).status, 'idle');
  assert.equal(f.requests.length, 1);
  assert.equal(tasks.size, 0);
  const restarted = f.client({ timers });
  restarted.start();
  assert.equal(restarted.snapshot().autoCheck, false);
  assert.equal(tasks.size, 0);
});

test('the scheduled check is metadata-only and schedules the next check a day later', async (t) => {
  const f = fixture(t),
    tasks = new Map();
  const timers = {
    setTimeout(callback, delay) {
      const id = {};
      tasks.set(id, { callback, delay });
      return id;
    },
    clearTimeout(id) {
      tasks.delete(id);
    },
  };
  f.publish(manifest('1.0.1', [f.plant('alpha', 80)]));
  const library = f.client({ timers, now: () => 1796169600000 });
  library.start();
  const [id, task] = [...tasks][0];
  tasks.delete(id);
  assert.equal(task.delay, 5000);
  await task.callback();
  assert.equal(library.snapshot().status, 'available');
  assert.equal(f.requests.length, 1);
  assert.equal(tasks.size, 1);
  assert.equal([...tasks.values()][0].delay, 86400000);
});

test('an older confirmation cannot download a newer catalog that the user has not reviewed', async (t) => {
  const f = fixture(t),
    library = f.client();
  f.publish(manifest('1.0.1', [f.plant('alpha', 80)]));
  await library.check();
  f.publish(manifest('1.0.2', [f.plant('alpha', 90)]));
  await library.check();
  await assert.rejects(library.download({ version: '1.0.1' }), /重新查看/);
  assert.equal(f.requests.length, 2);
  assert.equal(library.snapshot().pendingVersion, null);
});

test('signature failure and offline checks preserve current data and never fetch images', async (t) => {
  const f = fixture(t),
    library = f.client();
  f.publish(manifest('1.0.1', [f.plant('alpha', 80)]));
  f.tamper();
  const first = await library.check();
  assert.equal(first.status, 'error');
  assert.match(first.error, /签名/);
  assert.equal(first.available, null);
  f.fail(Error('offline'));
  assert.equal((await library.check()).status, 'error');
  assert.equal(library.bootstrap().plants[0].revision, f.builtin.plants[0].revision);
  assert.equal(f.requests.length, 2);
  assert.equal(fs.existsSync(path.join(f.directory, 'objects')), false);
});

test('a damaged download cannot replace the active content or become a pending update', async (t) => {
  const f = fixture(t),
    library = f.client();
  const update = f.plant('alpha', 80);
  f.publish(manifest('1.0.1', [update]));
  await library.check();
  const broken = Buffer.from(png(80));
  broken[broken.length - 1] ^= 1;
  f.images.set(update.files[0].url, broken);
  const result = await library.download({ version: '1.0.1' });
  assert.equal(result.status, 'error');
  assert.equal(result.pendingVersion, null);
  assert.equal(library.bootstrap().currentVersion, '1.0.0');
  assert.equal(f.client().initializeSync().plants[0].revision, f.builtin.plants[0].revision);
});

test('pending files are verified again before activation and corrupt content falls back to the prior catalog', async (t) => {
  const f = fixture(t),
    library = f.client();
  const update = f.plant('alpha', 80);
  f.publish(manifest('1.0.1', [update]));
  await library.check();
  await library.download({ version: '1.0.1' });
  fs.writeFileSync(path.join(f.directory, 'objects', update.files[0].sha256 + '.bin'), 'truncated');
  const active = f.client().initializeSync();
  assert.equal(active.currentVersion, '1.0.0');
  assert.equal(active.plants[0].revision, f.builtin.plants[0].revision);
  assert.match(active.warning, /未能启用/);
});

test('removing a plant from the remote listing retains previously installed species and their artwork', async (t) => {
  const f = fixture(t),
    first = f.client();
  const added = f.plant('beta', 90);
  f.publish(manifest('1.0.1', [...f.builtin.plants, added]));
  await first.check();
  await first.download({ version: '1.0.1' });
  const second = f.client();
  second.initializeSync();
  f.setGarden({ flowers: [{ id: 'planted-beta', flower: { kind: 'beta', name: '小贝' } }] });
  f.publish(manifest('1.0.2', [f.plant('alpha', 80)]));
  await second.check();
  await second.download({ version: '1.0.2' });
  const active = f.client().initializeSync();
  assert.deepEqual(
    active.plants.map((plant) => plant.id),
    ['alpha', 'beta'],
  );
  assert.equal(active.plants[1].revision, added.revision);
  assert.ok(fs.existsSync(active.assets[added.files[0].path]));
});

test('unrecoverable artwork for an already planted added species stops startup without rewriting its garden or library index', async (t) => {
  const f = fixture(t),
    first = f.client();
  const added = f.plant('beta', 90);
  f.publish(manifest('1.0.1', [...f.builtin.plants, added]));
  await first.check();
  await first.download({ version: '1.0.1' });
  f.client().initializeSync();
  const garden = { flowers: [{ id: 'planted-beta', flower: { kind: 'beta', name: '小贝' } }] };
  f.setGarden(garden);
  const savedGarden = clone(garden),
    index = fs.readFileSync(path.join(f.directory, 'state.json'));
  fs.unlinkSync(path.join(f.directory, 'objects', added.files[0].sha256 + '.bin'));
  assert.throws(() => f.client().initializeSync(), /已种植物.*未能恢复/);
  assert.deepEqual(garden, savedGarden);
  assert.deepEqual(fs.readFileSync(path.join(f.directory, 'state.json')), index);
});

test('unsupported new content displays its required application version but cannot download', async (t) => {
  const f = fixture(t),
    library = f.client();
  const update = f.plant('alpha', 80);
  update.minAppVersion = '2.0.0';
  f.publish(manifest('1.0.1', [update]));
  const state = await library.check();
  assert.equal(state.status, 'incompatible');
  assert.equal(state.available.minAppVersion, '2.0.0');
  await assert.rejects(library.download({ version: '1.0.1' }), /2.0.0/);
  assert.equal(f.requests.length, 1);
});

test('metadata-only updates reuse bundled artwork and require confirmation before changing definitions', async (t) => {
  const f = fixture(t),
    library = f.client(),
    update = clone(f.builtin.plants[0]);
  update.definition.species.botany.introductions = ['更新后的介绍。'];
  update.revision = contentRevision(update.definition, update.files);
  f.publish(manifest('1.0.1', [update]));
  const state = await library.check();
  assert.equal(state.available.bytes, 0);
  assert.equal((await library.download({ version: '1.0.1' })).status, 'ready');
  assert.equal(f.requests.length, 1);
  assert.equal(
    (await library.check()).status,
    'ready',
    'a zero-byte update releases its request lock',
  );
  const restarted = f.client().initializeSync();
  assert.deepEqual(restarted.assets, {});
  assert.equal(restarted.plants[0].definition.species.botany.introductions[0], '更新后的介绍。');
});

test('an old signed online manifest cannot downgrade an installed library', async (t) => {
  const f = fixture(t),
    library = f.client();
  f.publish(manifest('1.0.1', [f.plant('alpha', 80)]));
  await library.check();
  await library.download({ version: '1.0.1' });
  const active = f.client();
  active.initializeSync();
  f.publish(f.builtin);
  const state = await active.check();
  assert.equal(state.status, 'error');
  assert.match(state.error, /早于本地/);
  assert.equal(state.currentVersion, '1.0.1');
  assert.equal(state.available, null);
});

test('a newer bundled catalog takes precedence over older installed updates while retaining extra plants', async (t) => {
  const f = fixture(t),
    first = f.client();
  const extra = f.plant('beta', 90),
    downloaded = f.plant('alpha', 80);
  f.publish(manifest('1.0.1', [downloaded, extra]));
  await first.check();
  await first.download({ version: '1.0.1' });
  f.client().initializeSync();
  fs.unlinkSync(path.join(f.directory, 'objects', downloaded.files[0].sha256 + '.bin'));
  const builtInUpdate = entry('alpha', png(100), '新版内置植物');
  const newer = f.client({ builtin: manifest('1.0.2', [builtInUpdate]) }).initializeSync();
  assert.equal(newer.currentVersion, '1.0.2');
  assert.deepEqual(
    newer.plants.map((plant) => plant.id),
    ['alpha', 'beta'],
  );
  assert.equal(newer.plants[0].revision, builtInUpdate.revision);
  assert.equal(newer.plants[1].revision, extra.revision);
  assert.equal(newer.assets[builtInUpdate.files[0].path], undefined);
  assert.equal(newer.warning, '');
});

test('previously downloaded species keep stable stage identifiers on subsequent updates', async (t) => {
  const f = fixture(t),
    first = f.client(),
    extra = f.plant('beta', 90);
  f.publish(manifest('1.0.1', [...f.builtin.plants, extra]));
  await first.check();
  await first.download({ version: '1.0.1' });
  const active = f.client();
  active.initializeSync();
  const incompatible = clone(extra);
  incompatible.definition.species.growthStages[0].key = 'sprout';
  incompatible.definition.artwork.sequence.frames[0].key = 'sprout';
  incompatible.revision = contentRevision(incompatible.definition, incompatible.files);
  f.publish(manifest('1.0.2', [...f.builtin.plants, incompatible]));
  const state = await active.check();
  assert.equal(state.status, 'error');
  assert.match(state.error, /成长阶段标识/);
  assert.equal(state.available, null);
  assert.equal(active.bootstrap().plants[1].revision, extra.revision);
});

test('a new listing cannot reuse a retained species asset path after hiding that species from the catalog', async (t) => {
  const f = fixture(t),
    first = f.client(),
    extra = f.plant('beta', 90);
  f.publish(manifest('1.0.1', [...f.builtin.plants, extra]));
  await first.check();
  await first.download({ version: '1.0.1' });
  const active = f.client();
  active.initializeSync();
  const replacement = f.plant('gamma', 100);
  replacement.definition.artwork.sequence.file = extra.files[0].path;
  replacement.files[0].path = extra.files[0].path;
  replacement.revision = contentRevision(replacement.definition, replacement.files);
  f.publish(manifest('1.0.2', [...f.builtin.plants, replacement]));
  const state = await active.check();
  assert.equal(state.status, 'error');
  assert.match(state.error, /其他植物/);
  assert.equal(active.bootstrap().plants[1].revision, extra.revision);
});

test('download progress does not broadcast a complete UI state for every small network chunk', async (t) => {
  const f = fixture(t),
    update = f.plant('alpha', 80),
    messages = [];
  let clock = 1796169600000;
  const library = f.client({
    now: () => clock,
    onChange: (state) => messages.push(state),
    fetch: async (url, options) => {
      const response = await f.fetch(url, options);
      if (url === manifestURL) return response;
      const bytes = new Uint8Array(await response.arrayBuffer());
      let offset = 0;
      return new Response(
        new ReadableStream({
          pull(controller) {
            if (offset === bytes.length) return controller.close();
            clock++;
            controller.enqueue(bytes.subarray(offset, ++offset));
          },
        }),
      );
    },
  });
  f.publish(manifest('1.0.1', [update]));
  await library.check();
  messages.length = 0;
  const response = png(80);
  f.images.set(update.files[0].url, response);
  await library.download({ version: '1.0.1' });
  assert.equal(messages[0].status, 'downloading');
  assert.equal(messages.at(-1).status, 'ready');
  assert.equal(messages.length, 2, 'sub-100ms chunks only need the start and completion states');
});

test('retrying an interrupted update after restart reuses verified completed files', async (t) => {
  const f = fixture(t),
    first = f.client(),
    updated = f.plant('alpha', 80),
    added = f.plant('beta', 90);
  f.publish(manifest('1.0.1', [updated, added]));
  await first.check();
  f.images.set(added.files[0].url, Buffer.from('interrupted'));
  assert.equal((await first.download({ version: '1.0.1' })).status, 'error');

  f.images.set(added.files[0].url, png(90));
  const restarted = f.client();
  await restarted.check();
  assert.equal((await restarted.download({ version: '1.0.1' })).status, 'ready');
  assert.equal(f.requests.filter(({ url }) => url === updated.files[0].url).length, 1);
  assert.equal(f.requests.filter(({ url }) => url === added.files[0].url).length, 2);
  assert.deepEqual(
    f
      .client()
      .initializeSync()
      .plants.map((plant) => plant.id),
    ['alpha', 'beta'],
  );
});

test('a failed activation write leaves the previous catalog active and retains the pending update', async (t) => {
  const f = fixture(t),
    first = f.client(),
    update = f.plant('alpha', 80),
    indexPath = path.join(f.directory, 'state.json');
  f.publish(manifest('1.0.1', [update]));
  await first.check();
  await first.download({ version: '1.0.1' });
  const savedIndex = fs.readFileSync(indexPath),
    rename = fs.renameSync;
  const blockedWrite = t.mock.method(fs, 'renameSync', (from, to) => {
    if (to === indexPath) throw Error('disk full');
    return rename(from, to);
  });
  const restarted = f.client(),
    result = restarted.initializeSync();
  assert.equal(result.currentVersion, '1.0.0');
  assert.deepEqual(result.plants, f.builtin.plants);
  assert.deepEqual(result.assets, {});
  assert.match(result.warning, /未能启用/);
  assert.deepEqual(fs.readFileSync(indexPath), savedIndex);

  blockedWrite.mock.restore();
  restarted.setAutoCheck(false);
  assert.ok(
    JSON.parse(fs.readFileSync(indexPath)).pending,
    'a later preference save keeps the pending approval',
  );
  assert.equal(f.client().initializeSync().currentVersion, '1.0.1');
});

test('a failed download approval write cannot be committed by a later preference change', async (t) => {
  const f = fixture(t),
    library = f.client(),
    indexPath = path.join(f.directory, 'state.json');
  f.publish(manifest('1.0.1', [f.plant('alpha', 80)]));
  await library.check();
  const rename = fs.renameSync;
  const blockedWrite = t.mock.method(fs, 'renameSync', (from, to) => {
    if (to === indexPath) throw Error('disk full');
    return rename(from, to);
  });
  const result = await library.download({ version: '1.0.1' });
  assert.equal(result.status, 'error');
  assert.equal(result.pendingVersion, null);
  blockedWrite.mock.restore();

  library.setAutoCheck(false);
  assert.equal(JSON.parse(fs.readFileSync(indexPath)).pending, null);
  assert.equal(f.client().initializeSync().currentVersion, '1.0.0');
  assert.equal((await library.download({ version: '1.0.1' })).status, 'ready');
  assert.equal(
    f.requests.length,
    2,
    'retrying the approval does not download the verified image again',
  );
});

test('a same-version check can repair a missing species after partial cache recovery', async (t) => {
  const f = fixture(t),
    first = f.client(),
    added = f.plant('beta', 90);
  f.publish(manifest('1.0.1', [f.plant('alpha', 80), added]));
  await first.check();
  await first.download({ version: '1.0.1' });
  const second = f.client();
  second.initializeSync();
  f.publish(manifest('1.0.2', [f.plant('alpha', 100), added]));
  await second.check();
  await second.download({ version: '1.0.2' });
  f.client().initializeSync();
  fs.unlinkSync(path.join(f.directory, 'objects', added.files[0].sha256 + '.bin'));

  const recovered = f.client(),
    initial = recovered.initializeSync();
  assert.equal(initial.currentVersion, '1.0.2');
  assert.deepEqual(
    initial.plants.map((plant) => plant.id),
    ['alpha'],
  );
  const state = await recovered.check();
  assert.equal(state.status, 'available');
  assert.equal(state.available.version, '1.0.2');
  assert.deepEqual(
    state.available.added.map((plant) => plant.id),
    ['beta'],
  );
  assert.equal((await recovered.download({ version: '1.0.2' })).status, 'ready');
  assert.deepEqual(
    f
      .client()
      .initializeSync()
      .plants.map((plant) => plant.id),
    ['alpha', 'beta'],
  );
});

test('a failed recheck keeps an incompatible candidate marked as unavailable to download', async (t) => {
  const f = fixture(t),
    library = f.client(),
    update = f.plant('alpha', 80);
  update.minAppVersion = '2.0.0';
  f.publish(manifest('1.0.1', [update]));
  await library.check();
  f.fail(Error('offline'));
  const state = await library.check();
  assert.equal(state.status, 'incompatible');
  assert.equal(state.available.minAppVersion, '2.0.0');
  assert.equal(state.error, 'offline');
  await assert.rejects(library.download({ version: '1.0.1' }), /2.0.0/);
  assert.equal(f.requests.length, 2);
});

test('encrypted updates report transfer size and keep only ciphertext until offline activation', async (t) => {
  const f = fixture(t),
    update = encryptedManifest(f, manifest('1.0.1', [f.plant('alpha', 80)])),
    file = update.plants[0].files[0],
    messages = [];
  const client = f.client({ onChange: (state) => messages.push(state) });
  f.publish(update);
  const state = await client.check();
  assert.equal(state.available.bytes, file.encryption.bytes);
  assert.equal(f.requests.length, 1);
  assert.equal((await client.download({ version: '1.0.1' })).status, 'ready');
  const cache = path.join(f.directory, 'objects', file.sha256 + '.bin');
  assert.deepEqual(fs.readFileSync(cache), f.images.get(file.url));
  assert.notDeepEqual(fs.readFileSync(cache).subarray(0, 8), png(80).subarray(0, 8));
  assert.deepEqual(fs.readdirSync(path.dirname(cache)), [file.sha256 + '.bin']);
  assert.equal(messages.find((message) => message.progress)?.progress.total, file.encryption.bytes);
  assert.throws(() => client.readAsset(file.path), /尚未启用/);

  f.fail(Error('offline'));
  const restarted = f.client();
  restarted.initializeSync();
  assert.deepEqual(restarted.readAsset(file.path), png(80));
  assert.throws(() => restarted.readAsset('assets/plants/sequences/unapproved.png'), /尚未启用/);
  assert.equal(f.requests.length, 2, 'offline activation needs only the encrypted local object');
});

test('authenticated ciphertext corruption cannot be installed even with its updated transport checksum', async (t) => {
  const f = fixture(t),
    library = f.client(),
    update = encryptedManifest(f, manifest('1.0.1', [f.plant('alpha', 80)])),
    file = update.plants[0].files[0],
    tampered = Buffer.from(f.images.get(file.url));
  tampered[tampered.length - 1] ^= 1;
  file.encryption.sha256 = sha(tampered);
  file.url = ASSET_BASE_URL + file.encryption.sha256 + '.bin';
  f.images.set(file.url, tampered);
  f.publish(update);
  await library.check();
  const result = await library.download({ version: '1.0.1' });
  assert.equal(result.status, 'error');
  assert.match(result.error, /解密/);
  assert.equal(result.pendingVersion, null);
  assert.deepEqual(library.bootstrap().plants, f.builtin.plants);
  assert.equal(fs.existsSync(path.join(f.directory, 'objects')), false);
});

test('changing only the encrypted transport leaves built-in paintings current without downloads', async (t) => {
  const f = fixture(t),
    library = f.client(),
    update = encryptedManifest(f, manifest('1.0.1', f.builtin.plants));
  assert.equal(update.plants[0].revision, f.builtin.plants[0].revision);
  f.publish(update);
  const state = await library.check();
  assert.equal(state.status, 'idle');
  assert.equal(state.available, null);
  assert.equal(f.requests.length, 1);
  assert.deepEqual(library.bootstrap().plants, f.builtin.plants);
});

test('startup seals approved and unfinished legacy PNG cache before removing plaintext', async (t) => {
  const f = fixture(t),
    first = f.client(),
    added = f.plant('beta', 90),
    unfinished = f.plant('gamma', 100);
  f.publish(manifest('1.0.1', [...f.builtin.plants, added]));
  await first.check();
  await first.download({ version: '1.0.1' });
  first.dispose();
  cacheAsLegacy(f, added.files[0], png(90));
  cacheAsLegacy(f, unfinished.files[0], png(100));
  f.setGarden({ flowers: [{ flower: { kind: 'beta' } }] });
  f.fail(Error('offline'));
  const restored = f.client(),
    installed = restored.initializeSync();
  assert.equal(installed.currentVersion, '1.0.1');
  assert.deepEqual(restored.readAsset(added.files[0].path), png(90));
  assert.throws(() => restored.readAsset(unfinished.files[0].path), /尚未启用/);
  const directory = path.join(f.directory, 'objects');
  assert.ok(fs.readdirSync(directory).every((file) => file.endsWith('.bin')));
  for (const [entry, bytes] of [
    [added, png(90)],
    [unfinished, png(100)],
  ]) {
    const file = entry.files[0];
    assert.deepEqual(
      decryptAsset(fs.readFileSync(path.join(directory, file.sha256 + '.bin')), file, {
        verifyTransport: false,
      }),
      bytes,
    );
  }
  assert.equal(f.requests.length, 2, 'migration never fetches the original again');
});

test('failed legacy-cache encryption preserves offline access and retries next startup', async (t) => {
  const f = fixture(t),
    first = f.client(),
    added = f.plant('beta', 90),
    file = added.files[0];
  f.publish(manifest('1.0.1', [...f.builtin.plants, added]));
  await first.check();
  await first.download({ version: '1.0.1' });
  cacheAsLegacy(f, file, png(90));
  f.setGarden({ flowers: [{ flower: { kind: 'beta' } }] });
  const destination = path.join(f.directory, 'objects', file.sha256 + '.bin'),
    rename = fs.renameSync,
    blocked = t.mock.method(fs, 'renameSync', (from, to) => {
      if (to === destination) throw Error('disk full');
      return rename(from, to);
    });
  const client = f.client(),
    recovered = client.initializeSync();
  assert.equal(recovered.currentVersion, '1.0.1');
  assert.match(recovered.warning, /无法加密/);
  assert.deepEqual(client.readAsset(file.path), png(90));
  assert.ok(fs.existsSync(path.join(f.directory, 'objects', file.sha256 + '.png')));
  assert.equal(fs.existsSync(destination), false);
  blocked.mock.restore();

  const retried = f.client();
  retried.initializeSync();
  assert.deepEqual(retried.readAsset(file.path), png(90));
  assert.ok(fs.existsSync(destination));
  assert.equal(fs.existsSync(path.join(f.directory, 'objects', file.sha256 + '.png')), false);
});
