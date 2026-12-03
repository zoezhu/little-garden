const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const asar = require('@electron/asar');
const { readArtwork, runtimeAssets } = require('./artwork-files.cjs');
const { pathsForVersion, readProjectVersion } = require('./release-paths.cjs');
const { protectionFile, readProtection, readAsset } = require('./protected-assets.cjs');

const root = path.resolve(__dirname, '../..');
const sha256 = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');

function sourceFiles(projectRoot, directory = 'src') {
  return fs
    .readdirSync(path.join(projectRoot, directory), { withFileTypes: true })
    .flatMap((entry) => {
      const relative = directory + '/' + entry.name;
      if (entry.isSymbolicLink()) throw Error(`Unexpected source symlink: ${relative}`);
      return entry.isDirectory()
        ? sourceFiles(projectRoot, relative)
        : entry.isFile()
          ? [relative]
          : [];
    })
    .sort();
}

function exactFiles(label, expected, actual) {
  const required = new Set(expected),
    packaged = new Set(actual),
    missing = expected.filter((file) => !packaged.has(file)),
    extra = actual.filter((file) => !required.has(file));
  if (required.size !== expected.length || packaged.size !== actual.length)
    throw Error(`${label} contains duplicate paths`);
  if (missing.length || extra.length)
    throw Error(`${label} mismatch: missing [${missing.join(', ')}]; extra [${extra.join(', ')}]`);
}

function inspectProtected({
  projectRoot,
  archive,
  version,
  files,
  sources,
  assets,
  receiptFile,
  protection,
}) {
  if (!protection?.key)
    throw Error('Protected release is missing its encrypted asset configuration');
  if (!fs.existsSync(receiptFile)) throw Error(`Protection build manifest missing: ${receiptFile}`);
  if (!fs.lstatSync(receiptFile).isFile())
    throw Error('Protection build manifest must be a regular file');
  const receipt = JSON.parse(fs.readFileSync(receiptFile, 'utf8'));
  if (
    receipt.format !== 1 ||
    receipt.version !== version ||
    !Array.isArray(receipt.sourceFiles) ||
    !Array.isArray(receipt.assets)
  )
    throw Error('Invalid protection build manifest');
  exactFiles(
    'Manifest source files',
    sources,
    receipt.sourceFiles.map((file) => file.path),
  );
  exactFiles(
    'Manifest runtime assets',
    assets,
    receipt.assets.map((file) => file.path),
  );
  const artwork = readArtwork(projectRoot),
    publicIcons = new Set(Object.values(artwork.icons)),
    encrypted = assets.filter((file) => !publicIcons.has(file));
  exactFiles('Encrypted asset identities', encrypted, Object.keys(protection.assets));
  const byPath = new Map(files.map((file) => [file.path, file.info]));
  for (const file of receipt.assets) {
    const mapping = protection.assets[file.path],
      expectedPath = publicIcons.has(file.path) ? file.path : mapping.path;
    if (file.packagedPath !== expectedPath)
      throw Error(`Encrypted asset path mismatch: ${file.path}`);
    if (mapping && mapping.mime !== (file.path.endsWith('.mp4') ? 'video/mp4' : 'image/png'))
      throw Error(`Encrypted asset MIME mismatch: ${file.path}`);
    if (file.compression !== mapping?.compression)
      throw Error(`Encrypted asset compression mismatch: ${file.path}`);
  }
  exactFiles(
    'Source files',
    sources,
    files
      .filter((file) => file.path === 'LICENSE' || file.path.startsWith('src/'))
      .map((file) => file.path),
  );
  exactFiles(
    'Runtime assets',
    receipt.assets.map((file) => file.packagedPath),
    files.filter((file) => file.path.startsWith('assets/')).map((file) => file.path),
  );
  exactFiles(
    'Package files',
    [...sources, ...receipt.assets.map((file) => file.packagedPath), 'package.json'],
    files.map((file) => file.path),
  );
  const localBytes = (file) => {
    const local = path.join(projectRoot, file);
    if (!fs.lstatSync(local).isFile()) throw Error(`Expected a regular source file: ${file}`);
    return fs.readFileSync(local);
  };
  const sourceChecks = receipt.sourceFiles.map((file) => {
    const original = localBytes(file.path);
    if (sha256(original) !== file.inputSha256)
      throw Error(`Source changed after protected build: ${file.path}`);
    const bytes = readArchiveFile(archive, file.path);
    if (file.path === 'LICENSE' && !bytes.equals(original))
      throw Error('License content mismatch: LICENSE');
    if (sha256(bytes) !== file.sha256 || bytes.length !== file.bytes)
      throw Error(`Protected source content mismatch: ${file.path}`);
    return {
      path: file.path,
      bytes: bytes.length,
      sha256: file.sha256,
      inputSha256: file.inputSha256,
      unpacked: !!byPath.get(file.path).unpacked,
    };
  });
  const assetChecks = receipt.assets.map((file) => {
    const packed = readArchiveFile(archive, file.packagedPath),
      bytes = readAsset(archive, file.path, protection),
      hash = sha256(bytes);
    if (
      hash !== sha256(localBytes(file.path)) ||
      hash !== file.sha256 ||
      bytes.length !== file.bytes
    )
      throw Error(`Decrypted artwork content mismatch: ${file.path}`);
    if (sha256(packed) !== file.packagedSha256 || packed.length !== file.packagedBytes)
      throw Error(`Encrypted artwork content mismatch: ${file.path}`);
    return {
      ...file,
      encrypted: !publicIcons.has(file.path),
      unpacked: !!byPath.get(file.packagedPath).unpacked,
    };
  });
  if (sha256(readArchiveFile(archive, 'package.json')) !== receipt.packageSha256)
    throw Error('Protected package metadata content mismatch');
  return {
    sourceChecks,
    assetChecks,
    protection: {
      format: receipt.format,
      encryptedAssets: encrypted.length,
      buildManifest: receiptFile,
    },
  };
}

function archiveEntries(archive) {
  // Headers are cached by filename; rebuilds at the same path must be read afresh.
  asar.uncache(archive);
  return asar
    .listPackage(archive)
    .map((name) => {
      const file = name.replace(/^[/\\]+/, '').replace(/\\/g, '/');
      return { path: file, info: asar.statFile(archive, file, false) };
    })
    .filter(({ info }) => !Object.hasOwn(info, 'files'));
}

function readArchiveFile(archive, file) {
  try {
    const info = asar.statFile(archive, file, false);
    if (Object.hasOwn(info, 'link') || Object.hasOwn(info, 'files'))
      throw Error('Expected a regular packaged file');
    // extractFile reads the actual .asar.unpacked bytes for native files as well.
    return asar.extractFile(archive, file, false);
  } catch (error) {
    throw Error(`Missing/unreadable archive member ${file} in ${archive}: ${error.message}`, {
      cause: error,
    });
  }
}

function inspectPackage({ projectRoot = root, archive, expectedVersion } = {}) {
  const version = expectedVersion ?? readProjectVersion(projectRoot);
  const paths = pathsForVersion(projectRoot, version);
  archive ??= path.join(paths.buildRoot, 'mac-arm64/一小株.app/Contents/Resources/app.asar');
  const files = archiveEntries(archive),
    sources = ['LICENSE', ...sourceFiles(projectRoot)],
    assets = runtimeAssets(readArtwork(projectRoot));
  const receiptFile = path.join(paths.buildRoot, 'protection-manifest.json'),
    protection = readProtection(archive),
    protectedBuild =
      !!protection?.key ||
      fs.existsSync(path.join(projectRoot, protectionFile)) ||
      fs.existsSync(receiptFile);
  let sourceChecks, assetChecks, protectionReport;
  if (protectedBuild) {
    ({
      sourceChecks,
      assetChecks,
      protection: protectionReport,
    } = inspectProtected({
      projectRoot,
      archive,
      version,
      files,
      sources,
      assets,
      receiptFile,
      protection,
    }));
  } else {
    exactFiles(
      'Source files',
      sources,
      files
        .filter((file) => file.path === 'LICENSE' || file.path.startsWith('src/'))
        .map((file) => file.path),
    );
    exactFiles(
      'Runtime assets',
      assets,
      files.filter((file) => file.path.startsWith('assets/')).map((file) => file.path),
    );
    exactFiles(
      'Package files',
      [...sources, ...assets, 'package.json'],
      files.map((file) => file.path),
    );
    const byPath = new Map(files.map((file) => [file.path, file.info]));
    const check = (file) => {
      const local = path.join(projectRoot, file),
        info = byPath.get(file);
      if (!fs.lstatSync(local).isFile()) throw Error(`Expected a regular source file: ${file}`);
      const bytes = readArchiveFile(archive, file),
        hash = sha256(bytes);
      if (hash !== sha256(fs.readFileSync(local))) throw Error(`Content mismatch: ${file}`);
      return { path: file, bytes: bytes.length, sha256: hash, unpacked: !!info.unpacked };
    };
    sourceChecks = sources.map(check);
    assetChecks = assets.map(check);
  }
  const manifest = JSON.parse(readArchiveFile(archive, 'package.json').toString('utf8'));
  if (manifest.version !== version)
    throw Error(`Packaged version mismatch: expected ${version}, found ${manifest.version}`);
  const archiveBytes = fs.statSync(archive).size,
    unpackedBytes = files.reduce((sum, { info }) => sum + (info.unpacked ? info.size || 0 : 0), 0);
  return {
    passed: true,
    checkedAt: new Date().toISOString(),
    version,
    archive,
    ...(protectionReport ? { protection: protectionReport } : {}),
    totals: {
      sourceFiles: sourceChecks.length,
      assetFiles: assetChecks.length,
      sourceBytes: sourceChecks.reduce((sum, file) => sum + file.bytes, 0),
      assetBytes: assetChecks.reduce((sum, file) => sum + file.bytes, 0),
      packagedAssetBytes: assetChecks.reduce(
        (sum, file) => sum + (file.packagedBytes ?? file.bytes),
        0,
      ),
      archiveBytes,
      unpackedBytes,
      totalBytes: archiveBytes + unpackedBytes,
    },
    sourceFiles: sourceChecks,
    assets: assetChecks,
  };
}

module.exports = { inspectPackage, sha256, archiveEntries, readArchiveFile, exactFiles };
