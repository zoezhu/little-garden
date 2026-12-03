const { qaDirectory } = require('../lib/release-paths.cjs');
// Exercise the real picker, IPC and mixed garden using only a disposable profile.
const electron = require('electron');
const { app, BrowserWindow } = electron;
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');
const root = path.join(__dirname, '../..');
const archive = process.argv.find((arg) => arg.startsWith('--archive='));
const sourceRoot = archive ? path.resolve(archive.slice(10)) : root;
const catalog = require(path.join(sourceRoot, 'src/data/species.json'));
const flowers = catalog.filter(({ category }) => category !== 'crop');
const crops = catalog.filter(({ category }) => category === 'crop');
const newCropIds = ['pineapple', 'cape-gooseberry', 'blueberry', 'red-okra', 'coffee'];
const { create, DAY } = require(path.join(sourceRoot, 'src/domain/lifecycle.cjs'));
const { normalizeGarden, MAX_FLOWERS } = require(path.join(sourceRoot, 'src/domain/garden.cjs'));
const { DEFAULT_SETTINGS } = require(path.join(sourceRoot, 'src/domain/preferences.cjs'));
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'little-garden-crop-picker-'));
const out = qaDirectory(root, archive ? 'crop-picker-packaged' : 'crop-picker');
const savePath = path.join(profile, 'garden.json');
const now = Date.now();
const records = ['sunflower', 'coffee', 'blueberry'].map((kind, index) => ({
  id: `original-${kind}`,
  flower: {
    ...create(kind, `QA ${catalog.find(({ id }) => id === kind).name}`, now - 100 * DAY),
    checked: now,
    lastSeen: now,
    bloomed: now - 12 * DAY,
    growth: catalog.find((species) => species.id === kind).days * DAY,
  },
  settings: { ...DEFAULT_SETTINGS, pot: 'soil', reminders: 0, systemContext: false, top: true },
  lastNote: now,
  position: { x: 150 + index * 300, y: 300, width: 220, height: 341 },
}));
app.setPath('userData', profile);
app.commandLine.appendSwitch('disable-renderer-backgrounding');
fs.mkdirSync(out, { recursive: true });
fs.writeFileSync(savePath, JSON.stringify(normalizeGarden({ flowers: records }, DEFAULT_SETTINGS)));
let tray, settings;
const checks = [],
  errors = [];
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
app.on('web-contents-created', (_event, contents) => {
  contents.on('console-message', (event) => {
    if (event.level === 'error' || event.level === 3) errors.push(event.message);
  });
});
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(predicate, label, timeout = 30000) {
  const started = Date.now();
  while (Date.now() - started < timeout) {
    const value = await predicate();
    if (value) return value;
    await delay(75);
  }
  throw Error(label + ' timed out');
}
const windows = (page) =>
  BrowserWindow.getAllWindows().filter(
    (win) => !win.isDestroyed() && win.webContents.getURL().includes(`/${page}.html`),
  );
const run = (script, win = settings) => win.webContents.executeJavaScript(script);
const call = (action, data, win = settings) =>
  run(`window.bloom.call(${JSON.stringify(action)},${JSON.stringify(data)})`, win);
function pass(label) {
  checks.push(label);
  console.log('PASS ' + label);
}
async function capture(name, win = settings) {
  let bounds = '',
    stableSince = Date.now();
  await until(() => {
    const current = JSON.stringify(win.getBounds());
    if (current !== bounds) {
      bounds = current;
      stableSince = Date.now();
    }
    return Date.now() - stableSince >= 250;
  }, 'stable screenshot bounds');
  let timer;
  try {
    const image = await Promise.race([
      win.webContents.capturePage(undefined, { stayHidden: true, stayAwake: true }),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(Error('capture timeout')), 12000);
      }),
    ]);
    fs.writeFileSync(path.join(out, name), image.toPNG());
  } finally {
    clearTimeout(timer);
  }
}
async function selection() {
  return run(`({
    category:document.querySelector('[data-category][aria-selected="true"]').dataset.category,
    visible:[...document.querySelectorAll('[data-kind]')].filter(b=>!b.hidden).map(b=>b.dataset.kind),
    selected:document.querySelector('[data-kind].selected:not([hidden])')?.dataset.kind,
    panel:document.querySelector('#species-panel').getAttribute('aria-labelledby'),
    focused:document.activeElement?.dataset.category,
    disabled:document.querySelector('#plant').disabled
  })`);
}
async function plant(kind) {
  const category = catalog.find((entry) => entry.id === kind).category || 'flower';
  await run(`document.querySelector('#add-flower').click();
    document.querySelector('[data-category="${category}"]').click();
    document.querySelector('[data-kind="${kind}"]').click();
    document.querySelector('#plant').click();`);
  return until(async () => {
    const state = await call('state');
    return state.flower?.kind === kind && !state.activeFlowerId.startsWith('original-') && state;
  }, kind + ' planted');
}
async function desktopEntries(count) {
  const wins = await until(
    () => windows('desktop-flower').length === count && windows('desktop-flower'),
    `${count} desktop windows`,
  );
  const entries = [];
  for (const win of wins) {
    await until(
      async () => !win.webContents.isLoadingMainFrame() && (await run('!!window.bloom', win)),
      'desktop preload',
    );
    const state = await until(async () => {
      const state = await call('state', undefined, win);
      return state.rootBounds && state;
    }, 'desktop root bounds');
    entries.push({ win, state });
  }
  return entries;
}
function rootPoint(entry) {
  const b = entry.win.getBounds(),
    r = entry.state.rootBounds;
  return {
    x: b.x + ((r.left + r.right) * b.width) / 2,
    y: b.y + 35 + ((r.top + r.bottom) * (b.height - 35)) / 2,
  };
}
async function mergeOriginals() {
  const entries = await desktopEntries(MAX_FLOWERS);
  const source = entries.find(({ state }) => state.recordId === 'original-coffee');
  const target = entries.find(({ state }) => state.recordId === 'original-sunflower');
  const a = rootPoint(source),
    b = rootPoint(target),
    bounds = source.win.getBounds();
  source.win.setPosition(Math.round(bounds.x + b.x - a.x), Math.round(bounds.y + b.y - a.y));
  await call('drag-start', undefined, source.win);
  await call('drag', undefined, source.win);
  await delay(100);
  assert.equal(await run('document.querySelector("#co-plant-hint").hidden', source.win), false);
  void call('drag-end', undefined, source.win).catch(() => {});
  const merged = (await desktopEntries(MAX_FLOWERS - 1)).find(({ state }) =>
    state.cluster?.memberIds.includes('original-coffee'),
  );
  assert.deepEqual(merged.state.cluster.memberIds.slice().sort(), [
    'original-coffee',
    'original-sunflower',
  ]);
  return merged;
}

app.whenReady().then(async () => {
  let failed = false;
  const watchdog = setTimeout(() => app.exit(1), 120000);
  try {
    assert.equal(MAX_FLOWERS, 5, 'flowers and crops share five planting slots');
    await until(() => tray, 'tray');
    tray.emit('click');
    settings = await until(() => windows('garden-window')[0], 'settings window');
    await until(
      async () =>
        !settings.webContents.isLoadingMainFrame() &&
        (await run('!!document.querySelector("#category-crop").onclick')),
      'interactive categories',
    );
    assert.equal(app.getPath('userData'), profile);
    await run('document.querySelector("#add-flower").click()');
    let chosen = await selection();
    assert.equal(chosen.category, 'flower');
    assert.equal(chosen.visible.length, flowers.length);
    assert.equal(chosen.selected, 'sunflower');
    await capture('01-flowers.png');
    await run(
      `document.querySelector('#category-flower').dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowRight',bubbles:true}));`,
    );
    chosen = await selection();
    assert.equal(chosen.category, 'crop');
    assert.equal(chosen.focused, 'crop');
    assert.equal(chosen.panel, 'category-crop');
    assert.equal(chosen.selected, 'tomato');
    assert.deepEqual(
      chosen.visible,
      crops.map(({ id }) => id),
    );
    assert.equal(chosen.visible.length, crops.length);
    assert.equal(
      await run(
        `[...document.querySelectorAll('[data-kind]:not([hidden]) .species-timing')].every(e=>e.textContent.endsWith('天成熟'))`,
      ),
      true,
    );
    await capture('02-crops.png');
    for (const id of newCropIds) {
      const kind = crops.find((entry) => entry.id === id);
      assert.ok(kind, `${id} is registered as a crop`);
      const details = await until(
        () =>
          run(`(() => {
            const button = document.querySelector('[data-kind="${id}"]');
            button.scrollIntoView({block:'nearest'}); button.click();
            const canvas = button.querySelector('canvas');
            const pixels = canvas.getContext('2d').getImageData(0,0,canvas.width,canvas.height).data;
            if (!pixels.some((value,index) => index%4===3 && value>0)) return null;
            return {
              name: button.querySelector('b').textContent,
              origin: button.querySelector('.species-origin').textContent,
              timing: button.querySelector('.species-timing').textContent,
              fallback: canvas.toDataURL() === document.querySelector('[data-kind="sunflower"] canvas').toDataURL()
            };
          })()`),
        `${id} picker drawing`,
      );
      assert.equal((await selection()).selected, id);
      assert.equal(details.name, kind.name);
      assert.equal(details.origin, kind.origin);
      assert.equal(details.timing, `约 ${kind.days} 天成熟`);
      assert.equal(details.fallback, false, `${id} has its own picker artwork`);
    }
    await capture('09-new-crops.png');
    pass('all five new crops have selectable drawings, correct origins and maturity dates');
    await run(`document.querySelector('[data-kind="pineapple"]').click();
      document.querySelector('#category-crop').dispatchEvent(new KeyboardEvent('keydown',{key:'Home',bubbles:true}));
      document.querySelector('#category-flower').dispatchEvent(new KeyboardEvent('keydown',{key:'End',bubbles:true}));`);
    chosen = await selection();
    assert.equal(chosen.selected, 'pineapple');
    assert.equal(chosen.focused, 'crop');
    pass(
      `${flowers.length} flowers and ${crops.length} crops are separately browsable with keyboard navigation and per-tab selection memory`,
    );
    await call('settings-save', {});
    assert.equal(
      (await selection()).selected,
      'pineapple',
      'a garden broadcast preserves the selection draft',
    );
    await run('document.querySelector("#plant").click()');
    let state = await until(async () => {
      const state = await call('state');
      return (
        state.flowers.length === 4 &&
        state.flower?.kind === 'pineapple' &&
        !state.activeFlowerId.startsWith('original-') &&
        state
      );
    }, 'selected pineapple planted');
    assert.equal(state.stage, '定植');
    assert.equal(state.plantingUnitCount, 4);
    assert.equal(state.canPlant, true, 'a fourth planting leaves one slot available');
    assert.equal(await run('document.querySelector("#hero-species-name").textContent'), '菠萝');
    state = await plant('tulip');
    assert.equal(state.plantingUnitCount, MAX_FLOWERS);
    assert.equal(state.flowers.length, MAX_FLOWERS);
    assert.equal(state.canPlant, false);
    await desktopEntries(MAX_FLOWERS);
    assert.equal(await run('document.querySelector("#add-flower").disabled'), false);
    const saved = JSON.parse(fs.readFileSync(savePath));
    assert.equal(
      Object.hasOwn(saved.flowers.find(({ id }) => id === state.activeFlowerId).flower, 'category'),
      false,
    );
    await run('document.querySelector("#add-flower").click()');
    assert.equal(await run('document.querySelector("#planting").hidden'), false);
    chosen = await selection();
    assert.equal(chosen.category, 'flower');
    assert.equal(chosen.visible.length, flowers.length);
    assert.equal(chosen.disabled, true);
    assert.match(
      await run('document.querySelector("#planting-capacity-note").textContent'),
      /名额已满.*5\/5/,
    );
    assert.equal(
      await run('document.querySelector("#planting-capacity-note").getAttribute("role")'),
      'status',
    );
    await run(`document.querySelector('[data-kind="tulip"]').click();
      document.querySelector('#name').value = '仅浏览的草稿';
      document.querySelector('[data-pot="cream"]').click();
      document.querySelector('#category-crop').click();
      document.querySelector('[data-kind="cotton"]').click();`);
    chosen = await selection();
    assert.equal(chosen.category, 'crop');
    assert.equal(chosen.visible.length, crops.length);
    assert.equal(chosen.selected, 'cotton');
    assert.equal(chosen.disabled, true);
    assert.equal(await run(`document.querySelector('[data-kind="cotton"]').disabled`), false);
    assert.match(await run('document.querySelector("#plant").textContent'), /名额已满/);
    await capture('08-full-garden-browsing.png');
    await run(
      'document.querySelector("#plant").click(); document.querySelector("#cancel-plant").click()',
    );
    assert.equal(await run('document.querySelector("#planting").hidden'), true);
    const afterBrowsing = await call('state');
    assert.equal(afterBrowsing.activeFlowerId, state.activeFlowerId);
    assert.equal(afterBrowsing.flower.kind, state.flower.kind);
    assert.equal(afterBrowsing.flower.name, state.flower.name);
    assert.equal(afterBrowsing.settings.pot, state.settings.pot);
    assert.equal(afterBrowsing.flowers.length, MAX_FLOWERS);
    assert.deepEqual(
      JSON.parse(fs.readFileSync(savePath)),
      saved,
      'browsing and cancel do not change the saved garden',
    );
    pass(
      'a full garden can browse both categories, explains its limit, disables planting, and cancels without changing the save',
    );
    for (const kind of ['tomato', 'tulip'])
      await assert.rejects(
        call('plant', { kind }),
        /最多5个/,
        'a sixth plant is rejected for ' + kind,
      );
    assert.equal((await call('state')).flowers.length, MAX_FLOWERS);
    pass(
      'five flower and crop plantings share the same limit, and the sixth is rejected through IPC',
    );
    await call('plant-display', {
      flowerId: 'original-blueberry',
      clusterId: null,
      shown: false,
    });
    await run('document.querySelector("#add-flower").click()');
    assert.equal((await selection()).category, 'flower');
    assert.equal((await selection()).selected, 'sunflower');
    assert.equal((await selection()).disabled, false, 'freeing a slot enables planting again');
    await run('document.querySelector("#cancel-plant").click()');
    state = await plant('rose');
    assert.equal(state.plantingUnitCount, MAX_FLOWERS);
    await call('select-flower', 'original-coffee');
    await until(
      async () => (await run('document.querySelector("#status").textContent')).startsWith('成熟'),
      'mature crop status',
    );
    await capture('03-mature-coffee.png');
    pass('a new planting returns to flowers, and crop growth status uses its real terminal label');
    const merged = await mergeOriginals();
    await capture('04-mixed-cluster.png', merged.win);
    const clusterImage = await run(
      'document.querySelector("#plant").toDataURL("image/png")',
      merged.win,
    );
    fs.writeFileSync(
      path.join(out, '05-mixed-canvas.png'),
      Buffer.from(clusterImage.split(',')[1], 'base64'),
    );
    const opaqueCluster = await run(
      `(() => {
      const plant = document.querySelector('#plant'), canvas = document.createElement('canvas');
      canvas.width = plant.width; canvas.height = plant.height;
      const context = canvas.getContext('2d');
      context.fillStyle = '#f7f5ee'; context.fillRect(0, 0, canvas.width, canvas.height);
      context.drawImage(plant, 0, 0);
      return canvas.toDataURL('image/png');
    })()`,
      merged.win,
    );
    fs.writeFileSync(
      path.join(out, '06-mixed-on-background.png'),
      Buffer.from(opaqueCluster.split(',')[1], 'base64'),
    );
    state = await call('state');
    assert.equal(state.plantingUnitCount, MAX_FLOWERS - 1);
    assert.equal(state.canPlant, true);
    state = await call('plant-display', {
      flowerId: 'original-blueberry',
      clusterId: null,
      shown: true,
    });
    assert.equal(state.flowers.length, MAX_FLOWERS + 1);
    assert.equal(state.plantingUnitCount, MAX_FLOWERS);
    assert.equal(state.canPlant, false);
    await call('select-flower', 'original-coffee');
    state = await call('state');
    assert.equal(state.cluster.splitAll.allowed, false);
    assert.equal(state.cluster.splitAll.resultingCount, MAX_FLOWERS + 1);
    await assert.rejects(
      call('split-cluster', {
        flowerId: 'original-coffee',
        clusterId: state.cluster.id,
        all: true,
      }),
      /最多5个/,
      'splitting a group into a sixth planting is rejected',
    );
    assert.equal((await call('state')).plantingUnitCount, MAX_FLOWERS);
    await call('plant-display', {
      flowerId: 'original-blueberry',
      clusterId: null,
      shown: false,
    });
    state = await call('state');
    assert.equal(state.cluster.splitAll.allowed, true);
    assert.equal(state.cluster.splitAll.resultingCount, MAX_FLOWERS);
    await call('split-cluster', {
      flowerId: 'original-coffee',
      clusterId: state.cluster.id,
      all: true,
    });
    state = await call('state');
    assert.equal(state.plantingUnitCount, MAX_FLOWERS);
    assert.equal(state.flowers.length, MAX_FLOWERS + 1);
    assert.equal(state.flowers.filter(({ shown }) => shown).length, MAX_FLOWERS);
    assert.equal(state.flowers.find(({ id }) => id === 'original-blueberry').shown, false);
    assert.equal(state.cluster, null);
    pass(
      'mixed mature plants share one slot; splitting into five plantings succeeds and splitting into six is rejected',
    );
    const preview = new BrowserWindow({
      width: 1090,
      height: 820,
      show: false,
      webPreferences: { contextIsolation: true, sandbox: true, backgroundThrottling: false },
    });
    await preview.loadFile(path.join(sourceRoot, 'src/renderer/previews/daily-growth.html'));
    await run('window.growthPreview.ready', preview);
    const previews = await run(
      `(() => {
      const preview = window.growthPreview;
      return preview.species.filter(kind => kind.growthStages).map(kind => {
        preview.setSpecies(kind.id);
        const cards = [...document.querySelectorAll('.day-stage')].map(node => node.textContent);
        const milestones = kind.growthStages.map(step => {
          preview.setAge(step.day);
          return document.querySelector('#detail-label').textContent;
        });
        preview.setAge(kind.days + 6);
        return { kind: kind.id, cards, milestones,
          terminal: document.querySelector('#detail-label').textContent,
          range: document.querySelector('#range-note').textContent };
      });
    })()`,
      preview,
    );
    for (const result of previews) {
      const kind = catalog.find(({ id }) => id === result.kind);
      assert.deepEqual(
        result.milestones,
        kind.growthStages.map((step) => `${kind.name} · ${step.label}`),
      );
      assert.deepEqual(
        result.cards,
        Array.from(
          { length: kind.days + 7 },
          (_, day) => kind.growthStages.findLast((step) => day >= step.day).label,
        ),
      );
      assert.equal(result.terminal, `${kind.name} · ${kind.growthStages.at(-1).label}`);
      assert.ok(result.range.includes(`${kind.growthStages.at(-1).label}后第 6 天`));
    }
    await run(
      "window.growthPreview.setSpecies('coffee'); window.growthPreview.setAge(40)",
      preview,
    );
    await capture('07-coffee-growth-preview.png', preview);
    preview.destroy();
    assert.deepEqual(
      previews.map(({ kind }) => kind),
      crops.map(({ id }) => id),
      'daily preview covers every crop',
    );
    pass(
      `the daily preview cards and selected-day labels follow all ${crops.reduce((count, kind) => count + kind.growthStages.length, 0)} crop growth milestones`,
    );
    assert.equal(errors.length, 0, errors.join('\n'));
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
