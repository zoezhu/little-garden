// Capacity follows MAX_FLOWERS desktop planting units; a group uses one.
// electron scripts/qa/five-plant-capacity-qa.cjs --source [--restore]
// --archive=/absolute/app.asar is supported explicitly, always with isolated userData.
const { qaDirectory } = require('../lib/release-paths.cjs');
const electron = require('electron');
const { app, BrowserWindow } = electron;
const fs = require('node:fs'),
  path = require('node:path'),
  os = require('node:os'),
  assert = require('node:assert/strict'),
  Module = require('node:module');
const root = path.join(__dirname, '../..'),
  archive = process.argv.find((a) => a.startsWith('--archive=')),
  sourceRoot = archive ? path.resolve(archive.slice(10)) : root,
  restore = process.argv.includes('--restore');
assert.ok(process.argv.includes('--source') || archive, 'Choose --source or an explicit --archive');
assert.ok(!(process.argv.includes('--source') && archive), 'Choose only one implementation');
const { MAX_FLOWERS, normalizeGarden, addFlower } = require(
  path.join(sourceRoot, 'src/domain/garden.cjs'),
);
const { countPlantingUnits } = require(path.join(sourceRoot, 'src/domain/planting-capacity.cjs'));
const spacingConfig = require(path.join(sourceRoot, 'src/data/co-planting-spacing.json'));
const { canCoPlant } = require(path.join(sourceRoot, 'src/domain/co-planting.cjs'));
const { DAY, species } = require(path.join(sourceRoot, 'src/domain/lifecycle.cjs'));
const { DEFAULT_SETTINGS } = require(path.join(sourceRoot, 'src/domain/preferences.cjs'));
const out = qaDirectory(root, 'planting-unit-capacity' + (archive ? '-packaged' : '')),
  restartPath = path.join(out, 'restart.json');
fs.mkdirSync(out, { recursive: true });
const previous = restore ? JSON.parse(fs.readFileSync(restartPath, 'utf8')) : null,
  profile = previous?.profile || fs.mkdtempSync(path.join(os.tmpdir(), 'bloom-slots-capacity-qa-'));
assert.ok(profile.startsWith(path.join(os.tmpdir(), 'bloom-slots-capacity-qa-')));
const savePath = path.join(profile, 'garden.json'),
  defaults = { ...DEFAULT_SETTINGS, reminders: 0, top: false, size: 160, facing: 'original' };
if (!restore) {
  const now = Date.now();
  let fixture = normalizeGarden({}, defaults);
  const kinds = ['sunflower', 'tulip', 'daisy', 'rose', 'cosmos'];
  for (let index = 0; index < MAX_FLOWERS; index++) {
    const kind = kinds[index % kinds.length];
    fixture = addFlower(fixture, { kind, name: `名额检查 ${index + 1}`, pot: 'soil' }, now);
    const record = fixture.flowers.at(-1);
    Object.assign(record.flower, {
      planted: now - 100 * DAY,
      bloomed: now - 12 * DAY,
      checked: now,
      lastSeen: now,
      growth: species[kind].days * DAY,
    });
    record.position = { x: 150 + index * 230, y: 200, width: 160, height: 248 };
  }
  fs.writeFileSync(savePath, JSON.stringify(fixture));
}
app.setPath('userData', profile);
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.getLoginItemSettings = () => ({ openAtLogin: false });
app.setLoginItemSettings = () => assert.fail('QA cannot change login settings');
const checks = [],
  errors = [];
let tray, settingsWindow, fixedDragCursor;
const qaScreen = new Proxy(electron.screen, {
  get(target, key) {
    if (key === 'getCursorScreenPoint')
      return () => fixedDragCursor || target.getCursorScreenPoint();
    return Reflect.get(target, key);
  },
});
const CapturingTray = new Proxy(electron.Tray, {
  construct(Target, args) {
    tray = new Target(...args);
    return tray;
  },
});
const intercepted = new Proxy(electron, {
  get(target, key) {
    if (key === 'Tray') return CapturingTray;
    if (key === 'screen') return qaScreen;
    return Reflect.get(target, key);
  },
});
app.on('web-contents-created', (_event, contents) =>
  contents.on('console-message', (event) => {
    if (event.level === 'error' || event.level === 3) errors.push(event.message);
  }),
);
const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
  return request === 'electron' ? intercepted : originalLoad.call(this, request, parent, isMain);
};
try {
  require(path.join(sourceRoot, 'src/main/app.cjs'));
} finally {
  Module._load = originalLoad;
}
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  garden = () => JSON.parse(fs.readFileSync(savePath, 'utf8'));
const run = (source, target = settingsWindow) => target.webContents.executeJavaScript(source);
const call = (action, data, target = settingsWindow) =>
  run(`window.bloom.call(${JSON.stringify(action)}, ${JSON.stringify(data)})`, target);
function windows(page) {
  return BrowserWindow.getAllWindows().filter(
    (win) =>
      !win.isDestroyed() &&
      win.webContents
        .getURL()
        .split('?')[0]
        .endsWith('/' + page + '.html'),
  );
}
async function until(predicate, label) {
  const start = Date.now();
  while (Date.now() - start < 25000) {
    const value = await predicate();
    if (value) return value;
    await delay(50);
  }
  throw Error('Timed out: ' + label);
}
function pass(label) {
  checks.push(label);
  console.log('PASS ' + label);
}
function capacity(state, flowers, units) {
  assert.equal(state.flowers.length, flowers);
  assert.equal(state.maxFlowers, MAX_FLOWERS);
  assert.equal(state.plantingUnitCount, units);
  assert.equal(state.canPlant, units < MAX_FLOWERS);
  assert.equal(countPlantingUnits(garden()), units);
}
function durable(saved) {
  return {
    activeFlowerId: saved.activeFlowerId,
    flowers: saved.flowers.map((r) => ({
      id: r.id,
      settings: r.settings,
      flower: Object.fromEntries(
        ['kind', 'name', 'naming', 'planted', 'bloomed', 'wilt', 'dead'].map((key) => [
          key,
          r.flower[key],
        ]),
      ),
    })),
    clusters: (saved.clusters || []).map((c) => ({
      id: c.id,
      memberIds: c.memberIds,
      settings: c.settings,
      seed: c.seed,
      layout: c.layout,
    })),
    book: saved.book.entries.map((e) => ({
      id: e.id,
      kind: e.kind,
      name: e.name,
      active: e.active,
      endedAt: e.endedAt,
      events: e.events,
    })),
  };
}
async function desktop(count) {
  const wins = await until(
      () => windows('desktop-flower').length === count && windows('desktop-flower'),
      `${count} desktop units`,
    ),
    entries = [];
  for (const win of wins) {
    await until(
      async () => !win.webContents.isLoadingMainFrame() && (await run('!!window.bloom', win)),
      'desktop preload',
    );
    const state = await until(async () => {
      const s = await call('state', undefined, win);
      if (!s.rootBounds) return false;
      const painted = await run(
        `(()=>{const c=document.querySelector('#plant'),group=${!!s.cluster};if(c.classList.contains('co-plant-enter')!==group||!(group?c.width===Math.round(c.clientWidth*Math.min(2,devicePixelRatio)):c.width===560&&c.height===720))return false;const pixels=c.getContext('2d').getImageData(0,0,c.width,c.height).data;for(let i=3;i<pixels.length;i+=64)if(pixels[i]>32)return true;return false;})()`,
        win,
      );
      if (!painted) return false;
      // A split can retain saved root bounds while its new canvas is still
      // blank and awaiting assets/listeners. Require real paint, then stable
      // IPC geometry. Native occlusion can suspend rAF behind the settings
      // window, so readiness must not wait for a visible animation frame.
      await delay(50);
      const fresh = await call('state', undefined, win);
      return (
        fresh.cluster?.id === s.cluster?.id &&
        fresh.rootBounds &&
        JSON.stringify(fresh.rootBounds) === JSON.stringify(s.rootBounds) &&
        fresh
      );
    }, 'matching rendered root bounds');
    entries.push({ win, state });
  }
  return entries;
}
function center(entry) {
  const b = entry.win.getBounds(),
    r = entry.state.rootBounds;
  return {
    x: b.x + ((r.left + r.right) * b.width) / 2,
    y: b.y + 35 + ((r.top + r.bottom) * (b.height - 35)) / 2,
  };
}
async function merge(sourceId, targetId, count) {
  const showSettings = settingsWindow.isVisible();
  let source, target;
  async function diagnostic() {
    return {
      canCoPlant: canCoPlant(garden(), sourceId, targetId),
      cursor: fixedDragCursor,
      surfaces: await Promise.all(
        [source, target].filter(Boolean).map(async (entry) => {
          const state = await call('state', undefined, entry.win);
          return {
            id: state.recordId,
            bounds: entry.win.getBounds(),
            visible: state.visible,
            ready: state.coPlantReady,
            roots: state.rootBounds,
            settings: state.settings,
            hint: await run('!document.querySelector("#co-plant-hint").hidden', entry.win),
          };
        }),
      ),
    };
  }
  settingsWindow.hide();
  try {
    const entries = await desktop(count);
    source = entries.find((e) => e.state.recordId === sourceId);
    target = entries.find(
      (e) => e.state.recordId === targetId || e.state.cluster?.memberIds.includes(targetId),
    );
    assert.ok(source && target);
    target.win.moveTop();
    source.win.moveTop();
    await until(async () => {
      source.state = await call('state', undefined, source.win);
      target.state = await call('state', undefined, target.win);
      return source.state.visible && target.state.visible;
    }, 'unobscured merge surfaces');
    const a = center(source),
      b = center(target),
      bounds = source.win.getBounds();
    source.win.setPosition(Math.round(bounds.x + b.x - a.x), Math.round(bounds.y + b.y - a.y));
    // Real mouse movement outside this isolated QA must not alter its drag.
    // Only this process sees a fixed endpoint; the user's cursor is untouched.
    fixedDragCursor = electron.screen.getCursorScreenPoint();
    await call('drag-start', undefined, source.win);
    fs.writeFileSync(
      path.join(out, 'merge-start.json'),
      JSON.stringify(await diagnostic(), null, 2),
    );
    await until(async () => {
      // The real desktop emits drag continuously. Native occlusion updates
      // can arrive after the first call, so keep following that protocol.
      await call('drag', undefined, source.win);
      return run('document.querySelector("#co-plant-hint").hidden === false', source.win);
    }, 'merge preview');
    // Successful merging destroys the source renderer; observe native state.
    void call('drag-end', undefined, source.win).catch(() => {});
    return await desktop(count - 1);
  } catch (error) {
    const details = await diagnostic();
    fs.writeFileSync(path.join(out, 'merge-failure.json'), JSON.stringify(details, null, 2));
    console.error('Merge diagnostic:', JSON.stringify(details));
    throw error;
  } finally {
    fixedDragCursor = null;
    if (showSettings) settingsWindow.show();
  }
}
async function rejected(action, data) {
  const before = durable(garden()),
    message = await run(
      `(async()=>{try{await window.bloom.call(${JSON.stringify(action)},${JSON.stringify(data)});return '';}catch(error){return error.message;}})()`,
    );
  assert.match(message, new RegExp(String(MAX_FLOWERS)));
  assert.deepEqual(
    durable(garden()),
    before,
    'Rejected actions preserve records, settings, groups, and history',
  );
}
async function exercise() {
  let state = await call('state');
  capacity(state, MAX_FLOWERS, MAX_FLOWERS);
  const ids = state.flowers.map((f) => f.id),
    original = durable(garden()).flowers;
  await desktop(MAX_FLOWERS);
  await run('document.querySelector("[data-page=status]").click()');
  assert.equal(await run('document.querySelector("#add-flower").disabled'), false);
  const beforeBrowsing = durable(garden());
  await run(
    `document.querySelector('#add-flower').click();document.querySelector('#category-crop').click();document.querySelector('[data-kind="tomato"]').click();document.querySelector('[data-pot="clay"]').click();document.querySelector('#name').value='未种下的草稿';`,
  );
  const fullPicker = await run(
    `({hidden:document.querySelector('#planting').hidden,selected:document.querySelector('[data-kind].selected').dataset.kind,disabled:document.querySelector('#plant').disabled,note:document.querySelector('#planting-capacity-note').textContent})`,
  );
  assert.equal(fullPicker.hidden, false);
  assert.equal(fullPicker.selected, 'tomato', 'The full garden can browse crop choices');
  assert.equal(fullPicker.disabled, true);
  assert.match(fullPicker.note, new RegExp(`名额已满.*${MAX_FLOWERS}/${MAX_FLOWERS}`));
  await run(
    `document.querySelector('#plant').click();document.querySelector('#cancel-plant').click()`,
  );
  assert.equal(await run('document.querySelector("#planting").hidden'), true);
  assert.deepEqual(durable(garden()), beforeBrowsing, 'Cancel preserves the original garden');
  await rejected('plant', { kind: 'rose', name: '超额植株', pot: 'soil' });
  capacity(await call('state'), MAX_FLOWERS, MAX_FLOWERS);
  pass(
    `A full garden permits browsing and canceling; planting stays disabled and IPC rejects unit ${MAX_FLOWERS + 1}`,
  );
  await merge(ids[0], ids[1], MAX_FLOWERS);
  assert.equal(garden().clusters[0].spacing, spacingConfig.default);
  capacity(await call('state'), MAX_FLOWERS, MAX_FLOWERS - 1);
  await run('document.querySelector("#add-flower").click()');
  await until(
    async () => !(await run('document.querySelector("#plant").disabled')),
    'freed planting capacity enables the planting button',
  );
  await run(
    'document.querySelector("#category-flower").click();document.querySelector("[data-kind=rose]").click();document.querySelector("#name").value="新来的小花";document.querySelector("#plant").click()',
  );
  state = await until(async () => {
    const s = await call('state');
    return s.flowers.length === MAX_FLOWERS + 1 && s;
  }, 'plant after merging');
  const additionalId = state.activeFlowerId;
  capacity(state, MAX_FLOWERS + 1, MAX_FLOWERS);
  await desktop(MAX_FLOWERS);
  assert.deepEqual(durable(garden()).flowers.slice(0, MAX_FLOWERS), original);
  pass(
    `Native drag merging frees one unit, and the add UI creates biological plant ${MAX_FLOWERS + 1} within ${MAX_FLOWERS} units`,
  );
  state = await call('select-flower', ids[0]);
  const clusterId = state.cluster.id;
  for (const key of ['splitOne', 'splitAll']) {
    assert.equal(state.cluster[key].allowed, false);
    assert.equal(state.cluster[key].resultingCount, MAX_FLOWERS + 1);
  }
  await rejected('split-cluster', { flowerId: ids[0], clusterId });
  await rejected('split-cluster', { flowerId: ids[0], clusterId, all: true });
  capacity(await call('state'), MAX_FLOWERS + 1, MAX_FLOWERS);
  await desktop(MAX_FLOWERS);
  await run('document.querySelector("[data-page=settings]").click()');
  await until(
    async () => await run('document.querySelectorAll("#co-planting-members button").length === 2'),
    'split controls',
  );
  assert.equal(
    await run(
      '[...document.querySelectorAll("#co-planting-members button")].every(button => button.disabled)',
    ),
    true,
  );
  await run('document.querySelector("#co-planting").scrollIntoView({block:"start"})');
  await run('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
  fs.writeFileSync(
    path.join(out, '01-split-blocked-at-capacity.png'),
    (await settingsWindow.webContents.capturePage()).toPNG(),
  );
  pass(
    `Single and whole-group splitting reject unit ${MAX_FLOWERS + 1}; disabled controls match main-process enforcement`,
  );
  await call('plant-display', { flowerId: ids[2], clusterId: null, shown: false });
  capacity(await call('state'), MAX_FLOWERS + 1, MAX_FLOWERS - 1);
  state = await call('select-flower', ids[0]);
  assert.equal(state.cluster.splitOne.allowed, true);
  assert.equal(state.cluster.splitOne.resultingCount, MAX_FLOWERS);
  await call('split-cluster', { flowerId: ids[0], clusterId });
  capacity(await call('state'), MAX_FLOWERS + 1, MAX_FLOWERS);
  assert.ok((await desktop(MAX_FLOWERS)).every((e) => !e.state.cluster));
  assert.ok(garden().book.entries.find((e) => e.id === ids[2] && e.active === true));
  assert.equal(garden().flowers.find((r) => r.id === ids[2]).settings.hidden, true);
  assert.ok(garden().flowers.some((r) => r.id === additionalId));
  for (const id of ids.slice(0, 2))
    assert.deepEqual(
      garden().flowers.find((r) => r.id === id).settings,
      original.find((r) => r.id === id).settings,
    );
  pass(
    'Hiding another mature planting permits splitting while preserving every plant and its history',
  );
  await merge(ids[0], ids[1], MAX_FLOWERS);
  state = await call('select-flower', ids[0]);
  capacity(state, MAX_FLOWERS + 1, MAX_FLOWERS - 1);
  assert.equal(state.cluster.splitAll.allowed, true);
  fs.writeFileSync(
    restartPath,
    JSON.stringify({ profile, expected: durable(garden()), ids: ids.slice(0, 2) }, null, 2),
  );
  pass(`The ${MAX_FLOWERS - 1}-unit garden with a persisted group is ready for a genuine restart`);
}
async function restored() {
  let state = await call('state');
  capacity(state, MAX_FLOWERS + 1, MAX_FLOWERS - 1);
  assert.deepEqual(durable(garden()), previous.expected);
  await desktop(MAX_FLOWERS - 1);
  state = await call('select-flower', previous.ids[0]);
  assert.equal(state.cluster.splitAll.allowed, true);
  assert.equal(state.cluster.splitAll.resultingCount, MAX_FLOWERS);
  await call('split-cluster', {
    flowerId: previous.ids[0],
    clusterId: state.cluster.id,
    all: true,
  });
  capacity(await call('state'), MAX_FLOWERS + 1, MAX_FLOWERS);
  assert.ok((await desktop(MAX_FLOWERS)).every((e) => !e.state.cluster));
  await rejected('plant', { kind: 'cosmos', pot: 'soil' });
  pass(
    `Restart restores a group as one unit; allowed whole-group splitting returns exactly ${MAX_FLOWERS} units`,
  );
}
app.whenReady().then(async () => {
  let failed = false;
  const watchdog = setTimeout(() => app.exit(1), 120000);
  try {
    await until(() => tray, 'tray');
    tray.emit('click');
    settingsWindow = await until(() => windows('garden-window')[0], 'settings');
    await until(
      async () =>
        !settingsWindow.webContents.isLoadingMainFrame() &&
        (await run(
          '!document.body.hasAttribute("data-loading") && !!document.querySelector("#add-flower").onclick',
        )),
      'settings ready',
    );
    assert.equal(app.getPath('userData'), profile);
    if (restore) await restored();
    else await exercise();
    assert.deepEqual(errors, []);
  } catch (error) {
    failed = true;
    errors.push(error.stack || String(error));
    console.error(error);
  } finally {
    fs.writeFileSync(
      path.join(out, restore ? 'restart-report.json' : 'report.json'),
      JSON.stringify({ passed: !failed, sourceRoot, profile, checks, errors }, null, 2),
    );
    clearTimeout(watchdog);
    app.once('will-quit', (event) => {
      event.preventDefault();
      app.exit(failed ? 1 : 0);
    });
    app.quit();
  }
});
