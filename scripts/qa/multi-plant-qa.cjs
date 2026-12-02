const { qaDirectory } = require('../lib/release-paths.cjs');
const electron = require('electron');
const { app, BrowserWindow } = electron;
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const { DAY, create, species } = require('../../src/domain/lifecycle.cjs');
const { MAX_FLOWERS } = require('../../src/domain/garden.cjs');
const { speciesList } = require('../../src/data/species.cjs');
const { singleDimensions } = require('../../src/shared/planting-geometry.js');

// Run with Electron and --source, never with the user's real garden. A second invocation
// with --restore checks a genuine restart using only this QA directory.
const root = path.join(__dirname, '../..');
const out = qaDirectory(root, 'multi-plant');
const userData = path.join(app.getPath('temp'), 'bloom-multi-plant-qa');
const gardenFile = path.join(userData, 'garden.json');
const expectedFile = path.join(out, 'restart-expected.json');
const restore = process.argv.includes('--restore');
const names = { legacy: 'QA 旧株', second: 'QA 二号', third: 'QA 三号', replacement: 'QA 补种' };
const checks = [];
const trays = [];
let fixture, settingsWindow;

app.setPath('userData', userData);
app.commandLine.appendSwitch('disable-renderer-backgrounding');
fs.mkdirSync(userData, { recursive: true });
fs.mkdirSync(out, { recursive: true });
if (!restore) {
  const now = Date.now();
  const flower = create('sunflower', names.legacy, now);
  Object.assign(flower, {
    planted: now - 100 * DAY,
    growth: species.sunflower.days * DAY,
    bloomed: now - 12 * DAY,
    together: DAY,
  });
  fixture = {
    flower,
    settings: {
      pot: 'cream',
      size: 220,
      top: false,
      pass: false,
      hidden: false,
      reminders: 0,
      quietStart: 21,
      quietEnd: 8,
      systemContext: false,
      vacations: [{ start: now - DAY, end: now + DAY }],
    },
    position: { x: 150, y: 150, width: 220, height: 341 },
    flowerBounds: { left: 0.1, top: 0.1, right: 0.9, bottom: 0.95 },
    lastNote: now,
    clockQuestion: false,
  };
  fs.writeFileSync(gardenFile, JSON.stringify(fixture, null, 2));
  fs.writeFileSync(path.join(out, 'legacy-fixture.json'), JSON.stringify(fixture, null, 2));
} else {
  assert.ok(fs.existsSync(expectedFile), 'Run the lifecycle QA before --restore');
  assert.ok(fs.existsSync(gardenFile), 'The isolated QA garden is missing');
  fixture = JSON.parse(fs.readFileSync(path.join(out, 'legacy-fixture.json'), 'utf8'));
}

// Capture the real Tray without changing production code or exposing test IPC.
const CapturingTray = new Proxy(electron.Tray, {
  construct(Target, args) {
    const tray = new Target(...args);
    trays.push(tray);
    return tray;
  },
});
const electronForMain = new Proxy(electron, {
  get(target, key) {
    return key === 'Tray' ? CapturingTray : Reflect.get(target, key);
  },
});
const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
  return request === 'electron'
    ? electronForMain
    : originalLoad.call(this, request, parent, isMain);
};
try {
  require('../../src/main/app.cjs');
} finally {
  Module._load = originalLoad;
}

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
function bounded(promise, label, ms = 15000) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`${label} timed out`)), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}
async function until(test, label, ms = 15000) {
  const start = Date.now();
  while (Date.now() - start < ms) {
    const value = await test();
    if (value) return value;
    await delay(80);
  }
  throw new Error(`${label} timed out`);
}
function windows(page) {
  return BrowserWindow.getAllWindows().filter(
    (w) =>
      !w.isDestroyed() &&
      new URL(w.webContents.getURL() || 'about:blank').pathname.endsWith(`/${page}.html`),
  );
}
async function execute(win, script, label = 'renderer operation') {
  return bounded(win.webContents.executeJavaScript(script), label);
}
async function call(action, data, win = settingsWindow) {
  return execute(
    win,
    `window.bloom.call(${JSON.stringify(action)}, ${JSON.stringify(data)})`,
    action,
  );
}
function pass(label, details) {
  checks.push({ label, details });
  console.log(`PASS ${label}`);
}
function assertCapacity(state, count, shown = count) {
  assert.equal(state.flowers.length, count, 'The garden summary has the expected count');
  assert.equal(state.plantingUnitCount, shown, 'Only displayed flowers use a planting unit');
  assert.equal(state.maxFlowers, MAX_FLOWERS, 'The public limit matches the domain');
  assert.equal(
    state.canPlant,
    shown < MAX_FLOWERS,
    'The public planting availability matches capacity',
  );
  assert.equal(new Set(state.flowers.map((f) => f.id)).size, count, 'Plant IDs are unique');
}
function assertDockHidden() {
  if (process.platform === 'darwin')
    assert.equal(app.dock.isVisible(), false, 'The Dock icon stays hidden');
}
async function plantWindows(count) {
  const wins = await until(
    () => windows('desktop-flower').length === count && windows('desktop-flower'),
    `${count} plant windows`,
  );
  for (const win of wins) {
    await until(
      async () => !win.webContents.isLoadingMainFrame() && (await execute(win, '!!window.bloom')),
      'plant preload',
    );
  }
  return wins;
}
async function windowStates(count) {
  const entries = [];
  for (const win of await plantWindows(count)) {
    const state = await call('state', undefined, win);
    entries.push({ win, state });
  }
  assert.equal(
    new Set(entries.map((e) => e.state.flower.name)).size,
    count,
    'Each desktop window has its own flower',
  );
  return entries;
}
async function screenshot(name) {
  await delay(200);
  const image = await bounded(settingsWindow.webContents.capturePage(), name);
  fs.writeFileSync(path.join(out, name), image.toPNG());
}
async function choose(id) {
  const state = await call('select-flower', id);
  assert.equal(state.activeFlowerId, id, 'Selecting a plant changes the active ID');
  return state;
}
function comparableSettings(settings) {
  const keys = [
    'pot',
    'size',
    'top',
    'pass',
    'hidden',
    'reminders',
    'quietStart',
    'quietEnd',
    'systemContext',
    'vacations',
  ];
  return Object.fromEntries(
    keys.filter((k) => settings[k] !== undefined).map((k) => [k, settings[k]]),
  );
}
function preservedFlower(actual, expected, label) {
  for (const key of ['kind', 'name', 'planted', 'dead', 'bloomed', 'wilt'])
    assert.equal(actual[key], expected[key], `${label}: ${key} preserved`);
  for (const key of ['growth', 'together']) {
    assert.ok(actual[key] >= expected[key], `${label}: ${key} was not reset`);
    assert.ok(
      actual[key] - expected[key] <= Math.max(0, Date.now() - expected.checked) + 30000,
      `${label}: ${key} did not jump unexpectedly`,
    );
  }
}
function savedFlowers(value, found = []) {
  if (!value || typeof value !== 'object') return found;
  if (
    typeof value.kind === 'string' &&
    typeof value.planted === 'number' &&
    typeof value.name === 'string'
  )
    found.push(value);
  else for (const nested of Object.values(value)) savedFlowers(nested, found);
  return found;
}
async function saveExpected() {
  const active = await call('state');
  const entries = [],
    windows = await windowStates(active.plantingUnitCount);
  for (const summary of active.flowers) {
    const state = await choose(summary.id);
    const match = windows.find((e) => e.state.flower.name === summary.name);
    entries.push({
      id: summary.id,
      flower: state.flower,
      settings: comparableSettings(state.settings),
      bounds: match?.win.getBounds() || state.position,
    });
  }
  await choose(active.activeFlowerId);
  const expected = {
    activeFlowerId: active.activeFlowerId,
    plantingUnitCount: active.plantingUnitCount,
    entries,
  };
  fs.writeFileSync(expectedFile, JSON.stringify(expected, null, 2));
  const persisted = JSON.parse(fs.readFileSync(gardenFile, 'utf8'));
  const stored = savedFlowers(persisted.flowers);
  // Hidden plants remain real records even though they have no native window.
  assert.deepEqual(
    [...new Set(stored.map((f) => f.name))].sort(),
    entries.map((e) => e.flower.name).sort(),
  );
  for (const entry of entries)
    preservedFlower(
      stored.find((f) => f.name === entry.flower.name),
      entry.flower,
      'saved garden',
    );
  pass('Saved garden preserves every displayed and hidden flower');
}

async function lifecycle() {
  let state = await call('state');
  assertCapacity(state, 1);
  const legacyId = state.activeFlowerId;
  assert.ok(legacyId, 'Legacy flower receives an ID');
  preservedFlower(state.flower, fixture.flower, 'legacy migration');
  assert.deepEqual(comparableSettings(state.settings), comparableSettings(fixture.settings));
  const legacyWindow = (await plantWindows(1))[0];
  const initialBounds = legacyWindow.getBounds();
  assert.equal(initialBounds.x, fixture.position.x, 'Legacy x position survives migration');
  assert.equal(initialBounds.y, fixture.position.y, 'Legacy y position survives migration');
  assertDockHidden();
  await until(
    async () =>
      (await execute(settingsWindow, 'document.querySelector("#heading")?.textContent')) ===
      names.legacy,
    'legacy status render',
  );
  assert.ok(
    !(await execute(settingsWindow, 'document.querySelector("#status").textContent')).includes(
      '正在陪伴',
    ),
  );
  await screenshot('01-migrated-single.png');
  pass('Legacy flower, growth, position, settings, and quiet Dock behavior preserved');

  const addPosition = await execute(
    settingsWindow,
    `(()=>{const b=document.querySelector('#add-flower'),r=b.getBoundingClientRect();return{hidden:b.hidden,disabled:b.disabled,right:innerWidth-r.right,bottom:innerHeight-r.bottom};})()`,
  );
  assert.equal(addPosition.hidden, false);
  assert.equal(addPosition.disabled, false);
  assert.ok(
    addPosition.right >= 0 &&
      addPosition.right <= 32 &&
      addPosition.bottom >= 0 &&
      addPosition.bottom <= 28,
    'The add button sits at the bottom right',
  );
  await execute(
    settingsWindow,
    `document.querySelector('#add-flower').click();document.querySelector('[data-kind="daisy"]').click();document.querySelector('[data-pot="clay"]').click();document.querySelector('#name').value=${JSON.stringify(names.second)};`,
  );
  assert.equal(
    (await call('state')).settings.pot,
    'cream',
    'Choosing a new pot does not edit the existing flower',
  );
  await call('settings-save', {}); // A normal pushed update must not erase a draft.
  const draft = await execute(
    settingsWindow,
    `({name:document.querySelector('#name').value,kind:document.querySelector('[data-kind].selected').dataset.kind,pot:document.querySelector('[data-pot].selected').dataset.pot,cancelHidden:document.querySelector('#cancel-plant').hidden})`,
  );
  assert.deepEqual(draft, { name: names.second, kind: 'daisy', pot: 'clay', cancelHidden: false });
  const formVisibility = await execute(
    settingsWindow,
    `(()=>{
    const controls=[...document.querySelectorAll('[data-kind]:not([hidden])'),document.querySelector('#cancel-plant')];
    return {scrollTop:document.querySelector('main').scrollTop,controls:controls.map(button=>{
      const r=button.getBoundingClientRect(),style=getComputedStyle(button);
      return {label:button.dataset.kind||button.id,visible:!button.hidden&&style.display!=='none'&&style.visibility!=='hidden'&&r.width>0&&r.height>0&&r.top>=0&&r.bottom<=innerHeight&&r.left>=0&&r.right<=innerWidth};
    })};
  })()`,
  );
  assert.equal(formVisibility.scrollTop, 0, 'The add form opens without scrolling');
  assert.ok(formVisibility.controls.length >= 4, 'Species choices and cancel control exist');
  // Each category scrolls inside the same compact settings window.
  assert.equal(
    formVisibility.controls.find((control) => control.label === 'cancel-plant').visible,
    true,
    'Cancel remains visible',
  );
  const browsedKinds = [];
  for (const category of ['flower', 'crop']) {
    await execute(settingsWindow, `document.querySelector('#category-${category}').click()`);
    const visibleKinds = await execute(
      settingsWindow,
      `Array.from(document.querySelectorAll('[data-kind]:not([hidden])'),button=>button.dataset.kind)`,
    );
    assert.deepEqual(
      visibleKinds,
      speciesList.filter((kind) => (kind.category || 'flower') === category).map((kind) => kind.id),
      `${category} exposes exactly its catalog choices`,
    );
    for (const kind of visibleKinds) {
      const visible = await execute(
        settingsWindow,
        `(()=>{const b=document.querySelector('[data-kind="${kind}"]');b.scrollIntoView({block:'center'});const r=b.getBoundingClientRect(),style=getComputedStyle(b);return !b.hidden&&style.display!=='none'&&r.width>0&&r.height>0&&r.top>=42&&r.bottom<=innerHeight&&r.left>=0&&r.right<=innerWidth;})()`,
      );
      assert.equal(visible, true, `${kind} is reachable by scrolling in its category`);
      browsedKinds.push(kind);
    }
  }
  assert.deepEqual(browsedKinds.sort(), speciesList.map((kind) => kind.id).sort());
  await execute(settingsWindow, `document.querySelector('#category-flower').click()`);
  assert.deepEqual(
    await execute(
      settingsWindow,
      `({name:document.querySelector('#name').value,kind:document.querySelector('[data-kind].selected').dataset.kind,pot:document.querySelector('[data-pot].selected').dataset.pot,cancelHidden:document.querySelector('#cancel-plant').hidden})`,
    ),
    draft,
    'Category browsing restores the original selection and keeps its name and pot draft',
  );
  await execute(settingsWindow, 'document.querySelector("main").scrollTop=0');
  await screenshot('00-add-form.png');
  await execute(settingsWindow, `document.querySelector('#cancel-plant').click()`);
  assertCapacity(await call('state'), 1);
  assert.equal(await execute(settingsWindow, 'document.querySelector("#planting").hidden'), true);
  pass(
    'Bottom-right add flow preserves drafts, does not alter the existing pot, and cancels cleanly',
  );

  await execute(
    settingsWindow,
    `document.querySelector('#add-flower').click();document.querySelector('[data-kind="daisy"]').click();document.querySelector('[data-pot="clay"]').click();document.querySelector('#name').value=${JSON.stringify(names.second)};document.querySelector('#plant').click();`,
  );
  state = await until(async () => {
    const s = await call('state');
    return s.flowers.length === 2 && s;
  }, 'UI planting');
  assertCapacity(state, 2);
  const secondId = state.activeFlowerId;
  assert.notEqual(secondId, legacyId);
  await call('settings-save', { size: 160, top: true, pass: false, hidden: false, pot: 'clay' });
  await windowStates(2);
  pass('Second planting adds a separate desktop window');

  state = await call('plant', { kind: 'tulip', name: names.third, pot: 'enamel' });
  assertCapacity(state, 3);
  const thirdId = state.activeFlowerId;
  await call('settings-save', { size: 280, top: true, pass: true, hidden: false, pot: 'enamel' });
  let entries = await windowStates(3);
  for (const entry of entries) {
    const expected =
      entry.state.flower.name === names.legacy
        ? fixture.settings
        : entry.state.flower.name === names.second
          ? { pot: 'clay', size: 160, top: true, pass: false, hidden: false }
          : { pot: 'enamel', size: 280, top: true, pass: true, hidden: false };
    for (const [key, value] of Object.entries(expected))
      assert.deepEqual(entry.state.settings[key], value, `${entry.state.flower.name}: own ${key}`);
    assert.equal(entry.win.getBounds().width, singleDimensions(expected.size).width);
    assert.equal(entry.win.isVisible(), !expected.hidden);
    assert.equal(entry.win.isAlwaysOnTop(), expected.top);
  }
  await until(
    async () =>
      (await execute(
        settingsWindow,
        'document.querySelectorAll("#flower-switcher button").length',
      )) === 3,
    'three flower tabs',
  );
  assert.equal(
    await execute(settingsWindow, 'document.querySelector("#add-flower").disabled'),
    false,
    'The garden allows browsing the plant catalog',
  );
  await execute(
    settingsWindow,
    `document.querySelector('#flower-switcher button[data-flower-id=${JSON.stringify(legacyId)}]').click()`,
  );
  await until(async () => (await call('state')).activeFlowerId === legacyId, 'UI flower selection');
  assert.equal(
    await execute(
      settingsWindow,
      'document.querySelector("#flower-switcher button[aria-pressed=true]").textContent',
    ),
    names.legacy,
  );
  await choose(thirdId);
  await screenshot('02-three-plants.png');
  pass(
    'Three windows retain separate flowers, sizes, pots, and interaction settings; UI switches plants',
  );

  for (let count = state.flowers.length; count < MAX_FLOWERS; count++) {
    state = await call('plant', { kind: 'rose', name: `QA 名额 ${count + 1}`, pot: 'soil' });
  }
  assertCapacity(state, MAX_FLOWERS);
  await plantWindows(MAX_FLOWERS);
  const beforeBrowsing = await call('state');
  await execute(
    settingsWindow,
    `document.querySelector('#add-flower').click();document.querySelector('#category-crop').click();document.querySelector('[data-kind="tomato"]').click();document.querySelector('[data-pot="black"]').click();document.querySelector('#name').value='QA 未种下';`,
  );
  const fullPicker = await execute(
    settingsWindow,
    `({hidden:document.querySelector('#planting').hidden,selected:document.querySelector('[data-kind].selected').dataset.kind,disabled:document.querySelector('#plant').disabled,note:document.querySelector('#planting-capacity-note').textContent})`,
  );
  assert.equal(fullPicker.hidden, false, 'The full-capacity picker opens');
  assert.equal(fullPicker.selected, 'tomato', 'Crops remain browsable at full capacity');
  assert.equal(fullPicker.disabled, true, 'Planting remains disabled without a free unit');
  assert.match(fullPicker.note, new RegExp(`名额已满.*${MAX_FLOWERS}/${MAX_FLOWERS}`));
  await execute(
    settingsWindow,
    `document.querySelector('#plant').click();document.querySelector('#cancel-plant').click();`,
  );
  const afterBrowsing = await call('state');
  assertCapacity(afterBrowsing, MAX_FLOWERS);
  assert.equal(afterBrowsing.activeFlowerId, beforeBrowsing.activeFlowerId);
  assert.deepEqual(afterBrowsing.settings, beforeBrowsing.settings);
  preservedFlower(afterBrowsing.flower, beforeBrowsing.flower, 'cancel full-capacity browsing');
  assert.equal(await execute(settingsWindow, 'document.querySelector("#planting").hidden'), true);
  pass('Full-capacity browsing keeps planting disabled and cancellation restores the active plant');
  const fullSelection = state.activeFlowerId;
  const rejection = await execute(
    settingsWindow,
    `(async()=>{try{await window.bloom.call('plant',{kind:'sunflower',name:'QA 不应种下',pot:'soil'});return null;}catch(error){return error.message;}})()`,
  );
  assert.ok(rejection, `An independent plant beyond ${MAX_FLOWERS} units is rejected`);
  state = await call('state');
  assertCapacity(state, MAX_FLOWERS);
  assert.equal(state.activeFlowerId, fullSelection, 'Rejected planting does not change selection');
  await plantWindows(MAX_FLOWERS);
  pass(
    `An independent planting beyond ${MAX_FLOWERS} units is rejected without replacing a flower or changing selection`,
    rejection,
  );
  await choose(thirdId);
  await plantWindows(MAX_FLOWERS);

  await choose(secondId);
  await call('settings-save', { pot: 'black', top: false });
  entries = await windowStates(MAX_FLOWERS);
  for (const entry of entries) {
    const isSecond = entry.state.flower.name === names.second;
    assert.equal(entry.state.settings.hidden, false);
    assert.equal(entry.win.isVisible(), true);
    assert.equal(
      entry.state.settings.pot,
      isSecond
        ? 'black'
        : entry.state.flower.name === names.legacy
          ? 'cream'
          : entry.state.flower.name === names.third
            ? 'enamel'
            : 'soil',
    );
  }
  state = await choose(legacyId);
  preservedFlower(state.flower, fixture.flower, 'after planting companions');
  assert.deepEqual(comparableSettings(state.settings), comparableSettings(fixture.settings));
  pass('Changing one flower never changes another flower or its visibility');

  entries = await windowStates(MAX_FLOWERS);
  const moved = entries.find((entry) => entry.state.flower.name === names.legacy);
  const priorBounds = new Map(entries.map((entry) => [entry.win.id, entry.win.getBounds()]));
  const before = priorBounds.get(moved.win.id);
  const area = electron.screen.getDisplayMatching(before).workArea;
  const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
  let x = clamp(before.x + 80, area.x, area.x + area.width - before.width);
  if (x === before.x) x = clamp(before.x - 80, area.x, area.x + area.width - before.width);
  const y = clamp(before.y + 60, area.y, area.y + area.height - before.height);
  moved.win.setPosition(x, y);
  await call('drag-end', undefined, moved.win);
  const movedState = await call('state', undefined, moved.win);
  assert.notDeepEqual(moved.win.getBounds(), before, 'The chosen flower moved to a new position');
  assert.equal(movedState.position.x, x, 'Drag end persists this flower x position');
  assert.equal(movedState.position.y, y, 'Drag end persists this flower y position');
  for (const entry of entries)
    if (entry !== moved) {
      assert.deepEqual(
        entry.win.getBounds(),
        priorBounds.get(entry.win.id),
        'Moving one flower does not move another window',
      );
    }
  pass('Moving a flower persists only its own position through real drag-end IPC');

  await choose(legacyId);
  state = await call('plant-display', { flowerId: legacyId, clusterId: null, shown: false });
  assertCapacity(state, MAX_FLOWERS, MAX_FLOWERS - 1);
  assert.equal(state.flowers.find((f) => f.id === legacyId).shown, false);
  assert.equal(
    JSON.parse(fs.readFileSync(gardenFile, 'utf8')).book.entries.find(
      (entry) => entry.id === legacyId,
    ).active,
    true,
    'The hidden flower keeps its active history without occupying a planting unit',
  );
  assert.ok(state.flowers.some((f) => f.id === legacyId));
  assert.ok(state.flowers.some((f) => f.id === thirdId));
  entries = await windowStates(MAX_FLOWERS - 1);
  assert.ok(!entries.some((e) => e.state.flower.name === names.legacy));
  assert.equal(
    await execute(settingsWindow, 'document.querySelector("#add-flower").disabled'),
    false,
  );
  pass('Hiding a mature flower releases only its desktop window and preserves its record');

  state = await call('plant', { kind: 'daisy', name: names.replacement, pot: 'pixel' });
  assertCapacity(state, MAX_FLOWERS + 1, MAX_FLOWERS);
  assert.equal(state.flower.name, names.replacement);
  assert.equal(state.settings.pot, 'pixel');
  await windowStates(MAX_FLOWERS);
  await choose(legacyId);
  await screenshot('03-replanted.png');
  assertDockHidden();
  await saveExpected();
  pass('Freed capacity can be planted again; the original flower remains intact');
}

async function restart() {
  const expected = JSON.parse(fs.readFileSync(expectedFile, 'utf8'));
  let state = await call('state');
  assertCapacity(state, expected.entries.length, expected.plantingUnitCount);
  assert.equal(state.activeFlowerId, expected.activeFlowerId, 'Selected flower survives restart');
  const entries = await windowStates(expected.plantingUnitCount);
  for (const item of expected.entries) {
    state = await choose(item.id);
    preservedFlower(state.flower, item.flower, 'restart');
    assert.deepEqual(
      comparableSettings(state.settings),
      item.settings,
      'Each flower setting survives restart',
    );
    const ownWindow = entries.find((e) => e.state.flower.name === item.flower.name);
    if (item.settings.hidden) {
      assert.equal(ownWindow, undefined, `${item.flower.name} has no hidden renderer`);
      assert.deepEqual(state.position, item.bounds, 'Hidden placement survives restart');
      continue;
    }
    assert.ok(ownWindow, `${item.flower.name} has its own restored window`);
    assert.deepEqual(
      ownWindow.win.getBounds(),
      item.bounds,
      'Flower position and size survive restart',
    );
    assert.equal(ownWindow.win.isVisible(), !item.settings.hidden);
  }
  await choose(expected.activeFlowerId);
  assertDockHidden();
  await screenshot('04-restarted.png');
  pass('Independent restart restores all flowers, selection, settings, and positions');
}

app.whenReady().then(async () => {
  let failed = false;
  const watchdog = setTimeout(() => {
    console.error('Multi-plant QA timed out');
    app.exit(1);
  }, 90000);
  try {
    await until(() => trays[0], 'production tray');
    trays[0].emit('click');
    settingsWindow = await until(() => windows('garden-window')[0], 'settings window');
    await until(
      async () =>
        !settingsWindow.webContents.isLoadingMainFrame() &&
        (await execute(settingsWindow, '!!window.bloom')),
      'settings preload',
    );
    assert.equal(app.getPath('userData'), userData, 'Only isolated QA userData is in use');
    if (restore) await restart();
    else await lifecycle();
    fs.writeFileSync(
      path.join(out, restore ? 'restore-report.json' : 'report.json'),
      JSON.stringify(
        { passed: true, userData, createdAt: new Date().toISOString(), checks },
        null,
        2,
      ),
    );
    console.log(
      `MULTI-PLANT ${restore ? 'RESTORE ' : ''}QA PASS: ${checks.length} checks; ${userData}`,
    );
  } catch (error) {
    failed = true;
    console.error(error.stack || error);
    fs.writeFileSync(
      path.join(out, restore ? 'restore-report.json' : 'report.json'),
      JSON.stringify(
        { passed: false, userData, checks, error: error.stack || String(error) },
        null,
        2,
      ),
    );
  } finally {
    clearTimeout(watchdog);
    // Quit through production's normal save path; no renderer/user garden is touched.
    app.once('will-quit', (event) => {
      event.preventDefault();
      app.exit(failed ? 1 : 0);
    });
    app.quit();
  }
});
