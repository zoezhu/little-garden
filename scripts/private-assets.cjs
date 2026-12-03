#!/usr/bin/env node
// Build-only encryption. This key must never be copied into the application.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { gzipSync, gunzipSync } = require('node:zlib');

const MAGIC = Buffer.from('LGSRC001');
const HEADER_BYTES = 24;
const TAG_BYTES = 16;
const MAX_BUNDLE_BYTES = 256 * 1024 * 1024;
const MAX_MANIFEST_BYTES = 1024 * 1024;
const MAX_FILES = 4096;
const CLIENT_KEY = 'src/data/plant-library-key.cjs';
const SOURCE_DIRECTORIES = [
  ['assets/plants', '.png'],
  ['assets/pots', '.png'],
  ['assets/previews', '.mp4'],
  ['test/fixtures/visual/continuous-v1', '.png'],
];
const sha256 = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');

function assertKey(key) {
  if (!Buffer.isBuffer(key) || key.length !== 32) throw Error('Invalid source bundle key.');
}

function readKey({ keyFile, env = process.env } = {}) {
  let encoded = env.LITTLE_GARDEN_SOURCE_KEY;
  if (keyFile) {
    try {
      const stat = fs.lstatSync(keyFile);
      if (!stat.isFile() || stat.size > 256) throw Error();
      encoded = fs.readFileSync(keyFile, 'utf8');
    } catch {
      throw Error('Cannot read source bundle key file.');
    }
  }
  if (typeof encoded !== 'string' || !/^[a-fA-F0-9]{64}$/.test(encoded.trim()))
    throw Error(
      'Provide a 64-character hexadecimal source key via --key-file or LITTLE_GARDEN_SOURCE_KEY.',
    );
  return Buffer.from(encoded.trim(), 'hex');
}

function allowedPath(relative) {
  if (
    typeof relative !== 'string' ||
    relative.length > 512 ||
    !relative.split('/').every((part) => /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(part))
  )
    throw Error('Invalid source bundle path.');
  if (
    relative !== CLIENT_KEY &&
    !SOURCE_DIRECTORIES.some(
      ([directory, extension]) =>
        relative.startsWith(directory + '/') && relative.endsWith(extension),
    )
  )
    throw Error('Source bundle path is not allowed.');
  return relative;
}

function clientKey(bytes) {
  // Parse the small declarative module; never execute code from an archive.
  const match =
    bytes.length <= 8192 &&
    bytes
      .toString('utf8')
      .match(
        /^\s*(?:(?:\/\/[^\r\n]*|\/\*[\s\S]*?\*\/)\s*)*module\.exports\s*=\s*Buffer\.from\(\s*(['"])([a-zA-Z0-9+/=]+)\1\s*,\s*(['"])(base64|hex)\3\s*\)\s*;?\s*$/,
      );
  if (!match) throw Error('Invalid client content key module.');
  const key = Buffer.from(match[2], match[4]);
  if (key.length !== 32 || key.toString(match[4]) !== match[2])
    throw Error('Invalid client content key module.');
  return key;
}

function validateEntries(entries, key) {
  assertKey(key);
  if (!Array.isArray(entries) || !entries.length || entries.length > MAX_FILES)
    throw Error('Invalid source bundle file count.');
  const seen = new Set();
  let total = 0;
  let contentKey;
  for (const entry of entries) {
    const relative = allowedPath(entry?.path);
    const normalized = relative.toLowerCase();
    if (seen.has(normalized)) throw Error('Duplicate source bundle path.');
    seen.add(normalized);
    if (!Buffer.isBuffer(entry.data) || !entry.data.length)
      throw Error('Source bundle files must contain bytes.');
    total += entry.data.length;
    if (total > MAX_BUNDLE_BYTES) throw Error('Source bundle is too large.');
    if (relative === CLIENT_KEY) contentKey = clientKey(entry.data);
  }
  if (!contentKey) throw Error('Source bundle must include the client content key.');
  if (contentKey.equals(key))
    throw Error('Source bundle key must differ from the client content key.');
  return total;
}

function sealBundle(entries, key) {
  validateEntries(entries, key);
  const ordered = [...entries].sort((a, b) => a.path.localeCompare(b.path));
  const manifest = Buffer.from(
    JSON.stringify({
      format: 1,
      files: ordered.map((entry) => ({
        path: entry.path,
        bytes: entry.data.length,
        sha256: sha256(entry.data),
      })),
    }),
  );
  if (manifest.length > MAX_MANIFEST_BYTES) throw Error('Source bundle manifest is too large.');
  const size = Buffer.alloc(4);
  size.writeUInt32BE(manifest.length);
  const plaintext = Buffer.concat([size, manifest, ...ordered.map((entry) => entry.data)]);
  if (plaintext.length > MAX_BUNDLE_BYTES) throw Error('Source bundle is too large.');
  const header = Buffer.alloc(HEADER_BYTES);
  MAGIC.copy(header);
  header.writeUInt32BE(plaintext.length, 8);
  crypto.randomBytes(12).copy(header, 12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, header.subarray(12));
  cipher.setAAD(header);
  const compressed = gzipSync(plaintext, { level: 9 });
  return Buffer.concat([header, cipher.update(compressed), cipher.final(), cipher.getAuthTag()]);
}

function openBundle(sealed, key) {
  assertKey(key);
  if (
    !Buffer.isBuffer(sealed) ||
    sealed.length <= HEADER_BYTES + TAG_BYTES ||
    sealed.length > MAX_BUNDLE_BYTES + 1024 * 1024 ||
    !sealed.subarray(0, 8).equals(MAGIC)
  )
    throw Error('Invalid source bundle format.');
  const expectedBytes = sealed.readUInt32BE(8);
  if (expectedBytes < 4 || expectedBytes > MAX_BUNDLE_BYTES)
    throw Error('Invalid source bundle size.');
  let compressed;
  try {
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, sealed.subarray(12, HEADER_BYTES));
    decipher.setAAD(sealed.subarray(0, HEADER_BYTES));
    decipher.setAuthTag(sealed.subarray(-TAG_BYTES));
    compressed = Buffer.concat([
      decipher.update(sealed.subarray(HEADER_BYTES, -TAG_BYTES)),
      decipher.final(),
    ]);
  } catch {
    throw Error('Source bundle authentication failed.');
  }
  let plaintext;
  try {
    plaintext = gunzipSync(compressed, { maxOutputLength: expectedBytes });
  } catch {
    throw Error('Invalid source bundle compression.');
  }
  if (plaintext.length !== expectedBytes) throw Error('Source bundle length mismatch.');
  const manifestBytes = plaintext.readUInt32BE(0);
  if (
    manifestBytes < 1 ||
    manifestBytes > MAX_MANIFEST_BYTES ||
    manifestBytes > plaintext.length - 4
  )
    throw Error('Invalid source bundle manifest length.');
  let manifest;
  try {
    manifest = JSON.parse(plaintext.subarray(4, 4 + manifestBytes).toString('utf8'));
  } catch {
    throw Error('Invalid source bundle manifest.');
  }
  if (
    !manifest ||
    Object.keys(manifest).sort().join(',') !== 'files,format' ||
    manifest.format !== 1 ||
    !Array.isArray(manifest.files) ||
    !manifest.files.length ||
    manifest.files.length > MAX_FILES
  )
    throw Error('Invalid source bundle manifest schema.');
  let offset = 4 + manifestBytes;
  const entries = manifest.files.map((file) => {
    if (
      !file ||
      Object.keys(file).sort().join(',') !== 'bytes,path,sha256' ||
      !Number.isSafeInteger(file.bytes) ||
      file.bytes < 1 ||
      file.bytes > plaintext.length - offset ||
      typeof file.sha256 !== 'string' ||
      !/^[a-f0-9]{64}$/.test(file.sha256)
    )
      throw Error('Invalid source bundle file schema.');
    allowedPath(file.path);
    const data = plaintext.subarray(offset, offset + file.bytes);
    offset += file.bytes;
    if (sha256(data) !== file.sha256) throw Error('Source bundle file checksum mismatch.');
    return { path: file.path, data };
  });
  if (offset !== plaintext.length) throw Error('Source bundle contains unlisted data.');
  validateEntries(entries, key);
  return entries;
}

function regularPath(root, relative, { directory = false } = {}) {
  let current = root;
  const parts = relative.split('/');
  for (let index = 0; index < parts.length; index++) {
    current = path.join(current, parts[index]);
    let stat;
    try {
      stat = fs.lstatSync(current);
    } catch (error) {
      if (error.code === 'ENOENT') continue;
      throw error;
    }
    const expectsDirectory = index < parts.length - 1 || directory;
    if (stat.isSymbolicLink() || !(expectsDirectory ? stat.isDirectory() : stat.isFile()))
      throw Error('Source bundle paths must be ordinary files and directories.');
  }
  return current;
}

function collectEntries(root) {
  const entries = [];
  function visit(relative, extension) {
    const directory = regularPath(root, relative, { directory: true });
    if (!fs.existsSync(directory)) throw Error('A private source asset directory is missing.');
    for (const item of fs.readdirSync(directory, { withFileTypes: true })) {
      const next = `${relative}/${item.name}`;
      if (item.isDirectory()) visit(next, extension);
      else if (item.isFile() && item.name.endsWith(extension)) {
        allowedPath(next);
        entries.push({ path: next, data: fs.readFileSync(regularPath(root, next)) });
      } else throw Error('Unexpected file in private source asset directories.');
    }
  }
  for (const [directory, extension] of SOURCE_DIRECTORIES) visit(directory, extension);
  entries.push({ path: CLIENT_KEY, data: fs.readFileSync(regularPath(root, CLIENT_KEY)) });
  return entries;
}

function pack({ root = process.cwd(), output, key }) {
  assertKey(key);
  root = fs.realpathSync(root);
  if (typeof output !== 'string' || !output) throw Error('Source bundle output is required.');
  output = path.resolve(output);
  const relative = path.relative(root, output).split(path.sep).join('/');
  if (
    relative === CLIENT_KEY ||
    SOURCE_DIRECTORIES.some(([directory]) => relative.startsWith(directory + '/'))
  )
    throw Error('Source bundle output must not replace private source files.');
  const entries = collectEntries(root);
  const bytes = validateEntries(entries, key);
  const sealed = sealBundle(entries, key);
  fs.mkdirSync(path.dirname(output), { recursive: true });
  output = path.join(fs.realpathSync(path.dirname(output)), path.basename(output));
  const actualRelative = path.relative(root, output).split(path.sep).join('/');
  if (
    actualRelative === CLIENT_KEY ||
    SOURCE_DIRECTORIES.some(([directory]) => actualRelative.startsWith(directory + '/'))
  )
    throw Error('Source bundle output must not replace private source files.');
  try {
    if (!fs.lstatSync(output).isFile()) throw Error('Source bundle output must be a regular file.');
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  const temporary = path.join(
    path.dirname(output),
    `.${path.basename(output)}.${crypto.randomUUID()}.tmp`,
  );
  try {
    fs.writeFileSync(temporary, sealed, { flag: 'wx', mode: 0o600 });
    fs.renameSync(temporary, output);
  } finally {
    fs.rmSync(temporary, { force: true });
  }
  return { files: entries.length, bytes, sealedBytes: sealed.length, sha256: sha256(sealed) };
}

function restore({ root = process.cwd(), input, key }) {
  assertKey(key);
  root = fs.realpathSync(root);
  if (typeof input !== 'string' || !input) throw Error('Source bundle input is required.');
  const stat = fs.lstatSync(input);
  if (!stat.isFile() || stat.size > MAX_BUNDLE_BYTES + 1024 * 1024)
    throw Error('Source bundle input must be a regular bounded file.');
  const entries = openBundle(fs.readFileSync(input), key);
  // Check the whole authenticated bundle and every destination before the first write.
  const missing = [];
  for (const entry of entries) {
    const target = regularPath(root, entry.path);
    if (!fs.existsSync(target)) missing.push(entry);
    else if (!fs.readFileSync(target).equals(entry.data))
      throw Error(`Source bundle conflicts with an existing file: ${entry.path}`);
  }
  for (const entry of missing) {
    const target = regularPath(root, entry.path);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    regularPath(root, entry.path);
    const temporary = path.join(
      path.dirname(target),
      `.${path.basename(target)}.${crypto.randomUUID()}.tmp`,
    );
    try {
      fs.writeFileSync(temporary, entry.data, { flag: 'wx', mode: 0o600 });
      // An interrupted write never becomes a destination file. Linking publishes
      // complete bytes atomically and still refuses a concurrently created target.
      regularPath(root, entry.path);
      fs.linkSync(temporary, target);
    } finally {
      fs.rmSync(temporary, { force: true });
    }
  }
  return {
    files: entries.length,
    restored: missing.length,
    unchanged: entries.length - missing.length,
    bytes: entries.reduce((sum, entry) => sum + entry.data.length, 0),
  };
}

function main(args = process.argv.slice(2)) {
  const [command, ...options] = args;
  if (!['pack', 'restore'].includes(command))
    throw Error('Use private-assets.cjs pack or restore.');
  const parsed = {};
  const fileOption = command === 'pack' ? '--output' : '--input';
  for (let index = 0; index < options.length; index += 2) {
    const option = options[index];
    const value = options[index + 1];
    if (
      ![fileOption, '--key-file'].includes(option) ||
      !value ||
      value.startsWith('--') ||
      parsed[option]
    )
      throw Error('Invalid source bundle command options.');
    parsed[option] = value;
  }
  const key = readKey({ keyFile: parsed['--key-file'] });
  if (command === 'pack' && parsed['--key-file'] && parsed[fileOption]) {
    const output = path.resolve(parsed[fileOption]);
    if (
      output === path.resolve(parsed['--key-file']) ||
      (fs.existsSync(output) && fs.realpathSync(output) === fs.realpathSync(parsed['--key-file']))
    )
      throw Error('Source bundle output must not replace its key file.');
  }
  const result =
    command === 'pack'
      ? pack({ output: parsed[fileOption], key })
      : restore({ input: parsed[fileOption], key });
  process.stdout.write(`${command}: ${JSON.stringify(result)}\n`);
  return result;
}

if (require.main === module) {
  try {
    main();
  } catch (error) {
    // Node filesystem errors contain paths, never key contents. Do not log buffers or causes.
    console.error(error.message);
    process.exitCode = 1;
  }
}

module.exports = { readKey, allowedPath, sealBundle, openBundle, pack, restore, main };
