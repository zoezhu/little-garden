const { test } = require('node:test');
const assert = require('node:assert/strict');
const moduleReady = import('../../src/renderer/garden/plant-display-control.js');

function state(id = 'one', shown = true) {
  return {
    activeFlowerId: id,
    flower: { kind: 'tomato' },
    settings: { hidden: !shown },
    cluster: null,
    display: {
      shown,
      canHide: shown,
      canShow: !shown,
      scope: 'plant',
      memberIds: [id],
      reason: '',
    },
  };
}

async function harness(initial = state()) {
  const { createPlantDisplayControl } = await moduleReady;
  const calls = [],
    applied = [],
    messages = [],
    writes = [];
  const h = { state: initial, blocked: false, changes: 0, calls, applied, messages, writes };
  h.control = createPlantDisplayControl({
    getState: () => h.state,
    isBusy: () => h.blocked,
    save: (target) => {
      calls.push(target);
      return new Promise((resolve, reject) => writes.push({ resolve, reject }));
    },
    onSaved: (next) => {
      applied.push(next);
      h.state = next;
    },
    onMessage: (text) => messages.push(text),
    onChange: () => {
      h.changes++;
    },
  });
  return h;
}

test('display selection uses persisted intent and authoritative eligibility, not window visibility', async () => {
  const { displayState } = await moduleReady;
  const current = state();
  current.visible = false;
  current.display.canHide = false;
  current.display.reason = '终态尚未超过 10 天。';
  assert.equal(displayState(current).shown, true);
  const h = await harness(current);
  await h.control.update(false);
  assert.equal(h.calls.length, 0);
  assert.equal(h.messages.at(-1), current.display.reason);
  h.state = state('one', false);
  h.state.display.canShow = false;
  h.state.display.reason = '桌面已满，最多同时显示 5 处。';
  await h.control.update(true);
  assert.equal(h.calls.length, 0);
  assert.equal(h.messages.at(-1), h.state.display.reason);
});

test('hide and restore are repeatable, await persistence, and never create duplicate writes', async () => {
  const h = await harness();
  const before = structuredClone(h.state);
  const hiding = h.control.update(false);
  assert.equal(h.control.busy, true);
  assert.equal(h.control.pendingShown, false);
  await h.control.update(false);
  await h.control.update(true);
  assert.equal(h.calls.length, 1);
  assert.deepEqual(h.calls[0], { flowerId: 'one', clusterId: null, shown: false });
  assert.deepEqual(h.state, before, 'no optimistic mutation of the garden');
  h.writes[0].resolve(state('one', false));
  await hiding;
  assert.equal(h.control.busy, false);
  assert.equal(h.control.pendingShown, null);
  assert.equal(h.state.display.shown, false);
  const restoring = h.control.update(true);
  assert.equal(h.control.pendingShown, true);
  h.writes[1].resolve(state());
  await restoring;
  assert.deepEqual(h.calls[1], { flowerId: 'one', clusterId: null, shown: true });
  const again = h.control.update(false);
  h.writes[2].resolve(state('one', false));
  await again;
  assert.equal(h.applied.length, 3);
});

test('a rejected change restores controls and reports the main process explanation', async () => {
  const h = await harness(state('one', false));
  const action = h.control.update(true);
  h.writes[0].reject(Error('另一个窗口刚占用了最后一个名额。'));
  await action;
  assert.equal(h.control.busy, false);
  assert.equal(h.state.display.shown, false);
  assert.equal(h.applied.length, 0);
  assert.equal(h.messages.at(-1), '另一个窗口刚占用了最后一个名额。');
  assert.equal(h.changes, 2, 'controls refresh at the start and end of the request');
  const retry = h.control.update(true);
  h.writes[1].resolve(state());
  await retry;
  assert.equal(h.calls.length, 2);
  assert.equal(h.state.display.shown, true);
  assert.equal(h.control.busy, false);
});

test('one cluster member can hide and restore while its sibling and the shared capacity stay unchanged', async () => {
  const initial = state();
  initial.cluster = {
    id: 'cluster-one',
    memberIds: ['one', 'two'],
    settings: { hidden: false },
    members: [
      { id: 'one', shown: true },
      { id: 'two', shown: true },
    ],
  };
  initial.canPlant = false;
  initial.plantingUnitCount = 5;
  const h = await harness(initial);
  const hiding = h.control.update(false);
  const hidden = structuredClone(initial);
  hidden.settings.hidden = true;
  hidden.display = { ...hidden.display, shown: false, canShow: true };
  hidden.cluster.members[0].shown = false;
  // A state broadcast can precede the reply; it must neither block completion
  // nor leave the next restore click busy.
  h.state = hidden;
  assert.equal(h.control.pendingShown, false);
  h.writes[0].resolve(hidden);
  await hiding;
  assert.equal(h.control.busy, false);
  assert.equal(h.state.cluster.members[1].shown, true);
  assert.equal(h.state.canPlant, false);
  const restoring = h.control.update(true);
  assert.deepEqual(h.calls[1], { flowerId: 'one', clusterId: 'cluster-one', shown: true });
  h.state = initial;
  assert.equal(h.control.pendingShown, true);
  assert.equal(h.control.busy, true, 'early state broadcasts wait for the rendered-window reply');
  h.writes[1].resolve(initial);
  await restoring;
  assert.equal(h.control.busy, false);
  assert.equal(h.state.plantingUnitCount, 5);
  assert.equal(h.state.cluster.members[1].shown, true);
  assert.equal(h.applied.length, 2);
});

test('a failed first paint can roll back the state before rejection and leave restoration ready to retry', async () => {
  const h = await harness(state('one', false));
  const first = h.control.update(true);
  h.state = state('one', true);
  assert.equal(h.control.pendingShown, true);
  h.state = state('one', false);
  h.writes[0].reject(Error('植物外观没有载入，请再试一次。'));
  await first;
  assert.equal(h.control.busy, false);
  assert.equal(h.control.pendingShown, null);
  assert.equal(h.messages.at(-1), '植物外观没有载入，请再试一次。');
  const retry = h.control.update(true);
  h.writes[1].resolve(state('one', true));
  await retry;
  assert.equal(h.calls.length, 2);
  assert.equal(h.state.display.shown, true);
  assert.equal(h.messages.at(-1), '');
});

test('late replies and errors never replace another selection or a changed group', async () => {
  for (const change of ['selection', 'group', 'members']) {
    const initial = state();
    initial.cluster = { id: 'cluster-one', memberIds: ['one', 'two'] };
    const h = await harness(initial);
    const action = h.control.update(false);
    assert.deepEqual(h.calls[0], { flowerId: 'one', clusterId: 'cluster-one', shown: false });
    h.state = structuredClone(initial);
    if (change === 'selection') h.state.activeFlowerId = 'two';
    if (change === 'group') h.state.cluster.id = 'cluster-two';
    if (change === 'members') h.state.cluster.memberIds = ['one', 'three'];
    const current = h.state;
    assert.equal(
      h.control.pendingShown,
      null,
      'another selection or composition never inherits progress',
    );
    h.writes[0].resolve({ ...initial, display: { ...initial.display, shown: false } });
    await action;
    assert.equal(h.applied.length, 0, change);
    assert.equal(h.state, current, change);
  }
  const h = await harness();
  const action = h.control.update(false);
  h.state = state('another');
  h.writes[0].reject(Error('这条旧请求已失效。'));
  await action;
  assert.equal(h.messages.at(-1), '');
});

test('missing metadata, empty gardens and other ongoing edits cannot issue display changes', async () => {
  const { displayState } = await moduleReady;
  assert.equal(displayState({ flower: null }), null);
  const h = await harness();
  h.blocked = true;
  await h.control.update(false);
  h.blocked = false;
  delete h.state.display;
  await h.control.update(false);
  h.state = { flower: null, activeFlowerId: null };
  await h.control.update(true);
  assert.equal(h.calls.length, 0);
});
