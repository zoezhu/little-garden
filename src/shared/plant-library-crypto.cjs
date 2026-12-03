const crypto = require('node:crypto');
const { gzipSync, gunzipSync } = require('node:zlib');
const contentKey = require('../data/plant-library-key.cjs');

const MAGIC = Buffer.from([0x4c, 0x47, 0x41, 0x01]);
const SEALED_OVERHEAD = 33; // Five header bytes, twelve IV bytes and a sixteen-byte GCM tag.
const MAX_ASSET_BYTES = 16 * 1024 * 1024;
const HASH = /^[a-f0-9]{64}$/;
const hash = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');

function identity(file) {
  if (
    !file ||
    !HASH.test(file.sha256) ||
    !Number.isInteger(file.bytes) ||
    file.bytes < 45 ||
    file.bytes > MAX_ASSET_BYTES
  )
    throw Error('植物库素材标识无效。');
  const size = Buffer.alloc(4);
  size.writeUInt32BE(file.bytes);
  return Buffer.concat([Buffer.from(file.sha256, 'hex'), size]);
}

function keyBytes(key) {
  if (!Buffer.isBuffer(key) || key.length !== 32) throw Error('植物库素材密钥无效。');
  return key;
}

function authenticatedData(header, file) {
  // Bind the original bytes, not the logical path: identical paintings can share one cache object.
  return Buffer.concat([Buffer.from('little-garden/plant-library\0'), header, identity(file)]);
}

function describeEncryptedAsset(sealed) {
  if (
    !Buffer.isBuffer(sealed) ||
    sealed.length <= SEALED_OVERHEAD ||
    sealed.length > MAX_ASSET_BYTES + SEALED_OVERHEAD ||
    !sealed.subarray(0, 4).equals(MAGIC) ||
    ![0, 1].includes(sealed[4])
  )
    throw Error('植物库加密素材格式无效。');
  return {
    format: 1,
    sha256: hash(sealed),
    bytes: sealed.length,
    ...(sealed[4] ? { compression: 'gzip' } : {}),
  };
}

function encryptAsset(bytes, file, { key = contentKey } = {}) {
  identity(file);
  keyBytes(key);
  if (!Buffer.isBuffer(bytes) || bytes.length !== file.bytes || hash(bytes) !== file.sha256)
    throw Error('植物库原始素材校验失败。');
  const compressed = gzipSync(bytes, { level: 9 });
  const compression = compressed.length < bytes.length ? 'gzip' : undefined;
  const plaintext = compression ? compressed : bytes;
  const header = Buffer.concat([MAGIC, Buffer.from([compression ? 1 : 0])]);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(authenticatedData(header, file));
  const sealed = Buffer.concat([
    header,
    iv,
    cipher.update(plaintext),
    cipher.final(),
    cipher.getAuthTag(),
  ]);
  return {
    bytes: sealed,
    encryption: describeEncryptedAsset(sealed),
  };
}

function decryptAsset(sealed, file, { verifyTransport = true, key = contentKey } = {}) {
  identity(file);
  keyBytes(key);
  if (
    !Buffer.isBuffer(sealed) ||
    sealed.length <= SEALED_OVERHEAD ||
    sealed.length > file.bytes + SEALED_OVERHEAD ||
    !sealed.subarray(0, 4).equals(MAGIC) ||
    ![0, 1].includes(sealed[4])
  )
    throw Error('植物库加密素材格式无效。');
  const compression = sealed[4] === 1 ? 'gzip' : undefined;
  if (verifyTransport && file.encryption) {
    const expected = file.encryption;
    if (
      expected.format !== 1 ||
      expected.bytes !== sealed.length ||
      expected.sha256 !== hash(sealed) ||
      expected.compression !== compression
    )
      throw Error('植物库加密素材校验失败。');
  }
  let plaintext;
  try {
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, sealed.subarray(5, 17));
    decipher.setAAD(authenticatedData(sealed.subarray(0, 5), file));
    decipher.setAuthTag(sealed.subarray(-16));
    plaintext = Buffer.concat([decipher.update(sealed.subarray(17, -16)), decipher.final()]);
  } catch {
    throw Error('植物库素材无法解密。');
  }
  if (compression) {
    try {
      plaintext = gunzipSync(plaintext, { maxOutputLength: file.bytes });
    } catch {
      throw Error('植物库素材无法解压。');
    }
  }
  if (plaintext.length !== file.bytes || hash(plaintext) !== file.sha256)
    throw Error('植物库解密素材校验失败。');
  return plaintext;
}

module.exports = {
  MAX_ASSET_BYTES,
  SEALED_OVERHEAD,
  encryptAsset,
  decryptAsset,
  describeEncryptedAsset,
};
