const { qaDirectory } = require('../lib/release-paths.cjs');
// Real main-process + renderer integration. Uses disposable userData only.
// Run lifecycle then real restart:
// electron scripts/qa/flower-book-qa.cjs [--archive=/absolute/app.asar]
// electron scripts/qa/flower-book-qa.cjs --restore [--archive=/absolute/app.asar]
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
const { DAY, create } = require(path.join(sourceRoot, 'src/domain/lifecycle.cjs'));
const out = qaDirectory(root, 'flower-book' + (archiveArg ? '-packaged' : ''));
const restore = process.argv.includes('--restore'),
  manifestPath = path.join(out, 'restart.json');
fs.mkdirSync(out, { recursive: true });
const previous = restore ? JSON.parse(fs.readFileSync(manifestPath, 'utf8')) : null;
const profile =
  previous?.profile || fs.mkdtempSync(path.join(os.tmpdir(), 'bloom-flower-book-qa-'));
assert.ok(
  profile.startsWith(path.join(os.tmpdir(), 'bloom-flower-book-qa-')),
  'QA never loads a real garden',
);
const savePath = path.join(profile, 'garden.json');
const realNow = Date.now.bind(Date);
let clockOffset = previous?.clockOffset || 0;
Date.now = () => realNow() + clockOffset;
app.setPath('userData', profile);
app.commandLine.appendSwitch('disable-renderer-backgrounding');
const names = {
  original: '旧株 · 小太阳',
  first: '第一回的小太阳',
  second: '第二回的小太阳',
  other: '新来的月季',
};
const original = create('sunflower', names.original, Date.now() - DAY);
Object.assign(original, {
  checked: Date.now(),
  lastSeen: Date.now(),
  growth: 0.8 * DAY,
  together: 0.2 * DAY,
});
if (!restore)
  fs.writeFileSync(
    savePath,
    JSON.stringify({
      version: 2,
      activeFlowerId: 'original',
      settings: {},
      flowers: [
        {
          id: 'original',
          flower: original,
          settings: {
            pot: 'cream',
            size: 160,
            top: false,
            pass: false,
            hidden: false,
            reminders: 0,
            quietStart: 22,
            quietEnd: 9,
            systemContext: false,
          },
          position: { x: 250, y: 220, width: 160, height: 248 },
          lastNote: Date.now(),
          clockQuestion: false,
        },
      ],
    }),
  );
let tray, settingsWindow;
const checks = [],
  errors = [],
  measurements = {};
const CapturingTray = new Proxy(electron.Tray, {
  construct(Target, args) {
    tray = new Target(...args);
    return tray;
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
  const start = realNow();
  while (realNow() - start < timeout) {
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
async function run(script) {
  return settingsWindow.webContents.executeJavaScript(script);
}
async function call(action, data) {
  return run(`window.bloom.call(${JSON.stringify(action)},${JSON.stringify(data)})`);
}
function pass(label, details) {
  checks.push({ label, details });
  console.log('PASS ' + label + (details ? ' ' + JSON.stringify(details) : ''));
}
async function settle() {
  let prior = '',
    since = realNow();
  return until(() => {
    const current = JSON.stringify(settingsWindow.getBounds());
    if (current !== prior) {
      prior = current;
      since = realNow();
    }
    return realNow() - since >= 350 && settingsWindow.getBounds();
  }, 'stable menu window');
}
async function page(name) {
  await run(`document.querySelector('[data-page="${name}"]').click()`);
  await delay(100);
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
  await settle();
}
async function capture(name) {
  app.focus({ steal: true });
  settingsWindow.show();
  settingsWindow.focus();
  await delay(150);
  const image = await settingsWindow.webContents.capturePage();
  fs.writeFileSync(path.join(out, name), image.toPNG());
}
function withinWorkArea() {
  const b = settingsWindow.getBounds(),
    a = screen.getDisplayMatching(b).workArea;
  assert.ok(
    b.x >= a.x && b.y >= a.y && b.x + b.width <= a.x + a.width && b.y + b.height <= a.y + a.height,
    'menu fits screen work area',
  );
}
function entries(state) {
  assert.ok(Array.isArray(state.book?.entries), 'Payload exposes persistent flower book entries');
  return state.book.entries;
}
function entry(state, id) {
  const e = entries(state).find((e) => e.id === id);
  assert.ok(e, 'Book retains ID ' + id);
  return e;
}
async function bookOverview() {
  await page('book');
  assert.equal(
    await run('!!document.querySelector("[data-book-back],#book-detail")'),
    false,
    'Top-level flower book action always opens its overview',
  );
  assert.equal(
    await run('document.querySelector("main").scrollTop'),
    0,
    'Top-level flower book action resets scroll',
  );
}
async function showRecord(id, kind = 'sunflower') {
  await bookOverview();
  await click(`[data-book-kind="${kind}"]`);
  await click(`[data-book-record="${id}"]`);
  assert.equal(
    await run('!!document.querySelector("#book-detail")'),
    true,
    'Record detail visible',
  );
}
function stableRecord(e) {
  return {
    id: e.id,
    kind: e.kind,
    name: e.name,
    planted: e.planted,
    endedAt: e.endedAt,
    active: e.active,
    stages: e.stages,
    events: e.events,
    flower: e.flower,
    pot: e.pot,
  };
}
async function assertFutureHidden() {
  const future = await run(
    `Array.from(document.querySelectorAll('[data-book-stage][data-reached="false"]'),e=>({stage:e.dataset.bookStage,text:e.textContent,media:e.querySelectorAll('canvas,img,svg,video').length}))`,
  );
  assert.equal(future.length, 0, 'Unreached stages have no placeholder rows');
  const visible = await run(
    `({id:document.querySelector('#book-detail').dataset.bookRecordId,events:Array.from(document.querySelectorAll('[data-book-event]'),e=>e.dataset.bookEvent)})`,
  );
  assert.deepEqual(
    visible.events,
    entry(await call('state'), visible.id).events.map((event) => event.id),
    'Every recorded event remains visible',
  );
  return future;
}
async function plantUI(kind, name) {
  const initial = await call('state');
  await page('status');
  if (initial.flowers.length) await click('#add-flower');
  await run(
    `document.querySelector('[data-kind="${kind}"]').click();document.querySelector('#name').value=${JSON.stringify(name)};document.querySelector('#plant').click()`,
  );
  const state = await until(async () => {
    const s = await call('state');
    return s.flowers.length === initial.flowers.length + 1 && s.flower.name === name && s;
  }, 'plant ' + name);
  await settle();
  return state;
}
async function lifecycle() {
  let state = await call('state');
  assert.equal(state.flowers.length, 1);
  assert.equal(state.flower.name, names.original);
  const migrated = entry(state, 'original');
  assert.equal(migrated.name, names.original);
  assert.equal(migrated.active, true);
  assert.ok(
    migrated.events.some((e) => e.source === 'recovered' && e.at === null),
    'Unknown historic dates stay unknown rather than fabricated',
  );
  assert.ok(
    migrated.events.every((e) => e.source !== 'recovered' || e.at === null),
    'Recovered stage dates are unclaimed',
  );
  assert.equal(settingsWindow.getBounds().width, 600);
  assert.equal(settingsWindow.getBounds().height, 320);
  const nav = await run(
    'Array.from(document.querySelectorAll(".page-menu [data-page]"),b=>({page:b.dataset.page,text:b.textContent,hidden:b.hidden}))',
  );
  assert.equal(nav[0].page, 'status');
  assert.equal(nav[0].text, '花房');
  assert.equal(nav[0].hidden, false);
  assert.equal(nav[1].page, 'book');
  assert.equal(nav[1].text, '花册');
  assert.equal(nav[1].hidden, false);
  pass(
    'Old garden migrates without resetting its plant; flower room is the first menu action, followed by the flower book',
    nav,
  );

  await bookOverview();
  assert.equal(await run('document.querySelector("#flower-book").hidden'), false);
  assert.ok(settingsWindow.getBounds().height >= 320, 'Overview fits its actually planted species');
  withinWorkArea();
  measurements.overviewBounds = settingsWindow.getBounds();
  await capture('01-overview.png');
  await click('[data-book-kind="sunflower"]');
  assert.equal(await run('document.querySelectorAll("[data-book-record]").length'), 1);
  assert.equal(
    await run('document.querySelector("[data-book-back]").textContent'),
    '返回',
    'Species list uses the short back label',
  );
  await bookOverview();
  await click('[data-book-kind="sunflower"]');
  await click('[data-book-record="original"]');
  assert.match(
    await run('document.querySelector("#book-detail").textContent'),
    new RegExp(names.original),
  );
  await assertFutureHidden();
  await capture('02-migrated-detail.png');
  assert.match(
    await run('document.querySelector("#book-detail").textContent'),
    /补录|未记录|不详/,
    'Legacy stages explain uncertain dates',
  );
  assert.equal(
    await run('document.querySelector("[data-book-back]").textContent'),
    '返回',
    'Record detail uses the short back label',
  );
  await click('[data-book-back]');
  assert.equal(await run('document.querySelectorAll("[data-book-record]").length'), 1);
  assert.equal(
    await run('document.querySelector("#flower-book h2").textContent'),
    '向日葵',
    'Detail back returns exactly one level to its species',
  );
  assert.equal(await run('document.querySelector("[data-book-back]").textContent'), '返回');
  await click('[data-book-back]');
  assert.ok(await run('document.querySelectorAll("[data-book-kind]").length>0'));
  await page('status');
  assert.equal(settingsWindow.getBounds().height, 320);
  await click('#add-flower');
  assert.equal(await run('document.querySelector("#planting").hidden'), false);
  await page('status');
  assert.equal(
    await run('document.querySelector("#planting").hidden'),
    true,
    'Flower room top-level action exits plant selection',
  );
  assert.equal(settingsWindow.getBounds().height, 320);
  pass(
    'Top-level navigation opens root views; short back buttons return one level; future growth stays unrevealed',
  );

  state = await plantUI('sunflower', names.first);
  const firstId = state.activeFlowerId;
  const initialEvents = entry(state, firstId).events;
  assert.ok(
    initialEvents.some(
      (e) => e.stage === 'emerging' && e.source === 'observed' && Number.isFinite(e.at),
    ),
    'New flower starts with a dated observed stage',
  );
  // Advance only this disposable main-process clock and use the production tick.
  clockOffset += 2 * DAY;
  state = await call('settings-save', {});
  const growing = entry(state, firstId),
    stageKeys = growing.events.map((e) => e.stage);
  assert.ok(
    stageKeys.includes('sprouting') && stageKeys.includes('seedling'),
    'Crossed stages are recorded, not only the last state',
  );
  const observed = growing.events.filter((e) => e.source === 'observed');
  assert.ok(
    observed.every((e) => Number.isFinite(e.at) && e.snapshot && e.snapshot.kind === 'sunflower'),
  );
  assert.equal(
    new Set(growing.events.map((e) => e.id)).size,
    growing.events.length,
    'Events have unique IDs',
  );
  const count = growing.events.length;
  state = await call('settings-save', {});
  assert.equal(
    entry(state, firstId).events.length,
    count,
    'Same-stage ticks do not duplicate milestones',
  );
  await showRecord(firstId);
  await assertFutureHidden();
  await capture('03-observed-detail.png');
  pass(
    'Actual planting and a production tick record dated stage snapshots exactly once',
    stageKeys,
  );

  const activeBefore = state.activeFlowerId;
  // Make scrolling meaningful even on a tall QA display; no production code is changed.
  await run(
    `document.querySelector('main').style.maxHeight='250px';document.querySelector('main').style.overflowY='auto';document.querySelector('main').scrollTop=130;window.__bookDetail=document.querySelector('#book-detail');`,
  );
  const scrollBefore = await run('document.querySelector("main").scrollTop');
  assert.ok(scrollBefore > 0, 'Detail can scroll');
  await call('settings-save', {});
  await delay(200);
  assert.equal(
    await run('document.querySelector("main").scrollTop'),
    scrollBefore,
    'Pushed state preserves scroll',
  );
  assert.equal(
    await run('document.querySelector("#book-detail")===window.__bookDetail'),
    true,
    'Unchanged metadata keeps detail DOM stable',
  );
  assert.equal(
    (await call('state')).activeFlowerId,
    activeBefore,
    'Browsing records does not switch active desktop flower',
  );
  await bookOverview();
  assert.ok(
    await run('document.querySelectorAll("[data-book-kind]").length>0'),
    'Clicking flower book from deep detail directly returns to the species overview',
  );
  await run(
    `document.querySelector('main').style.maxHeight='';document.querySelector('main').style.overflowY='';`,
  );
  pass(
    'Periodic state keeps the selected record and scroll position without changing the active plant',
  );

  await showRecord(firstId);
  await page('settings');
  const draftName = '还没保存的名字',
    draftVacation = '2026-12-23';
  await run(
    `document.querySelector('#flower-name-input').value=${JSON.stringify(draftName)};document.querySelector('#flower-name-input').dispatchEvent(new Event('input',{bubbles:true}));document.querySelector('#vacation-return').value=${JSON.stringify(draftVacation)};document.querySelector('#vacation-return').dispatchEvent(new Event('input',{bubbles:true}));document.querySelector('main').style.maxHeight='250px';document.querySelector('main').style.overflowY='auto';document.querySelector('main').scrollTop=160;`,
  );
  assert.ok(
    await run('document.querySelector("main").scrollTop>0'),
    'Settings can scroll before reselecting its menu item',
  );
  await page('settings');
  assert.equal(
    await run('document.querySelector("main").scrollTop'),
    0,
    'Reselecting settings returns to its top',
  );
  assert.equal(
    await run('document.querySelector("#flower-name-input").value'),
    draftName,
    'Reselecting settings preserves its name draft',
  );
  assert.equal(
    await run('document.querySelector("#vacation-return").value'),
    draftVacation,
    'Reselecting settings preserves its vacation draft',
  );
  assert.equal(
    (await call('state')).activeFlowerId,
    activeBefore,
    'Reselecting a menu does not switch the active plant',
  );
  await bookOverview();
  assert.ok(
    await run('document.querySelectorAll("[data-book-kind]").length>0'),
    'Re-entering book from another menu discards its old detail selection',
  );
  await page('settings');
  assert.equal(
    await run('document.querySelector("#flower-name-input").value'),
    draftName,
    'Switching menus preserves the name draft',
  );
  assert.equal(
    await run('document.querySelector("#vacation-return").value'),
    draftVacation,
    'Switching menus preserves the vacation draft',
  );
  await run(
    `document.querySelector('main').style.maxHeight='';document.querySelector('main').style.overflowY='';`,
  );
  pass(
    'Repeated settings navigation resets scroll, preserves drafts and active flower, and re-entering flower book opens its overview',
  );

  await page('ending');
  await click('#farewell');
  await click('#leave');
  state = await until(async () => {
    const s = await call('state');
    return s.flowers.length === 1 && s;
  }, 'removed first planting');
  const removed = entry(state, firstId);
  assert.equal(removed.active, false);
  assert.ok(Number.isFinite(removed.endedAt));
  assert.equal(removed.name, names.first);
  assert.ok(removed.events.some((e) => e.stage === 'removed'));
  assert.ok(removed.events.some((e) => e.stage === 'seedling'));
  state = await plantUI('sunflower', names.second);
  const secondId = state.activeFlowerId;
  assert.notEqual(secondId, firstId);
  assert.equal(entries(state).filter((e) => e.kind === 'sunflower').length, 3);
  await bookOverview();
  await click('[data-book-kind="sunflower"]');
  const rows = await run(
    'Array.from(document.querySelectorAll("[data-book-record]"),e=>({id:e.dataset.bookRecord,text:e.textContent}))',
  );
  assert.equal(rows.length, 3);
  assert.deepEqual(rows.map((r) => r.id).sort(), ['original', firstId, secondId].sort());
  for (const name of [names.original, names.first, names.second])
    assert.ok(
      rows.some((r) => r.text.includes(name)),
      name + ' stays separate',
    );
  await capture('04-repeat-plantings.png');
  await click(`[data-book-record="${firstId}"]`);
  assert.match(await run('document.querySelector("#book-detail").textContent'), /移除|结束/);
  assert.equal(
    (await call('state')).activeFlowerId,
    secondId,
    'Opening old record never switches current flower',
  );
  pass(
    'Removing a flower preserves its name and reached stages; replanting the same species creates a separate record',
    rows,
  );

  while ((await call('state')).flowers.length) await call('farewell');
  await bookOverview();
  assert.equal(await run('document.querySelector("[data-page=book]").hidden'), false);
  assert.equal(await run('document.querySelector("#flower-book").hidden'), false);
  assert.equal(await run('document.querySelector("#planting").hidden'), true);
  assert.equal(entries(await call('state')).length, 3);
  await capture('05-no-active-flowers.png');
  await click('[data-book-kind="sunflower"]');
  assert.equal(await run('document.querySelectorAll("[data-book-record]").length'), 3);
  await click(`[data-book-record="${firstId}"]`);
  await bookOverview();
  assert.ok(
    await run('document.querySelectorAll("[data-book-kind]").length>0'),
    'Flower book top-level navigation also resets depth with no active flowers',
  );
  pass('Flower book remains usable when every desktop flower has been removed');

  state = await plantUI('rose', names.other);
  assert.equal(state.flowers.length, 1);
  assert.equal(entries(state).length, 4);
  const activeId = state.activeFlowerId;
  assert.equal(entry(state, activeId).kind, 'rose');
  await bookOverview();
  await capture('06-two-species.png');
  const stored = JSON.parse(fs.readFileSync(savePath, 'utf8'));
  assert.equal(stored.book.entries.length, 4);
  const expected = {
    profile,
    clockOffset,
    sourceRoot,
    activeFlowerId: activeId,
    entries: entries(state).map(stableRecord),
  };
  fs.writeFileSync(manifestPath, JSON.stringify(expected, null, 2));
  measurements.saved = expected;
  pass('Garden file persists all four individual histories grouped across two species');
}
async function restored() {
  const state = await call('state');
  assert.equal(state.activeFlowerId, previous.activeFlowerId);
  assert.equal(state.flowers.length, 1);
  assert.equal(state.flower.name, names.other);
  assert.equal(entries(state).length, previous.entries.length);
  for (const expected of previous.entries) {
    const actual = entry(state, expected.id);
    for (const key of [
      'id',
      'kind',
      'name',
      'planted',
      'endedAt',
      'active',
      'stages',
      'events',
      'pot',
    ])
      assert.deepEqual(
        actual[key],
        expected[key],
        'Restart preserves ' + expected.name + ' ' + key,
      );
    assert.ok(actual.flower.growth >= expected.flower.growth);
  }
  await bookOverview();
  await click('[data-book-kind="sunflower"]');
  assert.equal(await run('document.querySelectorAll("[data-book-record]").length'), 3);
  const removed = previous.entries.find((e) => e.name === names.first);
  await click(`[data-book-record="${removed.id}"]`);
  await assertFutureHidden();
  await capture('07-restarted-history.png');
  assert.match(
    await run('document.querySelector("#book-detail").textContent'),
    new RegExp(names.first),
  );
  await page('status');
  assert.equal(settingsWindow.getBounds().height, 320);
  pass(
    'A genuine app restart retains archived names, events, dates and snapshots while the new active plant continues',
  );
}
app.whenReady().then(async () => {
  let failed = false;
  const watchdog = setTimeout(() => {
    console.error('Flower book QA timed out');
    app.exit(1);
  }, 150000);
  try {
    await until(() => tray, 'tray');
    tray.emit('click');
    settingsWindow = await until(() => windows('garden-window')[0], 'menu window');
    await until(
      async () =>
        !settingsWindow.webContents.isLoadingMainFrame() &&
        (await run(
          '!!document.querySelector("[data-page=book]")?.onclick && !!document.querySelector("#plant").onclick',
        )),
      'interactive menu',
    );
    await delay(200);
    await settle();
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
