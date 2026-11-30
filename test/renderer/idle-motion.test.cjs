const { test } = require('node:test');
const assert = require('node:assert/strict');
const idleModule = import('../../src/renderer/desktop/idle-motion.js');
const MINUTE = 60000,
  DURATION = 4800;

function fakeClock() {
  let now = 0,
    nextId = 0;
  const jobs = new Map();
  return {
    now: () => now,
    get pending() {
      return jobs.size;
    },
    get nextAt() {
      return Math.min(...[...jobs.values()].map((job) => job.at));
    },
    setTimeout(callback, delay) {
      const id = ++nextId;
      jobs.set(id, { at: now + delay, callback });
      return id;
    },
    clearTimeout(id) {
      jobs.delete(id);
    },
    advance(target) {
      assert.ok(target >= now);
      let iterations = 0;
      for (;;) {
        const next = [...jobs]
          .filter(([, job]) => job.at <= target)
          .sort((a, b) => a[1].at - b[1].at || a[0] - b[0])[0];
        if (!next) break;
        assert.ok(++iterations < 1000, 'idle motion must not spin or use frame-sized timers');
        jobs.delete(next[0]);
        now = next[1].at;
        next[1].callback();
      }
      now = target;
    },
    resumeAt(target) {
      assert.ok(target >= now);
      now = target;
      const due = [...jobs]
        .filter(([, job]) => job.at <= target)
        .sort((a, b) => a[1].at - b[1].at || a[0] - b[0]);
      for (const [id, job] of due) if (jobs.delete(id)) job.callback();
    },
  };
}

async function harness({
  values = [0],
  canPlay = () => true,
  clock = fakeClock(),
  onPlay,
  durationMs = DURATION,
} = {}) {
  const { idleMotion } = await idleModule;
  const plays = [];
  let samples = 0;
  const random = () => values[Math.min(samples++, values.length - 1)];
  const idle = idleMotion(
    () => {
      plays.push(clock.now());
      onPlay?.();
    },
    { timers: clock, random, now: clock.now, canPlay, durationMs },
  );
  return {
    idle,
    clock,
    plays,
    get samples() {
      return samples;
    },
  };
}

test('idle constants are thirty to sixty minutes, a three to ten second quiet gap and one second late allowance', async () => {
  const { IDLE_MIN_MS, IDLE_MAX_MS, IDLE_GAP_MIN_MS, IDLE_GAP_MAX_MS, IDLE_LATE_MS } =
    await idleModule;
  assert.equal(IDLE_MIN_MS, 30 * MINUTE);
  assert.equal(IDLE_MAX_MS, 60 * MINUTE);
  assert.equal(IDLE_GAP_MIN_MS, 3000);
  assert.equal(IDLE_GAP_MAX_MS, 10000);
  assert.equal(IDLE_LATE_MS, 1000);
});

test('each long-wait sample reaches the expected thirty to sixty minute boundary', async () => {
  for (const [sample, minutes] of [
    [0, 30],
    [0.25, 37.5],
    [0.5, 45],
    [0.75, 52.5],
    [1, 60],
  ]) {
    const h = await harness({ values: [sample, 0, 0] });
    h.idle.setActive(true);
    assert.equal(h.clock.nextAt, minutes * MINUTE);
    assert.equal(h.clock.pending, 1);
    h.clock.advance(minutes * MINUTE - 1);
    assert.deepEqual(h.plays, []);
    h.clock.advance(minutes * MINUTE);
    assert.deepEqual(h.plays, [minutes * MINUTE]);
    assert.equal(h.clock.pending, 1);
    h.idle.cancel();
    assert.equal(h.clock.pending, 0);
  }
});

test('the random three to ten second gap starts after the first complete 4.8 second gesture', async () => {
  for (const [sample, gap] of [
    [0, 3000],
    [0.25, 4750],
    [0.5, 6500],
    [0.75, 8250],
    [1, 10000],
  ]) {
    const h = await harness({ values: [0, sample, 1] });
    h.idle.setActive(true);
    h.clock.advance(30 * MINUTE);
    const second = 30 * MINUTE + DURATION + gap;
    assert.equal(h.clock.nextAt, second);
    h.clock.advance(second - 1);
    assert.equal(h.plays.length, 1);
    h.clock.advance(second);
    assert.deepEqual(h.plays, [30 * MINUTE, second]);
    assert.equal(h.clock.nextAt, second + DURATION);
    h.clock.advance(second + DURATION);
    assert.equal(h.clock.nextAt, second + DURATION + 60 * MINUTE);
    assert.equal(h.plays.length, 2);
    assert.equal(h.samples, 3);
    assert.equal(h.clock.pending, 1);
  }
});

test('the caller gesture duration controls both the gap anchor and the next cycle anchor', async () => {
  const h = await harness({ values: [0, 0, 1], durationMs: 6200 });
  h.idle.setActive(true);
  h.clock.advance(30 * MINUTE);
  assert.equal(h.clock.nextAt, 30 * MINUTE + 9200);
  h.clock.advance(30 * MINUTE + 9200);
  assert.equal(h.clock.nextAt, 30 * MINUTE + 15400);
  h.clock.advance(30 * MINUTE + 15400);
  assert.equal(h.clock.nextAt, 90 * MINUTE + 15400);
});

test('inactive creation and repeated inactive updates do not sample or create timers', async () => {
  const h = await harness();
  h.idle.setActive(false);
  h.idle.setActive(false);
  h.idle.cancel();
  assert.equal(h.samples, 0);
  assert.equal(h.clock.pending, 0);
  h.clock.advance(24 * 60 * MINUTE);
  assert.deepEqual(h.plays, []);
});

test('same-value active updates never restart the long wait or pending second gesture', async () => {
  const h = await harness({ values: [0, 1, 0.5] });
  h.idle.setActive(true);
  for (const at of [1, 1000, 5 * MINUTE, 29 * MINUTE]) {
    h.clock.advance(at);
    h.idle.setActive(true);
    assert.equal(h.clock.nextAt, 30 * MINUTE);
  }
  assert.equal(h.samples, 1);
  h.clock.advance(30 * MINUTE);
  assert.deepEqual(h.plays, [30 * MINUTE]);
  assert.equal(h.samples, 2);
  h.clock.advance(30 * MINUTE + 5000);
  h.idle.setActive(true);
  assert.equal(h.clock.nextAt, 30 * MINUTE + DURATION + 10000);
  assert.equal(h.samples, 2);
});

test('every pair samples a gap and only draws the next long wait after the second gesture ends', async () => {
  const h = await harness({ values: [0, 0, 1, 1, 0.25] });
  h.idle.setActive(true);
  h.clock.advance(30 * MINUTE);
  assert.equal(h.samples, 2);
  assert.equal(h.clock.nextAt, 30 * MINUTE + 7800);
  h.clock.advance(30 * MINUTE + 7800);
  assert.equal(h.samples, 2);
  h.clock.advance(30 * MINUTE + 12600);
  assert.equal(h.samples, 3);
  assert.equal(h.clock.nextAt, 90 * MINUTE + 12600);
  h.clock.advance(90 * MINUTE + 12600);
  assert.equal(h.samples, 4);
  assert.equal(h.clock.nextAt, 90 * MINUTE + 27400);
  h.clock.advance(90 * MINUTE + 32200);
  assert.equal(h.samples, 5);
  assert.equal(h.clock.nextAt, 127.5 * MINUTE + 32200);
  assert.deepEqual(h.plays, [
    30 * MINUTE,
    30 * MINUTE + 7800,
    90 * MINUTE + 12600,
    90 * MINUTE + 27400,
  ]);
  assert.equal(h.clock.pending, 1);
});

test('turning visibility off discards any phase; returning starts a fresh full long wait', async () => {
  for (const offAt of [29 * MINUTE, 30 * MINUTE + 2000, 30 * MINUTE + 8000]) {
    const h = await harness();
    h.idle.setActive(true);
    h.clock.advance(offAt);
    h.idle.setActive(false);
    const count = h.plays.length;
    assert.equal(h.clock.pending, 0);
    h.clock.advance(100 * MINUTE);
    assert.equal(h.plays.length, count);
    h.idle.setActive(true);
    assert.equal(h.clock.nextAt, 130 * MINUTE);
    h.clock.advance(130 * MINUTE - 1);
    assert.equal(h.plays.length, count);
    h.clock.advance(130 * MINUTE);
    assert.equal(h.plays.length, count + 1);
  }
});

test('cancel is idempotent and cannot leave an old second action after reactivation', async () => {
  const h = await harness();
  h.idle.setActive(true);
  h.clock.advance(30 * MINUTE);
  h.idle.cancel();
  h.idle.cancel();
  assert.equal(h.clock.pending, 0);
  h.clock.advance(40 * MINUTE);
  assert.deepEqual(h.plays, [30 * MINUTE]);
  h.idle.setActive(true);
  assert.equal(h.clock.nextAt, 70 * MINUTE);
  h.clock.advance(70 * MINUTE);
  assert.deepEqual(h.plays, [30 * MINUTE, 70 * MINUTE]);
});

test('a busy first action is skipped and resampled instead of queued for catch-up playback', async () => {
  let available = false,
    checks = 0;
  const h = await harness({
    values: [0, 1, 0],
    canPlay: () => {
      checks++;
      return available;
    },
  });
  h.idle.setActive(true);
  h.clock.advance(30 * MINUTE);
  assert.equal(checks, 1);
  assert.deepEqual(h.plays, []);
  assert.equal(h.samples, 2);
  assert.equal(h.clock.nextAt, 90 * MINUTE);
  available = true;
  h.clock.advance(89 * MINUTE);
  assert.deepEqual(h.plays, []);
  h.clock.advance(90 * MINUTE);
  assert.equal(checks, 2);
  assert.deepEqual(h.plays, [90 * MINUTE]);
  assert.equal(h.clock.nextAt, 90 * MINUTE + 7800);
});

test('becoming busy during the pair skips its second action and starts a new long wait', async () => {
  let available = true;
  const h = await harness({ values: [0, 0, 1], canPlay: () => available });
  h.idle.setActive(true);
  h.clock.advance(30 * MINUTE);
  available = false;
  h.clock.advance(30 * MINUTE + 7800);
  assert.deepEqual(h.plays, [30 * MINUTE]);
  assert.equal(h.clock.nextAt, 90 * MINUTE + 7800);
  assert.equal(h.clock.pending, 1);
  available = true;
  h.clock.advance(31 * MINUTE);
  assert.deepEqual(h.plays, [30 * MINUTE]);
});

test('an action at most one second late is allowed and anchors its gap to actual playback', async () => {
  for (const late of [0, 1, 999, 1000]) {
    const h = await harness();
    h.idle.setActive(true);
    const actual = 30 * MINUTE + late;
    h.clock.resumeAt(actual);
    assert.deepEqual(h.plays, [actual]);
    assert.equal(h.clock.nextAt, actual + 7800);
    assert.equal(h.clock.pending, 1);
  }
});

test('sleep more than one second past the first deadline never causes accumulated playback', async () => {
  for (const late of [1001, 12 * 60 * MINUTE, 30 * 24 * 60 * MINUTE]) {
    const h = await harness({ values: [0, 1, 0] });
    h.idle.setActive(true);
    const actual = 30 * MINUTE + late;
    h.clock.resumeAt(actual);
    assert.deepEqual(h.plays, []);
    assert.equal(h.samples, 2);
    assert.equal(h.clock.pending, 1);
    assert.equal(h.clock.nextAt, actual + 60 * MINUTE);
    h.clock.advance(actual + 60 * MINUTE - 1);
    assert.deepEqual(h.plays, []);
    h.clock.advance(actual + 60 * MINUTE);
    assert.deepEqual(h.plays, [actual + 60 * MINUTE]);
  }
});

test('sleeping between the two actions skips the stale second action on wake', async () => {
  const h = await harness({ values: [0, 0, 1] });
  h.idle.setActive(true);
  h.clock.advance(30 * MINUTE);
  h.clock.resumeAt(60 * MINUTE);
  assert.deepEqual(h.plays, [30 * MINUTE]);
  assert.equal(h.clock.nextAt, 120 * MINUTE);
  assert.equal(h.clock.pending, 1);
  h.clock.advance(120 * MINUTE);
  assert.deepEqual(h.plays, [30 * MINUTE, 120 * MINUTE]);
});

test('a full day at minimum waits still contains isolated two-action pairs, not a rapid animation loop', async () => {
  const h = await harness();
  h.idle.setActive(true);
  h.clock.advance(24 * 60 * MINUTE);
  assert.equal(h.plays.length, 94);
  assert.equal(h.samples, 95);
  assert.equal(h.clock.pending, 1);
  for (let pair = 0; pair < 47; pair++) {
    const first = 30 * MINUTE + pair * (30 * MINUTE + 12600);
    assert.equal(h.plays[pair * 2], first);
    assert.equal(h.plays[pair * 2 + 1], first + 7800);
  }
  h.idle.cancel();
  h.clock.advance(48 * 60 * MINUTE);
  assert.equal(h.plays.length, 94);
  assert.equal(h.clock.pending, 0);
});

test('three flowers own independent long waits, gaps and cancellation', async () => {
  const clock = fakeClock(),
    a = await harness({ clock, values: [0] }),
    b = await harness({ clock, values: [0.5] }),
    c = await harness({ clock, values: [1] });
  a.idle.setActive(true);
  b.idle.setActive(true);
  c.idle.setActive(true);
  assert.equal(clock.pending, 3);
  clock.advance(30 * MINUTE);
  assert.deepEqual(a.plays, [30 * MINUTE]);
  a.idle.cancel();
  clock.advance(60 * MINUTE);
  assert.deepEqual(a.plays, [30 * MINUTE]);
  assert.deepEqual(b.plays, [45 * MINUTE, 45 * MINUTE + 11300]);
  assert.deepEqual(c.plays, [60 * MINUTE]);
  assert.equal(clock.pending, 2);
});

test('cancelling from playback prevents the second action and any future cycle', async () => {
  let h;
  h = await harness({ onPlay: () => h.idle.cancel() });
  h.idle.setActive(true);
  h.clock.advance(30 * MINUTE);
  assert.deepEqual(h.plays, [30 * MINUTE]);
  assert.equal(h.clock.pending, 0);
  h.clock.advance(24 * 60 * MINUTE);
  assert.deepEqual(h.plays, [30 * MINUTE]);
});
