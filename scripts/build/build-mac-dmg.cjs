// Build and verify a read-only macOS installer without launching or deploying it.
// node scripts/build/build-mac-dmg.cjs [--app=/absolute/path/to/一小株.app]
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const { pathsForVersion, readProjectVersion } = require('../lib/release-paths.cjs');
const { readArchiveFile } = require('../lib/package-inspection.cjs');

const root = path.resolve(__dirname, '../..');
const archive = (bundle) => path.join(bundle, 'Contents/Resources/app.asar');
const sha = (file) => createHash('sha256').update(fs.readFileSync(file)).digest('hex');

function regular(file, directory = false) {
  const stat = fs.lstatSync(file);
  assert.ok(
    !stat.isSymbolicLink() && (directory ? stat.isDirectory() : stat.isFile()),
    `Expected a regular ${directory ? 'directory' : 'file'}: ${file}`,
  );
}
function projectDirectory(directory, projectRoot) {
  const relative = path.relative(projectRoot, directory);
  assert.ok(relative && !relative.startsWith('..') && !path.isAbsolute(relative));
  // Check each parent before creating children: a symlink must not redirect a build.
  let current = projectRoot;
  for (const part of relative.split(path.sep)) {
    current = path.join(current, part);
    if (!fs.existsSync(current)) fs.mkdirSync(current);
    regular(current, true);
    assert.equal(fs.realpathSync(current), current, `Build directory escapes project: ${current}`);
  }
}
function parseArguments(args) {
  if (!args.length) return {};
  if (args.length !== 1 || !args[0].startsWith('--app='))
    throw Error('Usage: build-mac-dmg.cjs [--app=/absolute/path/to/application.app]');
  const appPath = args[0].slice('--app='.length);
  assert.ok(path.isAbsolute(appPath), '--app must be an absolute path');
  return { appPath };
}

function buildMacDmg({
  projectRoot = root,
  appPath,
  platform = process.platform,
  run = execFileSync,
  progress = () => {},
} = {}) {
  assert.equal(platform, 'darwin', 'DMG creation requires macOS');
  projectRoot = fs.realpathSync(projectRoot);
  const version = readProjectVersion(projectRoot),
    paths = pathsForVersion(projectRoot, version),
    manifest = JSON.parse(fs.readFileSync(path.join(projectRoot, 'package.json'), 'utf8')),
    productName = manifest.build?.productName || manifest.name;
  assert.ok(
    typeof productName === 'string' &&
      productName.trim() &&
      !/[\\/]/.test(productName) &&
      !productName.includes('\0'),
    'Invalid application name',
  );
  if (appPath !== undefined) assert.ok(path.isAbsolute(appPath), '--app must be an absolute path');
  appPath ||= path.join(paths.buildRoot, 'mac-arm64', productName + '.app');
  regular(appPath, true);
  regular(archive(appPath));
  const packagedVersion = JSON.parse(readArchiveFile(archive(appPath), 'package.json')).version;
  assert.equal(packagedVersion, version, 'Application and release versions must match');
  const execute = (file, args, timeout = 30000) =>
    run(file, args, { encoding: 'utf8', timeout, maxBuffer: 4 * 1024 * 1024 });
  const executable = execute('/usr/bin/plutil', [
    '-extract',
    'CFBundleExecutable',
    'raw',
    '-o',
    '-',
    path.join(appPath, 'Contents/Info.plist'),
  ]).trim();
  assert.ok(executable && path.basename(executable) === executable);
  assert.equal(
    execute('/usr/bin/lipo', ['-archs', path.join(appPath, 'Contents/MacOS', executable)]).trim(),
    'arm64',
    'The mac-arm64 installer requires a single arm64 application',
  );
  execute('/usr/bin/codesign', ['--verify', '--deep', '--strict', appPath]);
  const inputHash = sha(archive(appPath));
  projectDirectory(paths.releaseRoot, projectRoot);
  const output = path.join(paths.releaseRoot, `${productName}-${version}-mac-arm64.dmg`);
  if (fs.existsSync(output)) regular(output);
  const work = fs.mkdtempSync(path.join(paths.releaseRoot, '.dmg-build-')),
    stage = path.join(work, 'contents'),
    mount = path.join(work, 'mounted'),
    pending = path.join(work, 'installer.dmg'),
    stagedApp = path.join(stage, productName + '.app');
  fs.mkdirSync(stage);
  fs.mkdirSync(mount);
  let attached = false;
  const mounted = () => fs.existsSync(mount) && fs.statSync(mount).dev !== fs.statSync(work).dev;
  function detach() {
    try {
      execute('/usr/bin/hdiutil', ['detach', mount]);
    } catch {
      execute('/usr/bin/hdiutil', ['detach', '-force', mount]);
    }
    attached = false;
  }
  try {
    progress('Copying the signed application into an isolated installer directory.');
    execute('/usr/bin/ditto', ['--rsrc', '--extattr', appPath, stagedApp], 120000);
    assert.equal(sha(archive(stagedApp)), inputHash, 'Staging changed the application archive');
    fs.symlinkSync('/Applications', path.join(stage, 'Applications'), 'dir');
    progress('Creating the high-compression ULMO disk image.');
    execute(
      '/usr/bin/hdiutil',
      [
        'create',
        '-srcfolder',
        stage,
        '-volname',
        `${productName} ${version}`,
        '-fs',
        'HFS+',
        '-format',
        'ULMO',
        '-nospotlight',
        pending,
      ],
      15 * 60000,
    );
    regular(pending);
    progress('Verifying checksums, read-only mounting and the signed application.');
    execute('/usr/bin/hdiutil', ['verify', pending], 120000);
    execute('/usr/bin/hdiutil', [
      'attach',
      '-readonly',
      '-nobrowse',
      '-noautoopen',
      '-mountpoint',
      mount,
      pending,
    ]);
    attached = true;
    const mountedApp = path.join(mount, productName + '.app');
    regular(mountedApp, true);
    assert.equal(fs.readlinkSync(path.join(mount, 'Applications')), '/Applications');
    execute('/usr/bin/codesign', ['--verify', '--deep', '--strict', mountedApp]);
    assert.equal(sha(archive(mountedApp)), inputHash, 'Mounted application archive differs');
    assert.equal(sha(archive(appPath)), inputHash, 'Input application changed during the build');
    detach();
    const result = {
      passed: true,
      version,
      format: 'ULMO',
      sourceApplication: appPath,
      image: output,
      bytes: fs.statSync(pending).size,
      sha256: sha(pending),
      archiveSha256: inputHash,
      imageVerified: true,
      readOnlyMountVerified: true,
      mountedSignatureVerified: true,
    };
    // Only a completely verified, detached image replaces a previous installer.
    fs.renameSync(pending, output);
    return result;
  } finally {
    // A failed attach can still leave a volume. Never recurse into a mounted image.
    if (attached || mounted()) detach();
    assert.equal(path.dirname(work), paths.releaseRoot);
    assert.ok(path.basename(work).startsWith('.dmg-build-'));
    regular(work, true);
    assert.equal(fs.realpathSync(work), work);
    assert.ok(!mounted(), 'Installer is still mounted');
    fs.rmSync(work, { recursive: true });
  }
}

function main(args = process.argv.slice(2)) {
  const result = buildMacDmg({ ...parseArguments(args), progress: console.log });
  console.log(JSON.stringify(result, null, 2));
  return result;
}
if (require.main === module) {
  try {
    main();
  } catch (error) {
    console.error(error.stack || error);
    process.exitCode = 1;
  }
}
module.exports = { parseArguments, buildMacDmg, main };
