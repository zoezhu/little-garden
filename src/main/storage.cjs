const fs = require('node:fs');
const path = require('node:path');
const { normalizeGarden } = require('../domain/garden.cjs');
const { syncBook } = require('../domain/flower-book.cjs');
const { validateClusters } = require('../domain/co-planting.cjs');
const { species } = require('../data/species.cjs');
const { version: appVersion } = require('../../package.json');

const object = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

function validateBook(book) {
  if (!object(book) || !Array.isArray(book.entries)) throw Error('存档中的花册结构无效。');
  // An omitted version is the original v1 shape. Do not downgrade a future
  // book or discard data while normalizing an unsupported structure.
  if (Object.hasOwn(book, 'version') && book.version !== 1)
    throw Error(
      Number.isFinite(book.version) && book.version > 1
        ? '花册来自更新版本的应用。'
        : '存档中的花册版本无效。',
    );
  const ids = new Set();
  for (const entry of book.entries) {
    if (
      !object(entry) ||
      typeof entry.id !== 'string' ||
      !object(entry.flower) ||
      ids.has(entry.id)
    )
      throw Error('存档含有不完整或重复的花册记录。');
    ids.add(entry.id);
    // Missing events can be reconstructed. Existing events must survive:
    // recovered snapshots legitimately contain unknown (null) timestamps.
    if (
      Object.hasOwn(entry, 'events') &&
      (!Array.isArray(entry.events) || entry.events.some((event) => !object(event)))
    )
      throw Error('存档中的花册阶段记录无效。');
  }
}

function backup(file, label) {
  const root = path.join(path.dirname(file), 'backups', `v${appVersion}`),
    timestamp = Date.now();
  fs.mkdirSync(root, { recursive: true });
  // Claim a fresh directory atomically, including when several backups share
  // a timestamp. The version comes from this app, never from saved data.
  for (let suffix = 0; ; suffix++) {
    const directory = path.join(root, `${label}-${timestamp}${suffix ? `-${suffix}` : ''}`);
    try {
      fs.mkdirSync(directory);
    } catch (error) {
      if (error.code === 'EEXIST') continue;
      throw error;
    }
    const candidate = path.join(directory, 'garden.json');
    fs.copyFileSync(file, candidate, fs.constants.COPYFILE_EXCL);
    return candidate;
  }
}

function loadGarden(file, defaults, { onRecovery = () => {} } = {}) {
  const empty = () => ({ settings: { ...defaults } });
  if (!fs.existsSync(file)) return normalizeGarden(empty(), defaults);
  let raw;
  try {
    raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw Error('存档必须是一个对象。');
  } catch (error) {
    // A malformed file is copied before the caller can save a fresh garden.
    const saved = backup(file, 'recovery');
    onRecovery(saved, error);
    return normalizeGarden(empty(), defaults);
  }
  try {
    if (Number.isFinite(raw.version) && raw.version > 2) throw Error('存档来自更新版本的应用。');
    if (Object.hasOwn(raw, 'flowers') && !Array.isArray(raw.flowers))
      throw Error('存档中的花株列表无效。');
    const records = Array.isArray(raw.flowers)
      ? raw.flowers
      : raw.flower
        ? [{ flower: raw.flower }]
        : [];
    for (const record of records) {
      if (
        !record ||
        typeof record !== 'object' ||
        Array.isArray(record) ||
        !record.flower ||
        typeof record.flower !== 'object' ||
        Array.isArray(record.flower)
      )
        throw Error('存档含有不完整的花株记录。');
      if (!Object.hasOwn(species, record.flower.kind)) throw Error('存档含有无法识别的花种。');
      for (const key of ['planted', 'checked', 'lastSeen', 'growth', 'wilt', 'together']) {
        if (!Number.isFinite(record.flower[key])) throw Error('存档含有无效的生长记录。');
      }
    }
    if (Object.hasOwn(raw, 'book')) validateBook(raw.book);
    validateClusters(raw);
    const garden = normalizeGarden(raw, defaults);
    if (!Array.isArray(raw.flowers)) backup(file, 'before-multi');
    return garden;
  } catch (error) {
    // Never replace an unsupported or structurally invalid garden with an
    // empty one: keep the original and let the app display a recoverable error.
    const saved = backup(file, 'recovery');
    throw new Error(`${error.message}\n原始存档未修改，备份位于：${saved}`, { cause: error });
  }
}

function saveGarden(file, garden) {
  syncBook(garden);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temporary = file + '.tmp';
  fs.writeFileSync(temporary, JSON.stringify(garden, null, 2));
  fs.renameSync(temporary, file);
}

module.exports = { loadGarden, saveGarden };
