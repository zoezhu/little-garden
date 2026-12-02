const { qaDirectory } = require('../lib/release-paths.cjs');
// Run the actual picker and menu with a disposable garden, never the user's save.
// Usage: electron scripts/qa/pixel-picker-qa.cjs [--archive=/path/to/app.asar]
const electron = require('electron');
const { app, BrowserWindow, screen } = electron;
const fs = require('node:fs'),
  path = require('node:path'),
  os = require('node:os');
const assert = require('node:assert/strict'),
  Module = require('node:module');
const root = path.join(__dirname, '../..'),
  archiveArg = process.argv.find((arg) => arg.startsWith('--archive='));
const sourceRoot = archiveArg ? path.resolve(archiveArg.slice(10)) : root;
const catalog = require(path.join(sourceRoot, 'src/data/species.json'));
const { MAX_FLOWERS } = require(path.join(sourceRoot, 'src/domain/garden.cjs'));
const { DEFAULT_SETTINGS } = require(path.join(sourceRoot, 'src/domain/preferences.cjs'));
const { create } = require(path.join(sourceRoot, 'src/domain/lifecycle.cjs'));
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'bloom-pixel-picker-qa-'));
const out = qaDirectory(root, 'pixel-picker' + (archiveArg ? '-packaged' : ''));
const savePath = path.join(profile, 'garden.json'),
  now = Date.now();
const original = create('sunflower', 'QA 原来的小花', now - 86400000);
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
        top: false,
        pass: false,
        hidden: false,
        reminders: 0,
        quietStart: 22,
        quietEnd: 9,
        systemContext: false,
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
const checks = [],
  errors = [],
  measurements = {},
  saveDialogs = [];
const CapturingTray = new Proxy(electron.Tray, {
  construct(Target, args) {
    tray = new Target(...args);
    return tray;
  },
});
// Exercise the real card IPC, but cancel before opening a system dialog or writing a PNG.
const fakeDialog = new Proxy(electron.dialog, {
  get(target, key) {
    return key === 'showSaveDialog'
      ? async (...args) => {
          saveDialogs.push(args.at(-1));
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
app.on('web-contents-created', (_event, contents) =>
  contents.on('console-message', (event) => {
    if (event.level === 'error' || event.level === 3) errors.push(event.message);
  }),
);
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(predicate, label, timeout = 20000) {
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
    return Date.now() - since >= 350 && settingsWindow.getBounds();
  }, 'stable menu window');
}
async function page(name) {
  await run(`document.querySelector('[data-page="${name}"]').click()`);
  await delay(100);
  return settle();
}
async function noSentimentalCopy(label) {
  const text = await run(
    `(()=>{const values=[document.body.textContent];for(const e of document.querySelectorAll('*'))for(const a of ['aria-label','title','placeholder','alt'])if(e.hasAttribute(a))values.push(e.getAttribute(a));return values.join('\\n');})()`,
  );
  assert.doesNotMatch(text, /陪伴|相伴/, label + ' includes hidden DOM and accessibility labels');
}
async function capture(name) {
  app.focus({ steal: true });
  settingsWindow.show();
  settingsWindow.focus();
  await delay(150);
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
function withinWorkArea() {
  const b = settingsWindow.getBounds(),
    a = screen.getDisplayMatching(b).workArea;
  assert.ok(
    b.x >= a.x && b.y >= a.y && b.x + b.width <= a.x + a.width && b.y + b.height <= a.y + a.height,
    'menu fits screen work area',
  );
}
function saveDataURL(name, data) {
  fs.writeFileSync(path.join(out, name), Buffer.from(data.split(',')[1], 'base64'));
}

app.whenReady().then(async () => {
  let failed = false;
  const watchdog = setTimeout(() => {
    console.error('Pixel picker QA timed out');
    app.exit(1);
  }, 120000);
  try {
    await until(() => tray, 'tray');
    tray.emit('click');
    settingsWindow = await until(() => windows('garden-window')[0], 'menu window');
    await until(
      async () =>
        !settingsWindow.webContents.isLoadingMainFrame() &&
        (await run(
          `document.querySelectorAll("[data-kind]").length===${catalog.length} && !!document.querySelector("#add-flower").onclick`,
        )),
      'interactive menu',
    );
    await delay(250);
    await settle();
    const statusBounds = settingsWindow.getBounds();
    assert.equal(statusBounds.width, 600);
    assert.equal(statusBounds.height, 320);
    const flowerWindow = await until(() => windows('desktop-flower')[0], 'original desktop flower'),
      flowerBounds = flowerWindow.getBounds();
    await noSentimentalCopy('Status');
    await capture('01-status.png');
    measurements.status = {
      bounds: statusBounds,
      text: await run('document.querySelector("#status").textContent'),
    };
    pass(
      'Status and hidden menu copy omit the removed terms and retain the original window size',
      measurements.status,
    );

    await page('settings');
    await noSentimentalCopy('Settings');
    withinWorkArea();
    assert.ok(settingsWindow.getBounds().height > statusBounds.height);
    measurements.settings = settingsWindow.getBounds();
    assert.equal(
      await run('!!document.querySelector("[data-page=ending], #farewell, #goodbye")'),
      false,
    );
    await capture('02-settings.png');
    pass('Settings uses neutral copy and no longer exposes manual removal');

    const cardLabels = await run(
      `(async()=>{const labels=[],prototype=CanvasRenderingContext2D.prototype,original=prototype.fillText;prototype.fillText=function(text,...args){labels.push(String(text));return original.call(this,text,...args);};try{await document.querySelector('#memory').onclick();return labels;}finally{prototype.fillText=original;}})()`,
    );
    assert.equal(saveDialogs.length, 1);
    assert.equal(saveDialogs[0].defaultPath, original.name + '-生长记录.png');
    assert.ok(cardLabels.length >= 4);
    assert.ok(cardLabels.includes(original.name));
    assert.doesNotMatch(cardLabels.join('\n'), /陪伴|相伴/);
    measurements.cardLabels = cardLabels;
    pass(
      'The rendered memory card omits removed wording, with native saving safely canceled',
      cardLabels,
    );

    await page('status');
    assert.equal(settingsWindow.getBounds().height, statusBounds.height);
    await run('document.querySelector("#add-flower").click()');
    await settle();
    await noSentimentalCopy('Additional planting');
    assert.equal(await run('document.querySelector("#planting h2").textContent'), '选一株来种吧');
    assert.ok(settingsWindow.getBounds().height > statusBounds.height);
    withinWorkArea();
    measurements.picker = settingsWindow.getBounds();
    const pixelMetrics = await run(
      `Array.from(document.querySelectorAll('[data-kind]'),button=>{const c=button.querySelector('canvas'),p=c.getContext('2d').getImageData(0,0,c.width,c.height).data,colors=new Set(),alphas=new Set();let opaque=0;const runs=[];for(let y=0;y<c.height;y++){let last='',length=0;for(let x=0;x<c.width;x++){const i=(y*c.width+x)*4,color=Array.from(p.subarray(i,i+4)).join(',');alphas.add(p[i+3]);if(p[i+3]){opaque++;colors.add(Array.from(p.subarray(i,i+3)).join(','));}if(color===last)length++;else{if(last&&!last.endsWith(',0'))runs.push(length);last=color;length=1;}}if(last&&!last.endsWith(',0'))runs.push(length);}return {kind:button.dataset.kind,width:c.width,height:c.height,colors:colors.size,alphas:[...alphas],opaque,minRun:Math.min(...runs),runs:[...new Set(runs)].sort((a,b)=>a-b)};})`,
    );
    assert.deepEqual(
      pixelMetrics.map((m) => m.kind),
      catalog.map((k) => k.id),
    );
    for (const m of pixelMetrics) {
      assert.ok(m.opaque > 100, m.kind + ' has art');
      assert.ok(m.colors >= 4 && m.colors <= 32, m.kind + ' uses a small flat palette');
      assert.deepEqual(
        m.alphas.sort((a, b) => a - b),
        [0, 255],
        m.kind + ' has crisp edges',
      );
      assert.ok(m.minRun >= 2, m.kind + ' has visible pixel blocks');
    }
    measurements.pixelMetrics = pixelMetrics;
    await capture('04-picker-top.png');
    const contact = await run(
      `(()=>{const cards=[...document.querySelectorAll('[data-kind]')],c=document.createElement('canvas');c.width=960;c.height=70+Math.ceil(cards.length/3)*294;const g=c.getContext('2d');g.fillStyle='#f7f5ed';g.fillRect(0,0,c.width,c.height);g.fillStyle='#3d493d';g.font='26px sans-serif';g.fillText(document.querySelector('#planting h2').textContent,32,44);g.imageSmoothingEnabled=false;cards.forEach((b,i)=>{const x=24+(i%3)*312,y=70+Math.floor(i/3)*294;g.fillStyle=b.classList.contains('selected')?'#e8eddf':'#fcfbf6';g.fillRect(x,y,288,276);const art=b.querySelector('canvas');g.drawImage(art,x+72,y+12,144,160);g.textAlign='center';g.fillStyle='#3d493d';g.font='20px sans-serif';g.fillText(b.querySelector('b').textContent,x+144,y+206);g.fillStyle='#87917d';g.font='15px sans-serif';g.fillText(b.querySelector('small').textContent,x+144,y+234);g.fillText(b.querySelector('.species-timing').textContent,x+144,y+258);});return c.toDataURL('image/png');})()`,
    );
    saveDataURL('05-species-contact.png', contact);
    pass(
      'All catalog picker illustrations use finite flat colors and crisp pixel blocks',
      pixelMetrics.map(({ kind, colors, minRun }) => ({ kind, colors, minRun })),
    );

    for (const kind of catalog) {
      await run(
        `document.querySelector('#category-${kind.category === 'crop' ? 'crop' : 'flower'}').click();document.querySelector('[data-kind="${kind.id}"]').click()`,
      );
      assert.equal(
        await run('document.querySelector("[data-kind].selected").dataset.kind'),
        kind.id,
      );
    }
    await run(
      'document.querySelector("#name").value="新花草稿";document.querySelector("#category-flower").click();document.querySelector("[data-kind=rose]").click();document.querySelector("[data-pot=black]").click();document.querySelector("#plant").scrollIntoView({block:"center"})',
    );
    await settle();
    const draftBounds = settingsWindow.getBounds(),
      scrollBefore = await run('document.querySelector("main").scrollTop');
    await call('settings-save', {});
    await settle();
    assert.deepEqual(settingsWindow.getBounds(), draftBounds);
    assert.equal(await run('document.querySelector("main").scrollTop'), scrollBefore);
    assert.equal(await run('document.querySelector("#name").value'), '新花草稿');
    assert.equal(await run('document.querySelector("[data-kind].selected").dataset.kind'), 'rose');
    assert.equal(await run('document.querySelector("[data-pot].selected").dataset.pot'), 'black');
    assert.equal((await call('state')).settings.pot, 'cream');
    await run('document.querySelector("#cancel-plant").click()');
    await settle();
    assert.equal(settingsWindow.getBounds().height, statusBounds.height);
    assert.equal((await call('state')).flowers.length, 1);
    pass(
      'Species selection, name and pot drafts survive state updates; cancel restores status without altering the original plant',
    );

    for (const kind of ['rose', 'cosmos', 'oxalis-triangularis', 'mimosa-pudica'].slice(
      0,
      MAX_FLOWERS - 1,
    )) {
      const count = (await call('state')).flowers.length;
      await run(
        `document.querySelector('#add-flower').click();document.querySelector('[data-kind="${kind}"]').click();document.querySelector('#name').value='QA 花株 ${count + 1}';document.querySelector('#plant').click()`,
      );
      await until(async () => {
        const s = await call('state');
        return s.flowers.length === count + 1 && s.flower.kind === kind;
      }, 'additional ' + kind);
      await settle();
    }
    assert.equal(windows('desktop-flower').length, MAX_FLOWERS);
    assert.equal((await call('state')).plantingUnitCount, MAX_FLOWERS);
    assert.equal((await call('state')).canPlant, false);
    assert.equal(await run('document.querySelector("#add-flower").disabled'), false);
    const beforeBrowsing = await call('state');
    await run(
      `document.querySelector('#add-flower').click();document.querySelector('#category-crop').click();document.querySelector('[data-kind="corn"]').click();document.querySelector('[data-pot="black"]').click();document.querySelector('#name').value='满额浏览草稿';`,
    );
    await settle();
    assert.equal(await run('document.querySelector("#planting").hidden'), false);
    assert.equal(await run('document.querySelector("[data-kind].selected").dataset.kind'), 'corn');
    assert.equal(await run('document.querySelector("#plant").disabled'), true);
    assert.match(
      await run('document.querySelector("#planting-capacity-note").textContent'),
      new RegExp(`名额已满.*${MAX_FLOWERS}/${MAX_FLOWERS}`),
    );
    await run(
      `document.querySelector('#plant').click();document.querySelector('#cancel-plant').click()`,
    );
    await settle();
    const afterBrowsing = await call('state');
    assert.equal(afterBrowsing.plantingUnitCount, MAX_FLOWERS);
    assert.equal(afterBrowsing.activeFlowerId, beforeBrowsing.activeFlowerId);
    assert.equal(afterBrowsing.flower.kind, beforeBrowsing.flower.kind);
    assert.equal(afterBrowsing.flower.name, beforeBrowsing.flower.name);
    assert.deepEqual(afterBrowsing.settings, beforeBrowsing.settings);
    assert.equal(await run('document.querySelector("#planting").hidden'), true);
    assert.equal(settingsWindow.getBounds().height, statusBounds.height);
    pass(
      'Full-capacity browsing exposes crops and the limit, blocks planting, and cancels cleanly',
    );
    assert.ok(
      await run(
        `(async()=>{try{await window.bloom.call('plant',{kind:'hydrangea'});return false;}catch{return true;}})()`,
      ),
    );
    await noSentimentalCopy('Full garden');
    assert.deepEqual(flowerWindow.getBounds(), flowerBounds);
    const saved = JSON.parse(fs.readFileSync(savePath)),
      record = saved.flowers.find((r) => r.id === 'original');
    assert.equal(saved.flowers.length, MAX_FLOWERS);
    assert.deepEqual(record.settings, fixture.flowers[0].settings);
    assert.equal(record.flower.name, original.name);
    pass(
      `Planting from the actual picker creates independent flowers and enforces ${MAX_FLOWERS} planting units`,
    );

    // Cold empty-garden behavior is covered by garden-startup-qa --empty.
    // This populated profile must retain its plants now that removal is retired.
    assert.equal((await call('state')).flowers.length, MAX_FLOWERS);
    assert.equal(errors.length, 0, errors.join('\n'));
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
