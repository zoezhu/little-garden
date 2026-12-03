const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { gzipSync } = require('node:zlib');
const {
  readKey,
  sealBundle,
  openBundle,
  pack,
  restore,
} = require('../../scripts/private-assets.cjs');

const key = crypto.randomBytes(32);
const contentKey = crypto.randomBytes(32);
const entries = [
  { path: 'assets/plants/atlases/example.png', data: Buffer.from('small plant fixture') },
  { path: 'assets/pots/example.png', data: Buffer.from('small pot fixture') },
  { path: 'assets/previews/example.mp4', data: Buffer.from('small video fixture') },
  {
    path: 'test/fixtures/visual/continuous-v1/gesture/063.png',
    data: Buffer.from('visual fixture'),
  },
  {
    path: 'src/data/plant-library-key.cjs',
    data: Buffer.from(
      `// Client content key\nmodule.exports = Buffer.from('${contentKey.toString('base64')}', 'base64');\n`,
    ),
  },
];

function temporary(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'little-garden-private-assets-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

function writeEntries(root, files = entries) {
  for (const entry of files) {
    const file = path.join(root, entry.path);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, entry.data);
  }
}

function authenticatedManifest(files, data, patch = {}) {
  const manifest = Buffer.from(JSON.stringify({ format: 1, files, ...patch }));
  const size = Buffer.alloc(4);
  size.writeUInt32BE(manifest.length);
  const payload = Buffer.concat([size, manifest, data]);
  const header = Buffer.alloc(24);
  header.write('LGSRC001');
  header.writeUInt32BE(payload.length, 8);
  crypto.randomBytes(12).copy(header, 12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, header.subarray(12));
  cipher.setAAD(header);
  return Buffer.concat([
    header,
    cipher.update(gzipSync(payload)),
    cipher.final(),
    cipher.getAuthTag(),
  ]);
}

test('private source bundles round-trip every allowed asset and preserve unchanged files', (t) => {
  const root = temporary(t);
  writeEntries(root);
  const input = path.join(root, 'private-assets/source.bin');
  const result = pack({ root, output: input, key });
  assert.equal(result.files, entries.length);
  assert.match(result.sha256, /^[a-f0-9]{64}$/);
  const sealed = fs.readFileSync(input);
  assert.equal(sealed.includes(entries[0].data), false);
  const second = sealBundle(entries, key);
  assert.notDeepEqual(second, sealed, 'fresh IV for every encryption');
  const target = temporary(t);
  const first = restore({ root: target, input, key });
  assert.equal(first.restored, entries.length);
  const before = entries.map((entry) => fs.statSync(path.join(target, entry.path)).mtimeMs);
  const again = restore({ root: target, input, key });
  assert.equal(again.restored, 0);
  assert.equal(again.unchanged, entries.length);
  entries.forEach((entry, index) => {
    assert.deepEqual(fs.readFileSync(path.join(target, entry.path)), entry.data);
    assert.equal(fs.statSync(path.join(target, entry.path)).mtimeMs, before[index]);
  });
});

test('wrong keys, tampering and truncation fail before any destination is written', (t) => {
  const sealed = sealBundle(entries, key);
  assert.throws(() => openBundle(sealed, crypto.randomBytes(32)), /authentication/);
  const root = temporary(t);
  const input = path.join(temporary(t), 'source.bin');
  for (const offset of [0, 8, 12, 24, sealed.length - 1]) {
    const damaged = Buffer.from(sealed);
    damaged[offset] ^= 1;
    fs.writeFileSync(input, damaged);
    assert.throws(() => restore({ root, input, key }), /format|size|authentication/);
    assert.deepEqual(fs.readdirSync(root), []);
  }
  assert.throws(() => openBundle(sealed.subarray(0, -1), key), /authentication/);
});

test('authenticated malicious manifests cannot traverse paths, duplicate files or lie about bytes', () => {
  const files = entries.map((entry) => ({
    path: entry.path,
    bytes: entry.data.length,
    sha256: crypto.createHash('sha256').update(entry.data).digest('hex'),
  }));
  const data = Buffer.concat(entries.map((entry) => entry.data));
  for (const bad of [
    'assets/plants/../../outside.png',
    '/assets/plants/a.png',
    'assets/plants/a\\b.png',
    'assets/secret.pem',
    'src/main/index.cjs',
  ]) {
    const changed = files.map((file, index) => (index === 0 ? { ...file, path: bad } : file));
    assert.throws(() => openBundle(authenticatedManifest(changed, data), key), /path/);
  }
  const duplicate = [...files, files[0]];
  assert.throws(
    () => openBundle(authenticatedManifest(duplicate, Buffer.concat([data, entries[0].data])), key),
    /Duplicate/,
  );
  const badHash = files.map((file, index) =>
    index === 0 ? { ...file, sha256: '0'.repeat(64) } : file,
  );
  assert.throws(() => openBundle(authenticatedManifest(badHash, data), key), /checksum/);
  const badLength = files.map((file, index) =>
    index === 0 ? { ...file, bytes: Number.MAX_SAFE_INTEGER } : file,
  );
  assert.throws(() => openBundle(authenticatedManifest(badLength, data), key), /schema/);
  assert.throws(
    () =>
      openBundle(authenticatedManifest(files, Buffer.concat([data, Buffer.from('extra')])), key),
    /unlisted/,
  );
  assert.throws(() => openBundle(authenticatedManifest(files, data, { format: 2 }), key), /schema/);
});

test('a later conflicting file prevents all restoration and preserves newer originals', (t) => {
  const root = temporary(t);
  const input = path.join(temporary(t), 'source.bin');
  fs.writeFileSync(input, sealBundle(entries, key));
  const changed = { ...entries.at(-1), data: Buffer.from('newer client content key') };
  writeEntries(root, [changed]);
  assert.throws(() => restore({ root, input, key }), /conflicts/);
  assert.equal(fs.existsSync(path.join(root, entries[0].path)), false);
  assert.deepEqual(fs.readFileSync(path.join(root, changed.path)), changed.data);
});

test('an interrupted file write leaves no partial original and restoration can be retried', (t) => {
  const root = temporary(t);
  const input = path.join(temporary(t), 'source.bin');
  fs.writeFileSync(input, sealBundle(entries, key));
  const writeFile = fs.writeFileSync;
  let writes = 0;
  const mock = t.mock.method(fs, 'writeFileSync', (file, data, options) => {
    if (++writes === 2) {
      writeFile(file, data.subarray(0, 3), options);
      const error = Error('Simulated full disk');
      error.code = 'ENOSPC';
      throw error;
    }
    return writeFile(file, data, options);
  });
  assert.throws(() => restore({ root, input, key }), /Simulated full disk/);
  mock.mock.restore();
  const stored = fs.readdirSync(root, { recursive: true });
  assert.equal(
    stored.some((file) => file.endsWith('.tmp')),
    false,
  );
  for (const entry of entries) {
    const file = path.join(root, entry.path);
    if (fs.existsSync(file)) assert.deepEqual(fs.readFileSync(file), entry.data);
  }
  const result = restore({ root, input, key });
  assert.equal(result.restored, entries.length - 1);
  assert.equal(result.unchanged, 1);
  for (const entry of entries)
    assert.deepEqual(fs.readFileSync(path.join(root, entry.path)), entry.data);
});

test('restoration rejects file and parent directory symlinks without touching their targets', (t) => {
  const input = path.join(temporary(t), 'source.bin');
  fs.writeFileSync(input, sealBundle(entries, key));
  const outside = temporary(t);
  const target = path.join(outside, 'target.png');
  fs.writeFileSync(target, entries[0].data);
  const fileRoot = temporary(t);
  const linkedFile = path.join(fileRoot, entries[0].path);
  fs.mkdirSync(path.dirname(linkedFile), { recursive: true });
  fs.symlinkSync(target, linkedFile);
  assert.throws(() => restore({ root: fileRoot, input, key }), /ordinary/);
  assert.deepEqual(fs.readFileSync(target), entries[0].data);
  const directoryRoot = temporary(t);
  fs.symlinkSync(outside, path.join(directoryRoot, 'assets'));
  assert.throws(() => restore({ root: directoryRoot, input, key }), /ordinary/);
  assert.deepEqual(fs.readdirSync(outside), ['target.png']);
});

test('packing requires the client key, rejects symlinks and keeps build keys independent', (t) => {
  const root = temporary(t);
  writeEntries(root, entries.slice(0, -1));
  assert.throws(() => pack({ root, output: path.join(root, 'source.bin'), key }), /ENOENT/);
  writeEntries(root, [entries.at(-1)]);
  assert.throws(
    () => pack({ root, output: path.join(root, 'source.bin'), key: contentKey }),
    /must differ/,
  );
  const source = path.join(root, entries[0].path);
  fs.unlinkSync(source);
  fs.symlinkSync(path.join(root, entries[1].path), source);
  assert.throws(() => pack({ root, output: path.join(root, 'source.bin'), key }), /Unexpected/);
  assert.throws(() => sealBundle(entries.slice(0, -1), key), /must include/);
});

test('CLI accepts explicit hexadecimal keys and never generates or echoes missing or invalid keys', (t) => {
  const root = temporary(t);
  writeEntries(root);
  const keyFile = path.join(temporary(t), 'source.key');
  fs.writeFileSync(keyFile, key.toString('hex') + '\n');
  assert.deepEqual(readKey({ keyFile, env: {} }), key);
  assert.deepEqual(readKey({ env: { LITTLE_GARDEN_SOURCE_KEY: key.toString('hex') } }), key);
  assert.throws(() => readKey({ env: {} }), /Provide/);
  const script = path.resolve(__dirname, '../../scripts/private-assets.cjs');
  const env = { ...process.env };
  delete env.LITTLE_GARDEN_SOURCE_KEY;
  const missing = spawnSync(process.execPath, [script, 'pack', '--output', 'source.bin'], {
    cwd: root,
    env,
    encoding: 'utf8',
  });
  assert.equal(missing.status, 1);
  assert.equal(fs.existsSync(path.join(root, 'source.bin')), false);
  const success = spawnSync(
    process.execPath,
    [script, 'pack', '--output', 'source.bin', '--key-file', keyFile],
    { cwd: root, env, encoding: 'utf8' },
  );
  assert.equal(success.status, 0, success.stderr);
  assert.equal(success.stdout.includes(key.toString('hex')), false);
  const overwrite = spawnSync(
    process.execPath,
    [script, 'pack', '--output', keyFile, '--key-file', keyFile],
    { cwd: root, env, encoding: 'utf8' },
  );
  assert.equal(overwrite.status, 1);
  assert.deepEqual(readKey({ keyFile, env: {} }), key);
  const invalid = spawnSync(process.execPath, [script, 'restore', '--input', 'source.bin'], {
    cwd: root,
    env: { ...env, LITTLE_GARDEN_SOURCE_KEY: 'invalid-secret-value' },
    encoding: 'utf8',
  });
  assert.equal(invalid.status, 1);
  assert.equal(invalid.stderr.includes('invalid-secret-value'), false);
});
