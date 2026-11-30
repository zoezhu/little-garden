const fs = require('node:fs');
const path = require('node:path');

const number = '(?:0|[1-9][0-9]*)';
const prerelease = '(?:0|[1-9][0-9]*|[0-9A-Za-z-]*[A-Za-z-][0-9A-Za-z-]*)';
const versionPattern = new RegExp(
  `^${number}\\.${number}\\.${number}(?:-${prerelease}(?:\\.${prerelease})*)?(?:\\+[0-9A-Za-z-]+(?:\\.[0-9A-Za-z-]+)*)?$`,
);

function validateVersion(version) {
  if (typeof version !== 'string' || version !== version.trim() || !versionPattern.test(version)) {
    throw new Error(`Invalid release version: ${JSON.stringify(version)}`);
  }
  return version;
}

function pathsForVersion(projectRoot, version) {
  validateVersion(version);
  const root = path.resolve(projectRoot);
  const tag = `v${version}`;
  const artifacts = path.join(root, 'artifacts');
  return {
    version,
    tag,
    activeRoot: path.join(root, 'release'),
    buildRoot: path.join(artifacts, 'builds', tag),
    releaseRoot: path.join(artifacts, 'releases', tag),
    backupRoot: path.join(artifacts, 'backups', tag),
    qaRoot: path.join(artifacts, 'qa', tag),
  };
}

function readProjectVersion(projectRoot) {
  const manifest = JSON.parse(fs.readFileSync(path.join(projectRoot, 'package.json'), 'utf8'));
  return validateVersion(manifest.version);
}

function qaDirectory(projectRoot, ...parts) {
  for (const part of parts) {
    if (
      typeof part !== 'string' ||
      part.includes('\\') ||
      part.includes('\0') ||
      path.posix.isAbsolute(part) ||
      path.win32.isAbsolute(part) ||
      part.split('/').includes('..')
    ) {
      throw new Error(`Invalid QA path segment: ${JSON.stringify(part)}`);
    }
  }
  return path.join(pathsForVersion(projectRoot, readProjectVersion(projectRoot)).qaRoot, ...parts);
}

module.exports = { pathsForVersion, readProjectVersion, qaDirectory };
