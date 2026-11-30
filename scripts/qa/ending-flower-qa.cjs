const { qaDirectory } = require('../lib/release-paths.cjs');
// Exercise the real ending page and IPC using only a disposable three-plant garden.
// electron scripts/qa/ending-flower-qa.cjs [--archive=/absolute/app.asar]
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
const catalog = require(path.join(sourceRoot, 'src/data/species.json'));
const { DEFAULT_SETTINGS } = require(path.join(sourceRoot, 'src/domain/preferences.cjs'));
const out = qaDirectory(root, 'ending-flower' + (archiveArg ? '-packaged' : ''));
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'bloom-ending-flower-qa-'));
assert.ok(
  profile.startsWith(path.join(os.tmpdir(), 'bloom-ending-flower-qa-')),
  'Never load the real garden',
);
fs.mkdirSync(out, { recursive: true });
app.setPath('userData', profile);
app.commandLine.appendSwitch('disable-renderer-backgrounding');
const savePath = path.join(profile, 'garden.json'),
  DAY = 86400000,
  now = Date.now();
const ids = ['ending-sunflower', 'ending-tulip', 'ending-daisy'];
const defaults = {
  ...DEFAULT_SETTINGS,
  size: 160,
  top: false,
  reminders: 0,
};
const fixture = ids.map((id, i) => ({
  id,
  flower: {
    kind: ['sunflower', 'tulip', 'daisy'][i],
    name: ['小芽', '小芽', '雏雏'][i],
    naming: { assigned: true, changes: 0 },
    planted: now - DAY * 2 + i * 1000,
    checked: now,
    lastSeen: now,
    growth: DAY * 2,
    wilt: 0,
    together: 0,
    dead: false,
    bloomed: null,
  },
  settings: { ...defaults, pot: ['soil', 'cream', 'clay'][i] },
  position: { x: 160 + i * 240, y: 180, width: 160, height: 248 },
  lastNote: now,
  clockQuestion: false,
}));
fs.writeFileSync(
  savePath,
  JSON.stringify({ version: 2, activeFlowerId: ids[0], settings: defaults, flowers: fixture }),
);
// Native save destinations and login settings are always isolated from the user.
const loginWrites = [],
  dialogCalls = [],
  ipcCalls = [],
  dialogPlans = [];
let tray, settingsWindow;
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
      ? async (_window, options) => {
          const plan = dialogPlans.shift();
          assert.ok(plan, 'Every native save dialog is explicitly stubbed');
          dialogCalls.push(options);
          return plan.promise || plan.result;
        }
      : Reflect.get(target, key);
  },
});
const fakeIpcMain = new Proxy(electron.ipcMain, {
  get(target, key) {
    return key === 'handle'
      ? (channel, listener) =>
          target.handle(channel, async (event, action, data) => {
            if (['card', 'farewell', 'export'].includes(action))
              ipcCalls.push({
                action,
                flowerId: data?.flowerId,
                imageLength: data?.image?.length,
                imagePrefix: data?.image?.slice(0, 22),
              });
            return listener(event, action, data);
          })
      : Reflect.get(target, key);
  },
});
const intercepted = new Proxy(electron, {
  get(target, key) {
    return key === 'Tray'
      ? CapturingTray
      : key === 'dialog'
        ? fakeDialog
        : key === 'ipcMain'
          ? fakeIpcMain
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
async function run(script) {
  return settingsWindow.webContents.executeJavaScript(script);
}
async function call(action, data) {
  return run(`window.bloom.call(${JSON.stringify(action)},${JSON.stringify(data)})`);
}
async function rejection(action, data) {
  return run(
    `(async()=>{try{await window.bloom.call(${JSON.stringify(action)},${JSON.stringify(data)});return null;}catch(error){return error.message;}})()`,
  );
}
function garden() {
  return JSON.parse(fs.readFileSync(savePath, 'utf8'));
}
function livingIds() {
  return garden().flowers.map((f) => f.id);
}
function entry(id) {
  return garden().book.entries.find((e) => e.id === id);
}
function pass(label, details) {
  checks.push({ label, details });
  console.log('PASS ' + label + (details ? ' ' + JSON.stringify(details) : ''));
}
async function settle() {
  let prior = '',
    since = Date.now();
  return until(() => {
    const value = JSON.stringify(settingsWindow.getBounds());
    if (value !== prior) {
      prior = value;
      since = Date.now();
    }
    return Date.now() - since >= 180 && settingsWindow.getBounds();
  }, 'stable menu size');
}
async function click(selector) {
  assert.ok(
    await run(`!!document.querySelector(${JSON.stringify(selector)})`),
    'Control exists: ' + selector,
  );
  await run(`document.querySelector(${JSON.stringify(selector)}).click()`);
  await delay(80);
}
async function page(name) {
  await click(`[data-page="${name}"]`);
  await settle();
}
async function choose(id) {
  await page('ending');
  await click(`#ending-flower-switcher [data-flower-id="${id}"]`);
  await until(
    async () =>
      (await call('state')).activeFlowerId === id &&
      (await run(
        `document.querySelector('#ending').dataset.flowerId===${JSON.stringify(id)} && document.querySelector('#ending-flower-switcher [aria-pressed="true"]')?.dataset.flowerId===${JSON.stringify(id)}`,
      )),
    'ending selection ' + id,
  );
  assert.equal(
    await run(`document.querySelector('[data-page="ending"]').getAttribute('aria-pressed')`),
    'true',
    'Switching plants keeps the ending page open',
  );
  await settle();
}
async function capture(name) {
  app.focus({ steal: true });
  settingsWindow.show();
  settingsWindow.focus();
  await delay(120);
  fs.writeFileSync(path.join(out, name), (await settingsWindow.webContents.capturePage()).toPNG());
}
function cancelDialog() {
  dialogPlans.push({ result: { canceled: true } });
}
function saveDialog(filePath) {
  assert.ok(filePath.startsWith(profile + path.sep));
  dialogPlans.push({ result: { canceled: false, filePath } });
}
function delayedDialog() {
  let resolve;
  const promise = new Promise((r) => (resolve = r));
  dialogPlans.push({ promise });
  return resolve;
}
function calls(action) {
  return ipcCalls.filter((c) => c.action === action);
}
async function exportPlantIdentities() {
  const longName = '一二三四五六七八九十甲乙',
    kinds = [
      'oxalis-triangularis',
      'convallaria-majalis',
      'albuca-spiralis',
      'lithops-lesliei',
      'mimosa-pudica',
    ];
  measurements.cardExports = [];
  for (const id of kinds) {
    const kind = catalog.find((value) => value.id === id);
    assert.ok(kind, id + ' is registered');
    const state = await call('plant', { kind: id, name: longName, pot: 'soil' }),
      flowerId = state.activeFlowerId,
      file = path.join(profile, id + '-record.png');
    assert.equal(state.flower.kind, id);
    assert.equal(state.flower.name, longName);
    await choose(flowerId);
    saveDialog(file);
    // Observe the actual card draw calls while saving a real PNG through IPC.
    // The observer is scoped to the export canvas and restored after each save.
    const rows = await run(`(async()=>{
      const proto=CanvasRenderingContext2D.prototype,original=proto.fillText,rows=[];
      proto.fillText=function(value,x,y,...args){
        if(this.canvas.width===1000&&this.canvas.height===1400){
          const text=String(value),m=this.measureText(text);
          rows.push({text,x,y,width:m.width,maxWidth:args[0]??null,
            left:x-m.width/2,right:x+m.width/2,
            top:y-m.actualBoundingBoxAscent,bottom:y+m.actualBoundingBoxDescent});
        }
        return original.call(this,value,x,y,...args);
      };
      try{await document.querySelector('#memory').onclick();return rows;}
      finally{proto.fillText=original;}
    })()`);
    assert.equal(calls('card').at(-1).flowerId, flowerId, 'Image uses the selected stable ID');
    assert.ok(fs.existsSync(file), 'Image was written through the real save handler');
    assert.equal(rows[0].text, longName, 'Twelve-character custom name remains complete');
    assert.equal(rows[1].text, kind.name + ' · ' + kind.botany.taxon);
    for (const [index, row] of rows.entries()) {
      assert.ok(row.left >= 50 && row.right <= 950, id + ' text fits within card margins');
      assert.ok(row.top >= 0 && row.bottom <= 1400, id + ' text fits vertically');
      if (row.maxWidth !== null)
        assert.ok(row.width <= row.maxWidth, id + ' text is neither clipped nor compressed');
      if (index) assert.ok(row.top > rows[index - 1].bottom, id + ' text rows do not overlap');
    }
    const png = fs.readFileSync(file),
      decoded = electron.nativeImage.createFromBuffer(png);
    assert.equal(decoded.isEmpty(), false);
    assert.deepEqual(decoded.getSize(), { width: 1000, height: 1400 });
    const bitmap = decoded.getBitmap();
    let plantPixels = 0;
    for (let y = 130; y < 910; y++)
      for (let x = 200; x < 800; x++) {
        const offset = (y * 1000 + x) * 4;
        if ([0, 1, 2].some((channel) => Math.abs(bitmap[offset + channel] - bitmap[channel]) > 10))
          plantPixels++;
      }
    assert.ok(plantPixels > 100, id + ' card includes the rendered plant');
    fs.copyFileSync(file, path.join(out, path.basename(file)));
    measurements.cardExports.push({
      kind: id,
      flowerId,
      file: path.basename(file),
      plantPixels,
      rows,
    });
    await call('farewell', { flowerId });
    assert.deepEqual(
      livingIds(),
      [ids[2]],
      'Exporting and cleaning up preserves the original flower',
    );
    pass(
      kind.name + ': exported PNG retains its full custom name, species, taxon and visible artwork',
    );
  }
  assert.equal(dialogPlans.length, 0);
  assert.equal(loginWrites.length, 0);
  assert.equal(errors.length, 0, errors.join('\n'));
}
async function confirmTarget(id) {
  await choose(id);
  await click('#farewell');
  assert.equal(await run(`document.querySelector('#goodbye').open`), true);
  assert.ok(
    (await run(`document.querySelector('#goodbye h2').textContent`)).includes(
      fixture.find((f) => f.id === id).flower.name,
    ),
    'Confirmation names the flower to remove',
  );
}
async function checkActive(id) {
  await until(async () => (await call('state')).activeFlowerId === id, 'active flower ' + id);
}
async function lifecycle() {
  await page('ending');
  const choices = await run(
    `Array.from(document.querySelectorAll('#ending-flower-switcher button')).map(b=>({id:b.dataset.flowerId,label:b.textContent}))`,
  );
  assert.equal(choices.length, 3);
  assert.deepEqual(
    choices.map((c) => c.id),
    ids,
  );
  assert.match(choices[0].label, /小芽.*第\s*1\s*株/);
  assert.match(choices[1].label, /小芽.*第\s*2\s*株/);
  assert.notEqual(choices[0].label, choices[1].label, 'Equal names remain distinguishable');
  for (const [i, species] of ['向日葵', '郁金香', '雏菊'].entries()) {
    await choose(ids[i]);
    assert.equal(
      await run(`document.querySelector('#ending-flower-name').textContent`),
      fixture[i].flower.name,
    );
    assert.ok(
      (await run(`document.querySelector('#ending-flower-species').textContent`)).includes(species),
      'Ending page identifies the selected species',
    );
  }
  measurements.colors = await run(
    `Object.fromEntries(['status','book','settings','ending'].map(page=>{const style=getComputedStyle(document.querySelector('[data-page="'+page+'"]'));return[page,{color:style.color,opacity:Number(style.opacity)}];}))`,
  );
  assert.equal(
    measurements.colors.ending.color,
    measurements.colors.book.color,
    'Ending uses the same gray-green navigation color',
  );
  assert.ok(
    measurements.colors.ending.opacity < measurements.colors.book.opacity,
    'Ending is visually softer than the other navigation items',
  );
  await choose(ids[1]);
  await capture('01-selected-tulip.png');
  const bounds = settingsWindow.getBounds(),
    area = screen.getDisplayMatching(bounds).workArea;
  assert.ok(
    bounds.x >= area.x &&
      bounds.y >= area.y &&
      bounds.x + bounds.width <= area.x + area.width &&
      bounds.y + bounds.height <= area.y + area.height,
    'Ending window fits the screen',
  );
  pass(
    'Three flowers are selectable without leaving the ending page; duplicate names are numbered and each selected name/species is visible',
    choices,
  );

  const before = livingIds();
  cancelDialog();
  await click('#memory');
  await until(() => calls('card').length === 1, 'standalone image request');
  assert.equal(calls('card')[0].flowerId, ids[1]);
  assert.equal(calls('card')[0].imagePrefix, 'data:image/png;base64,');
  assert.ok(calls('card')[0].imageLength > 1000);
  assert.deepEqual(livingIds(), before, 'Canceling a standalone image save changes no plant');
  assert.match(
    await run(`document.querySelector('#export').textContent`),
    /全部/,
    'Export clearly describes its whole-garden scope',
  );
  const exportPath = path.join(profile, 'all-plants.json');
  saveDialog(exportPath);
  await click('#export');
  await until(() => fs.existsSync(exportPath), 'isolated all-garden export');
  assert.deepEqual(
    JSON.parse(fs.readFileSync(exportPath)).flowers.map((f) => f.id),
    ids,
    'All plants remain in an exported full save',
  );
  pass(
    'Image saving sends the selected explicit ID, canceling is harmless, and the clearly labeled full-save export includes all plants',
  );

  const dialogsBeforeInvalid = dialogCalls.length,
    beforeInvalid = garden().flowers.map((r) => ({
      id: r.id,
      flower: r.flower,
      settings: r.settings,
    }));
  for (const action of ['card', 'farewell'])
    for (const flowerId of ['missing-flower', '', null])
      assert.ok(
        await rejection(action, { flowerId, image: 'data:image/png;base64,AA==' }),
        'Invalid explicit ' + action + ' target is rejected',
      );
  assert.equal(
    dialogCalls.length,
    dialogsBeforeInvalid,
    'Invalid targets fail before any native save dialog',
  );
  assert.deepEqual(
    garden().flowers.map((r) => ({ id: r.id, flower: r.flower, settings: r.settings })),
    beforeInvalid,
    'Invalid targets do not alter any flower',
  );
  pass('Invalid target IDs cannot save or remove whichever flower happens to be active');

  await confirmTarget(ids[0]);
  const confirmation = await run(`document.querySelector('#goodbye h2').textContent`);
  await call('select-flower', ids[2]);
  await checkActive(ids[2]);
  assert.equal(
    await run(`document.querySelector('#goodbye h2').textContent`),
    confirmation,
    'A selection update never changes the pending confirmation target',
  );
  await click('#stay');
  assert.equal(await run(`document.querySelector('#goodbye').open`), false);
  assert.deepEqual(livingIds(), ids);
  await confirmTarget(ids[1]);
  await capture('02-confirmation-target.png');
  await call('select-flower', ids[2]);
  await checkActive(ids[2]);
  await click('#leave');
  await until(() => !livingIds().includes(ids[1]), 'direct removal of confirmed tulip');
  assert.deepEqual(
    livingIds(),
    [ids[0], ids[2]],
    'Direct removal keeps the new active flower and the other flower',
  );
  assert.equal(calls('farewell').at(-1).flowerId, ids[1]);
  assert.equal(entry(ids[1]).active, false);
  assert.equal(entry(ids[1]).name, '小芽');
  pass(
    'Confirmation freezes the named flower; cancel preserves all plants and direct removal still targets that flower after active selection changes',
  );

  await confirmTarget(ids[0]);
  const cardCount = calls('card').length,
    removeCount = calls('farewell').length,
    dialogCount = dialogCalls.length;
  const releaseCanceled = delayedDialog();
  await click('#saveLeave');
  await until(
    () => dialogCalls.length === dialogCount + 1 && calls('card').length === cardCount + 1,
    'pending image before removal',
  );
  assert.equal(calls('card').at(-1).flowerId, ids[0]);
  await call('select-flower', ids[2]);
  await checkActive(ids[2]);
  releaseCanceled({ canceled: true });
  await until(
    async () => await run(`!document.querySelector('#saveLeave').disabled`),
    'cancelled save settles',
  );
  assert.equal(calls('farewell').length, removeCount, 'Canceling save never calls remove');
  assert.deepEqual(livingIds(), [ids[0], ids[2]]);
  assert.equal(
    await run(`document.querySelector('#goodbye').open`),
    true,
    'Canceled save keeps the explicit removal choice available',
  );
  await click('#stay');
  pass('Canceling Save and remove after an active-flower change leaves every plant intact');

  await confirmTarget(ids[0]);
  const successPath = path.join(profile, 'confirmed-sunflower.png'),
    successDialogs = dialogCalls.length;
  const releaseSaved = delayedDialog();
  await click('#saveLeave');
  await until(() => dialogCalls.length === successDialogs + 1, 'pending successful save');
  assert.equal(calls('card').at(-1).flowerId, ids[0]);
  await call('select-flower', ids[2]);
  await checkActive(ids[2]);
  releaseSaved({ canceled: false, filePath: successPath });
  await until(
    () => fs.existsSync(successPath) && !livingIds().includes(ids[0]),
    'save then remove original sunflower',
  );
  const png = fs.readFileSync(successPath);
  assert.equal(png.subarray(1, 4).toString(), 'PNG');
  assert.equal(png.readUInt32BE(16), 1000);
  assert.equal(png.readUInt32BE(20), 1400);
  assert.equal(calls('farewell').at(-1).flowerId, ids[0]);
  assert.deepEqual(livingIds(), [ids[2]], 'The flower selected during save remains alive');
  assert.equal(entry(ids[0]).active, false);
  assert.equal(entry(ids[1]).active, false);
  assert.equal(entry(ids[2]).active, true);
  const final = garden().flowers[0];
  assert.equal(final.flower.name, fixture[2].flower.name);
  assert.deepEqual(final.settings, fixture[2].settings);
  assert.deepEqual(final.flower.naming, fixture[2].flower.naming);
  await page('ending');
  await capture('03-one-flower-remains.png');
  pass(
    'Save and remove waits for a real PNG write and removes the original target even when selection changes during the native save dialog',
  );
  assert.equal(dialogPlans.length, 0);
  assert.equal(loginWrites.length, 0);
  assert.equal(errors.length, 0, errors.join('\n'));
  measurements.ipcCalls = ipcCalls;
  measurements.dialogCalls = dialogCalls;
  measurements.finalIds = livingIds();
}
app.whenReady().then(async () => {
  let failed = false;
  const watchdog = setTimeout(() => {
    console.error('Ending flower QA timed out');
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
          `!!document.querySelector('#ending-flower-switcher') && !!document.querySelector('[data-page="ending"]')?.onclick && !!document.querySelector('#saveLeave').onclick`,
        )),
      'interactive ending page',
    );
    await delay(180);
    await settle();
    await lifecycle();
    await exportPlantIdentities();
  } catch (error) {
    failed = true;
    errors.push(error.stack || String(error));
    console.error(error);
  } finally {
    fs.writeFileSync(
      path.join(out, 'report.json'),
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
