const { test } = require('node:test'),
  assert = require('node:assert/strict');
const { DAY, create, advance, stage, species } = require('../../src/domain/lifecycle.cjs');
const { absenceTime } = require('../../src/domain/absence.cjs');
const { normalizeGarden, addFlower, removeFlower } = require('../../src/domain/garden.cjs');
const { stagePlan, advanceFlowerRecord, syncBook } = require('../../src/domain/flower-book.cjs');
const start = new Date(2026, 0, 5).getTime();
const defaults = { pot: 'soil', size: 160, top: true, hidden: false };
const fresh = (kind = 'sunflower', name = '第一株', pot = 'soil') =>
  addFlower(normalizeGarden({}, defaults), { kind, name, pot }, start);
const entry = (garden, id = garden.flowers[0]?.id) => garden.book.entries.find((e) => e.id === id);
const advanceTo = (garden, now, visible = true) =>
  advanceFlowerRecord(garden, garden.flowers[0], now, visible);
const persisted = (garden) => normalizeGarden(JSON.parse(JSON.stringify(garden)), defaults);
const milestones = (e) =>
  e.events.filter((event) => e.stages.some((step) => step.key === event.stage));

test('legacy migration preserves all original flower data and marks only reached stages as reconstructed', () => {
  const flower = {
    ...create('sunflower', '旧花', start),
    growth: 2 * DAY,
    checked: start + 2 * DAY,
    together: DAY,
  };
  const settings = { ...defaults, pot: 'clay', hidden: true },
    position = { x: 1369, y: 740, width: 160, height: 248 };
  const raw = { flower, settings, position, clockQuestion: true },
    snapshot = structuredClone(raw),
    garden = normalizeGarden(raw, defaults),
    e = entry(garden);
  assert.deepEqual(garden.flowers[0].flower, flower);
  assert.deepEqual(garden.flowers[0].settings, settings);
  assert.deepEqual(garden.flowers[0].position, position);
  assert.deepEqual(raw, snapshot);
  assert.equal(e.planted, start);
  assert.equal(e.name, '旧花');
  assert.equal(e.pot, 'clay');
  assert.equal(e.currentStage, '幼苗');
  assert.deepEqual(
    e.events.map((e) => e.stage),
    ['emerging', 'sprouting', 'seedling'],
  );
  assert.ok(e.events.every((event) => event.source === 'recovered' && event.at === null));
  assert.deepEqual(e.events.at(-1).snapshot, flower);
  assert.equal(e.events[0].snapshot.checked, null);
  assert.equal(e.events[0].snapshot.growth, 0);
  assert.equal(
    e.events.some((event) => event.stage === 'bloom'),
    false,
  );
  assert.deepEqual(persisted(garden), garden);
});

test('a known historical bloom date survives migration without invented earlier dates', () => {
  const flower = {
    ...create('tulip', '老郁金香', start),
    growth: 6 * DAY,
    bloomed: start + 6 * DAY,
  };
  const garden = normalizeGarden({ flower, settings: defaults }),
    e = entry(garden);
  assert.deepEqual(
    e.events.map((event) => event.stage),
    ['rooting', 'sprouting', 'seedling', 'bud', 'bloom'],
  );
  assert.equal(e.events.at(-1).at, flower.bloomed);
  assert.equal(e.events.at(-1).source, 'recovered');
  assert.deepEqual(e.events.at(-1).snapshot, flower);
  assert.ok(
    e.events.slice(0, -1).every((event) => event.at === null && event.snapshot.bloomed === null),
  );
  assert.deepEqual(garden.flowers[0].flower, flower);
});

test('all species stage plans match actual reachable lifecycle stages and never expose skipped stages', () => {
  for (const kind of Object.keys(species)) {
    const plan = stagePlan(kind),
      s = species[kind];
    assert.ok(plan.length >= 4);
    for (let i = 0; i < plan.length; i++) {
      const step = plan[i],
        f = { ...create(kind, '', start), growth: step.growth };
      assert.equal(stage(f), step.label, `${kind} ${step.key}`);
      if (i + 1 < plan.length) {
        f.growth = plan[i + 1].growth - 1;
        assert.equal(stage(f), step.label);
      }
    }
    if (s.rootDays)
      assert.equal(
        plan.some((step) => step.key === 'emerging'),
        false,
      );
    assert.equal(plan.at(-1).growth, s.days * DAY);
  }
  assert.deepEqual(
    stagePlan('rose').map((step) => step.key),
    ['rooting', 'seedling', 'bud', 'bloom'],
  );
  assert.deepEqual(
    stagePlan('daffodil').map((step) => step.key),
    ['rooting', 'seedling', 'bud', 'bloom'],
  );
});

test('one long visible interval records every crossed milestone with exact snapshots and leaves life semantics intact', () => {
  for (const kind of Object.keys(species)) {
    const garden = fresh(kind),
      record = garden.flowers[0],
      original = structuredClone(record.flower),
      now = start + species[kind].days * DAY;
    const expected = advance(structuredClone(original), now, true, record.settings);
    advanceTo(garden, now);
    const e = entry(garden),
      events = milestones(e),
      plan = stagePlan(kind);
    assert.deepEqual(record.flower, expected);
    assert.equal(events.length, plan.length);
    assert.deepEqual(
      events.map((event) => event.stage),
      plan.map((step) => step.key),
    );
    for (let i = 0; i < plan.length; i++) {
      assert.equal(events[i].source, 'observed');
      assert.equal(events[i].at, start + plan[i].growth);
      assert.equal(events[i].snapshot.growth, plan[i].growth);
      assert.equal(stage(events[i].snapshot), plan[i].label);
      assert.equal(events[i].pot, 'soil');
    }
    assert.equal(new Set(events.map((event) => event.id)).size, events.length);
  }
});

test('offline protected days and grace are replayed for milestones without changing the actual saved growth', () => {
  const garden = fresh('sunflower'),
    record = garden.flowers[0];
  record.settings.vacations = [{ start, end: start + 7 * DAY }];
  const before = structuredClone(record.flower),
    now = start + 10 * DAY;
  const expected = advance(structuredClone(before), now, false, record.settings);
  advanceTo(garden, now, false);
  assert.deepEqual(record.flower, expected);
  const events = milestones(entry(garden));
  assert.equal(events.at(-1).stage, 'bloom');
  for (const event of events) {
    const replay = advance(structuredClone(before), event.at, false, record.settings);
    assert.deepEqual(replay, event.snapshot);
  }
});

test('rest and recovery are transitions, repeat across cycles, and snapshots preserve their original containers', () => {
  const garden = fresh('sunflower', '小黄', 'clay'),
    record = garden.flowers[0];
  const wiltedAt = start + 4 * DAY;
  advanceTo(garden, wiltedAt, false);
  const originalEvents = structuredClone(entry(garden).events),
    wilt = record.flower.wilt;
  assert.equal(entry(garden).events.filter((e) => e.stage === 'resting').length, 1);
  record.settings.pot = 'cream';
  syncBook(garden);
  assert.equal(entry(garden).pot, 'cream');
  assert.deepEqual(entry(garden).events, originalEvents);
  const recoveredAt = wiltedAt + Math.ceil(wilt * 30 * 3600000) + 1000;
  advanceTo(garden, recoveredAt, true);
  assert.equal(entry(garden).events.filter((e) => e.stage === 'recovered').length, 1);
  assert.equal(entry(garden).events.find((e) => e.stage === 'recovered').pot, 'cream');
  let next = recoveredAt;
  while (absenceTime(recoveredAt, next) <= 4 * DAY) next += DAY;
  advanceTo(garden, next, false);
  advanceTo(garden, next + 31 * 3600000, true);
  assert.equal(entry(garden).events.filter((e) => e.stage === 'resting').length, 2);
  assert.equal(entry(garden).events.filter((e) => e.stage === 'recovered').length, 2);
  assert.equal(
    new Set(milestones(entry(garden)).map((e) => e.stage)).size,
    milestones(entry(garden)).length,
  );
});

test('a long offline interval captures stages, rest and death once and death never fabricates future stages', () => {
  const garden = fresh('rose'),
    record = garden.flowers[0];
  let now = start;
  while (absenceTime(start, now) < 30 * DAY) now += DAY;
  const expected = advance(structuredClone(record.flower), now, false, record.settings);
  advanceTo(garden, now, false);
  const e = entry(garden);
  assert.deepEqual(record.flower, expected);
  assert.equal(e.currentStage, '枯枝');
  assert.equal(e.events.filter((event) => event.stage === 'dead').length, 1);
  assert.equal(e.events.filter((event) => event.stage === 'resting').length, 1);
  assert.equal(
    e.events.some((event) => event.stage === 'bloom'),
    false,
  );
  const events = structuredClone(e.events);
  advanceTo(garden, now + 10 * DAY, true);
  assert.deepEqual(e.events, events);
  const death = e.events.find((event) => event.stage === 'dead');
  assert.ok(death.at <= now);
  assert.equal(death.snapshot.dead, true);
  assert.deepEqual(persisted(garden), garden);
});

test('frequent timer saves and backward clock changes do not multiply events or alter snapshots', () => {
  const garden = fresh(),
    record = garden.flowers[0];
  advanceTo(garden, start + 2 * DAY);
  const events = structuredClone(entry(garden).events);
  for (let n = 0; n < 100; n++) {
    advanceTo(garden, start + 2 * DAY + n * 10000);
    syncBook(garden);
  }
  assert.deepEqual(entry(garden).events, events);
  const before = structuredClone(record.flower);
  advanceTo(garden, start);
  assert.deepEqual(record.flower, before);
  assert.deepEqual(entry(garden).events, events);
});

test('each planting of a repeated species survives removal and reload as its own history', () => {
  let garden = fresh('daisy', '一号', 'soil'),
    firstId = garden.flowers[0].id;
  advanceTo(garden, start + 3 * DAY);
  const final = structuredClone(garden.flowers[0].flower);
  garden = addFlower(garden, { kind: 'daisy', name: '二号', pot: 'clay' }, start + DAY);
  const secondId = garden.activeFlowerId;
  garden = removeFlower(garden, firstId, start + 4 * DAY);
  garden = addFlower(garden, { kind: 'daisy', name: '三号', pot: 'cream' }, start + 5 * DAY);
  assert.equal(garden.book.entries.length, 3);
  assert.equal(new Set(garden.book.entries.map((e) => e.id)).size, 3);
  assert.deepEqual(entry(garden, firstId).flower, final);
  assert.equal(entry(garden, firstId).active, false);
  assert.equal(entry(garden, firstId).endedAt, start + 4 * DAY);
  assert.equal(entry(garden, firstId).events.at(-1).stage, 'removed');
  assert.equal(entry(garden, firstId).events.at(-1).pot, 'soil');
  assert.equal(entry(garden, secondId).name, '二号');
  assert.equal(entry(garden, secondId).active, true);
  for (const record of [...garden.flowers])
    garden = removeFlower(garden, record.id, start + 6 * DAY);
  assert.equal(garden.flowers.length, 0);
  assert.equal(garden.book.entries.length, 3);
  assert.ok(garden.book.entries.every((e) => !e.active));
  assert.deepEqual(persisted(garden), garden);
});

test('history repair after an older app advances the same save marks missing milestones as reconstructed', () => {
  let garden = fresh(),
    record = garden.flowers[0];
  record.flower.growth = 6 * DAY;
  record.flower.checked = start + 6 * DAY;
  const initialEvent = structuredClone(entry(garden).events[0]);
  garden = persisted(garden);
  assert.deepEqual(entry(garden).events[0], initialEvent);
  assert.equal(entry(garden).events.at(-1).stage, 'bud');
  assert.ok(
    entry(garden)
      .events.slice(1)
      .every((e) => e.at === null && e.source === 'recovered'),
  );
  assert.deepEqual(persisted(garden), garden);
});
test('invalid history placeholders are removed while valid snapshots and sparse event IDs survive', () => {
  let garden = fresh(),
    record = garden.flowers[0],
    first = entry(garden).events[0];
  first.id = record.id + ':3';
  const original = structuredClone(first);
  entry(garden).events.push(null, 42, 'broken', []);
  garden = persisted(garden);
  record = garden.flowers[0];
  assert.deepEqual(entry(garden).events, [original]);
  advanceTo(garden, start + 2 * DAY);
  const events = entry(garden).events;
  assert.deepEqual(events[0], original, 'previous stage snapshots and IDs are immutable');
  assert.equal(events.length, 3);
  assert.equal(new Set(events.map((event) => event.id)).size, 3);
  assert.deepEqual(persisted(garden), garden);
  garden = removeFlower(garden, record.id, start + 3 * DAY);
  const archived = entry(garden, record.id);
  assert.equal(new Set(archived.events.map((event) => event.id)).size, archived.events.length);
  assert.deepEqual(persisted(garden), garden);
});
