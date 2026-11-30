const { qaDirectory } = require('../lib/release-paths.cjs');
// Electron scripts/qa/garden-startup-qa.cjs [--archive=/absolute/app.asar] [--empty]
// Delays first-state IPC in disposable profiles to expose a cold-open placeholder flash.
const electron = require('electron');
const { app } = electron;
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const assert = require('node:assert/strict');
const Module = require('node:module');
const root = path.resolve(__dirname, '../..');
const archiveArg = process.argv.find((argument) => argument.startsWith('--archive='));
const sourceRoot = archiveArg ? path.resolve(archiveArg.slice(10)) : root;
const catalog = require(path.join(sourceRoot, 'src/data/species.json'));
const empty = process.argv.includes('--empty');
const scenario = empty ? 'empty' : 'planted';
const out = qaDirectory(root, 'garden-startup' + (archiveArg ? '-packaged' : ''), scenario);
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'bloom-garden-startup-qa-'));
const { create } = require(path.join(sourceRoot, 'src/domain/lifecycle.cjs'));
const { DEFAULT_SETTINGS } = require(path.join(sourceRoot, 'src/domain/preferences.cjs'));
const flower = create('sunflower', '启动测试小花');
const fixture = {
  version: 2,
  activeFlowerId: empty ? null : 'startup-flower',
  settings: {},
  flowers: empty
    ? []
    : [
        {
          id: 'startup-flower',
          flower,
          settings: { ...DEFAULT_SETTINGS, reminders: 0, top: false },
          position: { x: 90, y: 120, width: 220, height: 341 },
          lastNote: Date.now(),
          clockQuestion: false,
        },
      ],
};
app.setPath('userData', profile);
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.getLoginItemSettings = () => ({ openAtLogin: false });
app.setLoginItemSettings = () => assert.fail('Startup cannot change login items');
fs.mkdirSync(out, { recursive: true });
fs.writeFileSync(path.join(profile, 'garden.json'), JSON.stringify(fixture));
const openings = [];
const gates = new Map();
const checks = [];
const errors = [];
let tray;
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(predicate, label, timeout = 20000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    const value = await predicate();
    if (value) return value;
    await delay(40);
  }
  throw Error('Timed out: ' + label);
}
function snapshot() {
  const preview = document.querySelector('#preview');
  const pixels = preview.getContext('2d').getImageData(0, 0, preview.width, preview.height).data;
  return {
    heading: document.querySelector('#heading').textContent,
    bodyLoading: document.body.hasAttribute('data-loading'),
    bodyVisibility: getComputedStyle(document.body).visibility,
    heroHidden: document.querySelector('.hero').hidden,
    plantingHidden: document.querySelector('#planting').hidden,
    bookHidden: document.querySelector('#flower-book').hidden,
    selectedPage: document.querySelector('[data-page][aria-pressed=true]')?.dataset.page,
    settingsBound: typeof document.querySelector('#transparency').oninput === 'function',
    plantingBound: typeof document.querySelector('#plant').onclick === 'function',
    pickerCount: document.querySelectorAll('.species [data-kind]').length,
    previewPainted: pixels.some((value, index) => index % 4 === 3 && value > 0),
    dimensions: { width: innerWidth, height: innerHeight },
  };
}
const run = (win, source) => win.webContents.executeJavaScript(source);
const captureSnapshot = (win) => run(win, '(' + snapshot.toString() + ')()');
const CapturingWindow = new Proxy(electron.BrowserWindow, {
  construct(Target, args) {
    const win = new Target(...args);
    if (args[0]?.width === 600 && !args[0]?.transparent) {
      let release;
      const gate = {
        win,
        windowId: win.id,
        createdAt: Date.now(),
        nativeShowInitiallyDisabled: args[0].show === false,
        firstStateRequested: false,
        delay: new Promise((resolve) => {
          release = resolve;
        }),
        release: () => release(),
        released: false,
        shows: [],
      };
      openings.push(gate);
      gates.set(win.webContents.id, gate);
      win.on('show', () => {
        const event = { at: Date.now(), released: gate.released };
        gate.shows.push(event);
        event.snapshot = captureSnapshot(win).catch((error) => ({ error: String(error) }));
      });
    }
    return win;
  },
});
const CapturingTray = new Proxy(electron.Tray, {
  construct(Target, args) {
    tray = new Target(...args);
    return tray;
  },
});
const ipcMain = new Proxy(electron.ipcMain, {
  get(target, key) {
    if (key !== 'handle') return Reflect.get(target, key);
    return (channel, callback) =>
      target.handle(channel, async (event, action, data) => {
        const gate = gates.get(event.sender.id);
        if (action === 'state' && gate && !gate.firstStateRequested) {
          gate.firstStateRequested = true;
          gate.firstStateRequestedAt = Date.now();
          await gate.delay;
        }
        return callback(event, action, data);
      });
  },
});
const intercepted = new Proxy(electron, {
  get(target, key) {
    if (key === 'BrowserWindow') return CapturingWindow;
    if (key === 'Tray') return CapturingTray;
    if (key === 'ipcMain') return ipcMain;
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
function pass(label, details) {
  checks.push({ label, details });
  console.log('PASS ' + scenario + ': ' + label);
}
function checkReady(value) {
  assert.equal(value.bodyLoading, false, 'The initial loading guard is removed before showing');
  assert.notEqual(value.bodyVisibility, 'hidden');
  assert.equal(value.settingsBound, true, 'Setting controls are bound before showing');
  assert.equal(value.plantingBound, true, 'Planting controls are bound before showing');
  assert.equal(value.selectedPage, 'status');
  assert.equal(value.bookHidden, true);
  if (empty) {
    assert.equal(value.heroHidden, true, 'The unused hero is hidden on the planting page');
    assert.equal(value.plantingHidden, false);
    assert.equal(value.pickerCount, catalog.length);
  } else {
    assert.equal(
      value.heading,
      flower.name,
      'Existing flowers never expose the default placeholder',
    );
    assert.equal(value.heroHidden, false);
    assert.equal(value.plantingHidden, true);
    assert.equal(value.previewPainted, true);
  }
}
async function coldOpen(index) {
  if (!openings[index]) tray.emit('click');
  const gate = await until(() => openings[index], 'garden window ' + index);
  assert.equal(gate.nativeShowInitiallyDisabled, true, 'Native window is created hidden');
  assert.equal(gate.win.isVisible(), false);
  await until(() => gate.firstStateRequested, 'first-state request');
  // The event loop stays alive during the artificial delay, including repeated
  // real Tray click callbacks and settings-opened messages to the renderer.
  for (let repeat = 0; repeat < 6; repeat++) {
    tray.emit('click');
    await delay(100);
    assert.equal(gate.win.isVisible(), false, 'Repeated clicks cannot reveal an unready page');
  }
  assert.equal(gate.shows.length, 0, 'No transient show event occurred before initial state');
  pass('Repeated icon clicks keep the window hidden while its initial state is delayed');
  gate.released = true;
  gate.releasedAt = Date.now();
  gate.release();
  await until(() => gate.win.isVisible() && gate.shows.length, 'ready window shown');
  const first = await gate.shows[0].snapshot;
  gate.readyAfterReleaseMs = gate.shows[0].at - gate.releasedAt;
  assert.equal(gate.shows[0].released, true);
  checkReady(first);
  pass('First visible frame contains the correct page, artwork and interactive controls', first);
  await run(gate.win, "document.querySelector('[data-page=book]').click()");
  assert.equal((await captureSnapshot(gate.win)).selectedPage, 'book');
  tray.emit('click');
  await until(
    async () => (await captureSnapshot(gate.win)).selectedPage === 'status',
    'reopen root',
  );
  checkReady(await captureSnapshot(gate.win));
  pass('Clicking the icon after initialization focuses the flower-room home immediately');
  if (index === 0) {
    const image = await gate.win.webContents.capturePage(undefined, {
      stayHidden: true,
      stayAwake: true,
    });
    fs.writeFileSync(path.join(out, 'first-ready-frame.png'), image.toPNG());
  }
  gate.win.close();
  await until(() => gate.win.isDestroyed(), 'garden window closed');
}
app.whenReady().then(async () => {
  let failed = false;
  const watchdog = setTimeout(() => {
    console.error('Garden startup QA timed out');
    app.exit(1);
  }, 90000);
  try {
    await until(() => tray, 'tray');
    await coldOpen(0);
    await coldOpen(1);
    assert.equal(errors.length, 0, errors.join('\n'));
  } catch (error) {
    failed = true;
    errors.push(error.stack || String(error));
    console.error(error);
  } finally {
    for (const gate of openings) {
      gate.release();
      for (const event of gate.shows) event.snapshot = await event.snapshot;
    }
    fs.writeFileSync(
      path.join(out, 'report.json'),
      JSON.stringify(
        {
          passed: !failed,
          profile,
          sourceRoot,
          checks,
          openings: openings.map(
            ({ win: _win, delay: _delay, release: _release, ...gate }) => gate,
          ),
          errors,
        },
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
