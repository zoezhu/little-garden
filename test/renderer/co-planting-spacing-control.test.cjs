const { test } = require('node:test');
const assert = require('node:assert/strict');
const moduleReady = import('../../src/renderer/garden/co-planting-spacing-control.js');
const state = (clusterId = 'group-a', flowerId = 'a', spacing = 100) => ({
  activeFlowerId: flowerId,
  recordId: flowerId,
  cluster: clusterId ? { id: clusterId, memberIds: [flowerId, 'companion'], spacing } : null,
});
const settle = () => new Promise((resolve) => setImmediate(resolve));

async function harness() {
  const { createCoPlantingSpacingControl } = await moduleReady;
  const timers = new Map(),
    requests = [],
    displayed = [];
  let current = state(),
    busy = false,
    nextTimer = 0;
  const control = createCoPlantingSpacingControl({
    getState: () => current,
    isBusy: () => busy,
    save: (data) =>
      new Promise((resolve, reject) =>
        requests.push({ data: structuredClone(data), resolve, reject }),
      ),
    onChange: () => displayed.push(control.value),
    timers: {
      setTimeout(callback, delay) {
        timers.set(++nextTimer, { callback, delay });
        return nextTimer;
      },
      clearTimeout(id) {
        timers.delete(id);
      },
    },
  });
  return {
    control,
    timers,
    requests,
    displayed,
    render(next) {
      current = next;
    },
    busy(value) {
      busy = value;
    },
    get state() {
      return current;
    },
    flush() {
      const waiting = [...timers.values()];
      timers.clear();
      for (const timer of waiting) timer.callback();
    },
  };
}

test('spacing previews immediately, throttles inputs and preserves its newest draft through broadcasts', async () => {
  const h = await harness();
  assert.equal(h.control.value, 100);
  for (const value of [110, 120, 135]) h.control.update(value);
  assert.equal(h.control.value, 135);
  assert.equal(h.requests.length, 0);
  assert.equal(h.timers.size, 1);
  assert.equal([...h.timers.values()][0].delay, 80);
  h.render(state('group-a', 'a', 100));
  assert.equal(h.control.value, 135);
  h.flush();
  assert.deepEqual(h.requests[0].data, { flowerId: 'a', clusterId: 'group-a', spacing: 135 });
  h.control.update(155, true);
  assert.equal(h.requests.length, 1, 'one request per group is in flight');
  h.render(state('group-a', 'a', 135));
  assert.equal(h.control.value, 155);
  h.requests[0].resolve(state('group-a', 'a', 135));
  await settle();
  assert.equal(
    h.requests.length,
    2,
    'release flushes the newer value immediately after the current write',
  );
  assert.equal(h.requests[1].data.spacing, 155);
  h.requests[1].resolve(state('group-a', 'a', 155));
  await settle();
  assert.equal(h.state.cluster.spacing, 155);
  assert.equal(h.control.value, 155);
});

test('switching members shares the group draft while switching groups keeps requests bound to their source', async () => {
  const h = await harness();
  h.control.update(140);
  h.render(state('group-a', 'companion', 100));
  assert.equal(h.control.value, 140);
  h.render(state('group-b', 'b', 75));
  assert.equal(h.control.value, 75);
  h.control.update(90, true);
  h.flush();
  assert.deepEqual(
    h.requests.map((r) => r.data),
    [
      { flowerId: 'b', clusterId: 'group-b', spacing: 90 },
      { flowerId: 'a', clusterId: 'group-a', spacing: 140 },
    ],
  );
  h.requests[1].resolve(state('group-b', 'b', 75));
  await settle();
  assert.equal(h.control.value, 90, 'the old group reply cannot reset the new group draft');
  assert.equal(h.state.cluster.spacing, 75);
  h.requests[0].resolve(state('group-b', 'b', 90));
  await settle();
  assert.equal(h.state.cluster.spacing, 90);
});

test('splitting and regrouping cannot retarget delayed writes and rejected saves restore stored spacing', async () => {
  const h = await harness();
  h.control.update(130);
  h.render(state(null));
  assert.equal(h.control.value, 55);
  h.flush();
  assert.deepEqual(h.requests[0].data, { flowerId: 'a', clusterId: 'group-a', spacing: 130 });
  h.render(state('regrouped', 'a', 80));
  h.requests[0].resolve(null);
  await settle();
  assert.equal(h.control.value, 80);
  h.control.update(120, true);
  h.requests[1].reject(Error('group changed'));
  await settle();
  assert.equal(h.control.value, 80);
  assert.equal(h.timers.size, 0);
});

test('release flushes a pending timer without duplicate writes and input obeys the shared range', async () => {
  const h = await harness();
  h.busy(true);
  h.control.update(120, true);
  assert.equal(h.requests.length, 0);
  h.busy(false);
  for (const bad of [NaN, Infinity, null, '', 'no']) h.control.update(bad);
  assert.equal(h.timers.size, 0);
  h.control.update(162);
  assert.equal(h.control.value, 160);
  h.control.update('160', true);
  assert.equal(h.timers.size, 0);
  assert.equal(h.requests.length, 1);
  h.control.update('160', true);
  h.requests[0].resolve(state('group-a', 'a', 160));
  await settle();
  assert.equal(h.requests.length, 1, 'a release of the in-flight value is not saved twice');
  h.control.update(23, true);
  assert.equal(h.requests[1].data.spacing, 25);
  h.requests[1].resolve(state('group-a', 'a', 25));
  await settle();
});

test('a new compact default does not rewrite legacy or explicitly saved group spacing', async () => {
  const h = await harness(),
    legacy = state();
  delete legacy.cluster.spacing;
  h.render(legacy);
  assert.equal(
    h.control.value,
    100,
    'old groups without the field keep their original reference spacing',
  );
  h.control.update(100, true);
  assert.equal(h.requests.length, 0, 'showing the existing spacing is not a migration write');
  assert.equal(Object.hasOwn(legacy.cluster, 'spacing'), false);
  h.render(state('explicit', 'a', 125));
  assert.equal(h.control.value, 125, 'an intentional saved choice is preserved');
  h.render(state('compact', 'a', 40));
  assert.equal(h.control.value, 40);
  h.render(state(null));
  assert.equal(h.control.value, 55, 'an empty control uses the new compact default');
  assert.equal(h.requests.length, 0);
  assert.equal(h.timers.size, 0);
});
