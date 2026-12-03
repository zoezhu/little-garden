// Build a signed, data-only plant library independently of the application.
// node scripts/library/build-library.cjs --version 1.0.0 --key /outside/repo/private.pem
// Add --write-builtin only when preparing the catalog bundled with a new app.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const {
  ASSET_BASE_URL,
  definitionPaths,
  contentRevision,
  validateManifest,
  validatePNG,
  stableStringify,
} = require('../../src/shared/plant-library-schema.cjs');
const {
  encryptAsset,
  decryptAsset,
  describeEncryptedAsset,
  SEALED_OVERHEAD,
} = require('../../src/shared/plant-library-crypto.cjs');

const projectRoot = path.resolve(__dirname, '../..');
const hash = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');
const json = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
const contained = (root, target) => {
  const relative = path.relative(root, target);
  return (
    relative === '' ||
    (!relative.startsWith('..' + path.sep) && relative !== '..' && !path.isAbsolute(relative))
  );
};
function canonicalDestination(target) {
  const tail = [];
  let existing = path.resolve(target);
  while (!fs.existsSync(existing)) {
    tail.unshift(path.basename(existing));
    existing = path.dirname(existing);
  }
  return path.join(fs.realpathSync(existing), ...tail);
}
function sourceFile(root, relative) {
  const target = path.join(root, relative);
  if (
    !contained(root, target) ||
    !fs.lstatSync(target).isFile() ||
    fs.realpathSync(target) !== target
  )
    throw Error('Expected an ordinary source file within the project: ' + relative);
  return target;
}
function encryptedTransport(root, bytes, file) {
  const directory = path.join(root, 'artifacts/plant-library/encrypted-cache');
  fs.mkdirSync(directory, { recursive: true });
  if (fs.realpathSync(directory) !== directory)
    throw Error('Encrypted cache must stay inside the project');
  const cached = path.join(directory, file.sha256 + '.bin');
  try {
    const stat = fs.lstatSync(cached);
    if (!stat.isFile() || stat.size > file.bytes + SEALED_OVERHEAD)
      throw Error('Invalid encrypted cache');
    const sealed = fs.readFileSync(cached);
    const decoded = decryptAsset(sealed, file, { verifyTransport: false });
    if (!decoded.equals(bytes)) throw Error('Encrypted cache does not match the original');
    return { bytes: sealed, encryption: describeEncryptedAsset(sealed) };
  } catch {
    // Cached ciphertext is a build optimization, never a source of plant content.
    // A missing, corrupted or old-key cache can be rebuilt from the verified original.
  }
  const transport = encryptAsset(bytes, file);
  const temporary = `${cached}.${crypto.randomUUID()}.tmp`;
  try {
    fs.writeFileSync(temporary, transport.bytes, { flag: 'wx', mode: 0o600 });
    fs.renameSync(temporary, cached);
  } finally {
    fs.rmSync(temporary, { force: true });
  }
  return transport;
}
function buildLibrary({
  root = projectRoot,
  version,
  minAppVersion = '1.1.0',
  publishedAt = new Date().toISOString(),
  notes = {},
  assetBaseURL = ASSET_BASE_URL,
  extensions = {},
  builtin,
} = {}) {
  root = fs.realpathSync(root);
  const catalog = json(sourceFile(root, 'src/data/species.json'));
  const artwork = json(sourceFile(root, 'src/data/artwork.json'));
  const profiles = json(sourceFile(root, 'src/data/co-planting.json'));
  const copies = json(sourceFile(root, 'src/data/bubble-copy.json'));
  const pixelFile = 'src/data/plant-pixels.json';
  const pixels = fs.existsSync(path.join(root, pixelFile)) ? json(sourceFile(root, pixelFile)) : {};
  const sources = new Map(),
    transports = new Map();
  const plants = catalog.map((species) => {
    const id = species.id;
    const entryArtwork = artwork.sequences?.[id]
      ? { type: 'sequence', sequence: artwork.sequences[id] }
      : artwork.stills?.[id]
        ? { type: 'stills', stills: artwork.stills[id] }
        : { type: 'atlas', atlas: artwork.atlases?.[id] };
    if (artwork.facing?.[id]) entryArtwork.facing = artwork.facing[id];
    const definition = {
      species,
      artwork: entryArtwork,
      profile: profiles[id],
      bubbleCopy: copies[id],
      ...(Object.hasOwn(pixels, id) ? { pixel: pixels[id] } : {}),
      ...extensions[id],
    };
    const files = definitionPaths(definition).map((relative) => {
      const source = sourceFile(root, relative);
      const bytes = fs.readFileSync(source);
      const sha256 = hash(bytes);
      validatePNG(bytes, { sequence: definition.artwork.sequence });
      sources.set(sha256, source);
      if (!transports.has(sha256))
        transports.set(sha256, encryptedTransport(root, bytes, { sha256, bytes: bytes.length }));
      const { encryption } = transports.get(sha256);
      return {
        path: relative,
        url: new URL(encryption.sha256 + '.bin', assetBaseURL).href,
        sha256,
        bytes: bytes.length,
        encryption,
      };
    });
    return {
      id,
      revision: contentRevision(definition, files),
      name: species.name,
      notes: notes[id] ?? '植物画稿与成长资料。',
      minAppVersion,
      definition,
      files,
    };
  });
  const manifest = { format: 2, version, publishedAt, minAppVersion, plants };
  // Initial app baseline declares the currently implemented native templates.
  // Later content-only publications must validate against that saved baseline.
  const baselineFile = path.join(root, 'src/data/plant-library-builtin.json');
  const baseline = builtin ?? (fs.existsSync(baselineFile) ? json(baselineFile) : manifest);
  validateManifest(manifest, { builtin: baseline, assetBaseURL });
  return { manifest, sources, transports };
}
function signManifest(manifest, privateKey) {
  const key = crypto.createPrivateKey(privateKey);
  if (key.asymmetricKeyType !== 'ed25519')
    throw Error('Plant library signing requires an Ed25519 private key');
  const payload = stableStringify(manifest);
  return { payload, signature: crypto.sign(null, Buffer.from(payload), key).toString('base64') };
}
function writeLibrary(
  { manifest, sources, transports },
  output,
  { privateKey, writeBuiltin, root = projectRoot } = {},
) {
  output = canonicalDestination(output);
  root = fs.realpathSync(root);
  if (
    contained(output, root) ||
    contained(path.join(root, 'src'), output) ||
    contained(path.join(root, 'assets'), output)
  )
    throw Error('Library output must not replace application source or assets');
  const envelope = privateKey ? signManifest(manifest, privateKey) : null;
  fs.mkdirSync(path.join(output, 'files'), { recursive: true });
  const files = new Map(
    manifest.plants.flatMap((plant) => plant.files.map((file) => [file.sha256, file])),
  );
  for (const [sha256, source] of sources) {
    const bytes = fs.readFileSync(source);
    if (hash(bytes) !== sha256) throw Error('Source image changed during library build: ' + source);
    const file = files.get(sha256);
    if (!file) throw Error('Source image is not declared in the plant library');
    const transport = manifest.format === 2 ? transports?.get(sha256) : null;
    if (manifest.format === 2 && !transport) throw Error('Missing encrypted plant transport');
    if (transport && !decryptAsset(transport.bytes, file).equals(bytes))
      throw Error('Encrypted image does not match the original');
    const packed = transport?.bytes || bytes;
    const digest = file.encryption?.sha256 || sha256;
    const destination = path.join(output, 'files', digest + (file.encryption ? '.bin' : '.png'));
    if (fs.existsSync(destination)) {
      if (!fs.lstatSync(destination).isFile() || hash(fs.readFileSync(destination)) !== digest)
        throw Error('Existing content-addressed image was modified');
    } else fs.writeFileSync(destination, packed, { flag: 'wx' });
  }
  fs.writeFileSync(path.join(output, 'catalog.json'), JSON.stringify(manifest, null, 2) + '\n');
  const signedFile = path.join(output, 'manifest.json');
  if (envelope) fs.writeFileSync(signedFile, JSON.stringify(envelope) + '\n');
  else fs.rmSync(signedFile, { force: true });
  // Reusing an old output directory must not leave its original PNGs in a new pack.
  if (manifest.format === 2)
    for (const filename of fs.readdirSync(path.join(output, 'files')))
      if (/^[a-f0-9]{64}\.png$/.test(filename)) fs.unlinkSync(path.join(output, 'files', filename));
  if (writeBuiltin)
    fs.writeFileSync(
      path.join(root, 'src/data/plant-library-builtin.json'),
      JSON.stringify(manifest, null, 2) + '\n',
    );
  return {
    version: manifest.version,
    plants: manifest.plants.length,
    files: sources.size,
    output,
    signed: !!privateKey,
    builtinWritten: !!writeBuiltin,
  };
}
function main(args = process.argv.slice(2)) {
  const options = {};
  for (let index = 0; index < args.length; index++) {
    const argument = args[index];
    if (argument === '--write-builtin') options.writeBuiltin = true;
    else {
      if (
        ![
          '--version',
          '--key',
          '--output',
          '--notes-file',
          '--definitions-file',
          '--min-app-version',
          '--published-at',
        ].includes(argument) ||
        !args[index + 1] ||
        args[index + 1].startsWith('--')
      )
        throw Error(
          'Usage: build-library.cjs --version <semver> [--key <private.pem>] [--write-builtin] [--output <directory>] [--notes-file <notes.json>] [--definitions-file <extra.json>] [--min-app-version <semver>] [--published-at <ISO>]',
        );
      options[argument.slice(2)] = args[++index];
    }
  }
  if (!options.version) throw Error('--version is required');
  const build = buildLibrary({
    version: options.version,
    minAppVersion: options['min-app-version'],
    publishedAt: options['published-at'],
    notes: options['notes-file'] ? json(path.resolve(options['notes-file'])) : {},
    extensions: options['definitions-file'] ? json(path.resolve(options['definitions-file'])) : {},
  });
  let privateKey;
  if (options.key) {
    const keyPath = fs.realpathSync(path.resolve(options.key));
    if (contained(projectRoot, keyPath))
      throw Error('Keep the signing private key outside the repository');
    privateKey = fs.readFileSync(keyPath);
  }
  const report = writeLibrary(
    build,
    options.output || path.join(projectRoot, 'artifacts/plant-library', options.version),
    { privateKey, writeBuiltin: options.writeBuiltin },
  );
  console.log(JSON.stringify(report, null, 2));
  return report;
}
if (require.main === module) {
  try {
    main();
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
module.exports = { buildLibrary, signManifest, writeLibrary, main };
