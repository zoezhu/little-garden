const fs = require('node:fs');
const crypto = require('node:crypto');
const vm = require('node:vm');
const { gunzipSync } = require('node:zlib');
const asar = require('@electron/asar');
const { transformSync } = require('esbuild');

const protectionFile = 'src/data/asset-protection.js';
const configurations = new Map();

function safeAssetPath(file) {
  return (
    typeof file === 'string' &&
    file.startsWith('assets/') &&
    !file.includes('\\') &&
    !file.includes('\0') &&
    file.split('/').every((part) => part && part !== '.' && part !== '..')
  );
}

function readProtection(archive) {
  const stat = fs.statSync(archive),
    stamp = `${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`,
    cached = configurations.get(archive);
  if (cached?.stamp === stamp) return cached.value;
  asar.uncache(archive);
  const { readArchiveFile } = require('./package-inspection.cjs');
  const exists = asar
    .listPackage(archive)
    .some((file) => file.replace(/^[/\\]+/, '') === protectionFile);
  if (!exists) {
    configurations.set(archive, { stamp, value: null });
    return null;
  }
  // This generated module has no imports. Keep its evaluation isolated from
  // Node/Electron APIs; never execute the application's main process to audit it.
  const source = readArchiveFile(archive, protectionFile).toString('utf8'),
    transformed = transformSync(source, { loader: 'js', format: 'cjs', target: 'es2022' }).code;
  const serialized = vm.runInNewContext(
    'const module={exports:{}};const exports=module.exports;\n' +
      transformed +
      '\nJSON.stringify(module.exports.default)',
    Object.create(null),
    {
      timeout: 1000,
      contextCodeGeneration: { strings: false, wasm: false },
    },
  );
  const value = JSON.parse(serialized);
  if (
    !value ||
    value.version !== 1 ||
    !value.assets ||
    typeof value.assets !== 'object' ||
    Array.isArray(value.assets)
  )
    throw Error('Invalid packaged asset protection configuration');
  const entries = Object.entries(value.assets);
  if (value.key === null) {
    if (entries.length) throw Error('Unprotected configuration must not map encrypted assets');
  } else if (
    typeof value.key !== 'string' ||
    !/^[A-Za-z0-9+/]{43}=$/.test(value.key) ||
    Buffer.from(value.key, 'base64').length !== 32
  ) {
    throw Error('Invalid packaged asset protection key');
  }
  const packed = new Set();
  for (const [logical, entry] of entries) {
    if (
      !safeAssetPath(logical) ||
      !entry ||
      !/^assets\/protected\/[A-Za-z0-9_-]+\.bin$/.test(entry.path) ||
      !['image/png', 'video/mp4'].includes(entry.mime) ||
      (entry.compression !== undefined && entry.compression !== 'gzip')
    )
      throw Error(`Invalid encrypted asset mapping: ${logical}`);
    if (packed.has(entry.path)) throw Error(`Duplicate encrypted asset path: ${entry.path}`);
    packed.add(entry.path);
    Object.freeze(entry);
  }
  Object.freeze(value.assets);
  Object.freeze(value);
  configurations.set(archive, { stamp, value });
  return value;
}

function readAsset(archive, logicalPath, protection = readProtection(archive)) {
  const { readArchiveFile } = require('./package-inspection.cjs');
  if (!safeAssetPath(logicalPath)) throw Error(`Invalid logical asset path: ${logicalPath}`);
  if (!protection?.key) return readArchiveFile(archive, logicalPath);
  const entry = protection.assets[logicalPath];
  if (!entry) {
    const artwork = JSON.parse(readArchiveFile(archive, 'src/data/artwork.json').toString('utf8'));
    if (![artwork.icons?.app, artwork.icons?.tray].includes(logicalPath))
      throw Error(`Missing encrypted asset mapping: ${logicalPath}`);
    return readArchiveFile(archive, logicalPath);
  }
  if (entry.compression !== undefined && entry.compression !== 'gzip')
    throw Error(`Unsupported encrypted asset compression: ${logicalPath}`);
  const bytes = readArchiveFile(archive, entry.path);
  if (bytes.length < 28) throw Error(`Truncated encrypted asset: ${logicalPath}`);
  let plaintext;
  try {
    const decipher = crypto.createDecipheriv(
      'aes-256-gcm',
      Buffer.from(protection.key, 'base64'),
      bytes.subarray(0, 12),
    );
    decipher.setAAD(Buffer.from(logicalPath, 'utf8'));
    decipher.setAuthTag(bytes.subarray(-16));
    plaintext = Buffer.concat([decipher.update(bytes.subarray(12, -16)), decipher.final()]);
  } catch (error) {
    throw Error(`Encrypted asset authentication failed: ${logicalPath}`, { cause: error });
  }
  if (entry.compression !== 'gzip') return plaintext;
  try {
    return gunzipSync(plaintext);
  } catch (error) {
    throw Error(`Encrypted asset decompression failed: ${logicalPath}`, { cause: error });
  }
}

module.exports = { protectionFile, readProtection, readAsset };
