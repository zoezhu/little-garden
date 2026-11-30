const { qaDirectory } = require('../lib/release-paths.cjs');
// Exercise the actual planting UI, IPC, desktop windows and save round-trip.
// This script must never use the user's real garden.
const electron = require('electron');
const { app, BrowserWindow } = electron;
const fs = require('node:fs'),
  path = require('node:path'),
  os = require('node:os');
const assert = require('node:assert/strict'),
  Module = require('node:module');
const root = path.join(__dirname, '../..');
const archiveArg = process.argv.find((arg) => arg.startsWith('--archive='));
const sourceRoot = archiveArg ? path.resolve(archiveArg.slice(10)) : root;
const catalog = require(path.join(sourceRoot, 'src/data/species.json'));
const { MAX_FLOWERS } = require(path.join(sourceRoot, 'src/domain/garden.cjs'));
const bubbleCopy = require(path.join(sourceRoot, 'src/data/bubble-copy.json'));
const { create } = require(path.join(sourceRoot, 'src/domain/lifecycle.cjs'));
const { DEFAULT_SETTINGS } = require(path.join(sourceRoot, 'src/domain/preferences.cjs'));
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'bloom-species-integration-qa-'));
const out = qaDirectory(root, 'species-integration' + (archiveArg ? '-packaged' : ''));
const savePath = path.join(profile, 'garden.json');
const now = Date.now(),
  original = create('sunflower', 'QA 原来的小花', now);
const fixture = {
  version: 2,
  activeFlowerId: 'original',
  settings: {},
  flowers: [
    {
      id: 'original',
      flower: original,
      settings: {
        ...DEFAULT_SETTINGS,
        pot: 'cream',
        size: 160,
        top: true,
        pass: false,
        hidden: false,
        reminders: 0,
        quietStart: 22,
        quietEnd: 9,
      },
      position: { x: 250, y: 220, width: 160, height: 248 },
      lastNote: now,
      clockQuestion: false,
    },
  ],
};
app.setPath('userData', profile);
app.commandLine.appendSwitch('disable-renderer-backgrounding');
fs.mkdirSync(out, { recursive: true });
fs.writeFileSync(savePath, JSON.stringify(fixture));
let tray, settingsWindow;
const errors = [],
  checks = [];
const CapturingTray = new Proxy(electron.Tray, {
  construct(Target, args) {
    tray = new Target(...args);
    return tray;
  },
});
const intercepted = new Proxy(electron, {
  get(target, key) {
    return key === 'Tray' ? CapturingTray : Reflect.get(target, key);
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
async function until(predicate, label) {
  const start = Date.now();
  while (Date.now() - start < 20000) {
    const value = await predicate();
    if (value) return value;
    await delay(70);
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
function pass(label) {
  checks.push(label);
  console.log('PASS ' + label);
}
async function capture(name) {
  app.focus({ steal: true });
  settingsWindow.show();
  settingsWindow.focus();
  await delay(250);
  let timer;
  try {
    const image = await Promise.race([
      settingsWindow.webContents.capturePage(),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(Error('capture timeout')), 12000);
      }),
    ]);
    fs.writeFileSync(path.join(out, name), image.toPNG());
  } finally {
    clearTimeout(timer);
  }
}
function preserve(state) {
  assert.ok(state.flowers.find((f) => f.id === 'original'));
  const flower = JSON.parse(fs.readFileSync(savePath)).flowers.find(
    (r) => r.id === 'original',
  ).flower;
  for (const key of ['kind', 'name', 'planted', 'bloomed', 'wilt', 'dead'])
    assert.equal(flower[key], original[key]);
  assert.ok(flower.growth >= original.growth);
}

app.whenReady().then(async () => {
  let failed = false;
  const watchdog = setTimeout(() => {
    console.error('Species integration QA timed out');
    app.exit(1);
  }, 120000);
  try {
    await until(() => tray, 'tray');
    tray.emit('click');
    settingsWindow = await until(() => windows('garden-window')[0], 'settings window');
    await until(
      async () =>
        !settingsWindow.webContents.isLoadingMainFrame() &&
        (await run(
          `document.querySelectorAll("[data-kind]").length===${catalog.length} && !!document.querySelector("#add-flower").onclick`,
        )),
      'all catalog choices are interactive',
    );
    const initial = settingsWindow.getBounds();
    assert.equal(initial.width, 600);
    assert.equal(initial.height, 320);
    const kinds = await run(
      'Array.from(document.querySelectorAll("[data-kind]"),b=>b.dataset.kind)',
    );
    assert.deepEqual(
      kinds,
      catalog.map((s) => s.id),
    );
    pass('The actual planting page contains all catalog species');
    for (const [index, kind] of catalog.entries()) {
      await run('document.querySelector("#add-flower").click()');
      await run(
        `document.querySelector('[data-kind="${kind.id}"]').scrollIntoView({block:'center'});document.querySelector('[data-kind="${kind.id}"]').click();document.querySelector('#name').value='';`,
      );
      const info = await run(
        `(()=>{const b=document.querySelector('[data-kind="${kind.id}"]'),r=b.getBoundingClientRect();return {text:b.textContent,selected:b.classList.contains('selected'),visible:r.top>=42&&r.bottom<=innerHeight};})()`,
      );
      assert.ok(
        info.visible && info.selected,
        kind.id + ' is visible and selectable after scrolling',
      );
      assert.ok(info.text.includes(kind.name) && info.text.includes(String(kind.days)));
      if (index === 0) await capture('choices-top.png');
      if (index === catalog.length - 1) await capture('choices-bottom.png');
      await call('settings-save', {});
      assert.equal(
        await run('document.querySelector("[data-kind].selected").dataset.kind'),
        kind.id,
        'state broadcasts preserve the selection draft',
      );
      await run(
        'document.querySelector("#plant").scrollIntoView({block:"center"});document.querySelector("#plant").click()',
      );
      const state = await until(async () => {
        const s = await call('state');
        return s.flowers.length === 2 && s.flower.kind === kind.id && s;
      }, kind.id + ' planting');
      preserve(state);
      assert.equal(state.flower.name, kind.name);
      assert.equal(state.stage, kind.rootDays ? '扎根' : '破土');
      assert.equal(state.maxFlowers, MAX_FLOWERS);
      await until(
        async () =>
          await run(
            `document.querySelector('#hero-species-name').textContent===${JSON.stringify(kind.name)} && document.querySelector('#hero-species-english').textContent===${JSON.stringify(kind.english)}`,
          ),
        'Chinese and English species names',
      );
      const win = await until(async () => {
        for (const w of windows('desktop-flower'))
          if (
            !w.webContents.isLoadingMainFrame() &&
            (await call('state', undefined, w)).flower.kind === kind.id &&
            (await call('state', undefined, w)).flower.name === kind.name
          )
            return w;
      }, kind.id + ' desktop');
      const pixels = await until(
        async () =>
          await run(
            `(()=>{const c=document.querySelector('#plant');return c&&c.getContext('2d').getImageData(0,0,c.width,c.height).data.filter((v,i)=>i%4===3&&v>16).length;})()`,
            win,
          ),
        kind.id + ' painted pixels',
      );
      assert.ok(pixels > 100);
      win.webContents.send('note', bubbleCopy[kind.id].daily[0]);
      await delay(100);
      assert.equal(
        await run('document.querySelector("#note-text").textContent', win),
        bubbleCopy[kind.id].daily[0],
      );
      const persisted = JSON.parse(fs.readFileSync(savePath));
      assert.equal(
        persisted.flowers.find((f) => f.id === state.activeFlowerId).flower.kind,
        kind.id,
      );
      await call('farewell');
      await until(() => windows('desktop-flower').length === 1, 'test plant removal');
      await until(
        () => settingsWindow.getBounds().height === initial.height,
        'status window height restored',
      );
      pass(kind.name + ': select, plant, Chinese and English names, desktop, bubble and save');
    }
    const additionalKinds = ['rose', 'cosmos', 'oxalis-triangularis', 'mimosa-pudica'].slice(
      0,
      MAX_FLOWERS - 1,
    );
    for (const kind of additionalKinds) await call('plant', { kind });
    const full = await call('state');
    assert.equal(full.flowers.length, MAX_FLOWERS);
    assert.equal(full.plantingUnitCount, MAX_FLOWERS);
    assert.equal(full.canPlant, false);
    preserve(full);
    assert.ok(
      await run(
        `(async()=>{try{await window.bloom.call('plant',{kind:'hydrangea'});return false;}catch{return true;}})()`,
      ),
    );
    const saved = JSON.parse(fs.readFileSync(savePath)),
      { normalizeGarden } = require(path.join(sourceRoot, 'src/domain/garden.cjs'));
    const restored = normalizeGarden(saved);
    assert.deepEqual(
      restored.flowers.map((r) => r.flower.kind),
      ['sunflower', ...additionalKinds],
    );
    const legacy = restored.flowers.find((r) => r.id === 'original');
    assert.deepEqual(legacy.settings, fixture.flowers[0].settings);
    assert.equal(errors.length, 0, errors.join('\n'));
    pass(`${MAX_FLOWERS}-unit capacity, existing companion and all per-plant settings survive`);
  } catch (error) {
    failed = true;
    errors.push(error.stack || String(error));
    console.error(error);
  } finally {
    fs.writeFileSync(
      path.join(out, 'report.json'),
      JSON.stringify({ passed: !failed, profile, sourceRoot, checks, errors }, null, 2),
    );
    clearTimeout(watchdog);
    app.once('will-quit', (event) => {
      event.preventDefault();
      app.exit(failed ? 1 : 0);
    });
    app.quit();
  }
});
