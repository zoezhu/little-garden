const assert = require('node:assert/strict');
const test = require('node:test');
const { inspectTrackedPaths } = require('../../scripts/qa/public-source-qa.cjs');

test('public source permits code, metadata, approved presentation images and the encrypted bundle', () => {
  assert.deepEqual(
    inspectTrackedPaths([
      'src/main/app.cjs',
      'src/data/plant-library-channel.json',
      'src/data/plant-library-builtin.json',
      'private-assets/source.bin',
      'assets/icons/app.icns',
      'assets/icons/app.ico',
      'assets/icons/app.png',
      'assets/icons/app.svg',
      'assets/icons/tray.png',
      'docs/images/flower-cluster.png',
      'docs/images/flower-cluster.json',
      'output/imagegen/alpine-plants/prompts.json',
    ]),
    [],
  );
});

test('public source rejects original artwork under private directories regardless of extension', () => {
  const files = [
    'assets/plants/atlases/sunflower.png',
    'assets/plants/renamed-original.data',
    'assets/pots/clay.png',
    'assets/previews/plant-overview.mp4',
    'test/fixtures/visual/continuous-v1/gesture/063.png',
  ];
  assert.deepEqual(
    inspectTrackedPaths(files).map((entry) => entry.path),
    files.toSorted(),
  );
});

test('public source rejects copied images and archives outside their original directories', () => {
  const files = [
    'copy.PNG',
    'docs/source.webp',
    'assets/icons/original-flower.png',
    'docs/images/flower-cluster-copy.png',
    'output/imagegen/new/raw.psd',
    'private-assets/plaintext.zip',
    'originals.tar.gz',
    'test/reference.svg',
  ];
  assert.deepEqual(
    inspectTrackedPaths(files).map((entry) => entry.path),
    files.toSorted(),
  );
});

test('public source rejects client keys, signing keys and conventional private key files', () => {
  const files = [
    'src/data/plant-library-key.cjs',
    'backup/plant-library-key.cjs',
    'plant-library-content-key.cjs',
    'plant-library-source-key.cjs',
    'plant-library-signing-key.cjs',
    'signing.pem',
    'source.key',
    'certificate.p12',
    'id_ed25519',
  ];
  assert.deepEqual(
    inspectTrackedPaths(files).map((entry) => entry.path),
    files.toSorted(),
  );
});

test('public source reports each offending path once without reading file contents', () => {
  const entries = inspectTrackedPaths(['source.key', 'source.key', 'raw\nimage.png']);
  assert.equal(entries.length, 2);
  assert.deepEqual(
    entries.map((entry) => entry.path),
    ['raw\nimage.png', 'source.key'],
  );
  assert.ok(entries.every((entry) => typeof entry.reason === 'string' && entry.reason.length));
});
