const { qaDirectory } = require('../lib/release-paths.cjs');
// Real main process and renderer, using only a disposable garden.
// electron scripts/qa/flower-naming-qa.cjs [--archive=/absolute/app.asar]
// electron scripts/qa/flower-naming-qa.cjs --restore [--archive=/absolute/app.asar]
const electron = require('electron');
const { app, BrowserWindow, screen } = electron;
const fs = require('node:fs'),
  path = require('node:path'),
  os = require('node:os');
const assert = require('node:assert/strict'),
  Module = require('node:module');
const root = path.join(__dirname, '../..'),
  archiveArg = process.argv.find((a) => a.startsWith('--archive='));
const sourceRoot = archiveArg ? path.resolve(archiveArg.slice(10)) : root;
const out = qaDirectory(root, 'flower-naming' + (archiveArg ? '-packaged' : ''));
const restore = process.argv.includes('--restore'),
  manifestPath = path.join(out, 'restart.json');
fs.mkdirSync(out, { recursive: true });
const previous = restore ? JSON.parse(fs.readFileSync(manifestPath, 'utf8')) : null;
const profile =
  previous?.profile || fs.mkdtempSync(path.join(os.tmpdir(), 'bloom-flower-naming-qa-'));
assert.ok(
  profile.startsWith(path.join(os.tmpdir(), 'bloom-flower-naming-qa-')),
  'QA never loads the real garden',
);
const savePath = path.join(profile, 'garden.json');
app.setPath('userData', profile);
app.commandLine.appendSwitch('disable-renderer-backgrounding');
const DAY = 86400000,
  now = Date.now(),
  ids = ['naming-legacy-default', 'naming-legacy-custom'];
const defaults = {
  pot: 'soil',
  size: 160,
  top: false,
  pass: false,
  hidden: false,
  reminders: 0,
  quietStart: 22,
  quietEnd: 9,
  systemContext: false,
};
if (!restore)
  fs.writeFileSync(
    savePath,
    JSON.stringify({
      version: 2,
      activeFlowerId: ids[0],
      settings: defaults,
      flowers: ids.map((id, i) => ({
        id,
        flower: {
          kind: i ? 'tulip' : 'sunflower',
          name: i ? '二号旧花' : '向日葵',
          planted: now - DAY + i * 1000,
          checked: now,
          lastSeen: now,
          growth: DAY,
          wilt: 0,
          together: 0,
          dead: false,
          bloomed: null,
        },
        settings: { ...defaults },
        position: { x: 160 + i * 240, y: 180, width: 160, height: 248 },
        lastNote: now,
        clockQuestion: false,
      })),
    }),
  );
// The test cannot touch login items, user export destinations or the live save.
const loginWrites = [];
let dialogCalls = 0,
  tray,
  settingsWindow;
app.getLoginItemSettings = () => ({ openAtLogin: false });
app.setLoginItemSettings = (options) => loginWrites.push(options);
const CapturingTray = new Proxy(electron.Tray, {
  construct(Target, args) {
    tray = new Target(...args);
    return tray;
  },
});
const fakeDialog = new Proxy(electron.dialog, {
  get(target, key) {
    return key === 'showSaveDialog'
      ? async () => {
          dialogCalls++;
          return { canceled: true };
        }
      : Reflect.get(target, key);
  },
});
const intercepted = new Proxy(electron, {
  get(target, key) {
    return key === 'Tray'
      ? CapturingTray
      : key === 'dialog'
        ? fakeDialog
        : Reflect.get(target, key);
  },
});
const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
  return request === 'electron' ? intercepted : originalLoad.call(this, request, parent, isMain);
};
try {
  require(path.join(sourceRoot, 'src/main/app.cjs'));
} finally {
  Module._load = originalLoad;
}
const checks = [],
  errors = [],
  measurements = {};
app.on('web-contents-created', (_event, contents) =>
  contents.on('console-message', (event) => {
    if (event.level === 'error' || event.level === 3) errors.push(event.message);
  }),
);
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(predicate, label, timeout = 25000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    const value = await predicate();
    if (value) return value;
    await delay(60);
  }
  throw Error(label + ' timed out');
}
function windows(page) {
  return BrowserWindow.getAllWindows().filter(
    (w) =>
      !w.isDestroyed() &&
      w.webContents
        .getURL()
        .split('?')[0]
        .endsWith('/' + page + '.html'),
  );
}
async function run(script, win = settingsWindow) {
  return win.webContents.executeJavaScript(script);
}
async function call(action, data, win = settingsWindow) {
  return run(`window.bloom.call(${JSON.stringify(action)},${JSON.stringify(data)})`, win);
}
async function rejection(action, data) {
  return run(
    `(async()=>{try{await window.bloom.call(${JSON.stringify(action)},${JSON.stringify(data)});return null;}catch(error){return error.message;}})()`,
  );
}
function garden() {
  return JSON.parse(fs.readFileSync(savePath, 'utf8'));
}
function record(id) {
  const r = garden().flowers.find((r) => r.id === id);
  assert.ok(r, 'Active record ' + id + ' exists');
  return r;
}
function entry(id) {
  const e = garden().book.entries.find((e) => e.id === id);
  assert.ok(e, 'Book record ' + id + ' exists');
  return e;
}
function names() {
  return Object.fromEntries(garden().flowers.map((r) => [r.id, r.flower.name]));
}
function eventNames(id) {
  return entry(id).events.map((e) => ({ id: e.id, name: e.snapshot?.name }));
}
function invariantRecords() {
  return garden().flowers.map((r) => ({
    id: r.id,
    kind: r.flower.kind,
    planted: r.flower.planted,
    dead: r.flower.dead,
    bloomed: r.flower.bloomed,
    settings: r.settings,
    position: r.position,
  }));
}
function pass(label, details) {
  checks.push({ label, details });
  console.log('PASS ' + label + (details ? ' ' + JSON.stringify(details) : ''));
}
async function settle() {
  let prior = '',
    since = Date.now();
  return until(() => {
    const current = JSON.stringify(settingsWindow.getBounds());
    if (current !== prior) {
      prior = current;
      since = Date.now();
    }
    return Date.now() - since >= 180 && settingsWindow.getBounds();
  }, 'stable menu window');
}
async function page(name) {
  await run(`document.querySelector('[data-page="${name}"]').click()`);
  await delay(80);
  return settle();
}
async function click(selector) {
  assert.equal(
    await run(`!!document.querySelector(${JSON.stringify(selector)})`),
    true,
    'Control exists: ' + selector,
  );
  await run(`document.querySelector(${JSON.stringify(selector)}).click()`);
  await delay(80);
}
async function capture(name) {
  app.focus({ steal: true });
  settingsWindow.show();
  settingsWindow.focus();
  await delay(120);
  fs.writeFileSync(path.join(out, name), (await settingsWindow.webContents.capturePage()).toPNG());
}
async function naming() {
  return run(
    `(()=>{const input=document.querySelector('#flower-name-input'),button=document.querySelector('#flower-name-save');return{value:input.value,placeholder:input.placeholder,disabled:input.disabled,readOnly:input.readOnly,buttonDisabled:button.disabled,buttonHidden:button.hidden||getComputedStyle(button).display==='none',help:document.querySelector('#flower-name-help').textContent,message:document.querySelector('#flower-name-message').textContent,formHidden:document.querySelector('#flower-naming').hidden};})()`,
  );
}
async function choose(id) {
  await page('settings');
  await click(`#settings-flower-switcher button[data-flower-id="${id}"]`);
  await until(
    async () =>
      (await call('state')).activeFlowerId === id &&
      (await run(
        `document.querySelector('#settings-flower-switcher [aria-pressed="true"]')?.dataset.flowerId===${JSON.stringify(id)}`,
      )),
    'settings choice ' + id,
  );
  assert.equal(
    await run(`document.querySelector('[data-page="settings"]').getAttribute('aria-pressed')`),
    'true',
  );
  await settle();
  return naming();
}
async function draft(value) {
  await run(
    `(()=>{const e=document.querySelector('#flower-name-input');e.value=${JSON.stringify(value)};e.dispatchEvent(new Event('input',{bubbles:true}));})()`,
  );
}
async function submit(value, double = false) {
  await draft(value);
  await run(
    `(()=>{const form=document.querySelector('#flower-naming');form.requestSubmit();${double ? 'form.requestSubmit();' : ''}})()`,
  );
  await delay(120);
}
async function expectName(id, name) {
  await until(() => record(id).flower.name === name, 'saved name ' + name);
}
async function expectLocked(id) {
  await choose(id);
  assert.deepEqual(
    record(id).flower.naming,
    { assigned: true, changes: 1 },
    'Locked metadata is persisted per plant',
  );
  const ui = await naming();
  assert.ok(ui.readOnly || ui.disabled, 'Locked name cannot be edited');
  assert.ok(ui.buttonDisabled || ui.buttonHidden, 'Locked name cannot be saved');
  assert.match(
    ui.help,
    /不能|无法|不可|次数|已.*改|固定/,
    'Locked state explains its naming limit',
  );
  return ui;
}
async function expectEditable(id, value) {
  await choose(id);
  assert.deepEqual(
    record(id).flower.naming,
    { assigned: !!value, changes: 0 },
    'Editable metadata preserves initial naming and remaining change',
  );
  const ui = await naming();
  assert.equal(ui.value, value, 'Editable input contains only the explicit given name');
  assert.equal(ui.readOnly, false);
  assert.equal(ui.disabled, false);
  return ui;
}
async function verifyDisplay(id, name) {
  await choose(id);
  assert.equal(await run('document.querySelector("#settings-flower-name").textContent'), name);
  for (const selector of ['#settings-flower-switcher', '#flower-switcher'])
    assert.ok(
      (
        await run(
          `document.querySelector(${JSON.stringify(selector + ' [data-flower-id="' + id + '"]')}).textContent`,
        )
      ).includes(name),
    );
  await page('status');
  assert.equal(await run('document.querySelector("#heading").textContent'), name);
  const state = await call('state');
  assert.equal(state.flower.name, name);
  assert.equal(state.flowers.find((f) => f.id === id).name, name);
  assert.equal(state.book.entries.find((e) => e.id === id).name, name);
  await page('book');
  await click(`[data-book-kind="${record(id).flower.kind}"]`);
  assert.equal(
    await run(`document.querySelector('[data-book-record="${id}"] strong').textContent`),
    name,
  );
  await click(`[data-book-record="${id}"]`);
  assert.equal(await run('document.querySelector("#book-detail h2").textContent'), name);
  await click('[data-book-back]');
  await click('[data-book-back]');
  // Each desktop renderer receives its own freshly renamed flower as well.
  const matching = [];
  for (const win of windows('desktop-flower')) {
    await until(
      async () => !win.webContents.isLoadingMainFrame() && (await run('!!window.bloom', win)),
      'desktop ready',
    );
    const s = await call('state', undefined, win);
    if (s.flower.planted === record(id).flower.planted && s.flower.kind === record(id).flower.kind)
      matching.push(s);
  }
  assert.equal(matching.length, 1);
  assert.equal(matching[0].flower.name, name);
  await page('settings');
}
async function plant(kind, name) {
  await page('status');
  await click('#add-flower');
  await click(`[data-kind="${kind}"]`);
  const before = new Set(garden().flowers.map((r) => r.id));
  await run(
    `document.querySelector('#name').value=${JSON.stringify(name)};document.querySelector('#plant').click()`,
  );
  const id = await until(
    () => garden().flowers.find((r) => !before.has(r.id))?.id,
    'new isolated plant',
  );
  await until(async () => (await call('state')).activeFlowerId === id, 'new active plant');
  return id;
}
async function lifecycle() {
  const starting = invariantRecords();
  const unnamed = await expectEditable(ids[0], '');
  assert.match(unnamed.help, /起名|名字|命名/);
  assert.ok(unnamed.placeholder, 'Unnamed input has an informative placeholder');
  const named = await expectEditable(ids[1], '二号旧花');
  assert.match(named.help, /一次|1 次|1次/, 'Legacy custom name retains one change');
  await choose(ids[0]);
  await draft('只在第一株的草稿');
  await choose(ids[1]);
  assert.equal((await naming()).value, '二号旧花', 'A draft never appears on another plant');
  await choose(ids[0]);
  assert.ok(['', '只在第一株的草稿'].includes((await naming()).value));
  await draft('');
  await capture('01-unnamed-settings.png');
  pass(
    'Legacy default names remain unnamed, legacy custom names retain one rename, and drafts do not cross plants',
  );

  const explicit = await plant('sunflower', '向日葵');
  measurements.explicitId = explicit;
  await expectEditable(explicit, '向日葵');
  const explicitHistory = eventNames(explicit);
  await submit('新日葵');
  await expectName(explicit, '新日葵');
  await expectLocked(explicit);
  assert.ok(await rejection('rename-flower', { flowerId: explicit, name: '不应成功' }));
  assert.equal(record(explicit).flower.name, '新日葵');
  assert.deepEqual(eventNames(explicit), explicitHistory);
  await verifyDisplay(explicit, '新日葵');
  pass(
    'An explicit initial name equal to the species name still consumes initial naming and allows exactly one later change',
  );

  await choose(ids[0]);
  const namesBefore = names();
  assert.ok(
    await rejection('rename-flower', { flowerId: ids[0], name: '   ' }),
    'Whitespace is rejected',
  );
  assert.ok(
    await rejection('rename-flower', { flowerId: 'missing-flower', name: '找不到' }),
    'Unknown ID is rejected',
  );
  assert.deepEqual(
    names(),
    namesBefore,
    'Rejected input cannot rename the active plant or any other plant',
  );
  const oldEvents = eventNames(ids[0]);
  await submit('青禾', true);
  await expectName(ids[0], '青禾');
  let ui = await expectEditable(ids[0], '青禾');
  assert.match(ui.help, /一次|1 次|1次/, 'A double first-submit uses only initial naming');
  await call('rename-flower', { flowerId: ids[0], name: '青禾' });
  await call('rename-flower', { flowerId: ids[0], name: '  青禾  ' });
  await expectEditable(ids[0], '青禾');
  await submit('青芽', true);
  await expectName(ids[0], '青芽');
  await expectLocked(ids[0]);
  const lockedName = record(ids[0]).flower.name;
  assert.ok(
    await rejection('rename-flower', { flowerId: ids[0], name: '第三个名字' }),
    'IPC cannot bypass the one-rename limit',
  );
  assert.ok(
    await rejection('rename-flower', { flowerId: ids[0], name: '' }),
    'Blank input cannot reset a locked name',
  );
  await call('rename-flower', { flowerId: ids[0], name: lockedName });
  assert.equal(record(ids[0]).flower.name, lockedName);
  assert.deepEqual(eventNames(ids[0]), oldEvents, 'Renaming does not rewrite stage snapshot names');
  await verifyDisplay(ids[0], '青芽');
  await capture('02-locked-settings.png');
  pass(
    'Deferred naming, duplicate submit, same-name no-op, one later change and irreversible lock all work through real UI and IPC',
  );

  const otherName = record(ids[0]).flower.name,
    legacyEvents = eventNames(ids[1]);
  await choose(ids[0]);
  await call('rename-flower', { flowerId: ids[1], name: '旧花新名' });
  assert.equal(
    (await call('state')).activeFlowerId,
    ids[0],
    'Explicit rename target never changes selection',
  );
  assert.equal(record(ids[0]).flower.name, otherName);
  await expectLocked(ids[1]);
  assert.ok(await rejection('rename-flower', { flowerId: ids[1], name: '又一个名字' }));
  assert.deepEqual(eventNames(ids[1]), legacyEvents);
  await verifyDisplay(ids[1], '旧花新名');
  assert.deepEqual(
    invariantRecords().filter((r) => ids.includes(r.id)),
    starting,
    'Naming leaves plant identity, growth origin, settings and position intact',
  );
  pass(
    'Per-plant limits and explicit IPC targets stay independent; headings, selectors, desktop payloads and flower-book names synchronize',
  );

  await choose(explicit);
  await page('ending');
  await click('#farewell');
  await click('#leave');
  await until(
    () => !garden().flowers.some((r) => r.id === explicit),
    'remove isolated explicit-name plant',
  );
  assert.equal(entry(explicit).name, '新日葵');
  assert.equal(entry(explicit).active, false);
  assert.deepEqual(eventNames(explicit).slice(0, explicitHistory.length), explicitHistory);
  const delayed = await plant('rose', '');
  measurements.delayedId = delayed;
  await expectEditable(delayed, '');
  await submit('小玫');
  await expectName(delayed, '小玫');
  await expectEditable(delayed, '小玫');
  const preservedHistory = eventNames(delayed);
  await verifyDisplay(delayed, '小玫');
  await capture('03-one-change-remaining.png');
  const b = settingsWindow.getBounds(),
    a = screen.getDisplayMatching(b).workArea;
  assert.ok(
    b.x >= a.x && b.y >= a.y && b.x + b.width <= a.x + a.width && b.y + b.height <= a.y + a.height,
    'Long settings page fits work area',
  );
  const expected = {
    profile,
    sourceRoot,
    activeFlowerId: delayed,
    delayed,
    removedId: explicit,
    entries: garden().flowers.map((r) => ({
      id: r.id,
      flower: r.flower,
      settings: r.settings,
      position: r.position,
    })),
    history: Object.fromEntries(garden().book.entries.map((e) => [e.id, eventNames(e.id)])),
    preservedHistory,
  };
  fs.writeFileSync(manifestPath, JSON.stringify(expected, null, 2));
  measurements.persisted = expected;
  pass(
    'New unnamed planting supports deferred naming; removed records retain final names and snapshots; mixed locked and editable limits are saved for real restart',
  );
}
async function restored() {
  const state = await call('state');
  assert.equal(state.activeFlowerId, previous.activeFlowerId);
  assert.equal(state.flowers.length, 3);
  for (const expected of previous.entries) {
    const actual = record(expected.id);
    for (const key of ['kind', 'name', 'planted', 'dead', 'bloomed', 'wilt'])
      assert.equal(actual.flower[key], expected.flower[key]);
    assert.deepEqual(
      actual.flower.naming,
      expected.flower.naming,
      'Restart restores naming metadata exactly',
    );
    assert.deepEqual(actual.settings, expected.settings);
    assert.deepEqual(actual.position, expected.position);
    assert.ok(actual.flower.growth >= expected.flower.growth);
  }
  for (const id of ids) {
    await expectLocked(id);
    assert.ok(await rejection('rename-flower', { flowerId: id, name: '重启后不能多改' }));
  }
  await expectEditable(previous.delayed, '小玫');
  await submit('玫小小');
  await expectName(previous.delayed, '玫小小');
  await expectLocked(previous.delayed);
  assert.ok(await rejection('rename-flower', { flowerId: previous.delayed, name: '不能再改' }));
  await call('rename-flower', { flowerId: previous.delayed, name: '玫小小' });
  await verifyDisplay(previous.delayed, '玫小小');
  for (const [id, history] of Object.entries(previous.history))
    assert.deepEqual(
      eventNames(id),
      history,
      'Historical snapshots survive restart and later renaming',
    );
  assert.equal(entry(previous.removedId).name, '新日葵');
  assert.equal(entry(previous.removedId).active, false);
  await capture('04-restarted-and-locked.png');
  pass(
    'A separate-process restart preserves each lock and the remaining rename; final rename locks permanently without changing archived history',
  );
}
app.whenReady().then(async () => {
  let failed = false;
  const watchdog = setTimeout(() => {
    console.error('Flower naming QA timed out');
    app.exit(1);
  }, 180000);
  try {
    await until(() => tray, 'tray');
    tray.emit('click');
    settingsWindow = await until(() => windows('garden-window')[0], 'menu window');
    await until(
      async () =>
        !settingsWindow.webContents.isLoadingMainFrame() &&
        (await run(
          '!!document.querySelector("#flower-naming") && !!document.querySelector("[data-page=settings]")?.onclick && !!document.querySelector("#plant").onclick',
        )),
      'interactive naming menu',
    );
    await delay(180);
    await settle();
    await until(
      () => windows('desktop-flower').length === garden().flowers.length,
      'all desktop windows',
    );
    if (restore) await restored();
    else await lifecycle();
    assert.equal(loginWrites.length, 0, 'Naming never changes login items');
    assert.equal(dialogCalls, 0, 'Naming never opens an export dialog');
    assert.equal(errors.length, 0, errors.join('\n'));
  } catch (error) {
    failed = true;
    errors.push(error.stack || String(error));
    console.error(error);
  } finally {
    fs.writeFileSync(
      path.join(out, restore ? 'restart-report.json' : 'report.json'),
      JSON.stringify(
        { passed: !failed, restore, profile, sourceRoot, checks, measurements, errors },
        null,
        2,
      ),
    );
    clearTimeout(watchdog);
    app.once('will-quit', (event) => {
      event.preventDefault();
      app.exit(failed ? 1 : 0);
    });
    app.quit();
  }
});
