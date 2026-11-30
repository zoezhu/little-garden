const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { runtimeAssets } = require('../../scripts/lib/artwork-files.cjs');

const protectionFile = 'src/data/asset-protection.js';
const sha = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');
function write(root, file, bytes) {
  fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
  fs.writeFileSync(path.join(root, file), bytes);
}

// Independent fixture encryption lets package checks detect corruption without
// sharing the release builder's implementation or touching actual artwork.
function protectAssets(root, artwork, paths = runtimeAssets(artwork)) {
  const key = crypto.randomBytes(32),
    protection = { version: 1, key: key.toString('base64'), assets: {} },
    publicIcons = new Set(Object.values(artwork.icons));
  const assets = paths.map((file, index) => {
    const bytes = fs.readFileSync(path.join(root, file));
    let packaged = bytes,
      packagedPath = file;
    if (!publicIcons.has(file)) {
      const iv = crypto.randomBytes(12),
        cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
      cipher.setAAD(Buffer.from(file, 'utf8'));
      packaged = Buffer.concat([iv, cipher.update(bytes), cipher.final(), cipher.getAuthTag()]);
      packagedPath = `assets/protected/fixture-${index}.bin`;
      protection.assets[file] = {
        path: packagedPath,
        mime: file.endsWith('.mp4') ? 'video/mp4' : 'image/png',
      };
      write(root, packagedPath, packaged);
      fs.rmSync(path.join(root, file));
    }
    return {
      path: file,
      packagedPath,
      sha256: sha(bytes),
      packagedSha256: sha(packaged),
      bytes: bytes.length,
      packagedBytes: packaged.length,
    };
  });
  write(root, protectionFile, 'export default ' + JSON.stringify(protection) + ';\n');
  return { protection, assets };
}

module.exports = { protectAssets, protectionFile, sha, write };
