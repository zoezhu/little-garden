const { test } = require('node:test'),
  assert = require('node:assert/strict');
const { DAY, create, advance, stage } = require('../../src/domain/lifecycle.cjs');
const { absenceTime } = require('../../src/domain/absence.cjs');
const start = new Date(2026, 0, 5).getTime();
function afterDays(days) {
  let at = start;
  while (absenceTime(start, at) < days * DAY) at += DAY;
  return at;
}
test('four ordinary weekdays wilt and stop growth after grace', () => {
  const f = create('sunflower', '花', start);
  advance(f, start + 4 * DAY, false);
  assert.equal(f.growth, 3 * DAY);
  assert.ok(f.wilt > 0);
  assert.equal(f.dead, false);
});
test('30 counted days without visibility is permanent death', () => {
  const f = create('daisy', '花', start),
    end = afterDays(30);
  advance(f, end, false);
  advance(f, end + DAY, true);
  assert.equal(f.dead, true);
});
test('visible companionship yields mature sunflower after nine real days', () => {
  const f = create('sunflower', '花', start);
  for (let d = 1; d <= 9; d++) advance(f, start + d * DAY, true);
  assert.equal(stage(f), '盛开');
  assert.equal(f.bloomed, start + 9 * DAY);
});
test('return on counted day 29 is recoverable and recovery accumulates', () => {
  const f = create('tulip', '花', start),
    end = afterDays(29);
  advance(f, end, false);
  const wilt = f.wilt;
  advance(f, end + 3600000, true);
  assert.ok(f.wilt < wilt);
  assert.equal(f.dead, false);
  const old = f.wilt;
  advance(f, end + 7200000, false);
  assert.equal(f.wilt, old);
});
test('backward clock never reverses growth', () => {
  const f = create('tulip', '花', start);
  advance(f, start + DAY, true);
  const old = { ...f };
  advance(f, start, false);
  assert.deepEqual(f, old);
});
test('health recovery takes priority over growth', () => {
  const f = create('sunflower', '花', start);
  advance(f, start + 15 * DAY, false);
  const old = f.growth;
  advance(f, start + 15 * DAY + 3600000, true);
  assert.equal(f.growth, old);
  assert.ok(f.wilt > 0);
});
test('non-finite clock values cannot poison persisted growth or health', () => {
  const f = create('sunflower', '花', start),
    before = structuredClone(f);
  for (const now of [NaN, Infinity, -Infinity])
    for (const visible of [false, true]) {
      advance(f, now, visible);
      assert.deepEqual(f, before);
    }
  const broken = { ...f, checked: null },
    snapshot = structuredClone(broken);
  advance(broken, start + DAY, true);
  assert.deepEqual(broken, snapshot);
});
