const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { deflateSync } = require('node:zlib');
const {
  ASSET_BASE_URL,
  MAX_FILE_BYTES,
  compareVersions,
  stableStringify,
  contentRevision,
  validateDefinition,
  validateManifest,
  verifyManifest,
  validatePNG,
} = require('../../src/shared/plant-library-schema.cjs');
const {
  signManifest,
  buildLibrary,
  writeLibrary,
} = require('../../scripts/library/build-library.cjs');
const { inspect } = require('../../scripts/library/publish-library.cjs');
const { plantSources } = require('../../scripts/lib/artwork-files.cjs');
const { encryptAsset, SEALED_OVERHEAD } = require('../../src/shared/plant-library-crypto.cjs');
const root = path.resolve(__dirname, '../..');
const species = require('../../src/data/species.json');
const artwork = require('../../src/data/artwork.json');
const profiles = require('../../src/data/co-planting.json');
const copies = require('../../src/data/bubble-copy.json');
const pixels = require('../../src/data/plant-pixels.json');
const image = fs.readFileSync(path.join(root, artwork.sequences.corn.file));
const imageHash = crypto.createHash('sha256').update(image).digest('hex');
const keys = crypto.generateKeyPairSync('ed25519');
const publicKey = keys.publicKey.export({ type: 'spki', format: 'pem' });
const privateKey = keys.privateKey.export({ type: 'pkcs8', format: 'pem' });
function plant(id = 'corn') {
  const definition = structuredClone({
    species: species.find((item) => item.id === 'corn'),
    artwork: { type: 'sequence', sequence: artwork.sequences.corn, facing: artwork.facing.corn },
    profile: profiles.corn,
    bubbleCopy: copies.corn,
  });
  definition.species.id = id;
  definition.artwork.sequence.file = `assets/plants/sequences/${id}.png`;
  const files = [
    {
      path: definition.artwork.sequence.file,
      sha256: imageHash,
      bytes: image.length,
      url: ASSET_BASE_URL + imageHash + '.png',
    },
  ];
  return {
    id,
    revision: contentRevision(definition, files),
    name: definition.species.name,
    notes: '更正成熟期画稿。',
    minAppVersion: '1.1.0',
    definition,
    files,
  };
}
function manifest() {
  return {
    format: 1,
    version: '1.0.0',
    minAppVersion: '1.1.0',
    publishedAt: '2026-12-02T09:00:00.000Z',
    plants: [plant()],
  };
}
function revise(entry) {
  entry.revision = contentRevision(entry.definition, entry.files);
  return entry;
}
function fixture(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'garden-library-schema-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  return directory;
}
function pngChunk(type, bytes) {
  const body = Buffer.concat([Buffer.from(type), bytes]);
  let crc = 0xffffffff;
  for (const byte of body) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = crc & 1 ? 0xedb88320 ^ (crc >>> 1) : crc >>> 1;
  }
  const result = Buffer.alloc(body.length + 8);
  result.writeUInt32BE(bytes.length);
  body.copy(result, 4);
  result.writeUInt32BE((crc ^ 0xffffffff) >>> 0, result.length - 4);
  return result;
}
function smallPNG({
  depth = 8,
  color = 6,
  interlace = 0,
  rows = Buffer.alloc(18),
  compressed,
  extra = [],
} = {}) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(2, 0);
  header.writeUInt32BE(2, 4);
  header[8] = depth;
  header[9] = color;
  header[12] = interlace;
  return Buffer.concat([
    image.subarray(0, 8),
    pngChunk('IHDR', header),
    ...extra,
    pngChunk('IDAT', compressed ?? deflateSync(rows)),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

test('encrypted manifests require authenticated binary transports without changing plant revisions', () => {
  const source = manifest();
  const original = structuredClone(source);
  source.format = 2;
  const file = source.plants[0].files[0];
  const sealed = encryptAsset(image, file);
  file.encryption = sealed.encryption;
  file.url = ASSET_BASE_URL + sealed.encryption.sha256 + '.bin';
  assert.deepEqual(validateManifest(source), source);
  assert.equal(
    contentRevision(source.plants[0].definition, source.plants[0].files),
    original.plants[0].revision,
  );
  assert.deepEqual(verifyManifest(signManifest(source, privateKey), publicKey), source);

  for (const mutate of [
    (entry) => {
      delete entry.encryption;
    },
    (entry) => {
      entry.url = ASSET_BASE_URL + entry.sha256 + '.png';
    },
    (entry) => {
      entry.encryption.format = 2;
    },
    (entry) => {
      entry.encryption.sha256 = 'not-a-hash';
    },
    (entry) => {
      entry.encryption.bytes = entry.bytes + SEALED_OVERHEAD + 1;
    },
    (entry) => {
      entry.encryption.compression = 'brotli';
    },
    (entry) => {
      delete entry.encryption.compression;
      entry.encryption.bytes = entry.bytes;
    },
    (entry) => {
      entry.encryption.key = 'do not publish keys';
    },
  ]) {
    const damaged = structuredClone(source);
    mutate(damaged.plants[0].files[0]);
    assert.throws(() => validateManifest(damaged), /植物库内容无效/);
  }
  source.format = 1;
  assert.throws(() => validateManifest(source), /不支持的字段/);
  assert.deepEqual(
    validateManifest(original),
    original,
    'legacy signed PNG manifests remain readable',
  );
});

test('a signed plant manifest verifies raw UTF-8 payload bytes and rejects substituted keys or content', () => {
  const source = manifest();
  const envelope = signManifest(source, privateKey);
  assert.deepEqual(verifyManifest(envelope, publicKey, { appVersion: '1.1.0' }), source);
  assert.deepEqual(verifyManifest(JSON.stringify(envelope), publicKey), source);
  const altered = {
    ...envelope,
    payload: envelope.payload.replace('更正成熟期画稿', '替换成其他内容'),
  };
  assert.throws(() => verifyManifest(altered, publicKey), /签名验证失败/);
  const replacement = crypto
    .generateKeyPairSync('ed25519')
    .publicKey.export({ type: 'spki', format: 'pem' });
  assert.throws(() => verifyManifest(envelope, replacement), /签名验证失败/);
  assert.throws(() => verifyManifest({ ...envelope, signature: 'bad' }, publicKey), /签名格式/);
  assert.throws(
    () => verifyManifest({ ...envelope, script: 'remote code' }, publicKey),
    /不支持的字段/,
  );
});

test('content revisions ignore transport location and object-key order but include all actual plant data', () => {
  const entry = plant();
  const moved = entry.files.map((file) => ({ ...file, url: 'https://example.org/' }));
  assert.equal(contentRevision(entry.definition, moved), entry.revision);
  const reordered = Object.fromEntries(Object.entries(entry.definition).reverse());
  assert.equal(contentRevision(reordered, entry.files), entry.revision);
  reordered.species = { ...reordered.species, name: '新名称' };
  assert.notEqual(contentRevision(reordered, entry.files), entry.revision);
  const lower = { ...entry.files[0], path: 'assets/plants/a.png' },
    upper = { ...entry.files[0], path: 'assets/plants/B.png' };
  const identity = {
    definition: entry.definition,
    files: [upper, lower].map(({ path, sha256, bytes }) => ({ path, sha256, bytes })),
  };
  assert.equal(
    contentRevision(entry.definition, [lower, upper]),
    crypto.createHash('sha256').update(stableStringify(identity)).digest('hex'),
    'Content identity uses a fixed code-point order independent of the computer locale',
  );
});

test('content versions compare numerically, while unsupported app versions remain reviewable', () => {
  assert.equal(compareVersions('1.10.0', '1.9.9'), 1);
  assert.equal(compareVersions('1.0.0', '1.0.0'), 0);
  assert.equal(compareVersions('1.0.0', '2.0.0'), -1);
  for (const version of ['1.0', '1.0.0-beta', '../1.0.0', '2026.12.02.1', '01.0.0'])
    assert.throws(() => compareVersions(version, '1.0.0'), /版本号/);
  const source = manifest();
  source.minAppVersion = source.plants[0].minAppVersion = '9.0.0';
  assert.equal(
    verifyManifest(signManifest(source, privateKey), publicKey, { appVersion: '1.1.0' })
      .minAppVersion,
    '9.0.0',
  );
});

test('manifests reject duplicates, unsafe paths, foreign hosts, file aliasing and malformed content identities', () => {
  const corruptions = [
    (value) => value.plants.push(structuredClone(value.plants[0])),
    (value) => {
      value.plants[0].files[0].path = 'assets/plants/../../garden.json';
    },
    (value) => {
      value.plants[0].files[0].url = 'https://evil.example/' + imageHash + '.png';
    },
    (value) => {
      value.plants[0].files[0].url = ASSET_BASE_URL + imageHash + '.png?redirect=bad';
    },
    (value) => {
      value.plants[0].files[0].bytes = MAX_FILE_BYTES + 1;
    },
    (value) => {
      value.plants[0].definition.species.days++;
    },
    (value) => {
      value.plants[0].revision = '0'.repeat(64);
    },
    (value) => {
      value.plants[0].definition.script = 'doSomething()';
    },
  ];
  for (const corrupt of corruptions) {
    const source = manifest();
    corrupt(source);
    assert.throws(() => validateManifest(source), /植物库/);
  }
  const polluted = JSON.parse(
    JSON.stringify(manifest()).replace('"profile":{', '"profile":{"__proto__":{"polluted":true},'),
  );
  assert.throws(() => validateManifest(polluted), /不允许的对象字段/);
  assert.equal({}.polluted, undefined);
  const source = manifest(),
    duplicatePath = plant('new-corn');
  duplicatePath.definition.artwork.sequence.file =
    source.plants[0].definition.artwork.sequence.file;
  duplicatePath.files[0].path = source.plants[0].files[0].path;
  source.plants.push(revise(duplicatePath));
  assert.throws(() => validateManifest(source), /不能覆盖同一素材路径/);
});

test('new flowers may reuse the sequence format, while existing stage keys and renderer types stay stable', () => {
  const newFlower = plant('new-flower');
  newFlower.definition.species.category = 'flower';
  revise(newFlower);
  assert.equal(validateDefinition(newFlower.definition).species.category, 'flower');
  const baseline = manifest();
  const updated = manifest();
  updated.plants[0].definition.species.growthStages[1].key = 'different_leaf';
  updated.plants[0].definition.artwork.sequence.frames[1].key = 'different_leaf';
  revise(updated.plants[0]);
  assert.throws(() => validateManifest(updated, { builtin: baseline }), /不能更换成长阶段/);
  const changed = plant();
  changed.definition.artwork = {
    type: 'stills',
    stills: {
      seedling: 'assets/plants/stills/a.png',
      bud: 'assets/plants/stills/b.png',
      bloom: 'assets/plants/stills/c.png',
    },
  };
  assert.throws(
    () => validateDefinition(changed.definition, { builtin: baseline }),
    /不能更换画稿类型/,
  );
  const shortStage = plant();
  shortStage.definition.species.growthStages[1].day = 1;
  assert.throws(() => validateDefinition(shortStage.definition), /至少持续两天/);
  const mismatched = plant();
  mismatched.definition.artwork.sequence.frames[1].key = 'wrong_leaf';
  assert.throws(() => validateDefinition(mismatched.definition), /成长阶段不一致/);
});

test('new still-image plants require complete bounded animation and root data; unknown atlas templates remain blocked', () => {
  const definition = structuredClone({
    species: species.find((item) => item.id === 'rose'),
    artwork: { type: 'stills', stills: artwork.stills.rose },
    profile: profiles.rose,
    bubbleCopy: copies.rose,
  });
  definition.species.id = 'new-rose';
  assert.throws(() => validateDefinition(definition), /完整数据配置/);
  const region = [
    [490, 700],
    [510, 700],
    [510, 850],
    [490, 850],
  ];
  definition.rigs = Object.fromEntries(
    ['seedling', 'bud', 'bloom'].map((stage) => [
      stage,
      {
        groundTop: 0.8,
        branches: [{ id: 'main-leaf', root: [500, 810], end: [500, 710], region, channel: 0 }],
      },
    ]),
  );
  definition.anchors = Object.fromEntries(
    ['seedling', 'bud', 'bloom'].map((stage) => [
      stage,
      {
        rootX: 500,
        rootY: 850,
        soilCutY: 800,
        plantBottomY: 850,
        rootPolygon: region,
        rootPolygons: [region],
      },
    ]),
  );
  assert.equal(validateDefinition(definition).species.id, 'new-rose');
  definition.rigs.bloom.branches[0].channel = 999;
  assert.throws(() => validateDefinition(definition), /动画通道/);
  definition.rigs.bloom.branches[0].channel = 0;
  definition.artwork = { type: 'atlas', atlas: artwork.atlases.tulip };
  assert.throws(() => validateDefinition(definition), /裁切模板/);
});

test('the dedicated cosmos renderer rejects rig overrides while keeping supported content editable', () => {
  const builtin = require('../../src/data/plant-library-builtin.json');
  const cosmos = structuredClone(builtin.plants.find((entry) => entry.id === 'cosmos').definition);
  const rose = structuredClone(builtin.plants.find((entry) => entry.id === 'rose').definition);
  const region = [
    [490, 700],
    [510, 700],
    [510, 850],
    [490, 850],
  ];
  const rigs = Object.fromEntries(
    ['seedling', 'bud', 'bloom'].map((stage) => [
      stage,
      {
        groundTop: 0.8,
        branches: [{ id: 'main-leaf', root: [500, 810], end: [500, 710], region, channel: 0 }],
      },
    ]),
  );
  assert.doesNotThrow(() => validateDefinition({ ...rose, rigs }, { builtin }));
  assert.throws(() => validateDefinition({ ...cosmos, rigs }, { builtin }), /波斯菊.*更新应用/);
  cosmos.artwork.stills.bloom = 'assets/plants/stills/cosmos-revised.png';
  cosmos.profile.variation = 0.12;
  cosmos.anchors = Object.fromEntries(
    ['seedling', 'bud', 'bloom'].map((stage) => [
      stage,
      {
        rootX: 500,
        rootY: 850,
        soilCutY: 800,
        plantBottomY: 850,
        rootPolygon: region,
        rootPolygons: [region],
      },
    ]),
  );
  assert.deepEqual(validateDefinition(cosmos, { builtin }), cosmos);
});

test('PNG verification rejects corruption, truncation, trailing bytes and invalid sequence crop dimensions', () => {
  const result = validatePNG(image, {
    bytes: image.length,
    sha256: imageHash,
    sequence: artwork.sequences.corn,
  });
  assert.deepEqual(result, { width: 1024, height: 1536, bytes: image.length });
  const corrupt = Buffer.from(image);
  corrupt[Math.floor(corrupt.length / 2)] ^= 1;
  assert.throws(() => validatePNG(corrupt), /校验失败/);
  assert.throws(() => validatePNG(image.subarray(0, image.length - 4)), /不完整/);
  assert.throws(() => validatePNG(Buffer.concat([image, Buffer.from('junk')])), /结尾/);
  assert.throws(() => validatePNG(image, { bytes: image.length - 1 }), /大小不匹配/);
  assert.throws(() => validatePNG(image, { sha256: '0'.repeat(64) }), /内容不匹配/);
  const sequence = structuredClone(artwork.sequences.corn);
  sequence.frames[0].rect = [1000, 0, 300, 300];
  assert.throws(() => validatePNG(image, { sequence }), /裁切超出实际图片/);
});

test('PNG verification checks actual compressed scanlines before an update can become active', () => {
  assert.deepEqual(validatePNG(smallPNG()), { width: 2, height: 2, bytes: smallPNG().length });
  // Adam7 transmits this 2 × 2 image in three nonempty passes: 1, 1 and 2 pixels.
  assert.doesNotThrow(() => validatePNG(smallPNG({ interlace: 1, rows: Buffer.alloc(19) })));
  assert.doesNotThrow(() => validatePNG(smallPNG({ depth: 1, color: 0, rows: Buffer.alloc(4) })));
  assert.doesNotThrow(() =>
    validatePNG(
      smallPNG({
        color: 3,
        rows: Buffer.alloc(6),
        extra: [pngChunk('PLTE', Buffer.from([0, 0, 0]))],
      }),
    ),
  );
  for (const compressed of [Buffer.alloc(0), Buffer.from('not zlib')])
    assert.throws(() => validatePNG(smallPNG({ compressed })), /PNG.*压缩/);
  for (const length of [0, 17, 19, 100000])
    assert.throws(
      () => validatePNG(smallPNG({ rows: Buffer.alloc(length) })),
      /PNG.*(?:压缩|像素)/,
    );
  const filtered = Buffer.alloc(18);
  filtered[9] = 5;
  assert.throws(() => validatePNG(smallPNG({ rows: filtered })), /PNG.*过滤/);
  assert.throws(() => validatePNG(smallPNG({ depth: 1 })), /PNG.*格式/);
  assert.throws(() => validatePNG(smallPNG({ color: 3, rows: Buffer.alloc(6) })), /PNG.*调色板/);
  assert.throws(
    () => validatePNG(smallPNG({ extra: [pngChunk('ABCD', Buffer.alloc(0))] })),
    /PNG.*区块/,
  );
});

test('the publisher writes only validated data and PNGs, with an external signature and retained revision identity', (t) => {
  const directory = fixture(t),
    source = path.join(directory, 'corn.png');
  fs.writeFileSync(source, image);
  const sourceRoot = path.join(directory, 'project');
  fs.mkdirSync(sourceRoot);
  const output = path.join(directory, 'output');
  const build = { manifest: manifest(), sources: new Map([[imageHash, source]]) };
  const report = writeLibrary(build, output, { privateKey, root: sourceRoot });
  assert.equal(report.signed, true);
  const checked = inspect(output, publicKey, build.manifest);
  assert.deepEqual(checked.manifest, build.manifest);
  assert.equal(checked.files.size, 1);
  const before = fs.readFileSync(path.join(output, 'files', imageHash + '.png'));
  writeLibrary(build, output, { privateKey, root: sourceRoot });
  assert.deepEqual(fs.readFileSync(path.join(output, 'files', imageHash + '.png')), before);
  assert.throws(() => writeLibrary(build, sourceRoot, { root: sourceRoot }), /must not replace/);
  const alias = path.join(directory, 'project-alias');
  fs.symlinkSync(sourceRoot, alias, 'dir');
  assert.throws(() => writeLibrary(build, alias, { root: sourceRoot }), /must not replace/);
  const packed = path.join(output, 'files', imageHash + '.png');
  fs.unlinkSync(packed);
  fs.symlinkSync(source, packed);
  assert.throws(() => inspect(output, publicKey, build.manifest), /ordinary file/);
  fs.unlinkSync(packed);
  fs.writeFileSync(packed, image);
  build.manifest.version = '2.0.0';
  writeLibrary(build, output, { root: sourceRoot });
  assert.equal(
    fs.existsSync(path.join(output, 'manifest.json')),
    false,
    'Unsigned rebuild must not retain a stale signed manifest',
  );
  fs.writeFileSync(source, Buffer.from('changed'));
  assert.throws(() => writeLibrary(build, output, { root: sourceRoot }), /changed during/);
});

test('source builder emits all existing plant assets without evaluating downloaded code or changing source files', () => {
  const built = buildLibrary({ root, version: '1.0.0', publishedAt: '2026-12-02T09:00:00.000Z' });
  assert.deepEqual(
    built.manifest.plants.map((entry) => entry.id),
    species.map((entry) => entry.id),
  );
  assert.equal(built.sources.size, plantSources(artwork).length);
  assert.deepEqual(validateManifest(built.manifest, { builtin: built.manifest }), built.manifest);
  for (const [id, pixel] of Object.entries(pixels))
    assert.deepEqual(
      built.manifest.plants.find((entry) => entry.id === id)?.definition.pixel,
      pixel,
      `${id}: library updates include the picker icon for existing app versions`,
    );
  for (const entry of built.manifest.plants)
    assert.equal(entry.revision, contentRevision(entry.definition, entry.files));
});
