const { qaDirectory } = require('../lib/release-paths.cjs');
// Electron scripts/qa/facing-qa.cjs [--archive=/absolute/app.asar] [--restore]
// Only the disposable three-plant garden below is read or changed.
const electron = require('electron');
const { app, BrowserWindow, screen } = electron;
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const Module = require('node:module');
const root = path.resolve(__dirname, '../..');
const archive = process.argv.find((argument) => argument.startsWith('--archive='));
const sourceRoot = archive ? path.resolve(archive.slice(10)) : root;
const output = qaDirectory(root, 'facing' + (archive ? '-packaged' : ''));
const restartFile = path.join(output, 'restart.json');
const restore = process.argv.includes('--restore');
fs.mkdirSync(output, { recursive: true });
const previous = restore ? JSON.parse(fs.readFileSync(restartFile, 'utf8')) : null;
const prefix = path.join(os.tmpdir(), 'bloom-facing-qa-');
const profile = previous?.profile || fs.mkdtempSync(prefix);
assert.ok(profile.startsWith(prefix), 'Only the dedicated QA profile may be loaded');
const gardenFile = path.join(profile, 'garden.json');
app.setPath('userData', profile);
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.getLoginItemSettings = () => ({ openAtLogin: false });
app.setLoginItemSettings = () => assert.fail('Facing must not change login items');
const { create, DAY } = require(path.join(sourceRoot, 'src/domain/lifecycle.cjs'));
const ids = ['facing-sunflower', 'facing-tulip', 'facing-rose'];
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
          ['sunflower', 'tulip', 'rose'][index],
          ['朝向一号', '朝向二号', '朝向三号'][index],
          now - 20 * DAY,
        );
        Object.assign(flower, {
          checked: now,
          lastSeen: now,
          growth: 20 * DAY,
          bloomed: now - 2 * DAY,
          together: 0,
        });
        return {
          id,
          flower,
          settings: { ...defaults },
          position: { x: 60 + index * 245, y: 80, width: 220, height: 341 },
          lastNote: now,
          clockQuestion: false,
        };
      }),
    }),
  );
}
let tray, menu, mainHandler, clockTick;
const checks = [],
  errors = [],
  measurements = {};
const CapturingTray = new Proxy(electron.Tray, {
  construct(Target, args) {
    tray = new Target(...args);
    return tray;
  },
});
const CapturingIPC = new Proxy(electron.ipcMain, {
  get(target, key) {
    if (key !== 'handle') return Reflect.get(target, key);
    return (channel, handler) => {
      if (channel === 'bloom') mainHandler = handler;
      return target.handle(channel, handler);
    };
  },
});
const intercepted = new Proxy(electron, {
  get(target, key) {
    if (key === 'Tray') return CapturingTray;
    if (key === 'ipcMain') return CapturingIPC;
    return Reflect.get(target, key);
  },
});
// Expose the real scheduled lifecycle callback only inside this disposable
// process, so a stage change can be exercised without a drag or a settings save.
const originalSetInterval = global.setInterval;
global.setInterval = function (callback, interval, ...args) {
  if (interval === 10000 && !clockTick) {
    clockTick = callback;
    global.setInterval = originalSetInterval;
  }
  return originalSetInterval(callback, interval, ...args);
};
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
        `!document.querySelector('#facing').disabled && document.querySelector('#settings-flower-section').dataset.flowerId===${JSON.stringify(id)}`,
      )),
    'choose ' + id,
  );
}
async function selectFacing(value) {
  await run(
    `(()=>{const input=document.querySelector('#facing');input.value=${JSON.stringify(value)};input.dispatchEvent(new Event('change',{bubbles:true}));})()`,
  );
  const id = (await call('state')).activeFlowerId;
  await until(() => record(id).settings.facing === value, 'save ' + value);
}
async function mirrored(win, expected) {
  await until(
    async () =>
      (await call('state', undefined, win)).mirrored === expected &&
      (await run(
        `new DOMMatrixReadOnly(getComputedStyle(document.querySelector('#plant')).transform).a===${expected ? -1 : 1}`,
        win,
      )),
    'resolved mirror ' + expected,
  );
}
async function screenshot(win, file) {
  fs.writeFileSync(
    path.join(output, file),
    (await win.webContents.capturePage(undefined, { stayHidden: true, stayAwake: true })).toPNG(),
  );
}
async function desktops() {
  await until(() => windows('desktop-flower').length === 3, 'three desktop windows');
  const result = new Map();
  for (const win of windows('desktop-flower')) {
    await until(
      async () => !win.webContents.isLoadingMainFrame() && (await run('!!window.bloom', win)),
      'desktop preload',
    );
    const current = await call('state', undefined, win);
    const entry = garden().flowers.find((flower) => flower.flower.name === current.flower.name);
    assert.ok(entry, 'Each desktop has its own plant');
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
async function moveTo(win, x, y) {
  await call('drag-start', undefined, win);
  win.setPosition(Math.round(x), Math.round(y));
  await call('drag-end', undefined, win);
}
async function shape(win) {
  return run(
    `(()=>{const canvas=document.querySelector('#plant'),pixels=canvas.getContext('2d').getImageData(0,0,canvas.width,canvas.height).data;let left=canvas.width,right=-1,top=canvas.height,bottom=-1;for(let y=0;y<canvas.height;y++)for(let x=0;x<canvas.width;x++)if(pixels[(y*canvas.width+x)*4+3]>12){left=Math.min(left,x);right=Math.max(right,x);top=Math.min(top,y);bottom=Math.max(bottom,y);}return{left:left/canvas.width,right:(right+1)/canvas.width,top:top/canvas.height,bottom:(bottom+1)/canvas.height};})()`,
    win,
  );
}
async function verifyMirroredInteraction(win) {
  await mirrored(win, true);
  const resting = await shape(win);
  const point = await run(
    `(()=>{const canvas=document.querySelector('#plant'),data=canvas.getContext('2d').getImageData(0,0,canvas.width,canvas.height).data;for(let y=0;y<canvas.height;y++)for(let x=0;x<canvas.width;x++){const mirror=canvas.width-1-x;if(data[(y*canvas.width+x)*4+3]>230&&data[(y*canvas.width+mirror)*4+3]<20)return{x,y,mirror};}return null;})()`,
    win,
  );
  assert.ok(point, 'The sunflower has an asymmetric opaque pixel for mirrored hit testing');
  async function click(pixelX) {
    await run(
      `(()=>{const canvas=document.querySelector('#plant'),rect=canvas.getBoundingClientRect();canvas.dispatchEvent(new MouseEvent('dblclick',{bubbles:true,button:0,clientX:rect.left+(${pixelX}+.5)*rect.width/canvas.width,clientY:rect.top+(${point.y}+.5)*rect.height/canvas.height}));})()`,
      win,
    );
  }
  await click(point.x);
  assert.equal(
    await run("document.querySelector('#note').classList.contains('shown')", win),
    false,
    'The transparent side of the mirrored drawing does not respond',
  );
  await click(point.mirror);
  await until(
    async () =>
      await run(
        "document.querySelector('#note').classList.contains('shown')&&!document.querySelector('#note-name').hidden&&!document.querySelector('#note-text').hidden",
        win,
      ),
    'mirrored pixel greeting',
  );
  const layout = await run(
    `(()=>{const note=document.querySelector('#note'),canvas=document.querySelector('#plant'),rect=canvas.getBoundingClientRect(),bubble=note.getBoundingClientRect();return{plantTransform:new DOMMatrixReadOnly(getComputedStyle(canvas).transform).a,noteTransform:new DOMMatrixReadOnly(getComputedStyle(note).transform).a,bodyTransform:new DOMMatrixReadOnly(getComputedStyle(document.body).transform).a,name:document.querySelector('#note-name').textContent,text:document.querySelector('#note-text').textContent,left:bubble.left,width:bubble.width,windowWidth:innerWidth,canvasLeft:rect.left,canvasWidth:rect.width};})()`,
    win,
  );
  const center = layout.canvasLeft + ((2 - resting.left - resting.right) / 2) * layout.canvasWidth;
  const expectedLeft = Math.max(
    4,
    Math.min(layout.windowWidth - layout.width - 4, center - layout.width / 2),
  );
  assert.equal(layout.plantTransform, -1);
  assert.equal(layout.noteTransform, 1);
  assert.equal(layout.bodyTransform, 1);
  assert.equal(layout.name, '朝向一号');
  assert.ok(layout.text.length > 0);
  assert.ok(Math.abs(layout.left - expectedLeft) <= 1, 'Bubble follows the mirrored plant center');
  await screenshot(win, '02-mirrored-greeting.png');
  pass(
    'Mirrored opaque pixels respond, transparent pixels do not, and bubble text stays upright',
    layout,
  );
}
async function lifecycle(desktop) {
  const first = desktop.get(ids[0]);
  const display = screen.getDisplayMatching(first.getBounds());
  const area = display.workArea;
  const width = first.getBounds().width;
  const left = area.x + area.width * 0.2 - width / 2;
  const right = area.x + area.width * 0.8 - width / 2;
  const center = area.x + area.width / 2 - width / 2;
  const y = area.y + 30;
  for (const id of ids) assert.equal(record(id).settings.facing, 'auto');
  const before = settings();
  await moveTo(first, left, y);
  await mirrored(first, false);
  await call('drag-start', undefined, first);
  first.setPosition(Math.round(right), Math.round(y));
  await delay(150);
  assert.equal((await call('state', undefined, first)).mirrored, false);
  await call('drag-end', undefined, first);
  await mirrored(first, true);
  await moveTo(first, center, y);
  await mirrored(first, true);
  await moveTo(first, left, y);
  await mirrored(first, false);
  await moveTo(first, center, y);
  await mirrored(first, false);
  pass(
    'Automatic facing follows the current display only after dragging ends and stays stable in the middle',
  );

  const front = desktop.get(ids[1]),
    nativeLeft = desktop.get(ids[2]);
  for (const x of [left, right]) {
    await moveTo(front, x, y);
    await mirrored(front, false);
    const current = await call('state', undefined, front);
    assert.equal(current.nativeFacing, 'front');
    assert.equal(current.facing, 'front');
  }
  await moveTo(nativeLeft, right, y);
  await mirrored(nativeLeft, false);
  assert.equal((await call('state', undefined, nativeLeft)).nativeFacing, 'left');
  await moveTo(nativeLeft, left, y);
  await mirrored(nativeLeft, true);
  pass('Front-facing tulip stays original, while the left-facing rose follows its own artwork');

  await moveTo(first, right, y);
  await mirrored(first, true);
  await until(() => mainHandler && clockTick, 'main lifecycle hooks');
  const live = await mainHandler({ sender: first.webContents }, 'state'),
    originalFlower = { ...live.flower };
  live.flower.growth = 0;
  delete live.flower.bloomed;
  clockTick();
  await mirrored(first, false);
  assert.equal((await call('state', undefined, first)).visualStage, 'seedling');
  Object.assign(live.flower, originalFlower);
  clockTick();
  await mirrored(first, true);
  assert.equal((await call('state', undefined, first)).visualStage, 'bloom');
  pass('The scheduled tick recalculates artwork direction when the stage changes without dragging');

  await choose(ids[0]);
  assert.deepEqual(
    await run("Array.from(document.querySelector('#facing').options, option=>option.value)"),
    ['auto', 'original', 'mirrored'],
    'The UI offers artwork-relative controls for every species',
  );
  await selectFacing('original');
  await mirrored(first, false);
  const original = await run(
    `(async()=>{const state=await window.bloom.call('state'),module=await import('../../rendering/plant-renderer.js');await module.ready;const current=document.querySelector('#plant'),copy=document.createElement('canvas');copy.width=current.width;copy.height=current.height;module.paint(copy,state.flower,state.settings.pot);async function hash(canvas){return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',canvas.getContext('2d').getImageData(0,0,canvas.width,canvas.height).data)),value=>value.toString(16).padStart(2,'0')).join('');}return{current:await hash(current),original:await hash(copy)};})()`,
    first,
  );
  assert.equal(
    original.current,
    original.original,
    'Orientation never changes the source painting',
  );
  await selectFacing('mirrored');
  await mirrored(first, true);
  await screenshot(first, '01-left-facing-sunflower.png');
  await verifyMirroredInteraction(first);
  await until(
    async () => !(await run("document.querySelector('#note').classList.contains('shown')", first)),
    'greeting returns to its resting painting before edge placement',
  );
  await selectFacing('auto');
  await moveTo(first, right, y);
  await mirrored(first, true);
  await moveTo(first, display.bounds.x + display.bounds.width + 50, y);
  await mirrored(first, true);
  await delay(200);
  const edgeShape = await shape(first);
  const bounds = first.getBounds();
  const visibleRight = bounds.x + (1 - edgeShape.left) * bounds.width;
  assert.ok(
    visibleRight <= display.bounds.x + display.bounds.width + 1,
    'Mirrored art stays inside the physical screen edge',
  );
  measurements.edge = { bounds, shape: edgeShape, visibleRight };
  await moveTo(first, center, y);
  await mirrored(first, true);
  pass('Mirroring preserves the painting and clamps its visible edge correctly');

  for (const [index, value] of ['auto', 'original', 'mirrored'].entries()) {
    await choose(ids[index]);
    await selectFacing(value);
    assert.equal(await run("document.querySelector('#facing').value"), value);
    const { facing: _facing, ...unchanged } = record(ids[index]).settings;
    const { facing: _prior, ...baseline } = before[ids[index]];
    assert.deepEqual(unchanged, baseline, 'All other preferences stay unchanged');
  }
  await mirrored(desktop.get(ids[1]), false);
  await mirrored(desktop.get(ids[2]), true);
  await run("document.querySelector('#facing').scrollIntoView({block:'center'})");
  await screenshot(menu, '03-facing-settings.png');
  const resolved = {};
  for (const id of ids) resolved[id] = (await call('state', undefined, desktop.get(id))).mirrored;
  fs.writeFileSync(
    restartFile,
    JSON.stringify({ profile, settings: settings(), resolved }, null, 2),
  );
  pass('Three independent direction modes are saved, including automatic middle-screen stability');
}
async function restored(desktop) {
  assert.deepEqual(settings(), previous.settings, 'All saved plant preferences survive restart');
  for (const id of ids) {
    await choose(id);
    assert.equal(
      await run("document.querySelector('#facing').value"),
      previous.settings[id].facing,
    );
    await mirrored(desktop.get(id), previous.resolved[id]);
  }
  pass('A separate process restores all three modes and resolved orientations');
}
app.whenReady().then(async () => {
  let failed = false;
  const watchdog = setTimeout(() => {
    console.error('Facing QA timed out');
    app.exit(1);
  }, 90000);
  try {
    await until(() => tray, 'tray');
    tray.emit('click');
    menu = await until(() => windows('garden-window')[0], 'settings window');
    await until(
      async () =>
        menu.isVisible() &&
        (await run(
          "!!document.querySelector('#facing')?.onchange && !!document.querySelector('#settings-flower-section').dataset.flowerId",
        )),
      'initialized facing controls',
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
