const { test } = require('node:test'),
  assert = require('node:assert/strict');
const {
  absenceTime,
  setVacation,
  onVacation,
  returnTime,
  calendarKnown,
} = require('../../src/domain/absence.cjs');
const { DAY, create, advance } = require('../../src/domain/lifecycle.cjs');
const at = (s) => new Date(s).getTime();
test('Friday evening to Monday morning counts only weekday hours', () => {
  const a = at('2026-10-16T18:00:00'),
    b = at('2026-10-19T09:00:00');
  assert.equal(absenceTime(a, b), 15 * 3600000);
  const f = create('tulip', '花', a);
  advance(f, b, false);
  assert.equal(f.wilt, 0);
  assert.equal(f.growth, b - a);
});
test('National Day, Spring Festival and make-up weekends protect offline growth', () => {
  for (const [a, b] of [
    ['2026-10-01', '2026-10-08'],
    ['2026-02-15', '2026-02-24'],
    ['2026-10-10', '2026-10-12'],
  ]) {
    const start = at(a + 'T00:00:00'),
      end = at(b + 'T00:00:00'),
      f = create('tulip', '花', start);
    assert.equal(absenceTime(start, end), 0);
    advance(f, end, false);
    assert.equal(f.wilt, 0);
    assert.equal(f.growth, end - start);
  }
});
test('all seven verified 2026 holiday ranges are exempt', () => {
  for (const [a, b] of [
    ['01-01', '01-04'],
    ['02-15', '02-24'],
    ['04-04', '04-07'],
    ['05-01', '05-06'],
    ['06-19', '06-22'],
    ['09-25', '09-28'],
    ['10-01', '10-08'],
  ])
    assert.equal(absenceTime(at('2026-' + a + 'T00:00:00'), at('2026-' + b + 'T00:00:00')), 0);
});
test('long vacation survives serialization and still flowers without dying', () => {
  const start = at('2026-07-01T09:00:00'),
    policy = {};
  setVacation(policy, '2026-09-01', start);
  const saved = JSON.parse(JSON.stringify({ f: create('sunflower', '花', start), policy })),
    end = returnTime('2026-09-01');
  advance(saved.f, end, false, saved.policy);
  assert.equal(saved.f.dead, false);
  assert.equal(saved.f.wilt, 0);
  assert.equal(saved.f.growth, 9 * DAY);
  assert.equal(absenceTime(start, end, saved.policy), 0);
  assert.equal(onVacation(end, saved.policy), false);
  assert.equal(absenceTime(end, end + DAY, saved.policy), DAY);
});
test('ending or adjusting vacation preserves already-earned exemption', () => {
  const start = at('2026-07-01T09:00:00'),
    back = at('2026-07-03T12:00:00'),
    policy = {};
  setVacation(policy, '2026-07-10', start);
  setVacation(policy, null, back);
  assert.equal(absenceTime(start, back, policy), 0);
  assert.equal(absenceTime(back, back + 3600000, policy), 3600000);
  setVacation(policy, '2026-07-20', back + 3600000);
  assert.equal(absenceTime(start, returnTime('2026-07-20'), policy), 3600000);
});
test('vacation pauses existing wilt, never heals or resurrects it', () => {
  const start = at('2026-07-06T00:00:00'),
    f = create('tulip', '花', start),
    policy = {};
  advance(f, start + 4 * DAY, false, policy);
  const before = { ...f };
  setVacation(policy, '2026-09-01', start + 4 * DAY);
  advance(f, returnTime('2026-09-01'), false, policy);
  assert.equal(f.wilt, before.wilt);
  assert.equal(f.growth, before.growth);
  assert.equal(f.dead, false);
  f.dead = true;
  advance(f, returnTime('2026-09-02'), true, policy);
  assert.equal(f.dead, true);
});
test('incremental ticks and a single offline advance agree across holidays', () => {
  const start = at('2026-09-24T18:00:00'),
    end = at('2026-10-14T09:00:00'),
    a = create('tulip', '花', start),
    b = { ...a };
  advance(a, end, false);
  for (let t = start + 3600000; t < end; t += 3600000) advance(b, t, false);
  advance(b, end, false);
  assert.equal(a.growth, b.growth);
  assert.equal(a.wilt, b.wilt);
  assert.equal(a.dead, b.dead);
});
test('unknown year protects the flower instead of guessing holidays', () => {
  assert.equal(calendarKnown(returnTime('2027-01-01')), false);
  assert.equal(absenceTime(returnTime('2027-01-01'), returnTime('2028-01-01')), 0);
});
test('invalid and past return dates are rejected without changing policy', () => {
  const policy = {},
    now = at('2026-07-01T12:00:00');
  for (const value of ['', '2026-02-30', '2026-07-01', '2026-06-30', {}, 42])
    assert.throws(() => setVacation(policy, value, now));
  assert.deepEqual(policy, {});
});
test('weekend across daylight-saving boundary uses actual elapsed hours', () => {
  const previous = process.env.TZ;
  process.env.TZ = 'America/New_York';
  try {
    const a = at('2026-03-06T18:00:00'),
      b = at('2026-03-09T09:00:00');
    assert.equal(absenceTime(a, b), 15 * 3600000);
    assert.equal(b - a, 62 * 3600000);
  } finally {
    if (previous === undefined) delete process.env.TZ;
    else process.env.TZ = previous;
  }
});
test('invalid saved vacation entries cannot block valid exemptions or the lifecycle', () => {
  const start = at('2026-07-06T00:00:00'),
    valid = { start, end: start + DAY };
  const policy = {
      vacations: [
        null,
        17,
        'bad',
        {},
        [],
        { start, end: start - 1 },
        { start: 'yesterday', end: start + DAY },
        valid,
      ],
    },
    before = structuredClone(policy);
  assert.equal(onVacation(start, policy), true);
  assert.equal(onVacation(start + DAY, policy), false);
  assert.equal(absenceTime(start, start + 2 * DAY, policy), DAY);
  const f = create('sunflower', '花', start);
  advance(f, start + 2 * DAY, false, policy);
  assert.equal(f.growth, 2 * DAY);
  assert.equal(f.wilt, 0);
  assert.deepEqual(policy, before);
  setVacation(policy, null, start + DAY / 2);
  assert.deepEqual(policy.vacations, [{ start, end: start + DAY / 2 }]);
});
test('invalid clock bounds do not create unbounded absence intervals', () => {
  const start = at('2026-07-06T00:00:00');
  for (const invalid of [NaN, Infinity, -Infinity]) {
    assert.equal(absenceTime(start, invalid), 0);
    assert.equal(absenceTime(invalid, start), 0);
  }
});
