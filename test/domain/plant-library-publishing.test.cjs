const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { buildLibrary, writeLibrary } = require('../../scripts/library/build-library.cjs');
const { inspect, retirePlaintextFiles } = require('../../scripts/library/publish-library.cjs');
const { decryptAsset } = require('../../src/shared/plant-library-crypto.cjs');
const { ASSET_BASE_URL } = require('../../src/shared/plant-library-schema.cjs');
const builtin = require('../../src/data/plant-library-builtin.json');
const project = path.resolve(__dirname, '../..');
const corn = builtin.plants.find((plant) => plant.id === 'corn');
const original = fs.readFileSync(path.join(project, corn.files[0].path));
const hash = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');

function fixture(t) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'garden-encrypted-publish-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const write = (relative, bytes) => {
    const file = path.join(root, relative);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, bytes);
  };
  write('src/data/species.json', JSON.stringify([corn.definition.species]));
  write(
    'src/data/artwork.json',
    JSON.stringify({
      sequences: { corn: corn.definition.artwork.sequence },
      facing: { corn: corn.definition.artwork.facing },
    }),
  );
  write('src/data/co-planting.json', JSON.stringify({ corn: corn.definition.profile }));
  write('src/data/bubble-copy.json', JSON.stringify({ corn: corn.definition.bubbleCopy }));
  write(corn.files[0].path, original);
  const keys = crypto.generateKeyPairSync('ed25519');
  return {
    root,
    write,
    publicKey: keys.publicKey.export({ type: 'spki', format: 'pem' }),
    privateKey: keys.privateKey.export({ type: 'pkcs8', format: 'pem' }),
    build: (version = '1.0.1') => buildLibrary({ root, version, builtin }),
  };
}

test('encrypted publications preserve original content identities and contain no plaintext PNG objects', (t) => {
  const f = fixture(t),
    build = f.build(),
    file = build.manifest.plants[0].files[0],
    output = path.join(f.root, 'output');
  f.write('output/files/' + file.sha256 + '.png', original);
  writeLibrary(build, output, { root: f.root, privateKey: f.privateKey });
  assert.equal(build.manifest.format, 2);
  assert.equal(build.manifest.plants[0].revision, corn.revision);
  assert.equal(file.sha256, hash(original));
  assert.equal(file.bytes, original.length);
  assert.equal(file.url, ASSET_BASE_URL + file.encryption.sha256 + '.bin');
  const name = file.encryption.sha256 + '.bin';
  assert.deepEqual(fs.readdirSync(path.join(output, 'files')), [name]);
  const sealed = fs.readFileSync(path.join(output, 'files', name));
  assert.notDeepEqual(sealed.subarray(0, 8), original.subarray(0, 8));
  assert.deepEqual(decryptAsset(sealed, file), original);
  assert.deepEqual(fs.readFileSync(path.join(f.root, corn.files[0].path)), original);
  assert.deepEqual(inspect(output, f.publicKey, builtin).manifest, build.manifest);
  const corrupted = Buffer.from(sealed);
  corrupted[corrupted.length - 1] ^= 1;
  fs.writeFileSync(path.join(output, 'files', name), corrupted);
  assert.throws(() => inspect(output, f.publicKey, builtin), /加密素材校验/);
});

test('unchanged images reuse authenticated cached ciphertext across publications', (t) => {
  const f = fixture(t),
    first = f.build(),
    second = f.build('1.0.2');
  const before = first.manifest.plants[0].files[0],
    after = second.manifest.plants[0].files[0];
  assert.deepEqual(after.encryption, before.encryption);
  assert.equal(after.url, before.url);
  assert.deepEqual(
    second.transports.get(after.sha256).bytes,
    first.transports.get(before.sha256).bytes,
  );
  const cached = path.join(
    f.root,
    'artifacts/plant-library/encrypted-cache',
    before.sha256 + '.bin',
  );
  const broken = fs.readFileSync(cached);
  broken[broken.length - 1] ^= 1;
  fs.writeFileSync(cached, broken);
  const repaired = f.build('1.0.3'),
    repairedFile = repaired.manifest.plants[0].files[0];
  assert.notEqual(repairedFile.encryption.sha256, before.encryption.sha256);
  assert.deepEqual(decryptAsset(fs.readFileSync(cached), repairedFile), original);
  assert.equal(repaired.manifest.plants[0].revision, first.manifest.plants[0].revision);
});

test('source mutation after preparing ciphertext prevents a mismatched signed output', (t) => {
  const f = fixture(t),
    build = f.build();
  const source = path.join(f.root, corn.files[0].path);
  fs.writeFileSync(source, Buffer.from('source changed after validation'));
  assert.throws(
    () =>
      writeLibrary(build, path.join(f.root, 'output'), { root: f.root, privateKey: f.privateKey }),
    /changed during/,
  );
  assert.equal(fs.existsSync(path.join(f.root, 'output/manifest.json')), false);
});

test('plaintext retirement requires encrypted replacements for every previously published image', (t) => {
  const f = fixture(t),
    next = f.build().manifest;
  const previous = structuredClone(next);
  previous.format = 1;
  previous.version = '1.0.0';
  const old = previous.plants[0].files[0];
  delete old.encryption;
  old.url = ASSET_BASE_URL + old.sha256 + '.png';
  const checkout = path.join(f.root, 'checkout');
  const name = old.sha256 + '.png';
  f.write('checkout/files/' + name, original);
  f.write('checkout/files/retained.bin', Buffer.from('older encrypted object'));
  const missing = { ...next, plants: [] };
  assert.throws(() => retirePlaintextFiles(checkout, previous, missing), /before changing/);
  assert.equal(fs.existsSync(path.join(checkout, 'files', name)), true);
  f.write('checkout/files/unknown.png', original);
  assert.throws(() => retirePlaintextFiles(checkout, previous, next), /Unmapped plaintext/);
  assert.equal(fs.existsSync(path.join(checkout, 'files', name)), true);
  fs.unlinkSync(path.join(checkout, 'files/unknown.png'));
  assert.deepEqual(retirePlaintextFiles(checkout, previous, next), [name]);
  assert.deepEqual(fs.readdirSync(path.join(checkout, 'files')), ['retained.bin']);
});
