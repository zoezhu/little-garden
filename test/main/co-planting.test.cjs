const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const { normalizeGarden, addFlower } = require('../../src/domain/garden.cjs');
const { DEFAULT_SETTINGS } = require('../../src/domain/preferences.cjs');
const { DAY, species } = require('../../src/domain/lifecycle.cjs');
const { singleDimensions, clusterDimensions } = require('../../src/shared/planting-geometry.js');

function harness(now = Date.now()) {
  const main = path.join(__dirname, '../../src/main/app.cjs');
  const calls = { saved: [], broadcasts: [], menu: [], autoPaint: true };
  let invoke,
    serial = 100;
  class Window {
    constructor(bounds) {
      this.bounds = { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height };
      this.shown = bounds.show !== false;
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
    loadFile() {
      if (calls.autoPaint && this.bounds.width !== 600)
        void invoke({ sender: { id: this.webContents.id } }, 'desktop-ready', { version: 0 });
    }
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
  let garden = normalizeGarden({}, DEFAULT_SETTINGS);
  for (const kind of ['sunflower', 'tulip', 'daisy']) garden = addFlower(garden, { kind }, now);
  garden.flowers.forEach((r, i) => {
    Object.assign(r.flower, {
      bloomed: now - 12 * DAY,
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
    Date: class extends Date {
      static now() {
        return now;
      }
    },
    console,
    setTimeout,
    setInterval,
    fixture: garden,
    calls,
    acknowledge: (id, version) => invoke({ sender: { id } }, 'desktop-ready', { version }),
    clearTimeout,
  };
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(main, 'utf8'), sandbox, { filename: main });
  vm.runInContext(
    `state=fixture;settingsWin={webContents:{id:42,send:(channel,data)=>calls.broadcasts.push({id:42,channel,data})},isDestroyed:()=>false};
    tick=()=>{};save=()=>calls.saved.push(JSON.parse(JSON.stringify(state)));const originalSend=send;
    send=()=>{if(calls.autoPaint)for(const rt of flowers.values())if(rt.paintedVersion<rt.paintVersion)void acknowledge(rt.win.webContents.id,rt.paintVersion);};syncWindows();`,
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
  assert.equal(h.run(`visible(${JSON.stringify(source)})`), true);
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
    const expected = clusterDimensions(group.settings.size, group.memberIds.length, group.spacing);
    assert.equal(bounds.width, expected.width);
    assert.equal(bounds.height, expected.height);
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
  assert.ok(Math.abs(a.position.x - b.position.x) >= singleDimensions(a.settings.size).width);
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

test('five planting slots count a shared group once and reject over-capacity splits at execution time', async () => {
  const h = harness(),
    [source, , other] = h.ids;
  for (const kind of ['lavender', 'cosmos']) await h.request('plant', { kind });
  let reply = await h.request('state');
  assert.equal(reply.maxFlowers, 5);
  assert.equal(reply.plantingUnitCount, 5);
  assert.equal(reply.canPlant, false);
  await assert.rejects(h.request('plant', { kind: 'rose' }), /最多5个/);
  await h.request('drag-start', undefined, source);
  await h.request('drag-end', undefined, source);
  reply = await h.request('state', undefined, source);
  assert.equal(reply.plantingUnitCount, 4);
  assert.equal(reply.canPlant, true);
  assert.equal(reply.cluster.splitOne.allowed, true);
  const clusterId = reply.cluster.id;
  await h.request('plant', { kind: 'rose', name: '新成员' });
  reply = await h.request('state', undefined, source);
  assert.equal(reply.flowers.length, 6, 'six living records fit in five planting slots');
  assert.equal(reply.plantingUnitCount, 5);
  assert.equal(reply.canPlant, false);
  assert.equal(reply.cluster.splitOne.allowed, false);
  assert.equal(reply.cluster.splitAll.allowed, false);
  assert.equal(reply.cluster.splitOne.resultingCount, 6);
  const before = structuredClone(h.garden());
  for (const all of [false, true])
    await assert.rejects(
      h.request('split-cluster', { flowerId: source, clusterId, all }),
      /最多5个/,
    );
  assert.deepEqual(
    h.garden(),
    before,
    'rejected stale requests cannot alter groups, positions, or records',
  );
  assert.equal(h.run('flowers.size'), 5);
  await h.request('plant-display', { flowerId: other, clusterId: null, shown: false });
  reply = await h.request('state', undefined, source);
  assert.equal(reply.cluster.splitAll.allowed, true);
  await h.request('split-cluster', { flowerId: source, clusterId, all: true });
  reply = await h.request('state');
  assert.equal(reply.plantingUnitCount, 5);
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
  for (const kind of ['rose', 'lavender', 'cosmos']) await h.request('plant', { kind });
  let reply = await h.request('state', undefined, target);
  const clusterId = reply.cluster.id;
  assert.equal(reply.plantingUnitCount, 4);
  assert.equal(reply.cluster.splitOne.allowed, true);
  assert.equal(reply.cluster.splitOne.resultingCount, 5);
  assert.equal(reply.cluster.splitAll.allowed, false);
  assert.equal(reply.cluster.splitAll.resultingCount, 6);
  await assert.rejects(
    h.request('split-cluster', { flowerId: source, clusterId, all: true }),
    /最多5个/,
  );
  await h.request('split-cluster', { flowerId: source, clusterId });
  reply = await h.request('state', undefined, target);
  assert.equal(reply.plantingUnitCount, 5);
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

test('hiding releases its native window and slot, while restoring requires a free displayed slot', async () => {
  const h = harness(),
    [target, other] = h.ids,
    originalWindow = h.run(`runtime(${JSON.stringify(target)}).win`);
  await h.request('plant-display', { flowerId: target, clusterId: null, shown: false });
  let reply = await h.request('select-flower', target);
  assert.equal(reply.display.shown, false);
  assert.equal(reply.display.canShow, true);
  assert.equal(reply.plantingUnitCount, 2);
  assert.equal(reply.flowers.length, 3, 'hidden plants remain in the collection');
  assert.equal(reply.flowers.find((r) => r.id === target).shown, false);
  assert.equal(originalWindow.isDestroyed(), true);
  assert.equal(h.run(`runtime(${JSON.stringify(target)})`), undefined);
  assert.equal(h.run('flowers.size'), 2);

  for (const kind of ['rose', 'cosmos', 'lavender']) await h.request('plant', { kind });
  reply = await h.request('select-flower', target);
  assert.equal(reply.flowers.length, 6);
  assert.equal(reply.plantingUnitCount, 5);
  assert.equal(reply.display.canShow, false);
  const before = structuredClone(h.garden());
  await assert.rejects(
    h.request('plant-display', { flowerId: target, clusterId: null, shown: true }),
    /5/,
  );
  await assert.rejects(
    h.request('settings-save', { flowerId: target, hidden: false, size: 280 }),
    /5/,
  );
  assert.deepEqual(h.garden(), before, 'blocked legacy requests cannot partly change settings');
  await h.request('settings-save', { flowerId: target, size: 160 });
  assert.equal(h.run('flowers.size'), 5, 'editing a hidden plant does not create a window');

  await h.request('plant-display', { flowerId: other, clusterId: null, shown: false });
  reply = await h.request('settings-save', { flowerId: target, hidden: false });
  assert.equal(reply.display.shown, true);
  assert.equal(reply.plantingUnitCount, 5);
  assert.equal(h.run('flowers.size'), 5);
  assert.notEqual(h.run(`runtime(${JSON.stringify(target)}).win`), originalWindow);
  assert.equal(
    h.run(`runtime(${JSON.stringify(target)}).win.getBounds().width`),
    singleDimensions(160).width,
  );
});

test('display IPC rejects premature, malformed, stale and non-settings changes without mutation', async () => {
  const h = harness(),
    [target] = h.ids;
  h.run(`record(${JSON.stringify(target)}).flower.bloomed=Date.now()-86400000;`);
  const before = structuredClone(h.garden());
  const data = { flowerId: target, clusterId: null, shown: false };
  const reply = await h.request('select-flower', target);
  assert.equal(reply.display.canHide, false);
  // Selection is independent from the display mutation under test.
  before.activeFlowerId = target;
  for (const request of [
    data,
    { ...data, flowerId: 'missing' },
    { ...data, clusterId: 'stale' },
    { ...data, shown: 'false' },
    { ...data, shown: null },
  ])
    await assert.rejects(h.request('plant-display', request));
  await assert.rejects(h.request('settings-save', { flowerId: target, hidden: true, size: 280 }));
  await assert.rejects(h.request('plant-display', data, target), /requires the settings window/);
  assert.deepEqual(h.garden(), before);
  assert.equal(h.run('flowers.size'), 3);
});

test('a shared display hides and restores individuals without changing ownership or its saved layout', async () => {
  const h = harness(),
    [source, target, other] = h.ids;
  await h.request('drag-start', undefined, source);
  await h.request('drag-end', undefined, source);
  const groupId = h.garden().clusters[0].id;
  const original = structuredClone(h.garden().clusters[0]),
    window = h.run(`runtime(${JSON.stringify(target)}).win`);
  h.run(`record(${JSON.stringify(source)}).flower.bloomed=Date.now()-86400000;`);
  await h.request('plant-display', { flowerId: target, clusterId: groupId, shown: false });
  let reply = await h.request('select-flower', target);
  assert.equal(reply.display.shown, false);
  assert.equal(reply.cluster.members.find((r) => r.id === source).shown, true);
  assert.equal(reply.cluster.members.find((r) => r.id === source).display.canHide, false);
  assert.equal(reply.cluster.members.find((r) => r.id === target).display.shown, false);
  assert.equal(reply.visible, false, 'hidden owner does not receive visible growth time');
  assert.equal(reply.desktopVisible, true, 'the native unit remains visible for its other member');
  assert.equal(h.run(`visible(${JSON.stringify(source)})`), true);
  assert.equal(h.run(`runtime(${JSON.stringify(target)}).win`), window);
  assert.equal(window.isVisible(), true);
  await h.request('drag-start', undefined, source);
  assert.equal(h.run(`runtime(${JSON.stringify(target)}).dragging`), true);
  await h.request('drag-cancel', undefined, source);
  assert.equal(h.run('flowers.size'), 2);
  await assert.rejects(
    h.request('plant-display', { flowerId: source, clusterId: groupId, shown: false }),
  );
  h.run(`record(${JSON.stringify(source)}).flower.bloomed=Date.now()-20*86400000;`);
  await h.request('plant-display', { flowerId: source, clusterId: groupId, shown: false });
  reply = await h.request('select-flower', target);
  assert.equal(reply.display.shown, false);
  assert.equal(reply.plantingUnitCount, 1);
  assert.equal(h.run('flowers.size'), 1);
  for (const id of [source, target]) {
    const item = reply.flowers.find((r) => r.id === id);
    assert.equal(item.shown, false);
    assert.equal(item.clusterId, groupId);
    assert.equal(h.run(`runtime(${JSON.stringify(id)})`), undefined);
  }
  assert.equal(reply.flowers.find((r) => r.id === other).shown, true);
  await h.request('plant-display', { flowerId: target, clusterId: groupId, shown: true });
  assert.equal(h.run('flowers.size'), 2);
  reply = await h.request('state');
  assert.equal(reply.cluster.members.find((r) => r.id === source).shown, false);
  assert.equal(reply.cluster.members.find((r) => r.id === target).shown, true);
  assert.deepEqual(reply.cluster.layout, original.layout);
  assert.deepEqual([...reply.cluster.memberIds], [...original.memberIds]);
  assert.equal(
    h.run(`runtime(${JSON.stringify(source)})`),
    h.run(`runtime(${JSON.stringify(target)})`),
  );
});

test('restoring waits for the requested real painting and ignores stale paint acknowledgements', async () => {
  const h = harness(),
    [id] = h.ids;
  await h.request('plant-display', { flowerId: id, clusterId: null, shown: false });
  h.calls.autoPaint = false;
  let settled = false;
  const restoring = h.request('plant-display', { flowerId: id, clusterId: null, shown: true });
  void restoring.then(() => (settled = true));
  await Promise.resolve();
  const rt = h.run(`runtime(${JSON.stringify(id)})`);
  assert.equal(rt.win.isVisible(), false);
  assert.equal(settled, false);
  await h.request('desktop-ready', { version: rt.paintVersion - 1 }, id);
  assert.equal(settled, false);
  assert.equal(rt.win.isVisible(), false);
  await h.request('desktop-ready', { version: rt.paintVersion }, id);
  await restoring;
  assert.equal(settled, true);
  assert.equal(rt.win.isVisible(), true);
});

test('a failed restore rolls back only its target and allows another attempt', async () => {
  const h = harness(),
    [source, owner] = h.ids;
  await h.request('drag-start', undefined, source);
  await h.request('drag-end', undefined, source);
  const clusterId = h.garden().clusters[0].id;
  await h.request('plant-display', { flowerId: owner, clusterId, shown: false });
  h.calls.autoPaint = false;
  h.run('waitForDesktopPaint=()=>Promise.reject(Error("首绘超时"));');
  await assert.rejects(
    h.request('plant-display', { flowerId: owner, clusterId, shown: true }),
    /首绘超时/,
  );
  const state = await h.request('select-flower', owner);
  assert.equal(state.display.shown, false);
  assert.equal(state.cluster.members.find((r) => r.id === source).shown, true);
  assert.equal(h.run('flowers.size'), 2);
  assert.equal(h.run(`record(${JSON.stringify(owner)}).displayPauses.at(-1).end`), null);
  h.calls.autoPaint = true;
  h.run('waitForDesktopPaint=()=>Promise.resolve();');
  await h.request('plant-display', { flowerId: owner, clusterId, shown: true });
  assert.equal((await h.request('state')).display.shown, true);
});

test('canceling a pending restore destroys its window and releases every paint waiter', async () => {
  const h = harness(),
    [id] = h.ids;
  await h.request('plant-display', { flowerId: id, clusterId: null, shown: false });
  h.calls.autoPaint = false;
  const restoring = h.request('plant-display', { flowerId: id, clusterId: null, shown: true }),
    rejected = assert.rejects(restoring, /显示已取消/),
    pending = h.run(`runtime(${JSON.stringify(id)})`);
  assert.equal(pending.paintWaiters.size, 1);
  await h.request('plant-display', { flowerId: id, clusterId: null, shown: false });
  await rejected;
  assert.equal(pending.paintWaiters.size, 0);
  assert.equal(pending.win.isDestroyed(), true);
  assert.equal(h.run('displayRequests.size'), 0);
  assert.equal(h.run(`record(${JSON.stringify(id)}).settings.hidden`), true);
});

test('duplicate pending restores preserve the hidden rollback snapshot after both fail', async () => {
  const h = harness(),
    [id] = h.ids,
    data = { flowerId: id, clusterId: null, shown: true };
  await h.request('plant-display', { ...data, shown: false });
  const before = structuredClone(h.run(`record(${JSON.stringify(id)})`));
  h.calls.autoPaint = false;
  const first = assert.rejects(h.request('plant-display', data), /首绘失败/),
    second = assert.rejects(
      h.request('settings-save', { flowerId: id, hidden: false, size: 160 }),
      /首绘失败/,
    ),
    rt = h.run(`runtime(${JSON.stringify(id)})`);
  assert.equal(rt.paintWaiters.size, 2);
  h.run(`failDesktopPaint(runtime(${JSON.stringify(id)}),Error('首绘失败'));`);
  await Promise.all([first, second]);
  const after = h.run(`record(${JSON.stringify(id)})`);
  assert.equal(after.settings.hidden, true);
  assert.equal(after.settings.size, 160, 'the queued size change is retained');
  assert.deepEqual(after.displayPauses, before.displayPauses);
  assert.equal(h.run('displayRequests.size'), 0);
  assert.equal(rt.paintWaiters.size, 0);
  assert.equal(rt.win.isDestroyed(), true);
  assert.equal(h.run(`runtime(${JSON.stringify(id)})`), undefined);
});

test('closing a shared native window opens individual display settings without hiding any member', async () => {
  const h = harness(),
    [source, owner] = h.ids;
  await h.request('drag-start', undefined, source);
  await h.request('drag-end', undefined, source);
  h.run(`runtime(${JSON.stringify(owner)}).win.events.close({preventDefault(){}});`);
  assert.equal(h.run('settingsNavigation.section'), 'display');
  assert.ok(h.garden().flowers.every((r) => !r.settings.hidden));
  assert.equal(h.run('flowers.size'), 2);
});

test('native close and menu use the eligibility rule and explain rejected changes in settings', async () => {
  const h = harness(),
    [target] = h.ids,
    window = h.run(`runtime(${JSON.stringify(target)}).win`);
  h.run(`record(${JSON.stringify(target)}).flower.bloomed=Date.now()-86400000;`);
  let prevented = 0;
  window.events.close({ preventDefault: () => prevented++ });
  await Promise.resolve();
  assert.equal(prevented, 1);
  assert.equal(window.isDestroyed(), false);
  assert.equal(h.run('settingsNavigation.section'), 'display');
  assert.ok(h.run('settingsNavigation.message'));
  await h.request('menu', undefined, target);
  await h.calls.menu.find((item) => item.label.startsWith('隐藏「')).click();
  assert.equal(window.isDestroyed(), false);
  assert.equal(h.run(`record(${JSON.stringify(target)}).settings.hidden`), false);
  h.run(`record(${JSON.stringify(target)}).flower.bloomed=Date.now()-20*86400000;`);
  window.events.close({ preventDefault: () => prevented++ });
  assert.equal(prevented, 2);
  assert.equal(window.isDestroyed(), true);
  assert.equal(h.run('flowers.size'), 2);
});

test('the recovery shortcut repairs displayed units without restoring hidden plants or exceeding capacity', async () => {
  const h = harness(),
    [hidden, shown] = h.ids;
  await h.request('settings-save', {
    flowerId: hidden,
    hidden: true,
    pass: true,
    transparency: 100,
  });
  for (const kind of ['rose', 'cosmos', 'lavender']) await h.request('plant', { kind });
  await h.request('settings-save', { flowerId: shown, pass: true, transparency: 100 });
  h.run(`{
    const rt=runtime(${JSON.stringify(shown)});
    rt.full=true;rt.occluded=true;
    recoverDesktopWindows();
  }`);
  const hiddenSettings = h.run(`record(${JSON.stringify(hidden)}).settings`),
    shownSettings = h.run(`record(${JSON.stringify(shown)}).settings`);
  assert.equal(hiddenSettings.hidden, true);
  assert.equal(hiddenSettings.pass, true);
  assert.equal(hiddenSettings.transparency, 100);
  assert.equal(shownSettings.pass, false);
  assert.equal(shownSettings.transparency, 0);
  assert.equal(h.run(`visible(${JSON.stringify(shown)})`), true);
  assert.equal(h.run(`runtime(${JSON.stringify(hidden)})`), undefined);
  assert.equal(h.run('flowers.size'), 5);
  assert.equal((await h.request('state')).plantingUnitCount, 5);
});

test('manual removal is rejected without deleting the plant or its history', async () => {
  const h = harness(),
    [target] = h.ids,
    before = structuredClone(h.garden());
  await assert.rejects(h.request('farewell', { flowerId: target }), /不再支持手动移除/);
  assert.deepEqual(h.garden(), before);
  assert.equal(h.run('flowers.size'), 3);
});

test('startup and wake-up do not raise clock questions or absence penalties for hidden plants', async () => {
  const h = harness(new Date('2026-01-05T12:00:00').getTime()),
    [target, shown] = h.ids;
  await h.request('plant-display', { flowerId: target, clusterId: null, shown: false });
  const before = structuredClone(h.run(`record(${JSON.stringify(target)}).flower`));
  h.run('catchUp(Date.now()+90*86400000)');
  const hiddenRecord = h.run(`record(${JSON.stringify(target)})`);
  assert.equal(!!hiddenRecord.clockQuestion, false);
  assert.equal(h.run(`record(${JSON.stringify(shown)}).clockQuestion`), true);
  for (const key of ['growth', 'together', 'wilt', 'dead'])
    assert.equal(hiddenRecord.flower[key], before[key], key);
  assert.ok(hiddenRecord.flower.checked > before.checked);
});
