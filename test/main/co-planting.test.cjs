const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const { normalizeGarden, addFlower } = require('../../src/domain/garden.cjs');
const { DEFAULT_SETTINGS } = require('../../src/domain/preferences.cjs');
const { DAY, species } = require('../../src/domain/lifecycle.cjs');

function harness() {
  const main = path.join(__dirname, '../../src/main/app.cjs');
  const calls = { saved: [], broadcasts: [], menu: [] };
  let invoke,
    serial = 100;
  class Window {
    constructor(bounds) {
      this.bounds = { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height };
      this.shown = true;
      const id = serial++;
      this.webContents = {
        id,
        send: (channel, data) => calls.broadcasts.push({ id, channel, data }),
        once() {},
      };
      this.events = {};
    }
    getBounds() {
      return { ...this.bounds };
    }
    setBounds(bounds) {
      this.bounds = { ...bounds };
    }
    setPosition(x, y) {
      Object.assign(this.bounds, { x, y });
    }
    isDestroyed() {
      return !!this.destroyed;
    }
    isVisible() {
      return this.shown;
    }
    showInactive() {
      this.shown = true;
    }
    show() {
      this.shown = true;
    }
    focus() {
      this.focused = true;
    }
    hide() {
      this.shown = false;
    }
    destroy() {
      this.destroyed = true;
    }
    setIgnoreMouseEvents() {}
    setAlwaysOnTop() {}
    setVisibleOnAllWorkspaces() {}
    setMenuBarVisibility() {}
    on(name, fn) {
      this.events[name] = fn;
    }
    loadFile() {}
  }
  const display = {
    bounds: { x: 0, y: 0, width: 1920, height: 1080 },
    workArea: { x: 0, y: 0, width: 1920, height: 1080 },
  };
  const electron = {
    app: {
      requestSingleInstanceLock: () => true,
      on() {},
      whenReady: () => new Promise(() => {}),
      getLoginItemSettings: () => ({ openAtLogin: false }),
    },
    BrowserWindow: Window,
    Menu: {
      buildFromTemplate(items) {
        calls.menu = items;
        return { popup() {} };
      },
    },
    screen: {
      getAllDisplays: () => [display],
      getPrimaryDisplay: () => display,
      getDisplayMatching: () => display,
      getCursorScreenPoint: () => ({ x: 300, y: 400 }),
    },
    ipcMain: {
      handle(_name, fn) {
        invoke = fn;
      },
    },
  };
  const now = Date.now();
  let garden = normalizeGarden({}, DEFAULT_SETTINGS);
  for (const kind of ['sunflower', 'tulip', 'daisy']) garden = addFlower(garden, { kind }, now);
  garden.flowers.forEach((r, i) => {
    Object.assign(r.flower, {
      bloomed: now - 6 * DAY,
      growth: species[r.flower.kind].days * DAY,
      checked: now,
    });
    r.position = { x: i === 2 ? 1000 : 200, y: 200, width: 220, height: 341 };
    r.rootBounds = { left: 0.2, top: 0.82, right: 0.8, bottom: 0.94 };
  });
  const localRequire = createRequire(main);
  const sandbox = {
    require: (name) => (name === 'electron' ? electron : localRequire(name)),
    __dirname: path.dirname(main),
    process: { argv: [], platform: 'darwin' },
    console,
    setTimeout,
    setInterval,
    fixture: garden,
    calls,
  };
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(main, 'utf8'), sandbox, { filename: main });
  vm.runInContext(
    `state=fixture;settingsWin={webContents:{id:42,send:(channel,data)=>calls.broadcasts.push({id:42,channel,data})},isDestroyed:()=>false};
    tick=()=>{};save=()=>calls.saved.push(JSON.parse(JSON.stringify(state)));const originalSend=send;send=()=>{};syncWindows();`,
    sandbox,
  );
  const run = (code) => vm.runInContext(code, sandbox);
  return {
    calls,
    ids: garden.flowers.map((r) => r.id),
    run,
    garden: () => run('state'),
    request: (action, data, flowerId) => {
      const senderId = flowerId
        ? run(`runtime(${JSON.stringify(flowerId)}).win.webContents.id`)
        : run('settingsWin?.webContents.id ?? 42');
      return invoke({ sender: { id: senderId } }, action, data);
    },
  };
}

test('only a completed manual drag merges overlapping mature plants; canceled drags do not', async () => {
  const h = harness(),
    [source, target] = h.ids;
  const before = structuredClone(h.garden().flowers);
  await h.request('drag-end', undefined, source);
  assert.equal(h.garden().clusters.length, 0);
  await h.request('drag-start', undefined, source);
  await h.request('drag-cancel', undefined, source);
  assert.equal(h.garden().clusters.length, 0);
  await h.request('drag-start', undefined, source);
  await h.request('drag-end', undefined, source);
  const group = h.garden().clusters[0];
  assert.deepEqual([...group.memberIds], [target, source]);
  assert.equal(h.run('flowers.size'), 2, 'two grouped flowers share one native window');
  for (const r of h.garden().flowers) {
    assert.deepEqual(r.flower, before.find((old) => old.id === r.id).flower);
    assert.deepEqual(r.settings, before.find((old) => old.id === r.id).settings);
  }
  assert.equal(
    h.run(`visible(${JSON.stringify(source)})`),
    true,
    'a follower uses shared-window visibility',
  );
});

test('group display changes preserve individual originals, while reminders and facing remain individual', async () => {
  const h = harness(),
    [source, target, other] = h.ids;
  await h.request('drag-start', undefined, source);
  await h.request('drag-end', undefined, source);
  const group = h.garden().clusters[0],
    original = structuredClone(h.garden().flowers);
  await h.request('settings-save', {
    flowerId: source,
    clusterId: group.id,
    transparency: 40,
    size: 280,
    reminders: 3,
    facing: 'mirrored',
  });
  const sourceReply = await h.request('state', undefined, source);
  assert.equal(sourceReply.settings.size, 280);
  assert.equal(group.settings.transparency, 40);
  assert.equal(h.garden().flowers.find((r) => r.id === source).settings.size, 220);
  assert.equal(h.garden().flowers.find((r) => r.id === source).settings.reminders, 3);
  assert.equal(
    h.garden().flowers.find((r) => r.id === target).settings.reminders,
    original[1].settings.reminders,
  );
  assert.deepEqual(
    h.garden().flowers.find((r) => r.id === other),
    original[2],
  );
  await h.request('settings-save', { flowerId: target, clusterId: group.id, hidden: true });
  assert.equal(h.run(`visible(${JSON.stringify(source)})`), false);
  assert.equal(h.run(`visible(${JSON.stringify(target)})`), false);
  assert.equal(h.run(`visible(${JSON.stringify(other)})`), true);
});

test('joining a group keeps its spacing while sizing the new window for the drop target', async () => {
  for (const moveGroup of [false, true]) {
    const h = harness(),
      [first, groupId, solo] = h.ids;
    await h.request('drag-start', undefined, first);
    await h.request('drag-end', undefined, first);
    const clusterId = h.garden().clusters[0].id;
    await h.request('cluster-spacing', { flowerId: first, clusterId, spacing: 65 });
    await h.request('settings-save', { flowerId: first, clusterId, size: 280 });
    await h.request('settings-save', { flowerId: solo, size: 160 });
    // Simulate the renderer reporting roots, then align the two root centres.
    h.run(`{
      cluster(${JSON.stringify(groupId)}).rootBounds = {left:.2,top:.82,right:.8,bottom:.94};
      const groupRoot = rootArea(${JSON.stringify(groupId)}), soloRoot = rootArea(${JSON.stringify(solo)});
      const win = runtime(${JSON.stringify(solo)}).win, bounds = win.getBounds();
      win.setPosition(
        bounds.x + (groupRoot.left + groupRoot.right - soloRoot.left - soloRoot.right) / 2,
        bounds.y + (groupRoot.top + groupRoot.bottom - soloRoot.top - soloRoot.bottom) / 2
      );
    }`);
    const source = moveGroup ? groupId : solo;
    await h.request('drag-start', undefined, source);
    await h.request('drag-end', undefined, source);
    const group = h.garden().clusters[0],
      bounds = h.run(`runtime(${JSON.stringify(source)}).win.getBounds()`);
    assert.equal(group.memberIds.length, 3);
    assert.equal(group.spacing, 65);
    assert.equal(group.settings.size, moveGroup ? 160 : 280);
    assert.equal(bounds.width, moveGroup ? 276 : 483);
    assert.equal(bounds.height, moveGroup ? 248 : 434);
    assert.equal(h.run('flowers.size'), 1);
  }
});

test('spacing resizes one shared window around its center without changing the plants or their random layout', async () => {
  const h = harness(),
    [source, target, other] = h.ids;
  await h.request('drag-start', undefined, source);
  await h.request('drag-end', undefined, source);
  const original = structuredClone(h.garden()),
    clusterId = original.clusters[0].id,
    bounds = () => h.run(`runtime(${JSON.stringify(source)}).win.getBounds()`),
    initial = bounds(),
    widths = [];
  assert.equal(original.clusters[0].spacing, 55, 'new groups use compact spacing');
  await h.request('select-flower', other);
  for (const spacing of [25, 40, 55, 100, 160]) {
    await h.request('cluster-spacing', { flowerId: source, clusterId, spacing });
    const reply = await h.request('state', undefined, source),
      current = bounds();
    widths.push(current.width);
    assert.equal(reply.cluster.spacing, spacing);
    assert.equal(current.height, initial.height);
    assert.equal(current.y, initial.y);
    assert.ok(
      Math.abs(current.x + current.width / 2 - initial.x - initial.width / 2) <= 1,
      JSON.stringify({ spacing, current, initial }),
    );
    assert.deepEqual(reply.cluster.layout, original.clusters[0].layout);
    assert.equal(reply.cluster.seed, original.clusters[0].seed);
    assert.deepEqual(h.garden().flowers, original.flowers);
    assert.equal(h.garden().activeFlowerId, other, 'captured target does not change selection');
    assert.equal(h.run('flowers.size'), 2);
    assert.equal(h.run(`desktopId(${JSON.stringify(source)})`), target);
    assert.equal(reply.cluster.rootBounds, undefined, 'old geometry is discarded before repaint');
  }
  assert.ok(widths.slice(1).every((width, index) => width > widths[index]));
  assert.equal(widths[2], initial.width);
});

test('spacing rejects invalid values, stale groups, and non-settings senders without mutation', async () => {
  const h = harness(),
    [source, , other] = h.ids;
  await h.request('drag-start', undefined, source);
  await h.request('drag-end', undefined, source);
  const clusterId = h.garden().clusters[0].id,
    original = structuredClone(h.garden());
  for (const spacing of [24, 161, NaN, Infinity, 80.5, '100', null]) {
    await assert.rejects(h.request('cluster-spacing', { flowerId: source, clusterId, spacing }));
    assert.deepEqual(h.garden(), original);
  }
  for (const data of [
    { clusterId, spacing: 100 },
    { flowerId: source, spacing: 100 },
    { flowerId: source, clusterId: 'stale', spacing: 100 },
    { flowerId: other, clusterId, spacing: 100 },
  ]) {
    await assert.rejects(h.request('cluster-spacing', data));
    assert.deepEqual(h.garden(), original);
  }
  await assert.rejects(
    h.request('cluster-spacing', { flowerId: source, clusterId, spacing: 100 }, source),
    /requires the settings window/,
  );
  assert.deepEqual(h.garden(), original);
  await h.request('split-cluster', { flowerId: source, clusterId });
  const split = structuredClone(h.garden());
  await assert.rejects(h.request('cluster-spacing', { flowerId: source, clusterId, spacing: 160 }));
  assert.deepEqual(h.garden(), split);
});

test('splitting restores separate windows and rejects stale group writes and cross-group split requests', async () => {
  const h = harness(),
    [source, target, other] = h.ids;
  await h.request('drag-start', undefined, source);
  await h.request('drag-end', undefined, source);
  const clusterId = h.garden().clusters[0].id;
  await assert.rejects(
    h.request('split-cluster', { flowerId: other, clusterId, all: true }),
    /合栽已经变化/,
  );
  await assert.rejects(
    h.request('split-cluster', { flowerId: source, clusterId: 'stale' }),
    /合栽已经变化/,
  );
  await h.request('split-cluster', { flowerId: source, clusterId });
  assert.equal(h.garden().clusters.length, 0);
  assert.equal(h.run('flowers.size'), 3);
  const a = h.garden().flowers.find((r) => r.id === source),
    b = h.garden().flowers.find((r) => r.id === target);
  assert.ok(Math.abs(a.position.x - b.position.x) >= 220);
  await assert.rejects(
    h.request('settings-save', { flowerId: source, clusterId, transparency: 99 }),
    /合栽已经变化/,
  );
  assert.equal(a.settings.transparency, 0);
  await h.request('settings-save', { flowerId: source, clusterId: null, transparency: 25 });
  assert.equal(a.settings.transparency, 25);
});

test('unripe flowers, incompatible containers, and passthrough targets cannot auto-merge', async () => {
  for (const update of [
    'r.flower.bloomed=r.flower.checked-86400000',
    "r.settings.pot='cream'",
    'r.settings.pass=true',
  ]) {
    const h = harness(),
      [source, target] = h.ids;
    h.run(`{const r=record(${JSON.stringify(target)});${update};}`);
    await h.request('drag-start', undefined, source);
    await h.request('drag-end', undefined, source);
    assert.equal(h.garden().clusters.length, 0);
  }
});

test('three planting slots count a shared group once and reject over-capacity splits at execution time', async () => {
  const h = harness(),
    [source, , other] = h.ids;
  let reply = await h.request('state');
  assert.equal(reply.maxFlowers, 3);
  assert.equal(reply.plantingUnitCount, 3);
  assert.equal(reply.canPlant, false);
  await assert.rejects(h.request('plant', { kind: 'rose' }), /3/);
  await h.request('drag-start', undefined, source);
  await h.request('drag-end', undefined, source);
  reply = await h.request('state', undefined, source);
  assert.equal(reply.plantingUnitCount, 2);
  assert.equal(reply.canPlant, true);
  assert.equal(reply.cluster.splitOne.allowed, true);
  const clusterId = reply.cluster.id;
  await h.request('plant', { kind: 'rose', name: '新成员' });
  reply = await h.request('state', undefined, source);
  assert.equal(reply.flowers.length, 4, 'four living records fit in three planting slots');
  assert.equal(reply.plantingUnitCount, 3);
  assert.equal(reply.canPlant, false);
  assert.equal(reply.cluster.splitOne.allowed, false);
  assert.equal(reply.cluster.splitAll.allowed, false);
  assert.equal(reply.cluster.splitOne.resultingCount, 4);
  const before = structuredClone(h.garden());
  for (const all of [false, true])
    await assert.rejects(h.request('split-cluster', { flowerId: source, clusterId, all }), /3/);
  assert.deepEqual(
    h.garden(),
    before,
    'rejected stale requests cannot alter groups, positions, or records',
  );
  assert.equal(h.run('flowers.size'), 3);
  await h.request('farewell', { flowerId: other });
  reply = await h.request('state', undefined, source);
  assert.equal(reply.cluster.splitAll.allowed, true);
  await h.request('split-cluster', { flowerId: source, clusterId, all: true });
  reply = await h.request('state');
  assert.equal(reply.plantingUnitCount, 3);
  assert.equal(h.garden().clusters.length, 0);
});

test('partial and complete split availability reflect their different resulting slot counts', async () => {
  const h = harness(),
    [source, target, third] = h.ids;
  await h.request('drag-start', undefined, source);
  await h.request('drag-end', undefined, source);
  h.run(
    `state=mergeClusters(state,${JSON.stringify(third)},${JSON.stringify(target)});syncWindows();`,
  );
  await h.request('plant', { kind: 'rose' });
  let reply = await h.request('state', undefined, target);
  const clusterId = reply.cluster.id;
  assert.equal(reply.plantingUnitCount, 2);
  assert.equal(reply.cluster.splitOne.allowed, true);
  assert.equal(reply.cluster.splitOne.resultingCount, 3);
  assert.equal(reply.cluster.splitAll.allowed, false);
  assert.equal(reply.cluster.splitAll.resultingCount, 4);
  await assert.rejects(h.request('split-cluster', { flowerId: source, clusterId, all: true }), /3/);
  await h.request('split-cluster', { flowerId: source, clusterId });
  reply = await h.request('state', undefined, target);
  assert.equal(reply.plantingUnitCount, 3);
  assert.equal(reply.cluster.splitOne.allowed, false);
});

test('swaps persist and broadcast immediately while keeping the existing shared window and selection', async () => {
  const h = harness(),
    [source, owner] = h.ids;
  await h.request('drag-start', undefined, source);
  await h.request('drag-end', undefined, source);
  await h.request('plant', { kind: 'rose' });
  const before = structuredClone(h.garden()),
    group = before.clusters[0],
    window = h.run(`runtime(${JSON.stringify(source)}).win`),
    bounds = window.getBounds(),
    expectedOrder = [...group.memberIds].sort((a, b) => group.layout[a].x - group.layout[b].x);
  h.calls.saved.length = 0;
  h.calls.broadcasts.length = 0;
  h.run('send=originalSend');
  await h.request('cluster-swap', {
    flowerId: source,
    clusterId: group.id,
    firstId: source,
    secondId: owner,
    expectedOrder,
  });
  assert.equal(h.calls.saved.length, 1);
  assert.deepEqual(structuredClone(h.calls.saved[0]), structuredClone(h.garden()));
  assert.equal(h.run(`runtime(${JSON.stringify(source)}).win`), window);
  assert.deepEqual(window.getBounds(), bounds);
  assert.equal(h.run(`desktopId(${JSON.stringify(source)})`), owner);
  assert.equal(h.garden().activeFlowerId, before.activeFlowerId);
  assert.deepEqual(h.garden().flowers, before.flowers);
  assert.equal(
    h.run('flowers.size'),
    3,
    'swapping still works when all planting slots are occupied',
  );
  const desktopUpdate = h.calls.broadcasts.find(
    ({ id, channel }) => id === window.webContents.id && channel === 'state',
  ).data;
  assert.equal(desktopUpdate.cluster.layout[source].x, group.layout[owner].x);
  assert.equal(desktopUpdate.cluster.layout[owner].x, group.layout[source].x);
  assert.equal(desktopUpdate.cluster.layout[source].stem, group.layout[source].stem);
  assert.ok(h.calls.broadcasts.some(({ id, channel }) => id === 42 && channel === 'state'));
});

test('only settings can swap, and stale requests cannot swap again after the first update', async () => {
  const h = harness(),
    [source, other] = h.ids;
  await h.request('drag-start', undefined, source);
  await h.request('drag-end', undefined, source);
  const group = h.garden().clusters[0],
    data = {
      flowerId: source,
      clusterId: group.id,
      firstId: source,
      secondId: other,
      expectedOrder: [...group.memberIds].sort((a, b) => group.layout[a].x - group.layout[b].x),
    },
    before = structuredClone(h.garden());
  await assert.rejects(h.request('cluster-swap', data, source), /requires the settings window/);
  assert.deepEqual(h.garden(), before);
  await h.request('cluster-swap', data);
  const swapped = structuredClone(h.garden()),
    saveCount = h.calls.saved.length;
  await assert.rejects(h.request('cluster-swap', data), /排列已经变化/);
  assert.equal(h.calls.saved.length, saveCount);
  assert.deepEqual(h.garden(), swapped);
});

test('the group menu opens arrangement after first settings readiness and routes again when already open', async () => {
  const h = harness(),
    [source] = h.ids;
  await h.request('menu', undefined, source);
  assert.equal(
    h.calls.menu.some((item) => item.label === '调整排列'),
    false,
  );
  await h.request('drag-start', undefined, source);
  await h.request('drag-end', undefined, source);
  h.run('settingsWin=null');
  await h.request('menu', { flowerId: source }, source);
  h.calls.menu.find((item) => item.label === '调整排列').click();
  assert.equal(h.garden().activeFlowerId, source);
  assert.equal(
    h.calls.broadcasts.some(({ channel }) => channel === 'settings-opened'),
    false,
  );
  await h.request('settings-ready');
  let opened = h.calls.broadcasts.filter(({ channel }) => channel === 'settings-opened');
  assert.deepEqual(structuredClone(opened[0].data), { section: 'co-planting', action: 'reorder' });
  assert.equal(h.run('settingsNavigation'), null);
  assert.equal(h.run('settingsWin.focused'), true);
  h.calls.menu.find((item) => item.label === '调整排列').click();
  opened = h.calls.broadcasts.filter(({ channel }) => channel === 'settings-opened');
  assert.equal(opened.length, 2);
  assert.deepEqual(structuredClone(opened[1].data), { section: 'co-planting', action: 'reorder' });
  h.calls.menu.find((item) => item.label === '打开花房 / 设置').click();
  assert.equal(
    h.calls.broadcasts.at(-1).data,
    null,
    'ordinary opening clears arrangement navigation',
  );
});

test('closing an initializing settings window discards its pending arrangement intent', async () => {
  const h = harness(),
    [source] = h.ids;
  h.run('settingsWin=null');
  h.run(`openSettings(${JSON.stringify(source)}, {section:'co-planting',action:'reorder'})`);
  h.run('settingsWin.events.closed()');
  assert.equal(h.run('settingsNavigation'), null);
  h.run('openSettings()');
  await h.request('settings-ready');
  assert.equal(
    h.calls.broadcasts.some(({ channel }) => channel === 'settings-opened'),
    false,
  );
});
