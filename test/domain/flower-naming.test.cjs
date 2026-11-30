const { test } = require('node:test'),
  assert = require('node:assert/strict');
const { create, DAY } = require('../../src/domain/lifecycle.cjs');
const {
  normalizeGarden,
  addFlower,
  renameFlower,
  removeFlower,
} = require('../../src/domain/garden.cjs');
const { advanceFlowerRecord } = require('../../src/domain/flower-book.cjs');
const start = Date.UTC(2026, 9, 16, 8);
const defaults = { pot: 'soil', size: 160, top: true, hidden: false };
const fresh = (name = '', kind = 'sunflower') =>
  addFlower(normalizeGarden({}, defaults), { kind, name }, start);
const reload = (garden) => normalizeGarden(JSON.parse(JSON.stringify(garden)), defaults);
const flower = (garden, id = garden.activeFlowerId) =>
  garden.flowers.find((record) => record.id === id).flower;
const rename = (garden, name, id = garden.activeFlowerId) =>
  renameFlower(garden, { flowerId: id, name });

test('blank planting uses the species label without spending the first name or later change', () => {
  let garden = fresh('  ');
  const id = garden.activeFlowerId,
    record = garden.flowers[0];
  Object.assign(record.flower, { growth: 2 * DAY, together: DAY });
  record.position = { x: 900, y: 500, width: 160, height: 248 };
  const before = structuredClone(record);
  assert.equal(flower(garden).name, '向日葵');
  assert.deepEqual(flower(garden).naming, { assigned: false, changes: 0 });
  garden = rename(garden, '  小黄  ');
  assert.equal(flower(garden).name, '小黄');
  assert.deepEqual(flower(garden).naming, { assigned: true, changes: 0 });
  const after = structuredClone(garden.flowers[0]);
  after.flower.name = before.flower.name;
  after.flower.naming = before.flower.naming;
  assert.deepEqual(after, before);
  assert.equal(garden.activeFlowerId, id);
  garden = rename(reload(garden), '金豆');
  assert.deepEqual(flower(garden).naming, { assigned: true, changes: 1 });
  assert.equal(flower(garden).name, '金豆');
  assert.throws(() => rename(reload(garden), '第三个名'), /不能再改/);
});

test('an initial assigned name permits exactly one later change, including an explicit species label', () => {
  for (const initial of ['小黄', '向日葵']) {
    let garden = fresh(initial);
    assert.deepEqual(flower(garden).naming, { assigned: true, changes: 0 });
    garden = rename(garden, '新名字');
    assert.deepEqual(flower(garden).naming, { assigned: true, changes: 1 });
    assert.throws(() => rename(garden, initial), /不能再改/);
  }
});

test('choosing the suggested label explicitly assigns it and remains assigned after restart', () => {
  let garden = fresh();
  garden = rename(garden, '向日葵');
  assert.deepEqual(flower(reload(garden)).naming, { assigned: true, changes: 0 });
  garden = rename(reload(garden), '小金');
  assert.deepEqual(flower(garden).naming, { assigned: true, changes: 1 });
  assert.throws(() => rename(reload(garden), '向日葵'), /不能再改/);
});

test('trimmed repeated submissions are idempotent before and after the allowed change', () => {
  let garden = fresh('小黄');
  const initial = structuredClone(garden);
  garden = rename(garden, '  小黄 \n');
  assert.deepEqual(garden, initial);
  garden = rename(garden, '金豆');
  const final = structuredClone(garden);
  for (let i = 0; i < 3; i++) garden = rename(reload(garden), ' 金豆 ');
  assert.deepEqual(garden, final);
});

test('missing, stale and invalid ids never fall back to the active flower or alter the garden', () => {
  const garden = fresh('小黄'),
    before = structuredClone(garden);
  for (const data of [
    undefined,
    null,
    {},
    [],
    { name: '错株' },
    { flowerId: 'gone', name: '错株' },
    { flowerId: '', name: '错株' },
    { flowerId: 7, name: '错株' },
    { flowerId: {}, name: '错株' },
  ]) {
    assert.throws(() => renameFlower(garden, data), /找不到/);
    assert.deepEqual(garden, before);
  }
});

test('invalid names cannot clear an assignment, consume a change or bypass the length limit', () => {
  for (const initial of ['', '小黄']) {
    const garden = fresh(initial),
      before = structuredClone(garden);
    for (const name of ['', ' \n\t ', undefined, null, 22, {}, [], '花'.repeat(13)]) {
      assert.throws(() => rename(garden, name));
      assert.deepEqual(garden, before);
    }
    const valid = rename(garden, ` ${'花'.repeat(12)} `);
    assert.equal(flower(valid).name, '花'.repeat(12));
  }
});

test('planting accepts twelve characters and rejects longer names without planting or truncating', () => {
  for (const name of ['花'.repeat(12), 'sunflower123'])
    assert.equal(flower(fresh(` ${name} `)).name, name);
  const garden = fresh('小黄'),
    before = structuredClone(garden);
  for (const name of ['花'.repeat(13), 'sunflower1234']) {
    assert.throws(() => addFlower(garden, { kind: 'tulip', name }, start + 1), /最多 12 个字符/);
    assert.deepEqual(garden, before);
  }
});

test('existing long names survive reload and remain subject to the original one-change quota', () => {
  let garden = fresh('小黄');
  const oldName = '花'.repeat(24),
    id = garden.activeFlowerId;
  flower(garden).name = oldName;
  garden.book.entries.find((entry) => entry.id === id).name = oldName;
  garden = reload(garden);
  assert.equal(flower(garden).name, oldName);
  assert.equal(garden.book.entries.find((entry) => entry.id === id).name, oldName);
  garden = rename(garden, '花'.repeat(12));
  assert.equal(flower(garden).name, '花'.repeat(12));
  assert.deepEqual(flower(garden).naming, { assigned: true, changes: 1 });
  assert.throws(() => rename(garden, '小花'), /不能再改/);
});

test('three plants keep independent naming quotas and editing a different id preserves selection', () => {
  let garden = fresh();
  garden = addFlower(garden, { kind: 'sunflower', name: '二号' }, start + 1);
  garden = addFlower(garden, { kind: 'tulip', name: '三号' }, start + 2);
  const [one, two, three] = garden.flowers.map((record) => record.id),
    lastBefore = structuredClone(garden.flowers[2]);
  garden = rename(garden, '一号', one);
  garden = rename(garden, '二号新名', two);
  assert.equal(garden.activeFlowerId, three);
  assert.deepEqual(garden.flowers[2], lastBefore);
  assert.deepEqual(flower(garden, one).naming, { assigned: true, changes: 0 });
  assert.deepEqual(flower(garden, two).naming, { assigned: true, changes: 1 });
  garden = rename(garden, '一号新名', one);
  garden = rename(garden, '三号新名', three);
  assert.ok(garden.flowers.every((record) => record.flower.naming.changes === 1));
  for (const id of [one, two, three]) assert.throws(() => rename(garden, '再改', id), /不能再改/);
});

test('legacy migration determines naming once while preserving names, settings and lifecycle data', () => {
  for (const [name, assigned] of [
    ['向日葵', false],
    ['', false],
    ['小黄', true],
    [' 小黄 ', true],
  ]) {
    const old = create('sunflower', name, start);
    delete old.naming;
    old.name = name;
    Object.assign(old, { growth: DAY, together: 123, wilt: 0.1, checked: start + DAY });
    const raw = {
        flower: old,
        settings: { ...defaults, pot: 'clay' },
        position: { x: 777, y: 444, width: 160, height: 248 },
      },
      before = structuredClone(raw);
    const garden = normalizeGarden(raw, defaults),
      f = flower(garden),
      record = garden.flowers[0];
    assert.deepEqual(f, { ...old, naming: { assigned, changes: 0 } });
    assert.deepEqual(raw, before);
    assert.deepEqual(record.settings, raw.settings);
    assert.deepEqual(record.position, raw.position);
    assert.deepEqual(reload(garden), garden);
  }
  let garden = fresh('小黄');
  garden = rename(garden, '向日葵');
  assert.deepEqual(flower(reload(garden)).naming, { assigned: true, changes: 1 });
  assert.throws(() => rename(reload(garden), '不能重置'), /不能再改/);
});

test('renaming updates the current book record and future snapshots without rewriting old stage names', () => {
  let garden = fresh('小黄');
  const id = garden.activeFlowerId;
  const originalEvents = structuredClone(garden.book.entries[0].events);
  garden = rename(garden, '金豆');
  let entry = garden.book.entries[0];
  assert.equal(entry.name, '金豆');
  assert.equal(entry.flower.name, '金豆');
  assert.deepEqual(entry.flower.naming, { assigned: true, changes: 1 });
  assert.deepEqual(entry.events, originalEvents);
  advanceFlowerRecord(garden, garden.flowers[0], start + DAY, true);
  entry = garden.book.entries[0];
  assert.equal(entry.events.at(-1).snapshot.name, '金豆');
  assert.equal(entry.events[0].snapshot.name, '小黄');
  garden = removeFlower(garden, id, start + 2 * DAY);
  garden = reload(garden);
  entry = garden.book.entries[0];
  assert.equal(entry.active, false);
  assert.equal(entry.name, '金豆');
  assert.deepEqual(entry.flower.naming, { assigned: true, changes: 1 });
  assert.deepEqual(entry.events.at(-1).snapshot.naming, { assigned: true, changes: 1 });
  assert.throws(() => rename(garden, '不能改归档', id), /找不到/);
});

test('an active dead flower can be named without changing its lifecycle or reviving it', () => {
  let garden = fresh();
  flower(garden).dead = true;
  flower(garden).wilt = 1;
  garden = rename(garden, '留下的花');
  assert.equal(flower(garden).dead, true);
  assert.equal(flower(garden).wilt, 1);
  assert.deepEqual(flower(garden).naming, { assigned: true, changes: 0 });
});
