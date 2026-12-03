// Publish only after reviewing the built manifest and its update descriptions.
// node scripts/library/publish-library.cjs --directory artifacts/plant-library/1.0.0 --push
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const {
  verifyManifest,
  compareVersions,
  validatePNG,
} = require('../../src/shared/plant-library-schema.cjs');
const { decryptAsset } = require('../../src/shared/plant-library-crypto.cjs');

const root = path.resolve(__dirname, '../..');
const git = (cwd, args) =>
  execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const hash = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');
function inspect(directory, publicKey, builtin) {
  directory = fs.realpathSync(directory);
  const envelope = fs.readFileSync(path.join(directory, 'manifest.json'));
  const manifest = verifyManifest(envelope, publicKey, { builtin });
  const files = new Map();
  for (const plant of manifest.plants)
    for (const file of plant.files) {
      const digest = file.encryption?.sha256 || file.sha256;
      const source = path.join(directory, 'files', digest + (file.encryption ? '.bin' : '.png'));
      if (!fs.lstatSync(source).isFile() || fs.realpathSync(source) !== source)
        throw Error('Content image must be an ordinary file');
      const packed = fs.readFileSync(source);
      const bytes = file.encryption ? decryptAsset(packed, file) : packed;
      validatePNG(bytes, {
        ...file,
        sequence: plant.definition.artwork.sequence,
      });
      files.set(digest, source);
    }
  return { manifest, envelope, files };
}

function retirePlaintextFiles(checkout, previous, next) {
  if (next.format !== 2) return [];
  const directory = path.join(checkout, 'files');
  if (!fs.existsSync(directory)) return [];
  const plain = fs.readdirSync(directory).filter((filename) => filename.endsWith('.png'));
  if (!plain.length) return [];
  if (!previous || previous.format !== 1)
    throw Error('Unmapped plaintext images remain; review their encrypted replacements first');
  const replacements = new Map(next.plants.map((plant) => [plant.id, plant]));
  const replaced = new Set();
  for (const plant of previous.plants) {
    const replacement = replacements.get(plant.id);
    if (
      !replacement ||
      plant.files.some(
        (file) =>
          !replacement.files.some(
            (candidate) =>
              candidate.encryption &&
              candidate.path === file.path &&
              candidate.sha256 === file.sha256 &&
              candidate.bytes === file.bytes,
          ),
      )
    )
      throw Error('Encrypt the existing plant library before changing or removing its contents');
    for (const file of plant.files) replaced.add(file.sha256 + '.png');
  }
  if (plain.some((filename) => !replaced.has(filename)))
    throw Error('Unmapped plaintext images remain; review their encrypted replacements first');
  for (const filename of plain) fs.unlinkSync(path.join(directory, filename));
  return plain;
}
function main(args = process.argv.slice(2)) {
  let directory,
    push = false;
  for (let index = 0; index < args.length; index++) {
    if (args[index] === '--push') push = true;
    else if (args[index] === '--directory' && args[index + 1])
      directory = path.resolve(args[++index]);
    else throw Error('Usage: publish-library.cjs --directory <signed-build> [--push]');
  }
  if (!directory) throw Error('--directory is required');
  const channel = JSON.parse(
    fs.readFileSync(path.join(root, 'src/data/plant-library-channel.json')),
  );
  const builtin = JSON.parse(
    fs.readFileSync(path.join(root, 'src/data/plant-library-builtin.json')),
  );
  const build = inspect(directory, channel.publicKey, builtin);
  if (!push) {
    console.log(
      JSON.stringify(
        {
          validated: true,
          version: build.manifest.version,
          plants: build.manifest.plants.length,
          files: build.files.size,
          published: false,
        },
        null,
        2,
      ),
    );
    return;
  }
  if (build.manifest.format !== 2) throw Error('Only encrypted plant libraries can be published');
  const licenseFile = path.join(root, 'LICENSE');
  if (!fs.lstatSync(licenseFile).isFile())
    throw Error('Plant library LICENSE must be a regular file');
  const license = fs.readFileSync(licenseFile);
  const repository = git(root, ['remote', 'get-url', '--push', 'origin']);
  const branch = 'plant-library';
  const checkout = fs.mkdtempSync(path.join(os.tmpdir(), 'little-garden-library-publish-'));
  try {
    git(checkout, ['init', '-b', branch]);
    git(checkout, ['remote', 'add', 'origin', repository]);
    for (const key of ['user.name', 'user.email'])
      git(checkout, ['config', key, git(root, ['config', key])]);
    const remote = git(checkout, ['ls-remote', '--heads', 'origin', 'refs/heads/' + branch]);
    let previous;
    if (remote) {
      git(checkout, ['fetch', '--no-tags', 'origin', 'refs/heads/' + branch]);
      git(checkout, ['reset', '--hard', 'FETCH_HEAD']);
      previous = verifyManifest(
        fs.readFileSync(path.join(checkout, 'manifest.json')),
        channel.publicKey,
        { builtin },
      );
      if (compareVersions(build.manifest.version, previous.version) <= 0)
        throw Error('Publish a new plant-library version; existing versions are not overwritten');
    }
    fs.mkdirSync(path.join(checkout, 'files'), { recursive: true });
    for (const [sha256, source] of build.files) {
      const destination = path.join(checkout, 'files', sha256 + '.bin');
      if (fs.existsSync(destination)) {
        if (hash(fs.readFileSync(destination)) !== sha256)
          throw Error('A published content-addressed image has changed');
      } else fs.copyFileSync(source, destination, fs.constants.COPYFILE_EXCL);
    }
    const retiredPlaintext = retirePlaintextFiles(checkout, previous, build.manifest);
    // Historical encrypted objects remain available for previously installed plants.
    // Plain PNGs are retired from the current tree; prior Git commits still exist.
    const versions = path.join(checkout, 'versions');
    fs.mkdirSync(versions, { recursive: true });
    const historical = path.join(versions, build.manifest.version + '.json');
    if (fs.existsSync(historical)) throw Error('This plant-library version is already published');
    fs.writeFileSync(historical, build.envelope, { flag: 'wx' });
    fs.writeFileSync(path.join(checkout, 'manifest.json'), build.envelope);
    fs.writeFileSync(path.join(checkout, 'LICENSE'), license);
    fs.writeFileSync(
      path.join(checkout, 'README.md'),
      '# 一小株植物库\n\n此分支提供独立于 App 安装包的植物内容。更新由应用检查，经用户确认后下载，下次启动生效。\n\nmanifest.json 是带 Ed25519 签名的当前清单；files/ 按密文 SHA-256 存放 AES-256-GCM 加密素材；versions/ 保留发布过的清单。图片只在应用内存中解密。此分支仅发布加密素材，不提交原图或素材密钥。\n\n## 版权与使用\n\n代码、应用和植物素材仅限非商业用途，允许个人非商业使用，禁止售卖、商业产品集成、广告变现及素材商用。完整条款见 [LICENSE](LICENSE)，第三方组件仍适用各自许可证。\n',
    );
    git(checkout, ['add', 'manifest.json', 'README.md', 'LICENSE', 'files', 'versions']);
    const message = path.join(checkout, '.git', 'library-message');
    fs.writeFileSync(message, `content: 发布植物库 ${build.manifest.version}\n`);
    git(checkout, ['commit', '-F', message]);
    const commit = git(checkout, ['rev-parse', 'HEAD']);
    // Normal fast-forward push rejects a concurrent publication; never force.
    git(checkout, ['push', 'origin', `HEAD:refs/heads/${branch}`]);
    console.log(
      JSON.stringify(
        {
          published: true,
          version: build.manifest.version,
          commit,
          branch,
          plants: build.manifest.plants.length,
          retiredPlaintextFiles: retiredPlaintext.length,
        },
        null,
        2,
      ),
    );
  } finally {
    fs.rmSync(checkout, { recursive: true, force: true });
  }
}
if (require.main === module) {
  try {
    main();
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
module.exports = { inspect, retirePlaintextFiles, main };
