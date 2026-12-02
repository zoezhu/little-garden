const { advance, stage, stagePlan } = require('./lifecycle.cjs');
const { normalizeNaming } = require('./naming.cjs');
const { displayClockPolicy } = require('./display-clock.cjs');

const copy = (value) => structuredClone(value);
const object = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const timestamp = (value) => (Number.isFinite(value) ? value : null);
const potOf = (record) => record.settings?.pot || 'soil';

function normalizeEvents(entry) {
  if (!Array.isArray(entry.events)) entry.events = [];
  else if (entry.events.some((event) => !object(event))) entry.events = entry.events.filter(object);
}
function reached(f, step) {
  return Number.isFinite(f.bloomed) || f.growth >= step.growth;
}
function addEvent(entry, { stage: key, label, at, source = 'observed', snapshot, pot }) {
  // Growth milestones occur once. Health and removal events are transitions,
  // never samples from the ten-second timer.
  const ids = new Set(entry.events.map((event) => event.id));
  let ordinal = entry.events.length + 1;
  // Older saves may have gaps in their event numbers. Never reuse an ID after
  // repairing missing milestones or removing an invalid placeholder.
  while (ids.has(`${entry.id}:${ordinal}`)) ordinal++;
  const event = {
    id: `${entry.id}:${ordinal}`,
    stage: key,
    label,
    at: timestamp(at),
    source,
    snapshot: copy(snapshot),
    pot,
  };
  entry.events.push(event);
  return event;
}
function recoveredSnapshot(f, step, isCurrent) {
  if (isCurrent) return copy(f);
  const result = {
    ...copy(f),
    growth: step.growth,
    wilt: 0,
    dead: false,
    bloomed: step.key === 'bloom' ? timestamp(f.bloomed) : null,
  };
  // Previous milestone dates were never stored. Do not manufacture checked,
  // lastSeen or cumulative visible time for a reconstructed picture.
  result.checked = null;
  result.lastSeen = null;
  result.together = null;
  return result;
}
function ensureBook(garden) {
  if (!object(garden.book)) garden.book = { version: 1, entries: [] };
  garden.book.version = 1;
  if (!Array.isArray(garden.book.entries)) garden.book.entries = [];
  return garden.book;
}
function makeEntry(record, source = 'recovered', now = null) {
  const f = record.flower,
    plan = stagePlan(f.kind),
    pot = potOf(record);
  const entry = {
    id: record.id,
    kind: f.kind,
    name: f.name,
    planted: timestamp(f.planted),
    endedAt: null,
    active: true,
    currentStage: stage(f),
    flower: copy(f),
    pot,
    stages: plan.map(({ key, label }) => ({ key, label })),
    events: [],
  };
  const achieved = plan.filter((step) => reached(f, step));
  for (const step of achieved) {
    const isCurrent = step === achieved.at(-1) && !f.dead;
    addEvent(entry, {
      stage: step.key,
      label: step.label,
      source,
      at: source === 'observed' ? now : step.key === 'bloom' ? timestamp(f.bloomed) : null,
      snapshot: source === 'observed' ? f : recoveredSnapshot(f, step, isCurrent),
      pot,
    });
  }
  if (f.wilt > 0)
    addEvent(entry, {
      stage: 'resting',
      label: '休养',
      at: null,
      source: 'recovered',
      snapshot: f,
      pot,
    });
  if (f.dead)
    addEvent(entry, {
      stage: 'dead',
      label: '枯枝',
      at: null,
      source: 'recovered',
      snapshot: f,
      pot,
    });
  return entry;
}
function entryFor(garden, record, { source = 'recovered', now = null } = {}) {
  const book = ensureBook(garden);
  let entry = book.entries.find((entry) => entry.id === record.id);
  if (!entry) {
    entry = makeEntry(record, source, now);
    book.entries.push(entry);
  }
  normalizeEvents(entry);
  return entry;
}
function updateEntry(entry, record) {
  const f = record.flower;
  Object.assign(entry, {
    kind: f.kind,
    name: f.name,
    planted: timestamp(f.planted),
    active: true,
    endedAt: null,
    currentStage: stage(f),
    flower: copy(f),
    pot: potOf(record),
    stages: stagePlan(f.kind).map(({ key, label }) => ({ key, label })),
  });
}
function recoverMissingEvents(entry, record) {
  const f = record.flower,
    pot = potOf(record),
    achieved = stagePlan(f.kind).filter((step) => reached(f, step));
  for (const step of achieved)
    if (!entry.events.some((event) => event.stage === step.key))
      addEvent(entry, {
        stage: step.key,
        label: step.label,
        at: step.key === 'bloom' ? timestamp(f.bloomed) : null,
        source: 'recovered',
        snapshot: recoveredSnapshot(f, step, step === achieved.at(-1) && !f.dead),
        pot,
      });
  if (f.dead && !entry.events.some((event) => event.stage === 'dead'))
    addEvent(entry, {
      stage: 'dead',
      label: '枯枝',
      at: null,
      source: 'recovered',
      snapshot: f,
      pot,
    });
}
function normalizeBook(garden) {
  const book = ensureBook(garden),
    ids = new Set();
  book.entries = book.entries.filter(
    (entry) =>
      object(entry) &&
      typeof entry.id === 'string' &&
      object(entry.flower) &&
      !ids.has(entry.id) &&
      (ids.add(entry.id), true),
  );
  const active = new Set(garden.flowers.map((record) => record.id));
  for (const entry of book.entries) {
    normalizeNaming(entry.flower);
    normalizeEvents(entry);
    if (!active.has(entry.id)) {
      entry.active = false;
      entry.endedAt = timestamp(entry.endedAt);
      if (!entry.events.some((event) => event.stage === 'removed'))
        addEvent(entry, {
          stage: 'removed',
          label: '移除',
          at: entry.endedAt,
          source: 'recovered',
          snapshot: entry.flower,
          pot: entry.pot || 'soil',
        });
    }
  }
  for (const record of garden.flowers) {
    const entry = entryFor(garden, record);
    recoverMissingEvents(entry, record);
    updateEntry(entry, record);
  }
  return garden;
}
function recordPlanting(garden, record, now) {
  const entry = entryFor(garden, record, { source: 'observed', now });
  updateEntry(entry, record);
  return entry;
}
function syncBook(garden) {
  for (const record of garden.flowers) {
    const entry = entryFor(garden, record);
    updateEntry(entry, record);
  }
}

// Reuse the exact life calculation for crossing times, including protected
// holidays, recovery and offline grace. This only runs when a milestone occurs;
// the ordinary timer neither replays time nor creates snapshots.
function firstCrossing(before, now, accompanied, policy, predicate) {
  let low = Math.ceil(before.checked),
    high = Math.floor(now);
  if (!Number.isFinite(low) || high < low)
    return { at: now, snapshot: advance(copy(before), now, accompanied, policy) };
  while (low < high) {
    const middle = low + Math.floor((high - low) / 2),
      sample = advance(copy(before), middle, accompanied, policy);
    if (predicate(sample)) high = middle;
    else low = middle + 1;
  }
  return { at: low, snapshot: advance(copy(before), low, accompanied, policy) };
}
function advanceFlowerRecord(garden, record, now, accompanied, policy = record.settings || {}) {
  policy = displayClockPolicy(record, policy);
  const entry = entryFor(garden, record),
    before = copy(record.flower),
    pot = potOf(record);
  advance(record.flower, now, accompanied, policy);
  const f = record.flower,
    newEvents = [];
  for (const step of stagePlan(f.kind)) {
    if (!reached(f, step) || entry.events.some((event) => event.stage === step.key)) continue;
    if (reached(before, step)) {
      // A save edited by an older app can advance without supplying history.
      newEvents.push({
        stage: step.key,
        label: step.label,
        at: null,
        source: 'recovered',
        snapshot: recoveredSnapshot(f, step, false),
        pot,
      });
    } else {
      const crossing = firstCrossing(before, now, accompanied, policy, (sample) =>
        reached(sample, step),
      );
      newEvents.push({ stage: step.key, label: step.label, ...crossing, pot });
    }
  }
  if (!before.dead && before.wilt === 0 && f.wilt > 0) {
    const crossing = firstCrossing(before, now, accompanied, policy, (sample) => sample.wilt > 0);
    newEvents.push({ stage: 'resting', label: '休养', ...crossing, pot });
  }
  if (!before.dead && before.wilt > 0 && f.wilt === 0 && !f.dead) {
    const crossing = firstCrossing(before, now, accompanied, policy, (sample) => sample.wilt === 0);
    newEvents.push({ stage: 'recovered', label: '恢复生长', ...crossing, pot });
  }
  if (!before.dead && f.dead) {
    const crossing = firstCrossing(before, now, accompanied, policy, (sample) => sample.dead);
    newEvents.push({ stage: 'dead', label: '枯枝', ...crossing, pot });
  }
  newEvents.sort((a, b) => (a.at ?? -Infinity) - (b.at ?? -Infinity));
  for (const event of newEvents) addEvent(entry, event);
  updateEntry(entry, record);
  return f;
}
function recordRemoval(garden, record, now = Date.now()) {
  const entry = entryFor(garden, record);
  updateEntry(entry, record);
  entry.active = false;
  entry.endedAt = now;
  if (!entry.events.some((event) => event.stage === 'removed'))
    addEvent(entry, {
      stage: 'removed',
      label: '移除',
      at: now,
      snapshot: record.flower,
      pot: potOf(record),
    });
  return entry;
}
module.exports = {
  stagePlan,
  normalizeBook,
  recordPlanting,
  syncBook,
  advanceFlowerRecord,
  recordRemoval,
};
