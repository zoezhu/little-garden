#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { pathsForVersion, readProjectVersion } = require('../lib/release-paths.cjs');

const platformFlags = {
  '--mac': 'darwin',
  '--macos': 'darwin',
  '-m': 'darwin',
  '-o': 'darwin',
  '--win': 'win32',
  '--windows': 'win32',
  '-w': 'win32',
  '--linux': 'linux',
  '-l': 'linux',
};
const architectureFlags = new Set(['x64', 'ia32', 'armv7l', 'arm64', 'universal']);

function validateArguments(args) {
  for (const argument of args) {
    if (typeof argument !== 'string') throw new Error('Builder arguments must be strings.');
    const key = argument.split('=', 1)[0];
    if (/^--?(?:config|c)\.extraMetadata\.version(?:\.|$)/.test(key)) {
      throw new Error(`Application version must come from package.json: ${argument}`);
    }
    if (
      argument === '--' ||
      /^--?(?:config|c)\.directories(?:\.|$)/.test(key) ||
      ['--output', '--projectDir', '--project-dir', '--project'].includes(key)
    ) {
      throw new Error(`The versioned build controls its project and output paths: ${argument}`);
    }
  }
}

function directoryBuild(args) {
  let directory = false;
  args.forEach((argument, index) => {
    if (argument === '--dir') directory = args[index + 1] !== 'false';
    else if (argument === '--dir=true') directory = true;
    else if (argument === '--dir=false' || argument === '--no-dir') directory = false;
  });
  return directory;
}

function localElectronDistribution(projectRoot, args, runtime) {
  const platforms = new Set();
  const architectures = new Set();
  for (const argument of args) {
    const [key, value] = argument.split('=');
    // A supplied configuration may choose another Electron version or target architecture.
    if (/^--?(?:config|c)(?:\.|$)/.test(key)) return null;
    if (platformFlags[key]) platforms.add(platformFlags[key]);
    if (/^-[mowl]{2,}$/.test(key)) {
      for (const flag of key.slice(1)) platforms.add(platformFlags[`-${flag}`]);
    }
    if (architectureFlags.has(key.slice(2)) && key.startsWith('--') && value !== 'false') {
      architectures.add(key.slice(2));
    }
    const targetArchitecture = argument.match(/:([a-z0-9]+)$/)?.[1];
    if (targetArchitecture) architectures.add(targetArchitecture);
  }
  if ([...platforms].some((platform) => platform !== runtime.platform)) return null;
  if ([...architectures].some((architecture) => architecture !== runtime.arch)) return null;

  const manifest = JSON.parse(fs.readFileSync(path.join(projectRoot, 'package.json'), 'utf8'));
  if (manifest.build?.electronDist || manifest.build?.electronVersion) return null;
  const platformKey = { darwin: 'mac', win32: 'win', linux: 'linux' }[runtime.platform];
  const targets = manifest.build?.[platformKey]?.target;
  // Object targets can select architectures independently of the CLI.
  if (targets && typeof targets === 'object' && !Array.isArray(targets)) return null;
  if (Array.isArray(targets) && targets.some((target) => typeof target !== 'string')) return null;

  const executable = {
    darwin: path.join('Electron.app', 'Contents', 'MacOS', 'Electron'),
    win32: 'electron.exe',
    linux: 'electron',
  }[runtime.platform];
  const distribution = path.join(projectRoot, 'node_modules', 'electron', 'dist');
  return executable && fs.existsSync(path.join(distribution, executable)) ? distribution : null;
}

function buildPlan(projectRoot, args, runtime = process) {
  validateArguments(args);
  const root = path.resolve(projectRoot);
  const paths = pathsForVersion(root, readProjectVersion(root));
  const cli = path.join(root, 'node_modules', 'electron-builder', 'cli.js');
  if (!fs.existsSync(cli)) throw new Error('Local electron-builder is missing. Run npm install.');
  const outputRoot = directoryBuild(args) ? paths.buildRoot : paths.releaseRoot;
  const stageRoot = path.join(paths.buildRoot, 'protected-app');
  const prepackaged = args.some((argument) => /^--prepackaged(?:=|$)/.test(argument));
  const builderArgs = [cli, ...args];
  if (!prepackaged) builderArgs.push(`--config.directories.app=${stageRoot}`);
  builderArgs.push(`--config.directories.output=${outputRoot}`);
  const electronDist = localElectronDistribution(root, args, runtime);
  if (electronDist) builderArgs.push(`--config.electronDist=${electronDist}`);
  return {
    command: runtime.execPath,
    args: builderArgs,
    cwd: root,
    outputRoot,
    stageRoot,
    prepackaged,
  };
}

function main(args = process.argv.slice(2)) {
  const plan = buildPlan(path.resolve(__dirname, '../..'), args);
  if (!plan.prepackaged) {
    const { stageRelease } = require('./protect-release.cjs');
    const { receipt } = stageRelease(plan.cwd);
    const encrypted = receipt.assets.filter((asset) => asset.path !== asset.packagedPath).length;
    console.log(`Prepared protected v${receipt.version}: ${encrypted} encrypted assets.`);
  }
  const result = spawnSync(plan.command, plan.args, { cwd: plan.cwd, stdio: 'inherit' });
  if (result.error) throw result.error;
  if (result.signal) throw new Error(`electron-builder stopped by ${result.signal}`);
  return result.status ?? 1;
}

if (require.main === module) {
  try {
    process.exitCode = main();
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

module.exports = { buildPlan, main };
