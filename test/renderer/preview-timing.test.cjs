const { test } = require('node:test');
const assert = require('node:assert/strict');
const moduleReady = import('../../src/renderer/previews/preview-timing.js');
const durationReady = import('../../src/rendering/gesture-poses.js');

test('motion previews retain the observation delay, quiet gap and final rest', async () => {
  const { gestureAt } = await moduleReady;
  for (const time of [-1, 0, 0.999, 5.8, 6.5, 6.999, 11.8, 13, 20])
    assert.equal(gestureAt(time), -1, 'rest at ' + time);
});

test('both preview gestures start exactly at one and seven seconds and finish at the original duration', async () => {
  const [{ gestureAt }, { GESTURE_DURATION }] = await Promise.all([moduleReady, durationReady]);
  for (const start of [1, 7]) {
    assert.equal(gestureAt(start), 0);
    assert.equal(gestureAt(start + 2), 2);
    assert.ok(
      Math.abs(gestureAt(start + GESTURE_DURATION - 0.001) - (GESTURE_DURATION - 0.001)) < 1e-8,
    );
    assert.equal(gestureAt(start + GESTURE_DURATION), -1);
  }
});
