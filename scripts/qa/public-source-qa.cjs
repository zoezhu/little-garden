const path = require('node:path');
const { execFileSync } = require('node:child_process');

// Only these deliberately published presentation assets belong in the source repository.
const publicImages = new Set([
  'assets/icons/app.icns',
  'assets/icons/app.ico',
  'assets/icons/app.png',
  'assets/icons/app.svg',
  'assets/icons/tray.png',
  'docs/images/flower-cluster.png',
]);
const privateDirectories = [
  'assets/plants/',
  'assets/pots/',
  'assets/previews/',
  'test/fixtures/visual/continuous-v1/',
];
const artworkOrArchive =
  /\.(?:png|jpe?g|webp|avif|gif|bmp|tiff?|heic|svg|icns|ico|mp4|mov|webm|mkv|avi|psd|psb|kra|xcf|aseprite|ai|eps|zip|tar|tgz|gz|7z|rar|dmg|asar)$/i;
const privateKey = /\.(?:pem|key|p12|pfx|ppk)$/i;

function inspectTrackedPaths(files) {
  return [...new Set(files)].sort().flatMap((file) => {
    let reason;
    const name = path.posix.basename(file);
    if (
      privateKey.test(file) ||
      /^(?:id_rsa|id_dsa|id_ecdsa|id_ed25519)$/.test(name) ||
      /^plant-library-(?:(?:content|source|signing)-)?key\.cjs$/.test(name)
    ) {
      reason = 'Private key material must remain outside public Git.';
    } else if (privateDirectories.some((directory) => file.startsWith(directory))) {
      reason = 'Original artwork and visual references must remain outside public Git.';
    } else if (artworkOrArchive.test(file) && !publicImages.has(file)) {
      reason = 'Media or archive is not an approved public presentation asset.';
    }
    return reason ? [{ path: file, reason }] : [];
  });
}

function main(args = process.argv.slice(2)) {
  if (args.length) throw Error('Usage: node scripts/qa/public-source-qa.cjs');
  const root = path.resolve(__dirname, '../..');
  const files = execFileSync('git', ['ls-files', '--cached', '-z'], {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
  })
    .split('\0')
    .filter(Boolean);
  const violations = inspectTrackedPaths(files);
  if (violations.length) {
    throw Error(
      `Public source check failed:\n${violations
        .map((entry) => `- ${JSON.stringify(entry.path)}: ${entry.reason}`)
        .join('\n')}\nRemove these files from the Git index while keeping your local originals.`,
    );
  }
  console.log(`Public source check passed: ${files.length} tracked paths.`);
  return { checked: files.length };
}

if (require.main === module) {
  try {
    main();
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

module.exports = { inspectTrackedPaths, main };
