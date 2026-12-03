const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { pathToFileURL } = require('node:url');
const { createCipheriv, randomBytes, webcrypto } = require('node:crypto');
const { gzipSync } = require('node:zlib');

const logicalPath = 'assets/plants/stills/rose/bloom.png';
const original = Buffer.from('test image bytes');

function encryptedAsset(content = original, boundPath = logicalPath, key = randomBytes(32)) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(boundPath));
  return {
    protection: {
      version: 1,
      key: key.toString('base64'),
      assets: {
        [logicalPath]: { path: 'assets/protected/opaque-name.bin', mime: 'image/png' },
      },
    },
    encrypted: Buffer.concat([iv, cipher.update(content), cipher.final(), cipher.getAuthTag()]),
  };
}

function loader(protection, fetchAsset, installedLibrary = null) {
  const filename = path.join(__dirname, '../../src/rendering/artwork-url.js');
  const source = fs
    .readFileSync(filename, 'utf8')
    .replace(/^import .*;$/gm, '')
    .replace('export function artworkURL', 'function artworkURL')
    .replace('import.meta.url', JSON.stringify(pathToFileURL(filename).href));
  const blobs = new Map();
  const revoked = [];
  const listeners = {};
  class ResourceURL extends URL {
    static createObjectURL(blob) {
      const url = `blob:test-${blobs.size}`;
      blobs.set(url, blob);
      return url;
    }
    static revokeObjectURL(url) {
      revoked.push(url);
    }
  }
  const artworkURL = vm.runInNewContext(source + '\nartworkURL;', {
    protection,
    installedLibrary,
    URL: ResourceURL,
    Blob,
    Response,
    DecompressionStream,
    Uint8Array,
    TextEncoder,
    atob,
    crypto: webcrypto,
    fetch: fetchAsset,
    window: {
      addEventListener: (event, handler) => {
        listeners[event] = handler;
      },
    },
  });
  return { artworkURL, blobs, revoked, close: () => listeners.pagehide() };
}

function response(bytes) {
  return { ok: true, arrayBuffer: async () => Uint8Array.from(bytes).buffer };
}

test('development artwork keeps original file URLs without fetching or decrypting', async () => {
  const runtime = loader({ version: 1, key: null, assets: {} }, () =>
    assert.fail('unexpected fetch'),
  );
  assert.equal(
    await runtime.artworkURL(logicalPath),
    pathToFileURL(path.join(__dirname, '../..', logicalPath)).href,
  );
  assert.equal(runtime.blobs.size, 0);
  for (const invalid of [
    '../private',
    'assets/../private',
    'assets/plant.png?copy',
    'assets//plant.png',
  ])
    await assert.rejects(runtime.artworkURL(invalid), /Invalid artwork path/);
});

test('verified installed artwork takes precedence while bundled artwork remains an offline fallback', async () => {
  const local = 'garden-asset://content/' + 'a'.repeat(64);
  const runtime = loader(
    { version: 1, key: null, assets: {} },
    async (url) => {
      assert.equal(url, local);
      return new Response(original, { headers: { 'Content-Type': 'image/png' } });
    },
    {
      assets: { [logicalPath]: local },
    },
  );
  assert.equal(await runtime.artworkURL(logicalPath), 'blob:test-0');
  assert.match(await runtime.artworkURL('assets/plants/sequences/corn.png'), /^file:/);
  assert.deepEqual(Buffer.from(await runtime.blobs.get('blob:test-0').arrayBuffer()), original);
  runtime.close();
  assert.deepEqual(runtime.revoked, ['blob:test-0']);
});

test('protected artwork shares one authenticated Blob URL and releases it on page exit', async () => {
  const asset = encryptedAsset();
  let requests = 0;
  const runtime = loader(asset.protection, async (url) => {
    requests++;
    assert.match(url.pathname, /assets\/protected\/opaque-name\.bin$/);
    return response(asset.encrypted);
  });
  const [first, second] = await Promise.all([
    runtime.artworkURL(logicalPath),
    runtime.artworkURL(logicalPath),
  ]);
  assert.equal(first, second);
  assert.equal(requests, 1);
  const blob = runtime.blobs.get(first);
  assert.equal(blob.type, 'image/png');
  assert.deepEqual(Buffer.from(await blob.arrayBuffer()), original);
  runtime.close();
  assert.deepEqual(runtime.revoked, [first]);
  await assert.rejects(runtime.artworkURL(logicalPath), /page is closed/);
});

test('tampered artwork fails authentication and a later request can recover', async () => {
  const asset = encryptedAsset();
  const tampered = Buffer.from(asset.encrypted);
  tampered[tampered.length - 1] ^= 1;
  let requests = 0;
  const runtime = loader(asset.protection, async () =>
    response(++requests === 1 ? tampered : asset.encrypted),
  );
  await assert.rejects(runtime.artworkURL(logicalPath));
  assert.equal(runtime.blobs.size, 0);
  assert.match(await runtime.artworkURL(logicalPath), /^blob:/);
  assert.equal(requests, 2);
});

test('gzip-protected artwork restores the original bytes before creating its Blob URL', async () => {
  const content = Buffer.from('watercolor pixels and transparent edges\n'.repeat(200)),
    asset = encryptedAsset(gzipSync(content));
  asset.protection.assets[logicalPath].compression = 'gzip';
  const runtime = loader(asset.protection, async () => response(asset.encrypted)),
    url = await runtime.artworkURL(logicalPath),
    blob = runtime.blobs.get(url);
  assert.equal(blob.type, 'image/png');
  assert.deepEqual(Buffer.from(await blob.arrayBuffer()), content);
});

test('invalid compression creates no Blob URLs and failed requests can recover', async () => {
  for (const compression of ['brotli', null, false]) {
    const asset = encryptedAsset();
    asset.protection.assets[logicalPath].compression = compression;
    let requests = 0;
    const runtime = loader(asset.protection, async () => {
      requests++;
      return response(asset.encrypted);
    });
    await assert.rejects(runtime.artworkURL(logicalPath), /unavailable/);
    assert.equal(runtime.blobs.size, 0);
    assert.equal(requests, 0);
    delete asset.protection.assets[logicalPath].compression;
    assert.match(await runtime.artworkURL(logicalPath), /^blob:/);
    assert.equal(requests, 1);
  }
  const asset = encryptedAsset(gzipSync(original)),
    invalid = encryptedAsset(
      Buffer.from('not a gzip stream'),
      logicalPath,
      Buffer.from(asset.protection.key, 'base64'),
    );
  asset.protection.assets[logicalPath].compression = 'gzip';
  let requests = 0;
  const runtime = loader(asset.protection, async () =>
    response(++requests === 1 ? invalid.encrypted : asset.encrypted),
  );
  await assert.rejects(runtime.artworkURL(logicalPath));
  assert.equal(runtime.blobs.size, 0);
  const url = await runtime.artworkURL(logicalPath);
  assert.deepEqual(Buffer.from(await runtime.blobs.get(url).arrayBuffer()), original);
  assert.equal(requests, 2);
});

test('encrypted artwork cannot be substituted for a different logical path', async () => {
  const asset = encryptedAsset(original, 'assets/plants/stills/rose/bud.png');
  const runtime = loader(asset.protection, async () => response(asset.encrypted));
  await assert.rejects(runtime.artworkURL(logicalPath));
  assert.equal(runtime.blobs.size, 0);
  await assert.rejects(runtime.artworkURL('assets/plants/unknown.png'), /unavailable/);
});

test('closing a page during an asset request does not leak a late Blob URL', async () => {
  const asset = encryptedAsset();
  let complete;
  const runtime = loader(
    asset.protection,
    () =>
      new Promise((resolve) => {
        complete = resolve;
      }),
  );
  const pending = runtime.artworkURL(logicalPath);
  runtime.close();
  complete(response(asset.encrypted));
  await assert.rejects(pending, /page is closed/);
  assert.equal(runtime.blobs.size, 0);
});
