const { test } = require('node:test');
const assert = require('node:assert/strict');

const moduleReady = import('../../src/renderer/garden/transparency-control.js');

async function control() {
  const { createTransparencyControl } = await moduleReady;
  const timers = new Map(),
    requests = [],
    displayed = [];
  let timerId = 0,
    state = { activeFlowerId: 'first', settings: {} },
    switching = false;
  const controller = createTransparencyControl({
    getState: () => state,
    isSwitching: () => switching,
    save: (data) =>
      new Promise((resolve) => requests.push({ data: structuredClone(data), resolve })),
    onChange: () => displayed.push(controller.value),
    timers: {
      setTimeout(callback, delay) {
        timers.set(++timerId, { callback, delay });
        return timerId;
      },
      clearTimeout: (id) => timers.delete(id),
    },
  });
  return {
    controller,
    requests,
    timers,
    displayed,
    render(next) {
      state = next;
    },
    busy(value) {
      switching = value;
    },
    get state() {
      return state;
    },
    flush() {
      const pending = [...timers.values()];
      timers.clear();
      for (const { callback } of pending) callback();
    },
  };
}
const settle = () => new Promise((resolve) => setImmediate(resolve));
const state = (id, transparency) => ({ activeFlowerId: id, settings: { transparency } });

test('transparency batches slider input and keeps the newest draft during old state broadcasts', async () => {
  const h = await control();
  assert.equal(h.controller.value, 0);
  for (const value of [20, 40, 60]) h.controller.update(value);
  assert.equal(h.requests.length, 0);
  assert.equal(h.timers.size, 1);
  assert.equal([...h.timers.values()][0].delay, 80);
  assert.equal(h.displayed.at(-1), 60);
  h.flush();
  assert.deepEqual(h.requests[0].data, { flowerId: 'first', transparency: 60 });
  h.controller.update(80, true);
  h.render(state('first', 60));
  assert.equal(h.controller.value, 80);
  assert.equal(h.requests.length, 1, 'only one request per flower is in flight');
  h.requests[0].resolve(state('first', 60));
  await settle();
  assert.equal(h.requests.length, 2, 'the latest value is saved as soon as the prior write ends');
  assert.deepEqual(h.requests[1].data, { flowerId: 'first', transparency: 80 });
  h.requests[1].resolve(state('first', 80));
  await settle();
  assert.equal(h.displayed.at(-1), 80);
  assert.equal(h.state.settings.transparency, 80);
});

test('changing flowers cannot retarget a queued transparency write or display the other draft', async () => {
  const h = await control();
  h.controller.update(65);
  h.render(state('second', 10));
  assert.equal(h.controller.value, 10);
  h.flush();
  assert.deepEqual(h.requests[0].data, { flowerId: 'first', transparency: 65 });
  h.controller.update(100, true);
  assert.deepEqual(h.requests[1].data, { flowerId: 'second', transparency: 100 });
  h.requests[0].resolve(state('second', 10));
  await settle();
  assert.equal(h.displayed.at(-1), 100);
  h.requests[1].resolve(state('second', 100));
  await settle();
  h.render(state('first', 65));
  assert.equal(h.controller.value, 65);
});

test('failed transparency saves restore the saved value and switching disables input', async () => {
  const h = await control();
  h.render(state('first', 25));
  h.busy(true);
  h.controller.update(70, true);
  assert.equal(h.requests.length, 0);
  h.busy(false);
  h.controller.update(70, true);
  h.requests[0].resolve(null);
  await settle();
  assert.equal(h.displayed.at(-1), 25);
  h.controller.update(0, true);
  h.requests[1].resolve(state('first', 0));
  await settle();
  assert.equal(h.controller.value, 0);
});

test('releasing the slider flushes its pending timer without saving twice', async () => {
  const h = await control();
  h.controller.update('45');
  assert.equal(h.timers.size, 1);
  h.controller.update('45', true);
  assert.equal(h.timers.size, 0);
  assert.equal(h.requests.length, 1);
  h.flush();
  assert.equal(h.requests.length, 1);
  h.requests[0].resolve(state('first', 45));
  await settle();
  assert.equal(h.controller.value, 45);
});

test('releasing an in-flight value does not duplicate the save or rewrite an unchanged setting', async () => {
  const h = await control();
  h.render(state('first', 25));
  h.controller.update('25', true);
  assert.equal(h.requests.length, 0);
  assert.equal(h.timers.size, 0);
  h.controller.update('45');
  h.flush();
  assert.equal(h.requests.length, 1);
  h.controller.update('45', true);
  h.requests[0].resolve(state('first', 45));
  await settle();
  assert.equal(h.requests.length, 1);
  assert.equal(h.timers.size, 0);
  assert.equal(h.controller.value, 45);
});

test('transparency labels describe opaque, transparent and intermediate values', async () => {
  const { transparencyLabel } = await moduleReady;
  assert.equal(transparencyLabel(0), '0%，不透明');
  assert.equal(transparencyLabel(100), '100%，完全透明');
  assert.equal(transparencyLabel(45), '45% 透明');
});

test('a group shares one transparency draft when selecting another member', async () => {
  const h = await control(),
    group = (id, transparency) => ({ ...state(id, transparency), cluster: { id: 'together' } });
  h.render(group('first', 10));
  h.controller.update(40);
  h.render(group('second', 10));
  assert.equal(h.controller.value, 40, 'the selected member sees the pending group value');
  h.controller.update(65, true);
  assert.deepEqual(h.requests[0].data, {
    flowerId: 'second',
    clusterId: 'together',
    transparency: 65,
  });
  assert.equal(h.timers.size, 0);
  h.requests[0].resolve(group('second', 65));
  await settle();
  assert.equal(h.state.settings.transparency, 65);
  h.render(group('first', 65));
  assert.equal(h.controller.value, 65);
});

test('splitting or regrouping a flower cannot retarget a queued group transparency write', async () => {
  const h = await control();
  h.render({ ...state('first', 20), cluster: { id: 'before' } });
  h.controller.update(90);
  h.render({ ...state('first', 15), cluster: null });
  assert.equal(h.controller.value, 15);
  h.flush();
  assert.deepEqual(h.requests[0].data, {
    flowerId: 'first',
    clusterId: 'before',
    transparency: 90,
  });
  h.controller.update(30, true);
  assert.deepEqual(h.requests[1].data, {
    flowerId: 'first',
    clusterId: null,
    transparency: 30,
  });
  h.render({ ...state('first', 5), cluster: { id: 'after' } });
  h.requests[0].resolve(null); // Main rejects the expired group scope.
  h.requests[1].resolve(null);
  await settle();
  assert.equal(h.controller.value, 5);
  assert.equal(h.state.settings.transparency, 5, 'old replies cannot change the new group');
});
