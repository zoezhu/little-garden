const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { gzipSync } = require('node:zlib');
const esbuild = require('esbuild');
const JavaScriptObfuscator = require('javascript-obfuscator');
const { readArtwork, runtimeAssets } = require('../lib/artwork-files.cjs');
const { pathsForVersion, readProjectVersion } = require('../lib/release-paths.cjs');

const protectionModule = 'src/data/asset-protection.js';
const obfuscationOptions = {
  target: 'browser-no-eval',
  compact: true,
  controlFlowFlattening: false,
  deadCodeInjection: false,
  debugProtection: false,
  disableConsoleOutput: false,
  identifierNamesGenerator: 'hexadecimal',
  renameGlobals: false,
  renameProperties: false,
  selfDefending: false,
  simplify: true,
  sourceMap: false,
  splitStrings: false,
  stringArray: false,
  transformObjectKeys: false,
  unicodeEscapeSequence: false,
};

function sha256(bytes) {
  return crypto.createHash('sha256').update(bytes).digest('hex');
}

function protectionPaths(projectRoot) {
  const version = readProjectVersion(projectRoot);
  const { buildRoot } = pathsForVersion(projectRoot, version);
  return {
    version,
    stageRoot: path.join(buildRoot, 'protected-app'),
    receiptFile: path.join(buildRoot, 'protection-manifest.json'),
  };
}

function sourceFiles(root, relative = 'src') {
  return fs
    .readdirSync(path.join(root, relative), { withFileTypes: true })
    .flatMap((entry) => {
      const file = `${relative}/${entry.name}`;
      if (entry.isDirectory()) return sourceFiles(root, file);
      if (!entry.isFile()) throw Error(`Release source must be a regular file: ${file}`);
      return [file];
    })
    .sort();
}

function writeFile(root, relative, bytes) {
  const file = path.join(root, relative);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, bytes);
}

function encryptAsset(bytes, key, logicalPath) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  // Bind a ciphertext to its logical artwork path, so swapping two assets also fails authentication.
  cipher.setAAD(Buffer.from(logicalPath));
  const encrypted = Buffer.concat([cipher.update(bytes), cipher.final()]);
  return Buffer.concat([iv, encrypted, cipher.getAuthTag()]);
}

function transformJavaScript(source, file) {
  const minified = esbuild.transformSync(source, {
    format: file.endsWith('.cjs') ? 'cjs' : 'esm',
    loader: 'js',
    // Preserve Electron's JSON import attributes rather than downleveling them away.
    target: 'esnext',
    minify: true,
    legalComments: 'none',
    sourcemap: false,
    sourcefile: file,
  }).code;
  const options = { ...obfuscationOptions };
  if ([protectionModule, 'src/data/plant-library-key.cjs'].includes(file)) {
    // These small configurations are decoded once; animation modules avoid string-array overhead.
    Object.assign(options, {
      stringArray: true,
      stringArrayEncoding: ['base64'],
      stringArrayThreshold: 1,
      stringArrayRotate: false,
      stringArrayShuffle: true,
    });
  }
  return Buffer.from(`${JavaScriptObfuscator.obfuscate(minified, options).getObfuscatedCode()}\n`);
}

function stageRelease(projectRoot) {
  const root = path.resolve(projectRoot);
  const paths = protectionPaths(root);
  const license = path.join(root, 'LICENSE');
  if (!fs.lstatSync(license).isFile()) throw Error('Release LICENSE must be a regular file');
  const files = ['LICENSE', ...sourceFiles(root)];
  if (!files.includes(protectionModule))
    throw Error(`Missing runtime asset loader: ${protectionModule}`);
  const artwork = readArtwork(root);
  const publicAssets = new Set(Object.values(artwork.icons));
  const key = crypto.randomBytes(32);
  const configuration = { version: 1, key: key.toString('base64'), assets: {} };
  const receipt = {
    version: paths.version,
    format: 1,
    sourceFiles: [],
    assets: [],
    packageSha256: null,
  };
  fs.mkdirSync(path.dirname(paths.stageRoot), { recursive: true });
  const temporary = fs.mkdtempSync(`${paths.stageRoot}-`);
  try {
    for (const logicalPath of runtimeAssets(artwork)) {
      const originalFile = path.join(root, logicalPath);
      if (!fs.lstatSync(originalFile).isFile())
        throw Error(`Release asset must be a regular file: ${logicalPath}`);
      const original = fs.readFileSync(originalFile);
      const protectedAsset = !publicAssets.has(logicalPath);
      // Compress before encryption: encrypted bytes cannot benefit from the
      // installer's compression. Keep the exact original file recoverable.
      const compressed = protectedAsset ? gzipSync(original, { level: 9 }) : original;
      const compression = compressed.length < original.length ? 'gzip' : undefined;
      const plaintext = compression ? compressed : original;
      const packagedPath = protectedAsset
        ? `assets/protected/${crypto.randomBytes(16).toString('hex')}.bin`
        : logicalPath;
      const packaged = protectedAsset ? encryptAsset(plaintext, key, logicalPath) : original;
      if (protectedAsset) {
        const mime = { '.png': 'image/png', '.mp4': 'video/mp4' }[path.extname(logicalPath)];
        if (!mime) throw Error(`Unsupported protected asset type: ${logicalPath}`);
        configuration.assets[logicalPath] = {
          path: packagedPath,
          mime,
          ...(compression ? { compression } : {}),
        };
      }
      writeFile(temporary, packagedPath, packaged);
      receipt.assets.push({
        path: logicalPath,
        packagedPath,
        sha256: sha256(original),
        packagedSha256: sha256(packaged),
        bytes: original.length,
        packagedBytes: packaged.length,
        ...(compression ? { compression } : {}),
      });
    }

    for (const file of files) {
      const original = fs.readFileSync(path.join(root, file));
      let packaged = original;
      if (/\.(?:c?js)$/.test(file)) {
        const source =
          file === protectionModule
            ? `export default ${JSON.stringify(configuration)};`
            : original.toString('utf8');
        packaged = transformJavaScript(source, file);
      }
      writeFile(temporary, file, packaged);
      receipt.sourceFiles.push({
        path: file,
        inputSha256: sha256(original),
        sha256: sha256(packaged),
        bytes: packaged.length,
      });
    }

    const manifest = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
    const runtimeManifest = Object.fromEntries(
      ['name', 'version', 'type', 'description', 'author', 'license', 'main']
        .filter((field) => manifest[field] !== undefined)
        .map((field) => [field, manifest[field]]),
    );
    const packageBytes = Buffer.from(`${JSON.stringify(runtimeManifest, null, 2)}\n`);
    writeFile(temporary, 'package.json', packageBytes);
    receipt.packageSha256 = sha256(packageBytes);

    // A failed transform leaves the previously staged build and its receipt intact.
    fs.rmSync(paths.stageRoot, { recursive: true, force: true });
    fs.renameSync(temporary, paths.stageRoot);
    fs.writeFileSync(paths.receiptFile, `${JSON.stringify(receipt, null, 2)}\n`);
    return { ...paths, receipt };
  } finally {
    fs.rmSync(temporary, { recursive: true, force: true });
  }
}

module.exports = { protectionPaths, encryptAsset, transformJavaScript, stageRelease };
