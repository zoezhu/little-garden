const { test } = require('node:test'),
  assert = require('node:assert/strict');
test('each note sways at 1 and 7 seconds, with no loop and cancellable delay', async () => {
  const { noteMotion } = await import('../../src/renderer/desktop/note-motion.js');
  let now = 0,
    id = 0;
  const jobs = new Map(),
    calls = [];
  const timers = {
    setTimeout(fn, ms) {
      jobs.set(++id, { at: now + ms, fn });
      return id;
    },
    clearTimeout(id) {
      jobs.delete(id);
    },
  };
  const advance = (t) => {
    now = t;
    for (const [id, j] of jobs)
      if (j.at <= now) {
        jobs.delete(id);
        j.fn();
      }
  };
  const motion = noteMotion(() => calls.push(now), timers);
  motion.start();
  assert.deepEqual(calls, []);
  advance(999);
  assert.equal(calls.length, 0);
  advance(1000);
  assert.deepEqual(calls, [1000]);
  advance(6999);
  assert.equal(calls.length, 1);
  advance(7000);
  assert.deepEqual(calls, [1000, 7000]);
  advance(13000);
  assert.equal(calls.length, 2);
  motion.start();
  motion.cancel();
  advance(19000);
  assert.equal(calls.length, 2);
  motion.start();
  advance(19500);
  motion.start();
  advance(20000);
  assert.equal(calls.length, 2);
  advance(20500);
  assert.equal(calls.length, 3);
  advance(26000);
  assert.equal(calls.length, 3);
  advance(26500);
  assert.equal(calls.length, 4);
  motion.start();
  advance(27500);
  motion.cancel();
  advance(40000);
  assert.equal(calls.length, 5);
});
