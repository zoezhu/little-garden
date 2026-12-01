// Run once normally, then with --restore, to verify drag IPC and bounds in a disposable garden.
const electron = require('electron');
const { app, BrowserWindow } = electron;
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');
const { qaDirectory } = require('../lib/release-paths.cjs');
const { normalizeGarden } = require('../../src/domain/garden.cjs');
const { mergeClusters } = require('../../src/domain/co-planting.cjs');
const { create, DAY, species } = require('../../src/domain/lifecycle.cjs');
const { DEFAULT_SETTINGS } = require('../../src/domain/preferences.cjs');
const {
  clusterDimensions,
  rootOverlap,
  surfaceRect,
  validShape,
} = require('../../src/main/co-planting-placement.cjs');

const out = qaDirectory(path.join(__dirname, '../..'), 'co-planting-reorder-merge'),
  expectedFile = path.join(out, 'restart-expected.json'),
  restore = process.argv.includes('--restore'),
  expected = restore ? JSON.parse(fs.readFileSync(expectedFile, 'utf8')) : null,
  prefix = path.join(os.tmpdir(), 'little-garden-reorder-merge-qa-'),
  temporary = expected?.temporary || fs.mkdtempSync(prefix),
  userData = path.join(temporary, 'profile'),
  file = path.join(userData, 'garden.json'),
  checks = [],
  errors = [];
assert.ok(temporary.startsWith(prefix), 'only disposable QA profiles can be restored');
fs.mkdirSync(userData, { recursive: true });
fs.mkdirSync(out, { recursive: true });
app.setPath('userData', userData);
app.setPath('sessionData', userData);
app.commandLine.appendSwitch('disable-renderer-backgrounding');

if (!restore) {
  const now = Date.now();
  let garden = normalizeGarden(
    {
      flowers: ['sunflower', 'sunflower', 'tulip', 'daisy', 'lavender'].map((kind, index) => ({
        id: `bounds-${index}`,
        flower: {
          ...create(kind, `花园 ${index + 1}`, now - 100 * DAY),
          growth: species[kind].days * DAY,
          checked: now,
          lastSeen: now,
          bloomed: now - 8 * DAY,
        },
        settings: { ...DEFAULT_SETTINGS, reminders: 0, pot: 'cream' },
        position: { x: 160 + index * 160, y: 150, width: 220, height: 341 },
        lastNote: now,
      })),
    },
    DEFAULT_SETTINGS,
  );
  garden = mergeClusters(garden, 'bounds-1', 'bounds-0', { seed: 37 });
  garden = mergeClusters(garden, 'bounds-2', 'bounds-0', { seed: 37 });
  const group = garden.clusters[0];
  group.position = { x: 220, y: 130, ...clusterDimensions(220, 3, group.spacing) };
  garden.activeFlowerId = 'bounds-0';
  fs.writeFileSync(file, JSON.stringify(garden, null, 2));
}

// Move only the fixture's cursor: never move the user's real mouse or operate their garden.
let cursor = { x: 0, y: 0 };
const simulatedScreen = new Proxy(electron.screen, {
  get(target, key) {
    return key === 'getCursorScreenPoint' ? () => cursor : Reflect.get(target, key);
  },
});
const wrapped = new Proxy(electron, {
  get(target, key) {
    return key === 'screen' ? simulatedScreen : Reflect.get(target, key);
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
    if (/Uncaught|Error:/.test(event.message || '')) errors.push(event.message);
  });
});

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const run = (win, code) => win.webContents.executeJavaScript(code);
const call = (win, action, data) =>
  run(win, `window.bloom.call(${JSON.stringify(action)},${JSON.stringify(data)})`);
const click = (win, selector) =>
  run(win, `document.querySelector(${JSON.stringify(selector)}).click()`);
const order = (cluster) =>
  [...cluster.memberIds].sort((a, b) => cluster.layout[a].x - cluster.layout[b].x);
const windows = (page) =>
  BrowserWindow.getAllWindows().filter(
    (win) => !win.isDestroyed() && win.webContents.getURL().includes(`/${page}.html`),
  );
async function until(test, label) {
  const start = Date.now();
  while (Date.now() - start < 20000) {
    const value = await test();
    if (value) return value;
    await delay(80);
  }
  throw Error(`${label} timed out`);
}
function pass(label) {
  checks.push(label);
  console.log(`PASS ${label}`);
}
async function desktop(match) {
  return until(async () => {
    for (const win of windows('desktop-flower')) {
      if (win.webContents.isLoadingMainFrame() || !(await run(win, '!!window.bloom'))) continue;
      const state = await call(win, 'state');
      if (match(state) && validShape(state.rootBounds) && validShape(state.flowerBounds))
        return { win, state };
    }
    return null;
  }, 'rendered desktop with confirmed bounds');
}
async function picture(win, name) {
  fs.writeFileSync(path.join(out, name), (await win.webContents.capturePage()).toPNG());
}
async function waitForOrder(entry, expectedOrder) {
  return until(async () => {
    const state = await call(entry.win, 'state');
    return (
      JSON.stringify(order(state.cluster)) === JSON.stringify(expectedOrder) &&
      validShape(state.rootBounds) &&
      validShape(state.flowerBounds) &&
      validShape(state.cluster.rootBounds) &&
      validShape(state.cluster.flowerBounds) &&
      state
    );
  }, 'new order and both confirmed bounds');
}
async function dragOnto(source, target, count) {
  const from = source.win.getBounds(),
    fromRoot = surfaceRect(from, source.state.rootBounds),
    toRoot = surfaceRect(target.win.getBounds(), target.state.rootBounds);
  cursor = { x: from.x + 20, y: from.y + 20 };
  await call(source.win, 'drag-start');
  cursor = {
    x: Math.round(cursor.x + (toRoot.left + toRoot.right - fromRoot.left - fromRoot.right) / 2),
    y: Math.round(cursor.y + (toRoot.top + toRoot.bottom - fromRoot.top - fromRoot.bottom) / 2),
  };
  await call(source.win, 'drag');
  assert.ok(
    rootOverlap(surfaceRect(source.win.getBounds(), source.state.rootBounds), toRoot) > 0,
    'actual fixture windows overlap enough to merge',
  );
  // Settings and other QA windows may occlude the fixture on macOS.
  await call(source.win, 'visibility', true);
  await call(target.win, 'visibility', true);
  // Merging destroys the source renderer before its IPC reply can resolve.
  await run(source.win, 'void window.bloom.call("drag-end")');
  return desktop((state) => state.cluster?.memberIds.length === count);
}

app.whenReady().then(async () => {
  let failed = false;
  const watchdog = setTimeout(() => app.exit(1), 120000);
  try {
    assert.equal(app.getPath('userData'), userData);
    assert.equal(app.getPath('sessionData'), userData);
    let entry = await desktop((state) => state.cluster?.memberIds.length === (restore ? 5 : 3));
    if (restore) {
      for (const key of [
        'id',
        'memberIds',
        'seed',
        'spacing',
        'layout',
        'rootBounds',
        'flowerBounds',
      ])
        assert.deepEqual(
          entry.state.cluster[key],
          expected.cluster[key],
          `restart preserves ${key}`,
        );
      assert.equal(entry.state.cluster.settings.pot, 'cream');
      assert.equal(windows('desktop-flower').length, 1);
      await picture(entry.win, '04-restored-desktop.png');
      pass(
        'full process restart restores the merged membership, arrangement, and confirmed bounds',
      );
    } else {
      await call(entry.win, 'settings', { flowerId: 'bounds-0' });
      const settings = await until(() => windows('garden-window')[0], 'settings window');
      await until(
        async () =>
          !settings.webContents.isLoadingMainFrame() &&
          (await run(settings, '!!document.querySelector("#co-planting-reorder-toggle")')),
        'settings controls',
      );
      await click(settings, '#co-planting-reorder-toggle');
      const initialOrder = order(entry.state.cluster),
        first = initialOrder[0],
        last = initialOrder.at(-1),
        swapped = [last, initialOrder[1], first],
        originalRoot = entry.state.rootBounds;
      const swap = async () => {
        await click(settings, `.co-planting-reorder-card[data-flower-id="${first}"]`);
        await click(settings, `.co-planting-reorder-card[data-flower-id="${last}"]`);
        return waitForOrder(entry, swapped);
      };
      entry.state = await swap();
      assert.deepEqual(entry.state.rootBounds, originalRoot, 'unchanged pot mouth is re-reported');
      await picture(entry.win, '01-swapped-desktop.png');
      pass(
        'swapping mature cream-pot members restores both bounds even when the pot mouth is unchanged',
      );

      await until(
        async () =>
          await run(settings, '!document.querySelector("#co-planting-swap-undo").disabled'),
        'undo available',
      );
      await click(settings, '#co-planting-swap-undo');
      entry.state = await waitForOrder(entry, initialOrder);
      assert.deepEqual(entry.state.rootBounds, originalRoot);
      pass('Undo restores the arrangement and keeps the unchanged root bounds usable');

      entry.state = await swap();
      settings.hide();
      const fourth = await desktop((state) => state.recordId === 'bounds-3');
      entry = await dragOnto(fourth, entry, 4);
      await picture(entry.win, '02-merged-as-target.png');
      pass('a mature single plant joins the swapped group through real drag IPC');

      const fifth = await desktop((state) => state.recordId === 'bounds-4');
      entry = await dragOnto(entry, fifth, 5);
      assert.equal(windows('desktop-flower').length, 1);
      await picture(entry.win, '03-merged-as-source.png');
      pass('the group can also be dragged onto another mature plant and all five share one window');
      const saved = JSON.parse(fs.readFileSync(file, 'utf8')).clusters[0];
      assert.deepEqual(saved.layout, entry.state.cluster.layout);
      assert.deepEqual(saved.memberIds, entry.state.cluster.memberIds);
      fs.writeFileSync(expectedFile, JSON.stringify({ temporary, cluster: saved }, null, 2));
      pass('merged membership and arrangement are saved for an independent restart');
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
