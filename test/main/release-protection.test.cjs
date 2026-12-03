const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { pathToFileURL } = require('node:url');
const vm = require('node:vm');
const asar = require('@electron/asar');
const { gunzipSync } = require('node:zlib');
const { readAsset, readProtection } = require('../../scripts/lib/protected-assets.cjs');
const { inspectPackage } = require('../../scripts/lib/package-inspection.cjs');
const {
  encryptAsset,
  stageRelease,
  transformJavaScript,
} = require('../../scripts/build/protect-release.cjs');

function hash(bytes) {
  return crypto.createHash('sha256').update(bytes).digest('hex');
}

function decrypt(bytes, key, logicalPath) {
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12));
  decipher.setAAD(Buffer.from(logicalPath));
  decipher.setAuthTag(bytes.subarray(-16));
  return Buffer.concat([decipher.update(bytes.subarray(12, -16)), decipher.final()]);
}

function write(root, relative, bytes) {
  const file = path.join(root, relative);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, bytes);
}

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bloom-protected-release-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  write(
    root,
    'package.json',
    JSON.stringify({
      name: 'little-garden',
      version: '1.0.0',
      type: 'module',
      license: 'SEE LICENSE IN LICENSE',
      main: 'src/main/app.cjs',
      scripts: { test: 'not shipped' },
      devDependencies: { test: 'not shipped' },
      build: { files: ['not shipped'] },
    }),
  );
  write(root, 'LICENSE', 'Noncommercial fixture license.\n');
  const artwork = {
    icons: { app: 'assets/icons/app.png', tray: 'assets/icons/tray.png' },
    overviewVideo: 'assets/previews/plant-overview.mp4',
    atlases: { sunflower: 'assets/plants/atlases/sunflower.png' },
    stills: {},
    pots: { cream: 'assets/pots/cream.png' },
  };
  write(root, 'src/data/artwork.json', JSON.stringify(artwork));
  write(
    root,
    'src/data/asset-protection.js',
    'export default {version: 1, key: null, assets: {}};',
  );
  write(
    root,
    'src/data/preview.js',
    "import artwork from './artwork.json' with {type: 'json'}; export const flower = artwork.atlases.sunflower;",
  );
  write(root, 'src/main/app.cjs', 'module.exports = (first, second) => first + second;');
  write(root, 'src/main/native/visibility.ps1', 'Write-Output "native helper"');
  write(root, 'src/renderer/index.html', '<!doctype html><title>一小株</title>');
  write(root, 'src/renderer/index.css', 'body { color: green; }');
  for (const file of [
    ...Object.values(artwork.icons),
    artwork.overviewVideo,
    artwork.atlases.sunflower,
    artwork.pots.cream,
  ]) {
    write(root, file, Buffer.from(`original artwork bytes: ${file}`));
  }
  return root;
}

test('asset encryption authenticates content and logical path while preserving exact plaintext', () => {
  const key = crypto.randomBytes(32);
  const plaintext = Buffer.from('flower pixels and transparent edges');
  const logicalPath = 'assets/plants/atlases/sunflower.png';
  const first = encryptAsset(plaintext, key, logicalPath);
  const second = encryptAsset(plaintext, key, logicalPath);
  assert.equal(first.length, plaintext.length + 28);
  assert.deepEqual(decrypt(first, key, logicalPath), plaintext);
  assert.notDeepEqual(first, second);
  for (const index of [0, 12, first.length - 1]) {
    const modified = Buffer.from(first);
    modified[index] ^= 1;
    assert.throws(() => decrypt(modified, key, logicalPath));
  }
  assert.throws(() => decrypt(first, key, 'assets/plants/atlases/tulip.png'));
  assert.throws(() => decrypt(first, crypto.randomBytes(32), logicalPath));
});

test('moderate JavaScript transformation preserves public behavior without eval or source maps', () => {
  const source = `
    // Developer-facing description should stay in the source tree only.
    function calculateGrowthDuration(daysSincePlanting, speed) {
      const adjustedDays = daysSincePlanting * speed;
      return { days: adjustedDays, ready: adjustedDays >= 9 };
    }
    module.exports = { calculateGrowthDuration };
  `;
  const transformed = transformJavaScript(source, 'src/domain/sample.cjs').toString();
  const context = { module: { exports: {} } };
  vm.runInNewContext(transformed, context, { timeout: 1000 });
  assert.equal(context.module.exports.calculateGrowthDuration(4, 3).days, 12);
  assert.equal(context.module.exports.calculateGrowthDuration(4, 3).ready, true);
  for (const absent of ['Developer-facing', 'daysSincePlanting', 'sourceMappingURL', 'eval(']) {
    assert.equal(transformed.includes(absent), false, absent);
  }
});

test('release staging contains encrypted assets and transformed modules while originals remain intact', async (t) => {
  const root = fixture(t);
  const originalModule = fs.readFileSync(path.join(root, 'src/data/asset-protection.js'));
  const { stageRoot, receiptFile, receipt } = stageRelease(root);
  const { default: configuration } = await import(
    pathToFileURL(path.join(stageRoot, 'src/data/asset-protection.js')).href
  );
  const { flower } = await import(pathToFileURL(path.join(stageRoot, 'src/data/preview.js')).href);
  assert.equal(flower, 'assets/plants/atlases/sunflower.png');
  assert.equal(configuration.version, 1);
  assert.equal(Buffer.from(configuration.key, 'base64').length, 32);
  assert.equal(Object.keys(configuration.assets).length, 3);
  assert.deepEqual(
    fs.readFileSync(path.join(root, 'src/data/asset-protection.js')),
    originalModule,
  );
  assert.equal(JSON.stringify(receipt).includes(configuration.key), false);
  assert.deepEqual(JSON.parse(fs.readFileSync(receiptFile, 'utf8')), receipt);

  for (const asset of receipt.assets) {
    const original = fs.readFileSync(path.join(root, asset.path));
    const packaged = fs.readFileSync(path.join(stageRoot, asset.packagedPath));
    assert.equal(asset.sha256, hash(original));
    assert.equal(asset.packagedSha256, hash(packaged));
    assert.equal(asset.bytes, original.length);
    assert.equal(asset.packagedBytes, packaged.length);
    if (asset.path.startsWith('assets/icons/')) {
      assert.equal(asset.packagedPath, asset.path);
      assert.deepEqual(packaged, original);
    } else {
      assert.equal(fs.existsSync(path.join(stageRoot, asset.path)), false);
      assert.match(asset.packagedPath, /^assets\/protected\/[a-f0-9]{32}\.bin$/);
      assert.deepEqual(
        decrypt(packaged, Buffer.from(configuration.key, 'base64'), asset.path),
        original,
      );
    }
  }
  for (const file of receipt.sourceFiles) {
    const original = fs.readFileSync(path.join(root, file.path));
    const packaged = fs.readFileSync(path.join(stageRoot, file.path));
    assert.equal(file.inputSha256, hash(original));
    assert.equal(file.sha256, hash(packaged));
    assert.equal(file.bytes, packaged.length);
    if (/\.c?js$/.test(file.path)) assert.notDeepEqual(packaged, original);
    else assert.deepEqual(packaged, original);
  }
  const packageBytes = fs.readFileSync(path.join(stageRoot, 'package.json'));
  assert.equal(receipt.packageSha256, hash(packageBytes));
  assert.deepEqual(JSON.parse(packageBytes), {
    name: 'little-garden',
    version: '1.0.0',
    type: 'module',
    license: 'SEE LICENSE IN LICENSE',
    main: 'src/main/app.cjs',
  });
  assert.ok(!fs.readdirSync(stageRoot, { recursive: true }).some((file) => file.endsWith('.map')));
  assert.ok(!fs.existsSync(path.join(stageRoot, 'node_modules')));
});

test('a failed transformation preserves the last complete protected stage and receipt', (t) => {
  const root = fixture(t);
  const first = stageRelease(root);
  const receiptBytes = fs.readFileSync(first.receiptFile);
  const stagedModule = fs.readFileSync(path.join(first.stageRoot, 'src/main/app.cjs'));
  write(root, 'src/main/app.cjs', 'function { invalid syntax');
  assert.throws(() => stageRelease(root));
  assert.deepEqual(fs.readFileSync(first.receiptFile), receiptBytes);
  assert.deepEqual(fs.readFileSync(path.join(first.stageRoot, 'src/main/app.cjs')), stagedModule);
  assert.deepEqual(fs.readdirSync(path.dirname(first.stageRoot)).sort(), [
    'protected-app',
    'protection-manifest.json',
  ]);
});

test('staging compresses only smaller protected assets and audits their exact original bytes', async (t) => {
  const root = fixture(t),
    compressedPath = 'assets/plants/atlases/sunflower.png',
    plainPath = 'assets/pots/cream.png',
    publicPath = 'assets/icons/app.png',
    original = Buffer.from('original watercolor pixels\n'.repeat(1000));
  write(root, compressedPath, original);
  write(root, plainPath, crypto.randomBytes(4096));
  write(root, publicPath, original);
  const { stageRoot, receiptFile, receipt } = stageRelease(root),
    archive = path.join(root, 'compressed.asar');
  await asar.createPackage(stageRoot, archive);
  const configuration = readProtection(archive),
    compressed = configuration.assets[compressedPath],
    recorded = receipt.assets.find((asset) => asset.path === compressedPath),
    encrypted = fs.readFileSync(path.join(stageRoot, compressed.path)),
    decoded = decrypt(encrypted, Buffer.from(configuration.key, 'base64'), compressedPath);
  assert.equal(compressed.compression, 'gzip');
  assert.equal(recorded.compression, 'gzip');
  assert.ok(recorded.packagedBytes < recorded.bytes);
  assert.deepEqual(gunzipSync(decoded), original);
  assert.equal(configuration.assets[plainPath].compression, undefined);
  assert.equal(configuration.assets[publicPath], undefined);
  for (const file of [compressedPath, plainPath, publicPath])
    assert.deepEqual(readAsset(archive, file), fs.readFileSync(path.join(root, file)));
  const audited = inspectPackage({ projectRoot: root, archive });
  assert.equal(audited.passed, true);
  assert.equal(recorded.sha256, hash(original));
  assert.deepEqual(fs.readFileSync(path.join(root, compressedPath)), original);
  delete recorded.compression;
  fs.writeFileSync(receiptFile, JSON.stringify(receipt));
  assert.throws(() => inspectPackage({ projectRoot: root, archive }), /compression mismatch/);
});

test('archive readers reject unknown compression and authenticated invalid gzip', async (t) => {
  const root = fixture(t),
    file = 'assets/plants/atlases/sunflower.png';
  write(root, file, Buffer.from('compressible painting\n'.repeat(100)));
  const { stageRoot } = stageRelease(root),
    { default: configuration } = await import(
      pathToFileURL(path.join(stageRoot, 'src/data/asset-protection.js')).href
    ),
    entry = configuration.assets[file],
    invalidStream = encryptAsset(
      Buffer.from('authenticated bytes that are not gzip'),
      Buffer.from(configuration.key, 'base64'),
      file,
    );
  write(stageRoot, entry.path, invalidStream);
  const invalidArchive = path.join(root, 'invalid-gzip.asar');
  await asar.createPackage(stageRoot, invalidArchive);
  assert.throws(() => readAsset(invalidArchive, file), /decompression failed/);
  entry.compression = 'brotli';
  write(
    stageRoot,
    'src/data/asset-protection.js',
    `export default ${JSON.stringify(configuration)};`,
  );
  const unsupportedArchive = path.join(root, 'unsupported-compression.asar');
  await asar.createPackage(stageRoot, unsupportedArchive);
  assert.throws(() => readProtection(unsupportedArchive), /Invalid encrypted asset mapping/);
  assert.throws(
    () => readAsset(invalidArchive, file, configuration),
    /Unsupported encrypted asset compression/,
  );
});
