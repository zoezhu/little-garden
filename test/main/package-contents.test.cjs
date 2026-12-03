const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const asar = require('@electron/asar');
const { finished } = require('node:stream/promises');
const { protectAssets, protectionFile, sha } = require('../fixtures/protected-package.cjs');
const { readAsset } = require('../../scripts/lib/protected-assets.cjs');
const { runtimeAssets, inspectPackage } = require('../../scripts/qa/package-contents-qa.cjs');
const {
  readArtwork,
  artworkFile,
  plantSources,
  potSources,
} = require('../../scripts/lib/artwork-files.cjs');

function write(root, file, content) {
  const destination = path.join(root, file);
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  fs.writeFileSync(destination, content);
}

function fixture(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'bloom-package-contents-')),
    root = path.join(directory, 'project');
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  write(root, 'package.json', JSON.stringify({ version: '1.0.2' }));
  write(root, 'LICENSE', 'Noncommercial fixture license.\n');
  write(root, 'src/main/app.cjs', 'module.exports = "test fixture";');
  write(root, 'src/main/native/visibility.ps1', 'Write-Output "native fixture"');
  write(root, artworkFile, JSON.stringify(readArtwork()));
  for (const file of runtimeAssets()) write(root, file, 'fixture: ' + file);
  return { directory, root };
}

test('package contents inspect every required asset and actual unpacked native bytes', async (t) => {
  const { directory, root } = fixture(t),
    archive = path.join(directory, 'complete.asar');
  await finished(await asar.createPackageWithOptions(root, archive, { unpack: '*.ps1' }));
  const report = inspectPackage({ projectRoot: root, archive });
  assert.equal(report.passed, true);
  assert.equal(report.totals.assetFiles, runtimeAssets().length);
  assert.equal(report.totals.sourceFiles, 4);
  assert.ok(report.totals.assetBytes > 0);
  assert.equal(report.totals.archiveBytes, fs.statSync(archive).size);
  const native = report.sourceFiles.find((file) => file.path.endsWith('.ps1'));
  assert.equal(native.unpacked, true);
  assert.equal(report.totals.unpackedBytes, native.bytes);
  fs.writeFileSync(path.join(archive + '.unpacked', native.path), 'different native bytes');
  assert.throws(
    () => inspectPackage({ projectRoot: root, archive }),
    /Content mismatch: src\/main\/native\/visibility.ps1/,
  );
});

async function protectedFixture(t) {
  const { directory, root } = fixture(t),
    packed = path.join(directory, 'protected'),
    archive = path.join(directory, 'protected.asar');
  write(root, protectionFile, 'export default {version:1,key:null,assets:{}};\n');
  fs.cpSync(root, packed, { recursive: true });
  const { assets } = protectAssets(packed, readArtwork(root));
  write(packed, 'src/main/app.cjs', 'module.exports="test fixture";');
  const sources = [
    'LICENSE',
    artworkFile,
    protectionFile,
    'src/main/app.cjs',
    'src/main/native/visibility.ps1',
  ];
  const receipt = {
    version: '1.0.2',
    format: 1,
    sourceFiles: sources.map((file) => ({
      path: file,
      inputSha256: sha(fs.readFileSync(path.join(root, file))),
      sha256: sha(fs.readFileSync(path.join(packed, file))),
      bytes: fs.statSync(path.join(packed, file)).size,
    })),
    assets,
    packageSha256: sha(fs.readFileSync(path.join(packed, 'package.json'))),
  };
  const receiptFile = 'artifacts/builds/v1.0.2/protection-manifest.json';
  const saveReceipt = () => write(root, receiptFile, JSON.stringify(receipt));
  saveReceipt();
  const pack = async () => {
    await finished(await asar.createPackageWithOptions(packed, archive, { unpack: '*.ps1' }));
  };
  await pack();
  return { root, packed, archive, receipt, receiptFile, saveReceipt, pack };
}

test('protected packages verify transformed code and every decrypted artwork against local originals', async (t) => {
  const { root, archive } = await protectedFixture(t),
    report = inspectPackage({ projectRoot: root, archive });
  assert.equal(report.passed, true);
  assert.equal(report.protection.encryptedAssets, runtimeAssets().length - 2);
  assert.equal(report.totals.assetFiles, runtimeAssets().length);
  assert.equal(report.assets.filter((file) => file.encrypted).length, runtimeAssets().length - 2);
  assert.ok(report.sourceFiles.some((file) => file.sha256 !== file.inputSha256));
  assert.ok(report.totals.packagedAssetBytes > report.totals.assetBytes);
  for (const file of runtimeAssets(readArtwork(root)))
    assert.deepEqual(readAsset(archive, file), fs.readFileSync(path.join(root, file)));
});

test('protected packages reject a missing or rewritten license even with matching receipt hashes', async (t) => {
  for (const scenario of ['missing-license', 'rewritten-license']) {
    const { root, packed, archive, receipt, saveReceipt, pack } = await protectedFixture(t);
    if (scenario === 'missing-license') fs.rmSync(path.join(packed, 'LICENSE'));
    else {
      const changed = Buffer.from('Different permission terms.\n'),
        entry = receipt.sourceFiles.find((file) => file.path === 'LICENSE');
      write(packed, 'LICENSE', changed);
      entry.sha256 = sha(changed);
      entry.bytes = changed.length;
      saveReceipt();
    }
    await pack();
    assert.throws(
      () => inspectPackage({ projectRoot: root, archive }),
      scenario === 'missing-license'
        ? /Source files mismatch: missing \[LICENSE\]/
        : /License content mismatch: LICENSE/,
      scenario,
    );
  }
});

test('protected package audit rejects missing receipts, changed sources and changed build output', async (t) => {
  for (const scenario of [
    'missing-receipt',
    'changed-source',
    'changed-output',
    'extra-map',
    'extra-original',
    'duplicate-receipt',
  ]) {
    const { root, packed, archive, receipt, receiptFile, saveReceipt, pack } =
      await protectedFixture(t);
    const expectations = {
      'missing-receipt': /Protection build manifest missing/,
      'changed-source': /Source changed after protected build/,
      'changed-output': /Protected source content mismatch/,
      'extra-map': /Source files mismatch:.*extra/,
      'extra-original': /Runtime assets mismatch:.*extra/,
      'duplicate-receipt': /Manifest source files contains duplicate paths/,
    };
    if (scenario === 'missing-receipt') fs.rmSync(path.join(root, receiptFile));
    if (scenario === 'changed-source') write(root, 'src/main/app.cjs', 'changed input');
    if (scenario === 'changed-output') write(packed, 'src/main/app.cjs', 'changed output');
    if (scenario === 'extra-map') write(packed, 'src/main/app.cjs.map', 'source map');
    if (scenario === 'extra-original')
      write(packed, readArtwork(root).stills.rose.bloom, 'plaintext artwork');
    if (scenario === 'duplicate-receipt') {
      receipt.sourceFiles.push(receipt.sourceFiles[0]);
      saveReceipt();
    }
    await pack();
    assert.throws(
      () => inspectPackage({ projectRoot: root, archive }),
      expectations[scenario],
      scenario,
    );
  }
});

test('ciphertext damage and swapping authenticated assets cannot pass even with updated receipt hashes', async (t) => {
  for (const scenario of ['damage', 'swap']) {
    const { root, packed, archive, receipt, saveReceipt, pack } = await protectedFixture(t),
      encrypted = receipt.assets.filter((file) => file.packagedPath !== file.path),
      first = encrypted[0],
      second = encrypted[1],
      bytes = fs.readFileSync(path.join(packed, first.packagedPath));
    if (scenario === 'damage') bytes[14] ^= 1;
    else {
      write(packed, first.packagedPath, fs.readFileSync(path.join(packed, second.packagedPath)));
      write(packed, second.packagedPath, bytes);
    }
    if (scenario === 'damage') write(packed, first.packagedPath, bytes);
    for (const file of [first, second]) {
      const current = fs.readFileSync(path.join(packed, file.packagedPath));
      file.packagedSha256 = sha(current);
      file.packagedBytes = current.length;
    }
    saveReceipt();
    await pack();
    assert.throws(
      () => inspectPackage({ projectRoot: root, archive }),
      /Encrypted asset authentication failed/,
      scenario,
    );
  }
});

test('protected builds cannot silently fall back to plaintext or ignore an absent encrypted asset', async (t) => {
  const { root, packed, archive, receipt, saveReceipt, pack } = await protectedFixture(t),
    original = fs.readFileSync(path.join(packed, protectionFile), 'utf8');
  write(packed, protectionFile, 'export default {version:1,key:null,assets:{}};');
  await pack();
  assert.throws(
    () => inspectPackage({ projectRoot: root, archive }),
    /Protected release is missing/,
  );
  const configuration = JSON.parse(original.slice('export default '.length).replace(/;\s*$/, '')),
    target = readArtwork(root).stills.rose.bloom;
  delete configuration.assets[target];
  write(packed, protectionFile, 'export default ' + JSON.stringify(configuration) + ';');
  write(packed, target, fs.readFileSync(path.join(root, target)));
  const changed = receipt.sourceFiles.find((file) => file.path === protectionFile),
    bytes = fs.readFileSync(path.join(packed, protectionFile));
  changed.sha256 = sha(bytes);
  changed.bytes = bytes.length;
  saveReceipt();
  await pack();
  assert.throws(
    () => inspectPackage({ projectRoot: root, archive }),
    /Encrypted asset identities mismatch/,
  );
  assert.throws(() => readAsset(archive, target), /Missing encrypted asset mapping/);
  assert.throws(() => readAsset(archive, 'assets/../escape.png'), /Invalid logical asset path/);
});

test('missing source or artwork, historical assets and stale content are rejected', async (t) => {
  const { directory, root } = fixture(t),
    cases = [
      {
        label: 'missing-source',
        file: 'src/main/app.cjs',
        remove: true,
        error: /Source files mismatch: missing \[src\/main\/app.cjs\]/,
      },
      {
        label: 'missing-art',
        file: 'assets/icons/tray.png',
        remove: true,
        error: /Runtime assets mismatch: missing \[assets\/icons\/tray.png\]/,
      },
      {
        label: 'extra-art',
        file: 'assets/previews/old-preview.png',
        content: 'obsolete',
        error: /Runtime assets mismatch:.*extra \[assets\/previews\/old-preview.png\]/,
      },
      {
        label: 'stale-art',
        file: 'assets/icons/app.png',
        content: 'stale icon',
        error: /Content mismatch: assets\/icons\/app.png/,
      },
    ];
  for (const item of cases) {
    const packed = path.join(directory, item.label),
      archive = packed + '.asar';
    fs.cpSync(root, packed, { recursive: true });
    if (item.remove) fs.rmSync(path.join(packed, item.file));
    else write(packed, item.file, item.content);
    await finished(await asar.createPackage(packed, archive));
    assert.throws(() => inspectPackage({ projectRoot: root, archive }), item.error, item.label);
  }
});

test('the project artwork manifest controls the expected paths and rejects ambiguous mappings', async (t) => {
  const { directory, root } = fixture(t),
    artwork = readArtwork(root);
  const originalIcon = artwork.icons.app;
  artwork.icons.app = 'assets/icons/renamed-app.png';
  fs.renameSync(path.join(root, originalIcon), path.join(root, artwork.icons.app));
  write(root, artworkFile, JSON.stringify(artwork));
  const archive = path.join(directory, 'renamed.asar');
  await finished(await asar.createPackage(root, archive));
  const report = inspectPackage({ projectRoot: root, archive });
  assert.ok(report.assets.some((file) => file.path === artwork.icons.app));
  assert.equal(plantSources(artwork).length, 69);
  assert.equal(potSources(artwork).length, 5);
  for (const invalidPath of [
    '../outside.png',
    'assets/../outside.png',
    '/assets/icon.png',
    'assets\\icon.png',
  ]) {
    const invalid = structuredClone(artwork);
    invalid.icons.app = invalidPath;
    assert.throws(() => runtimeAssets(invalid), /Invalid artwork path/);
  }
  const duplicate = structuredClone(artwork);
  duplicate.icons.app = duplicate.icons.tray;
  assert.throws(() => runtimeAssets(duplicate), /paths must be unique/);
  const missingStage = structuredClone(artwork);
  delete missingStage.stills.rose.bloom;
  assert.throws(() => runtimeAssets(missingStage), /Expected seedling, bud and bloom/);
});

test('unexpected top-level development files and mismatched application versions are rejected', async (t) => {
  const { directory, root } = fixture(t);
  for (const [label, file, content, error] of [
    [
      'development-file',
      'scripts/private-helper.cjs',
      'development only',
      /Package files mismatch:.*extra \[scripts\/private-helper.cjs\]/,
    ],
    [
      'wrong-version',
      'package.json',
      JSON.stringify({ version: '9.9.9' }),
      /Packaged version mismatch/,
    ],
  ]) {
    const packed = path.join(directory, label),
      archive = packed + '.asar';
    fs.cpSync(root, packed, { recursive: true });
    write(packed, file, content);
    await finished(await asar.createPackage(packed, archive));
    assert.throws(() => inspectPackage({ projectRoot: root, archive }), error);
  }
});
