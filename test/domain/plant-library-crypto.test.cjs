const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { gzipSync } = require('node:zlib');
const {
  MAX_ASSET_BYTES,
  SEALED_OVERHEAD,
  encryptAsset,
  decryptAsset,
  describeEncryptedAsset,
} = require('../../src/shared/plant-library-crypto.cjs');

const hash = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');
const identity = (bytes) => ({ sha256: hash(bytes), bytes: bytes.length });
const key = crypto.randomBytes(32);

test('encrypted paintings preserve every original byte and use distinct authenticated envelopes', () => {
  const original = fs.readFileSync(path.join(__dirname, '../../assets/plants/sequences/corn.png'));
  const file = identity(original);
  const first = encryptAsset(original, file, { key });
  const second = encryptAsset(original, file, { key });
  assert.notDeepEqual(first.bytes, second.bytes, 'each encryption uses a fresh IV');
  assert.notDeepEqual(first.bytes.subarray(0, 8), original.subarray(0, 8));
  assert.deepEqual(describeEncryptedAsset(first.bytes), first.encryption);
  assert.deepEqual(
    decryptAsset(first.bytes, { ...file, encryption: first.encryption }, { key }),
    original,
  );
  assert.deepEqual(
    decryptAsset(first.bytes, { ...file, path: 'another-logical-path.png' }, { key }),
    original,
  );
  assert.equal(file.sha256, hash(original));
});

test('compression is lossless and used only when it makes the protected payload smaller', () => {
  for (const original of [
    Buffer.from('plant pixels and transparency\n'.repeat(1000)),
    crypto.randomBytes(4096),
  ]) {
    const file = identity(original),
      sealed = encryptAsset(original, file, { key });
    const compressed = gzipSync(original, { level: 9 }).length < original.length;
    assert.equal(sealed.encryption.compression, compressed ? 'gzip' : undefined);
    assert.ok(sealed.bytes.length <= original.length + SEALED_OVERHEAD);
    assert.deepEqual(
      decryptAsset(sealed.bytes, { ...file, encryption: sealed.encryption }, { key }),
      original,
    );
  }
});

test('authentication rejects modified data, wrong keys, identity substitution and incomplete files', () => {
  const original = crypto.randomBytes(4096),
    file = identity(original);
  const sealed = encryptAsset(original, file, { key });
  for (const offset of [0, 4, 5, 17, sealed.bytes.length - 1]) {
    const damaged = Buffer.from(sealed.bytes);
    damaged[offset] ^= 1;
    assert.throws(() => decryptAsset(damaged, file, { key }), /格式|解密/);
  }
  assert.throws(() => decryptAsset(sealed.bytes, file, { key: crypto.randomBytes(32) }), /解密/);
  assert.throws(
    () => decryptAsset(sealed.bytes, { ...file, sha256: '0'.repeat(64) }, { key }),
    /解密/,
  );
  assert.throws(
    () => decryptAsset(sealed.bytes, { ...file, bytes: file.bytes + 1 }, { key }),
    /解密/,
  );
  assert.throws(() => decryptAsset(sealed.bytes.subarray(0, -1), file, { key }), /解密/);
  assert.throws(() => decryptAsset(Buffer.alloc(SEALED_OVERHEAD), file, { key }), /格式/);
  assert.throws(
    () => encryptAsset(original, { ...file, sha256: '0'.repeat(64) }, { key }),
    /原始素材/,
  );
  assert.throws(
    () => decryptAsset(sealed.bytes, { ...file, bytes: MAX_ASSET_BYTES + 1 }, { key }),
    /标识/,
  );
});

test('transport verification stays strict while reencrypted local caches retain their raw identity', () => {
  const original = Buffer.from('a cached painting\n'.repeat(100));
  const file = identity(original),
    remote = encryptAsset(original, file, { key });
  const cached = encryptAsset(original, file, { key });
  const descriptor = { ...file, encryption: remote.encryption };
  assert.throws(() => decryptAsset(cached.bytes, descriptor, { key }), /校验/);
  assert.deepEqual(
    decryptAsset(cached.bytes, descriptor, { key, verifyTransport: false }),
    original,
  );
  for (const patch of [
    { format: 2 },
    { bytes: 0 },
    { sha256: '0'.repeat(64) },
    { compression: undefined },
  ])
    assert.throws(
      () =>
        decryptAsset(
          remote.bytes,
          { ...file, encryption: { ...remote.encryption, ...patch } },
          { key },
        ),
      /校验/,
    );
});

function authenticatedPayload(payload, file, compression = 1) {
  const header = Buffer.from([0x4c, 0x47, 0x41, 0x01, compression]);
  const size = Buffer.alloc(4);
  size.writeUInt32BE(file.bytes);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(
    Buffer.concat([
      Buffer.from('little-garden/plant-library\0'),
      header,
      Buffer.from(file.sha256, 'hex'),
      size,
    ]),
  );
  return Buffer.concat([header, iv, cipher.update(payload), cipher.final(), cipher.getAuthTag()]);
}

test('even authenticated compressed data cannot exceed its declared original size', () => {
  const file = identity(Buffer.alloc(2048));
  const bomb = authenticatedPayload(gzipSync(Buffer.alloc(1024 * 1024)), file);
  assert.ok(bomb.length < file.bytes + SEALED_OVERHEAD);
  assert.throws(() => decryptAsset(bomb, file, { key }), /无法解压/);
  const invalid = authenticatedPayload(Buffer.from('not gzip'), file);
  assert.throws(() => decryptAsset(invalid, file, { key }), /无法解压/);
  const wrongContent = authenticatedPayload(gzipSync(Buffer.alloc(file.bytes, 1)), file);
  assert.throws(() => decryptAsset(wrongContent, file, { key }), /解密素材校验/);
});
