// Exercise real settings and desktop windows using only a disposable garden.
const electron = require('electron');
const { app, BrowserWindow } = electron;
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');
const { qaDirectory } = require('../lib/release-paths.cjs');
const { MAX_FLOWERS, normalizeGarden } = require('../../src/domain/garden.cjs');
const { mergeClusters } = require('../../src/domain/co-planting.cjs');
const { create, DAY, species } = require('../../src/domain/lifecycle.cjs');
const { DEFAULT_SETTINGS } = require('../../src/domain/preferences.cjs');
const { clusterDimensions } = require('../../src/main/co-planting-placement.cjs');

const root = path.join(__dirname, '../..'),
  out = qaDirectory(root, 'co-planting-reorder'),
  expectedFile = path.join(out, 'restart-expected.json'),
  restore = process.argv.includes('--restore'),
  expected = restore ? JSON.parse(fs.readFileSync(expectedFile, 'utf8')) : null,
  temporary =
    expected?.temporary || fs.mkdtempSync(path.join(os.tmpdir(), 'little-garden-reorder-qa-')),
  userData = path.join(temporary, 'profile'),
  file = path.join(userData, 'garden.json'),
  checks = [],
  errors = [],
  menus = [];
assert.ok(temporary.startsWith(path.join(os.tmpdir(), 'little-garden-reorder-qa-')));
fs.mkdirSync(userData, { recursive: true });
fs.mkdirSync(out, { recursive: true });
app.setPath('userData', userData);
app.setPath('sessionData', userData);
app.commandLine.appendSwitch('disable-renderer-backgrounding');

if (!restore) {
  const now = Date.now(),
    kinds = [
      'sunflower',
      'sunflower',
      'tulip',
      ...Array.from({ length: MAX_FLOWERS - 1 }, (_, index) =>
        index % 2 === 0 ? 'daisy' : 'lavender',
      ),
    ];
  let garden = normalizeGarden(
    {
      flowers: kinds.map((kind, index) => ({
        id: `reorder-${index}`,
        flower: {
          ...create(kind, index < 2 ? '小太阳' : `花园 ${index + 1}`, now - 100 * DAY),
          growth: species[kind].days * DAY,
          checked: now,
          lastSeen: now,
          bloomed: now - 12 * DAY,
        },
        settings: { ...DEFAULT_SETTINGS, reminders: 0 },
        position: { x: 160 + index * 160, y: 150, width: 220, height: 341 },
        lastNote: now,
      })),
    },
    DEFAULT_SETTINGS,
  );
  garden = mergeClusters(garden, 'reorder-1', 'reorder-0', { seed: 37 });
  garden = mergeClusters(garden, 'reorder-2', 'reorder-0', { seed: 37 });
  const group = garden.clusters[0];
  Object.assign(group.layout['reorder-0'], { x: 0.85 });
  Object.assign(group.layout['reorder-1'], { x: 0.15 });
  Object.assign(group.layout['reorder-2'], { x: 0.5 });
  group.position = { x: 220, y: 130, ...clusterDimensions(220, 3, group.spacing) };
  garden.activeFlowerId = 'reorder-1';
  fs.writeFileSync(file, JSON.stringify(garden, null, 2));
}

const capturingMenu = new Proxy(electron.Menu, {
  get(target, key) {
    if (key !== 'buildFromTemplate') return Reflect.get(target, key);
    return (template) => {
      menus.push(template);
      const menu = target.buildFromTemplate(template);
      menu.popup = () => {};
      return menu;
    };
  },
});
const wrapped = new Proxy(electron, {
  get(target, key) {
    return key === 'Menu' ? capturingMenu : Reflect.get(target, key);
  },
});
const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
  return request === 'electron' ? wrapped : originalLoad.call(this, request, parent, isMain);
};
try {
  require('../../src/main/app.cjs');
} finally {
  Module._load = originalLoad;
}
app.on('web-contents-created', (_event, contents) => {
  contents.on('console-message', (event) => {
    const text = event.message || '';
    if (/Uncaught|Error:/.test(text)) errors.push(text);
  });
});

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(test, label, timeout = 20000) {
  const started = Date.now();
  while (Date.now() - started < timeout) {
    const result = await test();
    if (result) return result;
    await delay(80);
  }
  throw Error(`${label} timed out`);
}
function windows(page) {
  return BrowserWindow.getAllWindows().filter(
    (win) => !win.isDestroyed() && win.webContents.getURL().includes(`/${page}.html`),
  );
}
const run = (win, code) => win.webContents.executeJavaScript(code);
const call = (win, action, data) =>
  run(win, `window.bloom.call(${JSON.stringify(action)},${JSON.stringify(data)})`);
const click = (win, selector) =>
  run(win, `document.querySelector(${JSON.stringify(selector)}).click()`);
async function focusAndClick(win, selector) {
  win.focus();
  await until(() => run(win, 'document.hasFocus()'), 'settings focus');
  await run(
    win,
    `window.qaFocusedControl = document.querySelector(${JSON.stringify(selector)});
    window.qaFocusedControl.focus();
    window.qaFocusedControl.click();`,
  );
}
async function assertRetainedFocus(win) {
  await until(
    () =>
      run(
        win,
        'document.querySelector("#co-planting").getAttribute("aria-busy") === "false" && document.activeElement === window.qaFocusedControl',
      ),
    'original control keeps keyboard focus',
  );
}
const cardSelector = (id) => `.co-planting-reorder-card[data-flower-id="${id}"]`;
const order = (cluster) =>
  [...cluster.memberIds].sort((a, b) => cluster.layout[a].x - cluster.layout[b].x);
async function desktopGroup(count = MAX_FLOWERS) {
  await until(() => windows('desktop-flower').length === count, `${count} desktop windows`);
  return until(async () => {
    for (const win of windows('desktop-flower')) {
      if (win.webContents.isLoadingMainFrame() || !(await run(win, '!!window.bloom'))) continue;
      const state = await call(win, 'state');
      if (state.cluster && state.rootBounds) return { win, state };
    }
    return null;
  }, 'rendered grouped desktop');
}
async function picture(win, name) {
  await delay(150);
  fs.writeFileSync(path.join(out, name), (await win.webContents.capturePage()).toPNG());
}
function pass(label) {
  checks.push(label);
  console.log(`PASS ${label}`);
}
async function openReorderFromMenu(entry) {
  await call(entry.win, 'menu', { flowerId: 'reorder-1' });
  const item = menus.at(-1).find((item) => item.label === '调整排列');
  assert.ok(item, 'group context menu has the direct reorder entry');
  item.click();
  const settings = await until(() => windows('garden-window')[0], 'settings window');
  await until(
    async () =>
      !settings.webContents.isLoadingMainFrame() &&
      (await run(
        settings,
        'document.querySelector("#co-planting")?.dataset.reordering === "true"',
      )),
    'context-menu reorder navigation',
  );
  await run(settings, 'document.querySelector("#co-planting").scrollIntoView({block:"start"})');
  return settings;
}
async function visibleOrder(settings) {
  return run(
    settings,
    '[...document.querySelectorAll(".co-planting-reorder-card")].map(card => card.dataset.flowerId)',
  );
}
async function waitForOrder(entry, ids) {
  return until(
    async () => {
      const state = await call(entry.win, 'state');
      return JSON.stringify(order(state.cluster)) === JSON.stringify(ids) && state;
    },
    `saved order ${ids.join(',')}`,
  );
}
async function assertAppearance(entry, initial, bounds, nativeId) {
  const current = await call(entry.win, 'state');
  assert.equal(entry.win.id, nativeId, 'reordering keeps the native desktop window');
  assert.deepEqual(entry.win.getBounds(), bounds, 'reordering does not move the desktop group');
  assert.deepEqual(
    current.cluster.memberIds,
    initial.cluster.memberIds,
    'window owner and membership stay stable',
  );
  for (const id of current.cluster.memberIds)
    for (const key of ['variation', 'stem', 'lean', 'depth'])
      assert.equal(
        current.cluster.layout[id][key],
        initial.cluster.layout[id][key],
        `${id}/${key} stays with its plant`,
      );
  assert.equal(current.cluster.seed, initial.cluster.seed);
  assert.equal(current.cluster.spacing, initial.cluster.spacing);
  for (const member of current.cluster.members) {
    const before = initial.cluster.members.find((item) => item.id === member.id);
    for (const key of ['kind', 'name', 'planted', 'bloomed'])
      assert.equal(
        member.flower[key],
        before.flower[key],
        `${member.id}/${key} preserves identity`,
      );
  }
}

app.whenReady().then(async () => {
  let failed = false;
  const watchdog = setTimeout(() => app.exit(1), 120000);
  try {
    const entry = await desktopGroup();
    assert.equal(app.getPath('userData'), userData);
    if (restore) {
      for (const key of ['id', 'memberIds', 'seed', 'spacing', 'layout'])
        assert.deepEqual(
          entry.state.cluster[key],
          expected.cluster[key],
          `restart preserves ${key}`,
        );
      pass('real restart restores the swapped order and every saved appearance parameter');
    }
    const settings = await openReorderFromMenu(entry);
    const current = await call(settings, 'state');
    assert.equal(current.recordId, 'reorder-1', 'context menu keeps the requested flower selected');
    assert.equal(current.plantingUnitCount, MAX_FLOWERS);
    assert.equal(current.cluster.splitOne.allowed, false);
    assert.deepEqual(await visibleOrder(settings), order(current.cluster));
    pass(
      'context-menu navigation opens reorder on first load and cards follow actual horizontal positions',
    );

    if (!restore) {
      const initial = structuredClone(current),
        initialOrder = order(current.cluster),
        first = initialOrder[0],
        last = initialOrder.at(-1),
        swapped = [last, initialOrder[1], first],
        bounds = entry.win.getBounds(),
        nativeId = entry.win.id;
      assert.notDeepEqual(initialOrder, current.cluster.memberIds);
      const names = await run(
        settings,
        '[...document.querySelectorAll(".co-planting-reorder-card")].map(card => card.textContent)',
      );
      assert.notEqual(names[0], names[2], 'same-name sunflowers have distinct visible labels');
      await picture(settings, '01-three-plant-reorder.png');
      await click(settings, cardSelector(first));
      assert.equal(
        await run(
          settings,
          `document.querySelector(${JSON.stringify(cardSelector(first))}).getAttribute('aria-pressed')`,
        ),
        'true',
      );
      await picture(settings, '02-selected-plant.png');
      await click(settings, cardSelector(first));
      assert.equal(
        await run(
          settings,
          `document.querySelector(${JSON.stringify(cardSelector(first))}).getAttribute('aria-pressed')`,
        ),
        'false',
      );
      await click(settings, cardSelector(first));
      await run(
        settings,
        'document.querySelector("#co-planting").dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true}))',
      );
      assert.equal(
        await run(
          settings,
          'document.querySelectorAll(".co-planting-reorder-card[aria-pressed=true]").length',
        ),
        0,
      );
      assert.deepEqual(order((await call(entry.win, 'state')).cluster), initialOrder);
      pass(
        'same-name cards can be selected, deselected, and cancelled with Escape without changing the garden',
      );

      await click(settings, cardSelector(first));
      await focusAndClick(settings, cardSelector(last));
      await waitForOrder(entry, swapped);
      await until(
        async () => JSON.stringify(await visibleOrder(settings)) === JSON.stringify(swapped),
        'card refresh after swap',
      );
      await assertAppearance(entry, initial, bounds, nativeId);
      await assertRetainedFocus(settings);
      pass('swapping retains the triggering card DOM node and keyboard focus');
      assert.deepEqual(
        order(JSON.parse(fs.readFileSync(file, 'utf8')).clusters[0]),
        swapped,
        'the desktop change is saved',
      );
      await picture(entry.win, '03-swapped-desktop.png');
      await picture(settings, '04-swapped-settings.png');
      pass(
        'non-adjacent members swap exactly, at full capacity, with saved state and stable native placement',
      );

      await click(settings, '#co-planting-swap-undo');
      await waitForOrder(entry, initialOrder);
      await assertAppearance(entry, initial, bounds, nativeId);
      pass('Undo restores the original arrangement and keeps each plant height and appearance');

      await click(settings, '#co-planting-reorder-toggle');
      await openReorderFromMenu(entry);
      pass('the desktop shortcut reopens reorder in an already loaded settings window');
      await click(settings, cardSelector(first));
      await click(settings, cardSelector(last));
      const final = await waitForOrder(entry, swapped);
      fs.writeFileSync(
        expectedFile,
        JSON.stringify({ temporary, cluster: final.cluster }, null, 2),
      );
      pass('a final swapped arrangement is ready for the independent restart check');
    } else {
      await call(settings, 'plant-display', {
        flowerId: 'reorder-3',
        clusterId: null,
        shown: false,
      });
      await call(settings, 'split-cluster', {
        flowerId: 'reorder-2',
        clusterId: current.cluster.id,
      });
      const two = await until(async () => {
        const state = await call(settings, 'state');
        return state.cluster?.memberIds.length === 2 && state;
      }, 'two-member group');
      await until(
        async () =>
          !(await run(settings, 'document.querySelector("#co-planting-swap-pair").hidden')),
        'two-member quick swap',
      );
      const before = order(two.cluster);
      await focusAndClick(settings, '#co-planting-swap-pair');
      await waitForOrder(entry, [...before].reverse());
      await assertRetainedFocus(settings);
      await picture(settings, '05-two-plant-swap.png');
      await click(settings, '#co-planting-swap-undo');
      await waitForOrder(entry, before);
      pass(
        'two members exchange left and right in one click and can undo at full planting capacity',
      );
    }
    assert.deepEqual(errors, [], 'no renderer errors');
  } catch (error) {
    failed = true;
    errors.push(error.stack);
    console.error(error.stack);
  } finally {
    clearTimeout(watchdog);
    fs.writeFileSync(
      path.join(out, restore ? 'restore-report.json' : 'report.json'),
      JSON.stringify({ passed: !failed, userData, checks, errors }, null, 2),
    );
    app.once('will-quit', (event) => {
      event.preventDefault();
      app.exit(failed ? 1 : 0);
    });
    app.quit();
  }
});
