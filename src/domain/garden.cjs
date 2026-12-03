const { randomUUID } = require('node:crypto');
const { species, create } = require('./lifecycle.cjs');
const { normalizeBook, recordPlanting, recordRemoval, syncBook } = require('./flower-book.cjs');
const { normalizeNaming, assignName } = require('./naming.cjs');
const { DEFAULT_SETTINGS, POT_IDS } = require('./preferences.cjs');
const { normalizeClusters, pruneClusters } = require('./co-planting.cjs');
const { MAX_FLOWERS, countPlantingUnits } = require('./planting-capacity.cjs');
const { normalizeDisplayState } = require('./plant-display.cjs');
const { growthDefinition, growthFor, validGrowthDefinition } = require('../shared/plant-growth.js');
const { originalSpecies } = require('../data/species.cjs');

const object = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const copy = (value) => structuredClone(value);

// This module only transforms saved data; the main process owns disk writes.
function normalizeGarden(raw, defaults = {}) {
  const source = object(raw) ? copy(raw) : {};
  const settings = { ...copy(defaults), ...(object(source.settings) ? source.settings : {}) };
  const recordDefaults = copy(settings);
  // In a modern garden, vacations belong exclusively to each record. Legacy
  // root settings remain in the saved garden for compatibility, but must not
  // reappear on newly planted flowers when that garden is loaded again.
  if (Array.isArray(source.flowers)) {
    delete recordDefaults.vacations;
    delete recordDefaults.vacation;
  }
  let records;
  if (Array.isArray(source.flowers))
    records = source.flowers.filter((record) => object(record) && object(record.flower));
  else if (object(source.flower)) {
    const record = { flower: source.flower, settings: copy(settings) };
    for (const key of ['position', 'flowerBounds', 'lastNote', 'clockQuestion'])
      if (Object.hasOwn(source, key)) record[key] = source[key];
    records = [record];
  } else records = [];

  const ids = new Set();
  const flowers = records.map((record) => {
    let id = record.id;
    if (typeof id !== 'string' || !id.trim() || ids.has(id))
      do {
        id = randomUUID();
      } while (ids.has(id));
    ids.add(id);
    normalizeNaming(record.flower);
    if (!validGrowthDefinition(record.flower.growthDefinition))
      record.flower.growthDefinition = growthDefinition(
        growthFor(record.flower, species, originalSpecies),
      );
    return {
      ...record,
      id,
      settings: copy({ ...recordDefaults, ...(object(record.settings) ? record.settings : {}) }),
      lastNote: record.lastNote ?? record.flower.planted ?? 0,
      clockQuestion: record.clockQuestion ?? false,
    };
  });
  const garden = {
    ...source,
    version: 2,
    flowers,
    settings: copy(settings),
    activeFlowerId: ids.has(source.activeFlowerId)
      ? source.activeFlowerId
      : (flowers[0]?.id ?? null),
  };
  // The old singleton fields now belong to their migrated flower record.
  for (const key of ['flower', 'position', 'flowerBounds', 'lastNote', 'clockQuestion'])
    delete garden[key];
  return normalizeBook(normalizeDisplayState(normalizeClusters(garden)));
}

function selectedRecord(garden) {
  return (
    garden.flowers.find((record) => record.id === garden.activeFlowerId) ||
    garden.flowers[0] ||
    null
  );
}

// A named target must never silently fall back to whichever plant is active.
// Omitted ids remain compatible with older settings-window requests.
function settingsRecord(garden, data) {
  const explicit = object(data) && Object.hasOwn(data, 'flowerId');
  const record = explicit
    ? garden.flowers.find((record) => record.id === data.flowerId)
    : selectedRecord(garden);
  if (!record) throw Error(explicit ? '找不到这棵小花，请重新选择。' : '请先种下一株花。');
  return record;
}

function addFlower(garden, { kind, name = '', pot = 'soil' } = {}, now = Date.now()) {
  if (countPlantingUnits(garden) >= MAX_FLOWERS)
    throw Error(`养花名额已满，最多${MAX_FLOWERS}个；每株独立的花或一组合栽各占1个名额。`);
  if (!Object.hasOwn(species, kind)) throw Error('未知花种');
  const next = copy(garden);
  const settings = copy(next.settings ?? {});
  // Vacation periods belong to an individual plant, including those left in
  // root settings by the legacy single-plant save format.
  delete settings.vacations;
  delete settings.vacation;
  settings.pot = POT_IDS.has(pot) ? pot : 'soil';
  settings.size = DEFAULT_SETTINGS.size;
  settings.hidden = false;
  const record = {
    id: randomUUID(),
    flower: create(kind, String(name ?? ''), now),
    settings,
    lastNote: now,
    clockQuestion: false,
  };
  next.flowers.push(record);
  recordPlanting(next, record, now);
  next.activeFlowerId = record.id;
  return next;
}

function selectFlower(garden, id) {
  if (!garden.flowers.some((record) => record.id === id)) throw Error('找不到这棵小花。');
  return { ...copy(garden), activeFlowerId: id };
}

function renameFlower(garden, data) {
  // Unlike legacy settings actions, naming always requires a stable target.
  // A delayed edit must never rename the flower selected in the meantime.
  const id = object(data) && Object.hasOwn(data, 'flowerId') ? data.flowerId : null;
  if (typeof id !== 'string' || !id.trim() || !garden.flowers.some((record) => record.id === id))
    throw Error('找不到这棵小花，请重新选择。');
  const next = copy(garden),
    record = next.flowers.find((record) => record.id === id);
  assignName(record.flower, data.name);
  syncBook(next);
  return next;
}

function removeFlower(garden, id = selectedRecord(garden)?.id, now = Date.now()) {
  const next = copy(garden);
  if (id === undefined && next.flowers.length === 0) return next;
  const index = next.flowers.findIndex((record) => record.id === id);
  if (index < 0) throw Error('找不到这棵小花。');
  recordRemoval(next, next.flowers[index], now);
  next.flowers.splice(index, 1);
  pruneClusters(next);
  if (
    next.activeFlowerId === id ||
    !next.flowers.some((record) => record.id === next.activeFlowerId)
  ) {
    next.activeFlowerId = next.flowers[Math.min(index, next.flowers.length - 1)]?.id ?? null;
  }
  return next;
}

module.exports = {
  MAX_FLOWERS,
  countPlantingUnits,
  normalizeGarden,
  selectedRecord,
  settingsRecord,
  addFlower,
  selectFlower,
  renameFlower,
  removeFlower,
};
