const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const {
  pathsForVersion,
  readProjectVersion,
  qaDirectory,
} = require('../../scripts/lib/release-paths.cjs');
const { buildPlan } = require('../../scripts/build/package.cjs');

const runtime = { platform: 'darwin', arch: 'arm64', execPath: '/test/node' };

function project(t, version = '1.0.0') {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bloom-release-paths-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ version }));
  const builder = path.join(root, 'node_modules', 'electron-builder');
  fs.mkdirSync(builder, { recursive: true });
  fs.writeFileSync(path.join(builder, 'cli.js'), 'throw new Error("Do not execute this stub");');
  return root;
}

function localElectron(root, platform = 'darwin') {
  const executable = {
    darwin: ['Electron.app', 'Contents', 'MacOS', 'Electron'],
    win32: ['electron.exe'],
    linux: ['electron'],
  }[platform];
  const dist = path.join(root, 'node_modules', 'electron', 'dist');
  const binary = path.join(dist, ...executable);
  fs.mkdirSync(path.dirname(binary), { recursive: true });
  fs.writeFileSync(binary, 'test fixture');
  return dist;
}

test('versioned artifact directories are separate while the active application path stays fixed', () => {
  const root = path.resolve('release-path-test-project');
  const first = pathsForVersion(root, '1.0.0');
  const next = pathsForVersion(root, '1.1.0-beta.2');
  assert.deepEqual(first, {
    version: '1.0.0',
    tag: 'v1.0.0',
    activeRoot: path.join(root, 'release'),
    buildRoot: path.join(root, 'artifacts', 'builds', 'v1.0.0'),
    releaseRoot: path.join(root, 'artifacts', 'releases', 'v1.0.0'),
    backupRoot: path.join(root, 'artifacts', 'backups', 'v1.0.0'),
    qaRoot: path.join(root, 'artifacts', 'qa', 'v1.0.0'),
  });
  assert.equal(next.activeRoot, first.activeRoot);
  for (const key of ['buildRoot', 'releaseRoot', 'backupRoot', 'qaRoot']) {
    assert.notEqual(next[key], first[key]);
    assert.equal(path.basename(next[key]), 'v1.1.0-beta.2');
  }
});

test('only strict semantic versions can become artifact path segments', () => {
  for (const version of ['0.0.0', '1.0.0-rc.1', '1.0.0-alpha-1', '1.0.0+build.007']) {
    assert.equal(pathsForVersion('.', version).version, version);
  }
  for (const version of [
    undefined,
    null,
    1,
    '',
    '1.0',
    'v1.0.0',
    '01.0.0',
    '1.0.0-01',
    '1.0.0-',
    '1.0.0+',
    '1.0.0-alpha..1',
    ' 1.0.0',
    '1.0.0\n',
    '../1.0.0',
    '/1.0.0',
    'C:\\1.0.0',
    '1.0.0/extra',
    '1.0.0\\extra',
  ]) {
    assert.throws(() => pathsForVersion('.', version), /Invalid release version/);
  }
});

test('the project manifest is the version source and invalid manifest versions are rejected', (t) => {
  const root = project(t, '2.0.0-rc.3');
  assert.equal(readProjectVersion(root), '2.0.0-rc.3');
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ version: '../escape' }));
  assert.throws(() => readProjectVersion(root), /Invalid release version/);
});

test('QA outputs follow the project version and cannot escape its artifact directory', (t) => {
  const root = project(t, '1.2.0-rc.1');
  const qaRoot = path.join(root, 'artifacts', 'qa', 'v1.2.0-rc.1');
  assert.equal(qaDirectory(root), qaRoot);
  assert.equal(
    qaDirectory(root, 'production-art', 'frames/01.png'),
    path.join(qaRoot, 'production-art', 'frames', '01.png'),
  );
  for (const part of [
    null,
    '../escape',
    'frames/../../escape',
    '/tmp/escape',
    'C:\\escape',
    'C:/escape',
    '\\escape',
    'file\0.png',
  ]) {
    assert.throws(() => qaDirectory(root, part), /Invalid QA path segment/);
  }
});

test('directory builds and distribution builds use separate version paths and the local CLI', (t) => {
  const root = project(t);
  const packed = buildPlan(root, ['--dir'], runtime);
  const zipped = buildPlan(root, ['--mac', 'zip', '--arm64'], runtime);
  assert.equal(packed.command, runtime.execPath);
  assert.equal(packed.cwd, root);
  assert.deepEqual(packed.args, [
    path.join(root, 'node_modules', 'electron-builder', 'cli.js'),
    '--dir',
    `--config.directories.app=${path.join(root, 'artifacts', 'builds', 'v1.0.0', 'protected-app')}`,
    `--config.directories.output=${path.join(root, 'artifacts', 'builds', 'v1.0.0')}`,
  ]);
  assert.equal(zipped.outputRoot, path.join(root, 'artifacts', 'releases', 'v1.0.0'));
  assert.deepEqual(zipped.args.slice(1, 4), ['--mac', 'zip', '--arm64']);
  for (const args of [['--dir=false'], ['--dir', 'false'], ['--dir', '--no-dir']]) {
    assert.equal(buildPlan(root, args, runtime).outputRoot, zipped.outputRoot);
  }
});

test('callers cannot replace the project or output directory', (t) => {
  const root = project(t);
  for (const args of [
    ['--config.directories.output=elsewhere'],
    ['-c.directories.output', 'elsewhere'],
    ['--config.directories', 'elsewhere'],
    ['--output=elsewhere'],
    ['--projectDir', 'elsewhere'],
    ['--project=elsewhere'],
    ['--', '--dir'],
  ]) {
    assert.throws(() => buildPlan(root, args, runtime), /controls its project and output paths/);
  }
  const config = buildPlan(root, ['--config', 'custom.yml', '--mac', 'zip'], runtime);
  assert.equal(config.args.at(-1), `--config.directories.output=${config.outputRoot}`);
  for (const args of [
    ['-c.extraMetadata.version=9.0.0'],
    ['--config.extraMetadata.version', '9.0.0'],
  ]) {
    assert.throws(() => buildPlan(root, args, runtime), /version must come from package.json/);
  }
});

test('local Electron is reused only for compatible platform and architecture requests', (t) => {
  const root = project(t);
  const dist = localElectron(root);
  for (const args of [['--dir'], ['--mac', 'zip', '--arm64'], ['-m', 'zip:arm64']]) {
    assert.ok(buildPlan(root, args, runtime).args.includes(`--config.electronDist=${dist}`));
  }
  for (const args of [
    ['--win', 'portable'],
    ['-mwl'],
    ['--mac', '--x64'],
    ['--mac', 'zip:x64'],
    ['--mac', '--universal'],
    ['--config', 'custom.yml'],
    ['--config.electronVersion=99.0.0'],
    ['--config.electronDist=custom'],
  ]) {
    assert.ok(!buildPlan(root, args, runtime).args.includes(`--config.electronDist=${dist}`));
  }
  fs.writeFileSync(
    path.join(root, 'package.json'),
    JSON.stringify({
      version: '1.0.0',
      build: { mac: { target: [{ target: 'zip', arch: ['x64'] }] } },
    }),
  );
  assert.ok(!buildPlan(root, ['--mac'], runtime).args.includes(`--config.electronDist=${dist}`));
});

test('no installed Electron is required to prepare a build, but the builder must exist', (t) => {
  const root = project(t);
  assert.equal(buildPlan(root, ['--dir'], runtime).args.length, 4);
  fs.rmSync(path.join(root, 'node_modules', 'electron-builder', 'cli.js'));
  assert.throws(() => buildPlan(root, ['--dir'], runtime), /Local electron-builder is missing/);
});

test('prepackaged distribution reuses the tested application without regenerating its staging', (t) => {
  const root = project(t);
  for (const args of [
    ['--mac', 'zip', '--prepackaged', '/tested/flower.app'],
    ['--mac', 'zip', '--prepackaged=/tested/flower.app'],
  ]) {
    const plan = buildPlan(root, args, runtime);
    assert.equal(plan.prepackaged, true);
    assert.ok(!plan.args.some((argument) => argument.startsWith('--config.directories.app=')));
    assert.equal(fs.existsSync(plan.stageRoot), false);
  }
});
