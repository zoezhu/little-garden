const { qaDirectory } = require('../lib/release-paths.cjs');
// Electron scripts/qa/transparency-qa.cjs [--archive=/absolute/app.asar] [--restore]
// Exercises the real UI with three disposable plants; never opens the user's garden.
const electron = require('electron');
const { app, BrowserWindow } = electron;
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const Module = require('node:module');
const root = path.resolve(__dirname, '../..');
const archive = process.argv.find((argument) => argument.startsWith('--archive='));
const sourceRoot = archive ? path.resolve(archive.slice(10)) : root;
const output = qaDirectory(root, 'transparency' + (archive ? '-packaged' : ''));
const restartFile = path.join(output, 'restart.json');
const restore = process.argv.includes('--restore');
fs.mkdirSync(output, { recursive: true });
const previous = restore ? JSON.parse(fs.readFileSync(restartFile, 'utf8')) : null;
const prefix = path.join(os.tmpdir(), 'bloom-transparency-qa-');
const profile = previous?.profile || fs.mkdtempSync(prefix);
assert.ok(profile.startsWith(prefix), 'Only the dedicated QA profile may be loaded');
const gardenFile = path.join(profile, 'garden.json');
app.setPath('userData', profile);
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.getLoginItemSettings = () => ({ openAtLogin: false });
app.setLoginItemSettings = () => assert.fail('Transparency must not change login items');
const { create, DAY } = require(path.join(sourceRoot, 'src/domain/lifecycle.cjs'));
const ids = ['opacity-sunflower', 'opacity-tulip', 'opacity-daisy'];
if (!restore) {
  const now = Date.now();
  const defaults = {
    pot: 'cream',
    size: 220,
    top: true,
    pass: false,
    hidden: false,
    reminders: 0,
    quietStart: 22,
    quietEnd: 9,
  };
  fs.writeFileSync(
    gardenFile,
    JSON.stringify({
      version: 2,
      activeFlowerId: ids[0],
      settings: defaults,
      flowers: ids.map((id, index) => {
        const flower = create(
          ['sunflower', 'tulip', 'daisy'][index],
          ['一号', '二号', '三号'][index],
          now - DAY,
        );
        Object.assign(flower, { checked: now, lastSeen: now, growth: DAY, together: 0 });
        return {
          id,
          flower,
          settings: { ...defaults },
          position: { x: 60 + index * 245, y: 100, width: 220, height: 341 },
          lastNote: now,
          clockQuestion: false,
        };
      }),
    }),
  );
}
let tray, menu;
const checks = [],
  errors = [],
  measurements = {};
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
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(predicate, label) {
  const started = Date.now();
  while (Date.now() - started < 15000) {
    const result = await predicate();
    if (result) return result;
    await delay(40);
  }
  throw Error('Timed out: ' + label);
}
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
const run = (script, win = menu) => win.webContents.executeJavaScript(script);
const call = (action, data, win = menu) =>
  run(`window.bloom.call(${JSON.stringify(action)},${JSON.stringify(data)})`, win);
const garden = () => JSON.parse(fs.readFileSync(gardenFile, 'utf8'));
const record = (id) => garden().flowers.find((flower) => flower.id === id);
const settings = () =>
  Object.fromEntries(garden().flowers.map((flower) => [flower.id, flower.settings]));
function pass(label, details) {
  checks.push({ label, details });
  console.log('PASS ' + label);
}
async function choose(id) {
  await run(`document.querySelector('#settings-flower-switcher [data-flower-id="${id}"]').click()`);
  await until(
    async () =>
      (await call('state')).activeFlowerId === id &&
      (await run(
        `!document.querySelector('#transparency').disabled && document.querySelector('#settings-flower-section').dataset.flowerId===${JSON.stringify(id)}`,
      )),
    'choose ' + id,
  );
}
async function slider(value, event = 'input') {
  assert.equal(
    await run(
      "!!document.querySelector('#transparency').oninput && !document.querySelector('#transparency').disabled",
    ),
    true,
    'The transparency control is ready before simulated input',
  );
  await run(
    `(()=>{const input=document.querySelector('#transparency');input.value=${JSON.stringify(String(value))};input.dispatchEvent(new Event(${JSON.stringify(event)},{bubbles:true}));})()`,
  );
}
async function opacity(win, expected) {
  await until(
    async () =>
      Math.abs(Number(await run('getComputedStyle(document.body).opacity', win)) - expected) <
      0.000001,
    'desktop opacity ' + expected,
  );
}
async function screenshot(win, file) {
  const image = await win.webContents.capturePage(undefined, { stayHidden: true, stayAwake: true });
  fs.writeFileSync(path.join(output, file), image.toPNG());
  const pixels = image.toBitmap();
  let maximumAlpha = 0;
  for (let index = 3; index < pixels.length; index += 4)
    maximumAlpha = Math.max(maximumAlpha, pixels[index]);
  return { maximumAlpha, width: image.getSize().width, height: image.getSize().height };
}
async function desktops() {
  await until(() => windows('desktop-flower').length === 3, 'three desktop windows');
  const result = new Map();
  for (const win of windows('desktop-flower')) {
    await until(
      async () => !win.webContents.isLoadingMainFrame() && (await run('!!window.bloom', win)),
      'desktop preload',
    );
    const state = await call('state', undefined, win);
    const entry = garden().flowers.find((flower) => flower.flower.name === state.flower.name);
    assert.ok(entry, 'Each desktop has its own plant state');
    await until(
      async () =>
        await run(
          `(()=>{const canvas=document.querySelector('#plant'),data=canvas.getContext('2d').getImageData(0,0,canvas.width,canvas.height).data;return data.some((value,index)=>index%4===3&&value>200);})()`,
          win,
        ),
      'painted desktop',
    );
    result.set(entry.id, win);
  }
  return result;
}
async function inspectControls(id) {
  const expected = record(id).settings.transparency;
  const control = await run(
    `({value:Number(document.querySelector('#transparency').value),text:document.querySelector('#transparency-value').textContent,bodyOpacity:getComputedStyle(document.body).opacity})`,
  );
  assert.equal(control.value, expected);
  assert.equal(control.text.trim(), expected + '%');
  assert.equal(
    control.bodyOpacity,
    '1',
    'Settings remain readable regardless of desktop transparency',
  );
}
async function lifecycle(desktop) {
  for (const id of ids) {
    assert.equal(
      record(id).settings.transparency,
      0,
      'Older saved plants default to no transparency',
    );
    await opacity(desktop.get(id), 1);
  }
  pass('All three older plants default to their original opaque appearance');
  const before = settings();
  await slider(50);
  assert.equal(
    await run("document.querySelector('#transparency-value').textContent.trim()"),
    '50%',
  );
  await until(() => record(ids[0]).settings.transparency === 50, 'input alone saves 50%');
  await opacity(desktop.get(ids[0]), 0.5);
  await inspectControls(ids[0]);
  for (const id of ids.slice(1)) {
    assert.deepEqual(record(id).settings, before[id], 'Another plant is unchanged');
    await opacity(desktop.get(id), 1);
  }
  pass('Dragging the slider immediately updates the percentage and only its own desktop');

  const first = desktop.get(ids[0]);
  await run(
    `(()=>{const canvas=document.querySelector('#plant'),data=canvas.getContext('2d').getImageData(0,0,canvas.width,canvas.height).data,rect=canvas.getBoundingClientRect();for(let i=3;i<data.length;i+=4){if(data[i]<=200)continue;const pixel=(i-3)/4;canvas.dispatchEvent(new MouseEvent('dblclick',{bubbles:true,button:0,clientX:rect.left+(pixel%canvas.width+.5)*rect.width/canvas.width,clientY:rect.top+(Math.floor(pixel/canvas.width)+.5)*rect.height/canvas.height}));return;}})()`,
    first,
  );
  await until(
    async () =>
      await run(
        "document.querySelector('#note').classList.contains('shown')&&!document.querySelector('#note-name').hidden&&!document.querySelector('#note-text').hidden",
        first,
      ),
    'visible bubble',
  );
  await delay(250);
  const composition = await run(
    `(()=>{const body=document.body,plant=document.querySelector('#plant'),note=document.querySelector('#note');return {bodyOpacity:getComputedStyle(body).opacity,plantOpacity:getComputedStyle(plant).opacity,noteOpacity:getComputedStyle(note).opacity,allWithinBody:[plant,note,document.querySelector('#note-name'),document.querySelector('#note-text')].every(e=>body.contains(e))};})()`,
    first,
  );
  assert.equal(composition.bodyOpacity, '0.5');
  assert.equal(composition.plantOpacity, '1');
  assert.equal(composition.noteOpacity, '1');
  assert.equal(composition.allWithinBody, true);
  measurements.half = await screenshot(first, '01-half-flower-and-bubble.png');
  assert.ok(
    measurements.half.maximumAlpha >= 120 && measurements.half.maximumAlpha <= 130,
    'The composed window, including the bubble border and background, is half opaque',
  );
  const raw = await run(
    `(()=>{const canvas=document.querySelector('#plant'),data=canvas.getContext('2d').getImageData(0,0,canvas.width,canvas.height).data;let maximumAlpha=0;for(let i=3;i<data.length;i+=4)maximumAlpha=Math.max(maximumAlpha,data[i]);return {maximumAlpha,png:canvas.toDataURL()};})()`,
    first,
  );
  assert.equal(raw.maximumAlpha, 255, 'The original artwork is not destructively faded');
  fs.writeFileSync(
    path.join(output, '02-original-canvas-export.png'),
    Buffer.from(raw.png.split(',')[1], 'base64'),
  );
  pass(
    'Flower, pot, name and bubble share one opacity; canvas export retains its original pixels',
    composition,
  );

  await slider(100);
  await until(() => record(ids[0]).settings.transparency === 100, 'save full transparency');
  await opacity(first, 0);
  await inspectControls(ids[0]);
  measurements.hidden = await screenshot(first, '03-fully-transparent.png');
  assert.equal(measurements.hidden.maximumAlpha, 0, '100% leaves no visible desktop pixel');
  await slider(0);
  await until(() => record(ids[0]).settings.transparency === 0, 'restore visibility');
  await opacity(first, 1);
  pass('Full transparency is recoverable from the still-visible settings window');

  // Leave the last input queued while switching plants: its bound flower id
  // must survive the selection change, and older replies cannot move the slider back.
  await run(
    "(()=>{const input=document.querySelector('#transparency');for(const value of [10,35,70,43]){input.value=value;input.dispatchEvent(new Event('input',{bubbles:true}));}document.querySelector('#settings-flower-switcher [data-flower-id=\"opacity-tulip\"]').click();})()",
  );
  await until(
    async () => (await call('state')).activeFlowerId === ids[1],
    'switch during pending input',
  );
  await until(
    () => record(ids[0]).settings.transparency === 43,
    'last queued value kept on first plant',
  );
  await inspectControls(ids[1]);
  assert.equal(record(ids[1]).settings.transparency, 0);
  await slider(71);
  await slider(71, 'change');
  await until(() => record(ids[1]).settings.transparency === 71, 'second independent value');
  await choose(ids[2]);
  await inspectControls(ids[2]);
  await slider(25);
  await slider(25, 'change');
  await until(() => record(ids[2]).settings.transparency === 25, 'third independent value');
  for (const [index, expected] of [43, 71, 25].entries()) {
    await choose(ids[index]);
    await inspectControls(ids[index]);
    await opacity(desktop.get(ids[index]), 1 - expected / 100);
    const { transparency, ...unchanged } = record(ids[index]).settings;
    const { transparency: _prior, ...original } = before[ids[index]];
    assert.equal(transparency, expected);
    assert.deepEqual(unchanged, original, 'All other preferences stay unchanged');
  }
  pass(
    'Burst input, pending saves and plant switching retain three independent transparency settings',
  );
  await run("document.querySelector('#transparency').scrollIntoView({block:'center'})");
  await delay(150);
  await screenshot(menu, '04-settings-slider.png');
  fs.writeFileSync(
    restartFile,
    JSON.stringify({ profile, sourceRoot, settings: settings() }, null, 2),
  );
  pass('All three values are saved for verification in a separate restart');
}
async function restored(desktop) {
  assert.deepEqual(settings(), previous.settings, 'All saved preferences survive restart');
  for (const id of ids) {
    await choose(id);
    await inspectControls(id);
    await opacity(desktop.get(id), 1 - previous.settings[id].transparency / 100);
  }
  pass('A separate process restores all three slider values and desktop opacities');
}
app.whenReady().then(async () => {
  let failed = false;
  const watchdog = setTimeout(() => {
    console.error('Transparency QA timed out');
    app.exit(1);
  }, 90000);
  try {
    await until(() => tray, 'tray');
    tray.emit('click');
    menu = await until(() => windows('garden-window')[0], 'settings window');
    await until(
      async () =>
        !menu.webContents.isLoadingMainFrame() &&
        (await run(
          "!!document.querySelector('[data-page=settings]')?.onclick && !!document.querySelector('#transparency')?.oninput && !!document.querySelector('#transparency')?.onchange && !!document.querySelector('#settings-flower-section').dataset.flowerId",
        )),
      'settings UI',
    );
    await run("document.querySelector('[data-page=settings]').click()");
    const desktop = await desktops();
    if (restore) await restored(desktop);
    else await lifecycle(desktop);
    assert.equal(errors.length, 0, errors.join('\n'));
  } catch (error) {
    failed = true;
    errors.push(error.stack || String(error));
    console.error(error);
  } finally {
    fs.writeFileSync(
      path.join(output, restore ? 'restart-report.json' : 'report.json'),
      JSON.stringify(
        { passed: !failed, profile, sourceRoot, checks, measurements, errors },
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
