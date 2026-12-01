// Prepared deployment helper. No action runs on import; --check never touches
// the running app or its garden. Only an explicit --deploy performs a swap.
// node scripts/deploy/deploy-local.cjs --check [--version 1.0.0]
// node scripts/deploy/deploy-local.cjs --deploy [--version 1.0.0]
// Optional: --lifecycle /absolute/path/to/bloom-lifecycle
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { pathsForVersion, readProjectVersion } = require('../lib/release-paths.cjs');
const { artworkFile, readArtwork, plantSources, potSources } = require('../lib/artwork-files.cjs');
const { readAsset } = require('../lib/protected-assets.cjs');
const {
  inspectPackage,
  sha256: sha,
  archiveEntries,
  readArchiveFile,
  exactFiles,
} = require('../lib/package-inspection.cjs');

const root = path.resolve(__dirname, '../..');
// Storage identity predates the little-garden project name and stays stable.
const garden = path.join(os.homedir(), 'Library/Application Support/bloom-desktop/garden.json');
const archive = (bundle) => path.join(bundle, 'Contents/Resources/app.asar');
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const potFiles = potSources().map((item) => item.path);
const originalPlantFiles = plantSources().map((item) => item.path);
// Only these released versions predate artwork.json. Keep this mapping frozen:
// newly renamed paths must never be guessed inside an older installed archive.
const legacyArtworkVersions = new Set(['0.1.0', '1.0.0', '1.0.1']);
const legacyPlantSources = [
  ...['sunflower', 'tulip', 'daisy'].map((kind) => ({
    id: `${kind}/atlas`,
    path: `assets/motion/${kind}-v1.png`,
  })),
  ...['rose', 'hydrangea', 'lavender', 'daffodil', 'pansy', 'marigold', 'cosmos'].flatMap((kind) =>
    ['seedling', 'bud', 'bloom'].map((stage) => ({
      id: `${kind}/${stage}`,
      path: `assets/expansion-v1/stills/${kind}-${stage}.png`,
    })),
  ),
];
const keyFiles = [
  'src/rendering/pot-renderer.js',
  'src/rendering/plant-cutout.js',
  'src/rendering/pot-root-anchors.js',
  'src/rendering/plant-renderer.js',
  'src/rendering/plant-mesh-renderer.js',
  'src/rendering/plant-sources.js',
  'src/rendering/cosmos-bloom-renderer.js',
  'src/renderer/desktop/desktop-flower.js',
  'src/renderer/desktop/idle-motion.js',
  'src/renderer/desktop/note-motion.js',
  'src/main/app.cjs',
  'src/domain/lifecycle.cjs',
  'src/renderer/garden/garden-window.js',
  'src/renderer/garden/garden-window.html',
  'src/renderer/garden/garden-window.css',
];

function plainFile(file) {
  const s = fs.lstatSync(file);
  assert.ok(s.isFile() && !s.isSymbolicLink(), `Expected regular file: ${file}`);
}
function plainDirectory(directory) {
  const s = fs.lstatSync(directory);
  assert.ok(s.isDirectory() && !s.isSymbolicLink(), `Expected real directory: ${directory}`);
}
function projectDirectory(directory, projectRoot) {
  plainDirectory(directory);
  assert.equal(
    fs.realpathSync(directory),
    path.join(fs.realpathSync(projectRoot), path.relative(projectRoot, directory)),
    `Directory must stay inside this project: ${directory}`,
  );
}
function readArchive(bundle, file) {
  return readArchiveFile(archive(bundle), file);
}
function comparePlantSources({ active, incoming, previousVersion = installedVersion(active) }) {
  const previousFiles = archiveEntries(archive(active));
  archiveEntries(archive(incoming));
  const current = plantSources(JSON.parse(readArchive(incoming, artworkFile).toString('utf8')));
  let previous;
  if (previousFiles.some((file) => file.path === artworkFile)) {
    previous = plantSources(JSON.parse(readArchive(active, artworkFile).toString('utf8')));
  } else {
    assert.ok(
      legacyArtworkVersions.has(previousVersion),
      `Missing artwork manifest for installed version ${previousVersion}`,
    );
    previous = legacyPlantSources;
  }
  // New species can add paintings. Every previously installed identity still
  // has to exist with the exact original bytes; additions never relax that check.
  const previousIds = new Set(previous.map((item) => item.id));
  exactFiles(
    'Plant source identities',
    current.filter((item) => previousIds.has(item.id)).map((item) => item.id),
    previous.map((item) => item.id),
  );
  const byId = new Map(previous.map((item) => [item.id, item]));
  return current.map(({ id, path: file }) => {
    const previousPath = byId.get(id)?.path ?? null;
    const bytes = readAsset(archive(incoming), file),
      hash = sha(bytes);
    if (previousPath)
      assert.equal(
        hash,
        sha(readAsset(archive(active), previousPath)),
        `Original plant changed since installed app: ${id}`,
      );
    return {
      id,
      path: file,
      previousPath,
      added: !previousPath,
      sha256: hash,
      bytes: bytes.length,
    };
  });
}
function parseArguments(args, projectRoot = root) {
  const result = {};
  for (let index = 0; index < args.length; index++) {
    const argument = args[index];
    if (['--check', '--deploy'].includes(argument)) {
      assert.ok(!result.mode, 'Choose exactly one mode: --check or --deploy');
      result.mode = argument;
      continue;
    }
    const match = /^(--version|--lifecycle)(?:=(.*))?$/.exec(argument);
    assert.ok(match, `Unknown argument: ${argument}`);
    const key = match[1].slice(2);
    assert.ok(!Object.hasOwn(result, key), `Duplicate argument: ${match[1]}`);
    const value = match[2] ?? args[++index];
    assert.ok(value && !value.startsWith('--'), `Missing value for ${match[1]}`);
    result[key] = value;
  }
  assert.ok(result.mode, 'Choose exactly one mode: --check or --deploy');
  result.version = result.version ?? readProjectVersion(projectRoot);
  pathsForVersion(projectRoot, result.version);
  if (result.lifecycle)
    assert.ok(path.isAbsolute(result.lifecycle), '--lifecycle must be an absolute path');
  return result;
}
function deploymentConfig(options, projectRoot = root) {
  const paths = pathsForVersion(projectRoot, options.version ?? readProjectVersion(projectRoot));
  return {
    ...paths,
    projectRoot,
    active: path.join(paths.activeRoot, 'mac-arm64/一小株.app'),
    incoming: path.join(paths.buildRoot, 'mac-arm64/一小株.app'),
    garden,
    lifecycle: options.lifecycle,
  };
}
function installedVersion(bundle, projectRoot = root) {
  const manifest = JSON.parse(readArchive(bundle, 'package.json').toString('utf8'));
  return pathsForVersion(projectRoot, manifest.version).version;
}
function validateBundle({
  incoming,
  active,
  lifecycle,
  activeRoot,
  buildRoot,
  projectRoot,
  version,
}) {
  for (const directory of [activeRoot, buildRoot]) {
    projectDirectory(directory, projectRoot);
    plainDirectory(path.join(directory, 'mac-arm64'));
  }
  for (const bundle of [active, incoming]) {
    plainDirectory(bundle);
    plainFile(archive(bundle));
  }
  if (lifecycle) {
    plainFile(lifecycle);
    fs.accessSync(lifecycle, fs.constants.X_OK);
  }
  const contents = inspectPackage({
    projectRoot,
    archive: archive(incoming),
    expectedVersion: version,
  });
  const previousVersion = installedVersion(active, projectRoot);
  const sourceChecks = contents.sourceFiles;
  for (const file of keyFiles)
    assert.ok(
      sourceChecks.some((item) => item.path === file),
      `Missing critical source: ${file}`,
    );
  const assetChecks = new Map(contents.assets.map((item) => [item.path, item]));
  const pots = potSources(readArtwork(projectRoot)).map(({ id, path: file }) => {
    const bytes = readAsset(archive(incoming), file);
    assert.ok(
      bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])),
      `Not a PNG: ${file}`,
    );
    return { ...assetChecks.get(file), id };
  });
  // Stable artwork IDs connect old and new paths; all original bytes must match.
  const originals = comparePlantSources({ active, incoming, previousVersion });
  const plist = path.join(incoming, 'Contents/Info.plist');
  const field = (key) =>
    execFileSync('/usr/bin/plutil', ['-extract', key, 'raw', '-o', '-', plist], {
      encoding: 'utf8',
    }).trim();
  assert.equal(field('CFBundleIdentifier'), 'local.bloom.companion', 'Unexpected app identity');
  assert.equal(field('LSUIElement'), 'true', 'New app must remain a menu-bar accessory');
  execFileSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', incoming], {
    stdio: 'pipe',
    timeout: 20000,
  });
  return {
    checkedAt: new Date().toISOString(),
    version,
    previousVersion,
    active,
    incoming,
    archiveSha256: sha(fs.readFileSync(archive(incoming))),
    sourceFiles: sourceChecks,
    runtimeAssets: contents.assets,
    paintedPots: pots,
    unchangedPlantSources: originals.filter((item) => !item.added),
    addedPlantSources: originals.filter((item) => item.added),
    signatureVerified: true,
  };
}
function readGarden(file) {
  plainFile(file);
  const bytes = fs.readFileSync(file),
    value = JSON.parse(bytes.toString('utf8'));
  assert.ok(Array.isArray(value.flowers), 'Expected current multi-plant garden schema');
  assert.ok(Array.isArray(value.book?.entries), 'Expected current flower-book schema');
  return { bytes, value, sha256: sha(bytes) };
}
function saveSummary(value) {
  return {
    version: value.version,
    plants: value.flowers.length,
    bookEntries: value.book.entries.length,
  };
}
function preservation(before, after) {
  // Older saves gain the explicit defaults for the newly added display controls.
  const comparableSettings = (settings) => ({ transparency: 0, facing: 'auto', ...settings });
  assert.equal(after.version, before.version, 'Garden schema changed');
  assert.equal(after.activeFlowerId, before.activeFlowerId, 'Active plant changed');
  assert.deepEqual(
    comparableSettings(after.settings),
    comparableSettings(before.settings),
    'Global settings changed',
  );
  assert.deepEqual(
    after.flowers.map((r) => r.id),
    before.flowers.map((r) => r.id),
    'Plant IDs/order changed',
  );
  for (const old of before.flowers) {
    const fresh = after.flowers.find((r) => r.id === old.id);
    for (const key of ['kind', 'name', 'planted', 'naming'])
      assert.deepEqual(fresh.flower[key], old.flower[key], `Plant ${key} changed: ${old.id}`);
    assert.deepEqual(
      comparableSettings(fresh.settings),
      comparableSettings(old.settings),
      `Plant settings changed: ${old.id}`,
    );
    assert.ok(fresh.flower.growth >= old.flower.growth, `Growth rolled back: ${old.id}`);
    assert.ok(
      fresh.flower.together >= old.flower.together,
      `Companion time rolled back: ${old.id}`,
    );
  }
  // Normal lifecycle events may be appended during a restart, never removed.
  for (const old of before.book.entries) {
    const fresh = after.book.entries.find((entry) => entry.id === old.id);
    assert.ok(fresh, `Flower-book entry lost: ${old.id}`);
    for (const event of old.events || [])
      assert.deepEqual(
        (fresh.events || []).find((item) => item.id === event.id),
        event,
        `Flower-book event changed or lost: ${event.id}`,
      );
  }
  const positionChanges = before.flowers
    .filter(
      (old) =>
        JSON.stringify(old.position) !==
        JSON.stringify(after.flowers.find((r) => r.id === old.id)?.position),
    )
    .map((r) => r.id);
  // Native visible-bounds clamping may legitimately adjust an edge placement.
  return { identitySettingsNamingGrowthBookPreserved: true, positionChanges };
}
function createDeploymentPaths(configuration, previousVersion) {
  const { projectRoot, releaseRoot } = configuration,
    backupRoot = pathsForVersion(projectRoot, previousVersion).backupRoot,
    deployments = path.join(releaseRoot, 'deployments');
  for (const directory of [backupRoot, deployments]) {
    fs.mkdirSync(directory, { recursive: true });
    projectDirectory(directory, projectRoot);
  }
  const backup = fs.mkdtempSync(path.join(backupRoot, `${Date.now()}-`)),
    journalPath = path.join(deployments, path.basename(backup) + '.json');
  fs.writeFileSync(journalPath, '', { flag: 'wx', mode: 0o600 });
  return { backup, journalPath };
}
function journal(report) {
  const target = report.journalPath,
    temporary = target + '.tmp';
  fs.writeFileSync(temporary, JSON.stringify(report, null, 2), { mode: 0o600 });
  fs.renameSync(temporary, target);
}
async function waitForRunning(lifecycle, active) {
  let lastError;
  for (let tries = 0; tries < 40; tries++) {
    try {
      return execFileSync(lifecycle, ['check', active], {
        encoding: 'utf8',
        stdio: 'pipe',
        timeout: 10000,
      }).trim();
    } catch (error) {
      lastError = error;
      await delay(250);
    }
  }
  throw Error(`Restarted app did not reach one accessory process: ${lastError?.message}`);
}
async function deploy(validation, configuration) {
  const { incoming, active, lifecycle, projectRoot, garden } = configuration;
  // Preflight is complete before the live app is asked to quit. No kill -9.
  execFileSync(lifecycle, ['quit', active], { stdio: 'inherit', timeout: 12000 });
  let report,
    oldMoved = false,
    newMoved = false;
  try {
    // Capture the latest save AFTER graceful quit flushed its final tick.
    const saved = readGarden(garden),
      previousVersion = installedVersion(active, projectRoot);
    assert.equal(
      previousVersion,
      validation.previousVersion,
      'Installed app changed after preflight',
    );
    const { backup, journalPath } = createDeploymentPaths(configuration, previousVersion);
    const savedCopy = path.join(backup, 'garden.json');
    fs.writeFileSync(savedCopy, saved.bytes, { flag: 'wx', mode: 0o600 });
    assert.equal(
      sha(fs.readFileSync(savedCopy)),
      saved.sha256,
      'Garden backup verification failed',
    );
    report = {
      status: 'backed-up',
      version: configuration.version,
      previousVersion,
      startedAt: new Date().toISOString(),
      active,
      incoming,
      backup,
      journalPath,
      garden,
      gardenBackup: savedCopy,
      gardenSha256: saved.sha256,
      gardenBefore: saveSummary(saved.value),
      validation,
      rollback: {
        oldApp: path.join(backup, '一小株.app'),
        rejectedApp: path.join(backup, 'rejected-new.app'),
        gardenIsNeverAutomaticallyOverwritten: true,
      },
    };
    journal(report);
    fs.renameSync(active, report.rollback.oldApp);
    oldMoved = true;
    report.status = 'old-app-backed-up';
    journal(report);
    fs.renameSync(incoming, active);
    newMoved = true;
    report.status = 'new-app-installed';
    journal(report);
    assert.equal(
      sha(fs.readFileSync(archive(active))),
      validation.archiveSha256,
      'Installed archive changed during swap',
    );
    execFileSync('/usr/bin/open', ['-a', active], { stdio: 'inherit', timeout: 15000 });
    report.running = await waitForRunning(lifecycle, active);
    await delay(1500);
    const after = readGarden(garden);
    report.preservation = preservation(saved.value, after.value);
    report.gardenAfter = saveSummary(after.value);
    report.status = 'deployed';
    report.completedAt = new Date().toISOString();
    journal(report);
    console.log(
      JSON.stringify(
        {
          status: report.status,
          active,
          backup,
          report: report.journalPath,
          preservation: report.preservation,
        },
        null,
        2,
      ),
    );
    return report;
  } catch (error) {
    if (report) {
      report.failure = String(error.stack || error);
      report.status = 'deployment-failed';
      try {
        journal(report);
      } catch (journalError) {
        console.error(
          'Could not update deployment journal; continuing app rollback.',
          journalError,
        );
      }
    }
    try {
      // Keep both bundles and the newest save; rollback never deletes data.
      if (newMoved) {
        execFileSync(lifecycle, ['quit', active], { stdio: 'inherit', timeout: 12000 });
        fs.renameSync(active, report.rollback.rejectedApp);
      }
      if (oldMoved) fs.renameSync(report.rollback.oldApp, active);
      execFileSync('/usr/bin/open', ['-a', active], { stdio: 'inherit', timeout: 15000 });
      const running = await waitForRunning(lifecycle, active);
      if (report) {
        report.status = 'rolled-back';
        report.rollbackRunning = running;
        journal(report);
      }
    } catch (rollbackError) {
      if (report) {
        report.status = 'rollback-needs-attention';
        report.rollbackFailure = String(rollbackError.stack || rollbackError);
        journal(report);
      }
      console.error(
        'Automatic app rollback needs attention. Preserve all paths; do not overwrite garden.json.',
        rollbackError,
      );
    }
    throw error;
  }
}
function ensureLifecycle(configuration, run = execFileSync) {
  if (configuration.lifecycle) {
    plainFile(configuration.lifecycle);
    fs.accessSync(configuration.lifecycle, fs.constants.X_OK);
    return configuration.lifecycle;
  }
  const { projectRoot } = configuration,
    source = path.join(projectRoot, 'scripts/deploy/mac-lifecycle.swift'),
    tools = path.join(projectRoot, 'artifacts/tools'),
    executable = path.join(tools, 'mac-lifecycle'),
    metadata = path.join(tools, 'mac-lifecycle.json');
  plainFile(source);
  const sourceSha256 = sha(fs.readFileSync(source));
  fs.mkdirSync(tools, { recursive: true });
  projectDirectory(tools, projectRoot);
  if (fs.existsSync(executable) && fs.existsSync(metadata)) {
    plainFile(executable);
    plainFile(metadata);
    const saved = JSON.parse(fs.readFileSync(metadata, 'utf8'));
    if (
      saved.sourceSha256 === sourceSha256 &&
      saved.executableSha256 === sha(fs.readFileSync(executable))
    ) {
      fs.accessSync(executable, fs.constants.X_OK);
      return executable;
    }
  }
  const temporary = fs.mkdtempSync(path.join(tools, '.mac-lifecycle-'));
  try {
    const output = path.join(temporary, 'mac-lifecycle');
    run('/usr/bin/xcrun', ['swiftc', source, '-o', output], { stdio: 'inherit', timeout: 60000 });
    plainFile(output);
    fs.chmodSync(output, 0o755);
    const record = { sourceSha256, executableSha256: sha(fs.readFileSync(output)) },
      recordFile = path.join(temporary, 'mac-lifecycle.json');
    fs.writeFileSync(recordFile, JSON.stringify(record, null, 2), { flag: 'wx', mode: 0o600 });
    fs.renameSync(output, executable);
    fs.renameSync(recordFile, metadata);
    return executable;
  } finally {
    fs.rmSync(temporary, { recursive: true, force: true });
  }
}

async function main(
  args = process.argv.slice(2),
  {
    projectRoot = root,
    validate = validateBundle,
    deployApplication = deploy,
    log = console.log,
  } = {},
) {
  const options = parseArguments(args, projectRoot);
  const configuration = deploymentConfig(options, projectRoot);
  const { incoming, active } = configuration;
  const validation = validate(configuration);
  const { mode } = options;
  if (mode === '--check') {
    log(
      JSON.stringify(
        {
          status: 'preflight-passed',
          version: configuration.version,
          previousVersion: validation.previousVersion,
          sourceFiles: validation.sourceFiles.length,
          pots: validation.paintedPots.length,
          unchangedPlantSources: validation.unchangedPlantSources.length,
          archiveSha256: validation.archiveSha256,
          active,
          incoming,
        },
        null,
        2,
      ),
    );
    return;
  }
  // A check does not compile tools or ask the live application to quit.
  // Compilation/override validation completes before the deployment swap.
  configuration.lifecycle = ensureLifecycle(configuration);
  await deployApplication(validation, configuration);
}
if (require.main === module)
  main().catch((error) => {
    console.error(error.stack || error);
    process.exitCode = 1;
  });
module.exports = {
  parseArguments,
  deploymentConfig,
  validateBundle,
  comparePlantSources,
  preservation,
  installedVersion,
  createDeploymentPaths,
  journal,
  ensureLifecycle,
  main,
  potFiles,
  originalPlantFiles,
};
