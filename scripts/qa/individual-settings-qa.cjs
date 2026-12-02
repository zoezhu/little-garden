const { qaDirectory } = require('../lib/release-paths.cjs');
// Real main-process + renderer QA. Only uses a disposable userData directory.
// electron scripts/qa/individual-settings-qa.cjs [--archive=/absolute/app.asar]
// electron scripts/qa/individual-settings-qa.cjs --restore [--archive=/absolute/app.asar]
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
const { DAY, create, species } = require(path.join(sourceRoot, 'src/domain/lifecycle.cjs'));
const { singleDimensions } = require(path.join(sourceRoot, 'src/shared/planting-geometry.js'));
const out = qaDirectory(root, 'individual-settings' + (archiveArg ? '-packaged' : ''));
const restore = process.argv.includes('--restore'),
  manifestPath = path.join(out, 'restart.json');
fs.mkdirSync(out, { recursive: true });
const previous = restore ? JSON.parse(fs.readFileSync(manifestPath, 'utf8')) : null;
const profile =
  previous?.profile || fs.mkdtempSync(path.join(os.tmpdir(), 'bloom-individual-settings-qa-'));
assert.ok(
  profile.startsWith(path.join(os.tmpdir(), 'bloom-individual-settings-qa-')),
  'QA never loads the real garden',
);
const savePath = path.join(profile, 'garden.json');
app.setPath('userData', profile);
app.commandLine.appendSwitch('disable-renderer-backgrounding');
const now = Date.now(),
  ids = ['settings-alpha', 'settings-beta', 'settings-gamma'];
const defaults = {
  pot: 'soil',
  size: 220,
  top: true,
  pass: false,
  hidden: false,
  reminders: 6,
  quietStart: 22,
  quietEnd: 9,
  systemContext: true,
};
if (!restore)
  fs.writeFileSync(
    savePath,
    JSON.stringify({
      version: 2,
      activeFlowerId: ids[0],
      settings: defaults,
      flowers: ids.map((id, i) => {
        const flower = create(
          i === 2 ? 'tulip' : 'sunflower',
          i === 2 ? '三号小花' : '同名小花',
          now - 100 * DAY + i * 1000,
        );
        Object.assign(flower, {
          checked: now,
          lastSeen: now,
          growth: species[flower.kind].days * DAY,
          bloomed: now - 12 * DAY,
          together: 0,
        });
        return {
          id,
          flower,
          settings: { ...defaults },
          position: { x: 140 + i * 280, y: 170, width: 220, height: 341 },
          lastNote: now,
          clockQuestion: false,
        };
      }),
    }),
  );
// Login is application-wide. Stub the native API so this test never changes
// the user's actual login items; retain the simulated preference on restart.
let login = previous?.login || false;
const loginWrites = [];
app.getLoginItemSettings = () => ({ openAtLogin: login });
app.setLoginItemSettings = (options) => {
  loginWrites.push(options);
  login = options.openAtLogin;
};
let tray, settingsWindow;
const checks = [],
  errors = [],
  measurements = {},
  ignore = new Map();
const CapturingTray = new Proxy(electron.Tray, {
  construct(Target, args) {
    tray = new Target(...args);
    return tray;
  },
});
const CapturingWindow = new Proxy(electron.BrowserWindow, {
  construct(Target, args) {
    const win = new Target(...args),
      setIgnore = win.setIgnoreMouseEvents.bind(win);
    win.setIgnoreMouseEvents = (value, options) => {
      ignore.set(win.id, value);
      return setIgnore(value, options);
    };
    return win;
  },
});
const fakeDialog = new Proxy(electron.dialog, {
  get(target, key) {
    return key === 'showSaveDialog' ? async () => ({ canceled: true }) : Reflect.get(target, key);
  },
});
const intercepted = new Proxy(electron, {
  get(target, key) {
    return key === 'Tray'
      ? CapturingTray
      : key === 'BrowserWindow'
        ? CapturingWindow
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
function garden() {
  return JSON.parse(fs.readFileSync(savePath, 'utf8'));
}
function record(id) {
  const r = garden().flowers.find((r) => r.id === id);
  assert.ok(r, 'Record ' + id + ' exists');
  return r;
}
function settingsSnapshot() {
  return Object.fromEntries(garden().flowers.map((r) => [r.id, r.settings]));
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
    return Date.now() - since >= 250 && settingsWindow.getBounds();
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
async function setControl(id, value) {
  await run(
    `(()=>{const e=document.querySelector(${JSON.stringify('#' + id)});if(e.type==='checkbox')e.checked=${JSON.stringify(value)};else e.value=${JSON.stringify(String(value))};e.dispatchEvent(new Event('change',{bubbles:true}));})()`,
  );
}
async function capture(name) {
  app.focus({ steal: true });
  settingsWindow.show();
  settingsWindow.focus();
  await delay(150);
  fs.writeFileSync(path.join(out, name), (await settingsWindow.webContents.capturePage()).toPNG());
}
async function inspectReminderLayout() {
  const layout = await run(
    `(()=>{const title=document.querySelector('#reminder-preferences-title'),group=title.parentElement;title.scrollIntoView({block:'start'});return{rows:Array.from(group.querySelectorAll(':scope > .preference-row'),row=>row.textContent.trim()),controls:Array.from(group.querySelectorAll('input,select'),control=>control.id),retired:!!document.querySelector('#systemContext')};})()`,
  );
  assert.equal(layout.retired, false);
  assert.equal(layout.rows.length, 2);
  assert.ok(layout.rows.every(Boolean));
  assert.deepEqual(layout.controls, ['reminders', 'quietStart', 'quietEnd']);
  await capture(restore ? '05-reminders-restored.png' : '01b-reminders-without-power.png');
  await run('document.querySelector("main").scrollTop=0');
  measurements.reminderLayout = layout;
}
function withinWorkArea() {
  const b = settingsWindow.getBounds(),
    a = screen.getDisplayMatching(b).workArea;
  assert.ok(
    b.x >= a.x && b.y >= a.y && b.x + b.width <= a.x + a.width && b.y + b.height <= a.y + a.height,
    'menu fits screen work area',
  );
}
async function choose(id) {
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
    'Switching plants stays on settings tab',
  );
  assert.equal(await run('document.querySelector("#living").hidden'), false);
  assert.ok(
    (await run('document.querySelector("#settings-flower-name").textContent')).includes(
      record(id).flower.name,
    ),
    'Settings context names selected flower',
  );
  await settle();
  return call('state');
}
async function desktopStates() {
  const saved = garden().flowers.filter((r) => !r.settings.hidden),
    wins = await until(
      () => windows('desktop-flower').length === saved.length && windows('desktop-flower'),
      'one desktop window per displayed plant',
    ),
    result = [];
  for (const win of wins) {
    await until(
      async () => !win.webContents.isLoadingMainFrame() && (await run('!!window.bloom', win)),
      'desktop preload',
    );
    const state = await call('state', undefined, win),
      r = saved.find(
        (r) => r.flower.planted === state.flower.planted && r.flower.kind === state.flower.kind,
      );
    assert.ok(r, 'Desktop renderer is bound to a specific plant despite duplicate names');
    // Mouse transparent areas can also use ignore; hover makes the explicit
    // per-plant pass-through setting observable without moving the real cursor.
    // Ignore ambient cursor movement in these disposable windows so a native
    // mouseleave cannot race the synthetic hover between IPC and observation.
    await run(
      `if(!window.__qaStableHover){window.__qaStableHover=true;for(const type of ['mousemove','mouseleave'])document.addEventListener(type,event=>event.stopImmediatePropagation(),true);}`,
      win,
    );
    await call('hover', true, win);
    result.push({
      id: r.id,
      win,
      state,
      bounds: win.getBounds(),
      visible: win.isVisible(),
      top: win.isAlwaysOnTop(),
      pass: ignore.get(win.id) ?? false,
    });
  }
  return result;
}
async function assertDesktops() {
  const entries = await desktopStates();
  for (const e of entries) {
    const expected = record(e.id).settings;
    assert.deepEqual(e.state.settings, expected, e.id + ' renderer receives only its own settings');
    const dimensions = singleDimensions(expected.size);
    assert.equal(e.bounds.width, dimensions.width, e.id + ' has own native width');
    assert.equal(e.bounds.height, dimensions.height, e.id + ' has own native height');
    assert.equal(e.visible, !expected.hidden, e.id + ' has own visibility');
    assert.equal(e.top, expected.top, e.id + ' has own stacking');
    assert.equal(e.pass, expected.pass, e.id + ' has own mouse behavior');
  }
  return entries.map(({ win, state, ...e }) => e);
}
function localDate(days) {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
const vacationEnd = (date) => new Date(date + 'T00:00:00').getTime();
const activeVacation = (s) =>
  (s.vacations || []).find((v) => v.start <= Date.now() && v.end > Date.now());
async function draftDate(date) {
  await run(
    `(()=>{const e=document.querySelector('#vacation-return');e.value=${JSON.stringify(date)};e.dispatchEvent(new Event('input',{bubbles:true}));e.dispatchEvent(new Event('change',{bubbles:true}));})()`,
  );
}
async function setVacationUI(id, date) {
  await draftDate(date);
  await click('#vacation-start');
  await until(
    () => activeVacation(record(id).settings)?.end === vacationEnd(date),
    'saved vacation ' + id,
  );
}
async function assertControls(id) {
  const s = record(id).settings;
  const controls = await run(
    `({values:Object.fromEntries(['size','reminders','quietStart','quietEnd'].map(k=>[k,Number(document.querySelector('#'+k).value)])),checks:Object.fromEntries(['top','pass'].map(k=>[k,document.querySelector('#'+k).checked]).concat([['hidden',document.querySelector('#plant-display').dataset.shown==='false']])),pot:document.querySelector('[data-pot].selected')?.dataset.pot,date:document.querySelector('#vacation-return').value})`,
  );
  for (const [key, value] of Object.entries({ ...controls.values, ...controls.checks }))
    assert.equal(value, s[key], id + ' restores ' + key);
  assert.equal(controls.pot, s.pot, id + ' restores pot');
  const v = activeVacation(s);
  if (v) assert.equal(vacationEnd(controls.date), v.end, id + ' restores its vacation date');
  return controls;
}
async function configureUI(id, values, date) {
  await choose(id);
  const before = settingsSnapshot(),
    otherWindows = (await desktopStates())
      .filter((e) => e.id !== id)
      .map(({ win, state, ...e }) => e);
  for (const [key, value] of Object.entries(values)) {
    if (key === 'pot') await click(`[data-pot="${value}"]`);
    else if (key === 'hidden') {
      if (record(id).settings.hidden !== value) await click('#plant-display');
      await until(
        async () =>
          record(id).settings.hidden === value &&
          (await run(
            'document.querySelector("#plant-display").getAttribute("aria-busy") === "false"',
          )),
        id + ' completes its individual display change',
      );
    } else await setControl(key, value);
    await until(() => record(id).settings[key] === value, id + ' saves ' + key);
  }
  await setVacationUI(id, date);
  for (const [otherId, s] of Object.entries(before))
    if (otherId !== id)
      assert.deepEqual(
        record(otherId).settings,
        s,
        'Editing ' + id + ' does not mutate ' + otherId,
      );
  const afterWindows = (await desktopStates())
    .filter((e) => e.id !== id)
    .map(({ win, state, ...e }) => e);
  assert.deepEqual(
    afterWindows,
    otherWindows,
    'Editing ' + id + ' does not alter another native window',
  );
  await assertControls(id);
  await assertDesktops();
}
async function rejection(action, data) {
  return run(
    `(async()=>{try{await window.bloom.call(${JSON.stringify(action)},${JSON.stringify(data)});return null;}catch(error){return error.message;}})()`,
  );
}
async function lifecycle() {
  await page('settings');
  assert.equal(await run('document.querySelector("#settings-flower-section").hidden'), false);
  const labels = await run(
    'Array.from(document.querySelectorAll("#settings-flower-switcher button[data-flower-id]"),b=>({id:b.dataset.flowerId,text:b.textContent.trim(),label:b.getAttribute("aria-label")||b.textContent.trim()}))',
  );
  assert.equal(labels.length, 3);
  assert.equal(new Set(labels.map((b) => b.id)).size, 3);
  assert.notEqual(
    labels.find((b) => b.id === ids[0]).text,
    labels.find((b) => b.id === ids[1]).text,
    'Same-name same-species plants have distinguishable visible selectors',
  );
  assert.equal(
    await run('!!document.querySelector("#app-settings #login")'),
    true,
    'Login lives in a separate application settings section',
  );
  assert.equal(
    await run('!!document.querySelector("#living #login")'),
    false,
    'Login is not presented as an individual flower setting',
  );
  assert.equal(
    await run('!!document.querySelector("#systemContext")'),
    false,
    'The retired power-context switch is absent',
  );
  withinWorkArea();
  await capture('01-three-flower-settings.png');
  await inspectReminderLayout();
  pass(
    'Settings has three plant selectors, disambiguates duplicate names, and separates application-wide login',
    labels,
  );

  const a = {
    size: 160,
    pot: 'clay',
    reminders: 8,
    quietStart: 20,
    quietEnd: 7,
    top: false,
    pass: false,
    hidden: false,
  };
  const b = {
    size: 220,
    pot: 'cream',
    reminders: 3,
    quietStart: 22,
    quietEnd: 10,
    top: true,
    pass: true,
    hidden: true,
  };
  const c = {
    size: 280,
    pot: 'black',
    reminders: 0,
    quietStart: 23,
    quietEnd: 9,
    top: false,
    pass: true,
    hidden: false,
  };
  await configureUI(ids[0], a, localDate(7));
  await configureUI(ids[1], b, localDate(15));
  await configureUI(ids[2], c, localDate(30));
  for (const id of ids) {
    await choose(id);
    await assertControls(id);
  }
  measurements.nativeWindows = await assertDesktops();
  await capture('02-independent-settings.png');
  pass(
    'UI edits every flower independently: size, pot, reminders, quiet hours, top, pass, visibility and vacation',
    measurements.nativeWindows,
  );

  await choose(ids[0]);
  const originalDate = await run('document.querySelector("#vacation-return").value'),
    draft = localDate(40);
  await draftDate(draft);
  await choose(ids[1]);
  assert.notEqual(
    await run('document.querySelector("#vacation-return").value'),
    draft,
    'A date draft does not leak to a different plant',
  );
  await assertControls(ids[1]);
  await choose(ids[0]);
  const returnedDate = await run('document.querySelector("#vacation-return").value');
  assert.ok(
    [draft, originalDate].includes(returnedDate),
    'Returning retains own draft or own saved date',
  );
  await draftDate(originalDate);
  await click('#vacation-start');
  pass(
    'Settings selection retains the tab and each plant’s stored values; unsaved vacation dates never cross plants',
  );

  await choose(ids[2]);
  let before = settingsSnapshot();
  await call('settings-save', { flowerId: ids[0], reminders: 6, login: true });
  assert.equal(record(ids[0]).settings.reminders, 6);
  assert.deepEqual(record(ids[1]).settings, before[ids[1]]);
  assert.deepEqual(record(ids[2]).settings, before[ids[2]]);
  assert.equal((await call('state')).activeFlowerId, ids[2]);
  assert.equal(loginWrites.length, 0, 'A flower save cannot change application login');
  before = settingsSnapshot();
  await call('vacation', { flowerId: ids[1], date: null });
  assert.equal(activeVacation(record(ids[1]).settings), undefined);
  assert.deepEqual(record(ids[0]).settings, before[ids[0]]);
  assert.deepEqual(record(ids[2]).settings, before[ids[2]]);
  assert.equal((await call('state')).activeFlowerId, ids[2]);
  before = settingsSnapshot();
  assert.ok(
    await rejection('settings-save', { flowerId: 'missing-flower', size: 160 }),
    'Invalid explicit settings target is rejected',
  );
  assert.ok(
    await rejection('vacation', { flowerId: 'missing-flower', date: localDate(5) }),
    'Invalid explicit vacation target is rejected',
  );
  assert.deepEqual(
    settingsSnapshot(),
    before,
    'Rejected IDs never fall back to the currently selected plant',
  );
  await assertDesktops();
  pass(
    'Explicit flower IDs keep queued settings and vacation writes targeted after selection changes; invalid IDs mutate nothing',
  );

  before = settingsSnapshot();
  await setControl('login', true);
  await until(() => login, 'mock login preference');
  assert.deepEqual(
    settingsSnapshot(),
    before,
    'Application login never rewrites per-plant settings',
  );
  assert.equal(loginWrites.length, 1);
  assert.equal((await call('state')).login, true);
  pass('Application login uses its own save action; native login writes were mocked throughout QA');

  // Plant while the selected flower has a vacation; the new plant starts fresh.
  await page('settings');
  await choose(ids[0]);
  assert.ok(activeVacation(record(ids[0]).settings));
  await page('status');
  await click('#add-flower');
  await click('[data-kind="rose"]');
  await click('[data-pot="pixel"]');
  await run(
    `document.querySelector('#name').value='新种的小花';document.querySelector('#plant').click()`,
  );
  let state = await until(async () => {
    const s = await call('state');
    return s.flowers.length === 4 && s.flower.name === '新种的小花' && s;
  }, 'plant with independent settings');
  const newId = state.activeFlowerId;
  assert.equal(
    activeVacation(record(newId).settings),
    undefined,
    'New planting does not copy the selected plant vacation',
  );
  assert.equal(
    (record(newId).settings.vacations || []).length,
    0,
    'No historic vacation data is copied either',
  );
  await page('settings');
  await configureUI(newId, c, localDate(21));
  pass('A new plant does not inherit another plant’s active or historic vacations');

  const expected = {
    profile,
    sourceRoot,
    login,
    activeFlowerId: newId,
    entries: garden().flowers.map((r) => ({
      id: r.id,
      flower: r.flower,
      settings: r.settings,
      position: r.position,
    })),
  };
  fs.writeFileSync(manifestPath, JSON.stringify(expected, null, 2));
  await capture('03-new-flower-settings.png');
  measurements.saved = expected;
  pass('All four independent setting groups are persisted for a real second-process restart');
}
async function restored() {
  let state = await call('state');
  assert.equal(state.activeFlowerId, previous.activeFlowerId);
  assert.equal(state.flowers.length, 4);
  assert.equal(state.login, previous.login);
  const before = garden();
  for (const expected of previous.entries) {
    const actual = before.flowers.find((r) => r.id === expected.id);
    assert.ok(actual);
    assert.deepEqual(
      actual.settings,
      expected.settings,
      expected.id + ' keeps every setting after restart',
    );
    for (const key of ['kind', 'name', 'planted', 'dead', 'bloomed', 'wilt'])
      assert.equal(
        actual.flower[key],
        expected.flower[key],
        expected.id + ' preserves flower ' + key,
      );
    assert.ok(actual.flower.growth >= expected.flower.growth);
    assert.ok(actual.flower.together >= expected.flower.together);
    assert.deepEqual(actual.position, expected.position, expected.id + ' retains native position');
  }
  await page('settings');
  for (const expected of previous.entries) {
    await choose(expected.id);
    await assertControls(expected.id);
  }
  await choose(previous.activeFlowerId);
  measurements.nativeWindows = await assertDesktops();
  await capture('04-restarted-settings.png');
  assert.equal(loginWrites.length, 0, 'Restart never writes a real or simulated login item');
  await inspectReminderLayout();
  pass(
    'A genuine restart restores all independent controls, vacation schedules, window geometry, visibility and interaction',
    measurements.nativeWindows,
  );
}
app.whenReady().then(async () => {
  let failed = false;
  const watchdog = setTimeout(() => {
    console.error('Individual settings QA timed out');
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
          '!!document.querySelector("[data-page=settings]")?.onclick && !!document.querySelector("#plant").onclick',
        )),
      'interactive menu',
    );
    await delay(200);
    await settle();
    await desktopStates();
    if (restore) await restored();
    else await lifecycle();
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
