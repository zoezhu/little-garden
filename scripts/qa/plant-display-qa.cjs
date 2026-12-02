// Real display controls and IPC, always using a disposable garden.
// electron scripts/qa/plant-display-qa.cjs [--archive=/absolute/app.asar] [--restore|--empty]
const electron = require('electron');
const { app, BrowserWindow } = electron;
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const Module = require('node:module');
const { qaDirectory } = require('../lib/release-paths.cjs');
const root = path.join(__dirname, '../..');
const archive = process.argv.find((argument) => argument.startsWith('--archive='));
const sourceRoot = archive ? path.resolve(archive.slice(10)) : root;
const restore = process.argv.includes('--restore');
const empty = process.argv.includes('--empty');
assert.ok(!(restore && empty));
const { create, DAY, species } = require(path.join(sourceRoot, 'src/domain/lifecycle.cjs'));
const { normalizeGarden } = require(path.join(sourceRoot, 'src/domain/garden.cjs'));
const { mergeClusters } = require(path.join(sourceRoot, 'src/domain/co-planting.cjs'));
const { setPlantDisplay } = require(path.join(sourceRoot, 'src/domain/plant-display.cjs'));
const { DEFAULT_SETTINGS } = require(path.join(sourceRoot, 'src/domain/preferences.cjs'));
const output = qaDirectory(root, 'plant-display' + (archive ? '-packaged' : ''));
fs.mkdirSync(output, { recursive: true });
const restartPath = path.join(output, 'restart.json');
const previous = restore ? JSON.parse(fs.readFileSync(restartPath)) : null;
const profile =
  previous?.profile || fs.mkdtempSync(path.join(os.tmpdir(), 'little-garden-display-'));
assert.ok(profile.startsWith(path.join(os.tmpdir(), 'little-garden-display-')));
const savePath = path.join(profile, 'garden.json');
const settingsForFixture = { ...DEFAULT_SETTINGS, reminders: 0, top: false, size: 160 };

function fixture() {
  const now = Date.now();
  const record = (id, kind, days, index) => ({
    id,
    flower: {
      ...create(kind, `检查${id}`, now - 100 * DAY),
      growth: days === null ? 2 * DAY : species[kind].days * DAY,
      bloomed: days === null ? null : now - days * DAY,
      checked: now,
      lastSeen: now,
    },
    settings: { ...settingsForFixture },
    position: { x: 80 + index * 190, y: 200, width: 160, height: 248 },
  });
  const records = [
    record('sun', 'sunflower', 12, 0),
    record('tulip', 'tulip', 11, 1),
    record('corn', 'corn', 11, 2),
    record('berry', 'strawberry', 9, 3),
    record('young', 'tomato', null, 4),
    record('cotton', 'cotton', 12, 5),
    record('pea', 'pea', null, 6),
    record('paused', 'rose', 72, 7),
    record('legacy', 'lavender', null, 8),
  ];
  const hiddenAt = now - 60 * DAY;
  records[6].flower.dead = true;
  Object.assign(records[7].flower, {
    checked: hiddenAt,
    lastSeen: hiddenAt,
    wilt: 0.25,
    together: DAY,
  });
  records[8].settings.hidden = true;
  records[8].flower.checked = records[8].flower.lastSeen = hiddenAt;
  let garden = normalizeGarden({ flowers: records, activeFlowerId: 'sun' }, settingsForFixture);
  garden = mergeClusters(garden, 'tulip', 'sun', { seed: 70 });
  garden = mergeClusters(garden, 'berry', 'corn', { seed: 71 });
  return setPlantDisplay(garden, { flowerId: 'paused', clusterId: null, shown: false }, hiddenAt);
}

if (!restore) {
  const garden = empty ? normalizeGarden({}, settingsForFixture) : fixture();
  fs.writeFileSync(savePath, JSON.stringify(garden));
}
const initial = JSON.parse(fs.readFileSync(savePath));
app.setPath('userData', profile);
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.getLoginItemSettings = () => ({ openAtLogin: false });
app.setLoginItemSettings = () => assert.fail('Display QA must not change login settings');
let tray, settings, menuItems;
const shortcuts = new Map(),
  dialogs = [],
  errors = [],
  checks = [];
const intercepted = new Proxy(electron, {
  get(target, key) {
    if (key === 'Tray')
      return new Proxy(target.Tray, {
        construct(Target, args) {
          tray = new Target(...args);
          return tray;
        },
      });
    if (key === 'Menu')
      return {
        buildFromTemplate(items) {
          menuItems = items;
          return { popup() {} };
        },
      };
    if (key === 'globalShortcut')
      return {
        register(shortcut, callback) {
          shortcuts.set(shortcut, callback);
          return true;
        },
        unregisterAll() {},
      };
    if (key === 'dialog')
      return {
        async showSaveDialog(_win, options) {
          dialogs.push(options);
          return { canceled: true };
        },
        showErrorBox(title, message) {
          errors.push(`${title}: ${message}`);
        },
      };
    return Reflect.get(target, key);
  },
});
app.on('web-contents-created', (_event, contents) => {
  contents.on('console-message', (event) => {
    if (event.level === 'error' || event.level === 3) errors.push(event.message);
  });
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
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(predicate, label, timeout = 30000) {
  const started = Date.now();
  while (Date.now() - started < timeout) {
    const value = await predicate();
    if (value) return value;
    await delay(80);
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
const pass = (label) => {
  checks.push(label);
  console.log('PASS ' + label);
};
async function desktops(count) {
  return until(
    () => windows('desktop-flower').length === count && windows('desktop-flower'),
    `${count} desktop windows`,
  );
}
async function desktopFor(id) {
  return until(async () => {
    for (const win of windows('desktop-flower')) {
      if (win.webContents.isLoadingMainFrame() || !(await run('!!window.bloom', win))) continue;
      const state = await call('state', undefined, win);
      if (state.recordId === id || state.cluster?.memberIds.includes(id)) return win;
    }
    return null;
  }, 'desktop for ' + id);
}
async function select(id) {
  await call('select-flower', id);
  return call('state');
}
async function display(id, shown) {
  const state = await select(id);
  return call('plant-display', { flowerId: id, clusterId: state.cluster?.id ?? null, shown });
}
async function screenshot(name) {
  await delay(350);
  const shot = await settings.webContents.capturePage(undefined, {
    stayHidden: true,
    stayAwake: true,
  });
  fs.writeFileSync(path.join(output, name), shot.toPNG());
}
const saved = () => JSON.parse(fs.readFileSync(savePath));
function appearance(flower) {
  return Object.fromEntries(
    ['kind', 'name', 'planted', 'growth', 'bloomed', 'wilt', 'dead', 'together'].map((key) => [
      key,
      flower[key],
    ]),
  );
}

async function paintState(id, expectedMembers = null) {
  const win = await desktopFor(id);
  await until(async () => {
    if (win.isDestroyed() || win.webContents.isLoadingMainFrame()) return false;
    return run(`document.body.style.opacity !== ''`, win);
  }, 'desktop first paint');
  const result = await until(async () => {
    const stats = await run(
      `(async()=>{
      const s=await window.bloom.call('state'), c=document.querySelector('#plant');
      const pixels=c.getContext('2d').getImageData(0,0,c.width,c.height).data;
      let count=0;for(let i=3;i<pixels.length;i+=4)if(pixels[i]>20)count++;
      let members=null, roots=null, equal=true;
      if(s.cluster){
        const {paintCluster}=await import('../../rendering/co-planting-renderer.js');
        const expected=document.createElement('canvas');expected.width=c.width;expected.height=c.height;
        const scene=paintCluster(expected,s.cluster);
        members=scene.members.map(m=>m.id).sort();roots=Object.fromEntries(scene.members.map(m=>[m.id,m.root]));
        const data=expected.getContext('2d').getImageData(0,0,c.width,c.height).data;
        for(let i=0;i<data.length;i++){if(data[i]!==pixels[i]){equal=false;break;}}
      }
      return {count,members,roots,equal,opacity:document.body.style.opacity};
    })()`,
      win,
    );
    return stats.count > 500 && stats.equal && stats;
  }, 'actual canvas matches the displayed members');
  assert.equal(win.isVisible(), true, 'painted desktop is natively visible');
  if (expectedMembers) assert.deepEqual(result.members, [...expectedMembers].sort());
  return { win, ...result };
}
async function toggleUI(id, shown) {
  await select(id);
  await run('document.querySelector("[data-page=settings]").click()');
  assert.match(
    await run('document.querySelector("#plant-display").textContent'),
    new RegExp(`检查${id}`),
  );
  await run('document.querySelector("#plant-display").click()');
  await until(
    async () =>
      (await call('state')).display.shown === shown &&
      !(await run('document.querySelector("#plant-display").disabled')),
    'individual display button settled',
  );
  if (shown) {
    const win = await desktopFor(id);
    assert.equal(win.isVisible(), true);
    assert.ok(
      await run(
        `(()=>{const c=document.querySelector('#plant');return c.getContext('2d').getImageData(0,0,c.width,c.height).data.some((value,index)=>index%4===3&&value>20);})()`,
        win,
      ),
      'the restore button finishes only after actual nonempty painting',
    );
  }
  return call('state');
}

app.whenReady().then(async () => {
  let failed = false;
  const watchdog = setTimeout(() => app.exit(1), 150000);
  try {
    await until(() => tray, 'tray');
    tray.emit('click');
    settings = await until(() => windows('garden-window')[0], 'settings window');
    await until(
      async () =>
        !settings.webContents.isLoadingMainFrame() &&
        (await run('!!document.querySelector("#plant-display")?.onclick')),
      'display controls',
    );
    assert.equal(
      await run('!!document.querySelector("[data-page=ending],#farewell,#goodbye")'),
      false,
    );
    if (empty) {
      await desktops(0);
      await run(
        'document.querySelector("[data-page=settings]").click();document.querySelector("#export").click()',
      );
      await until(() => dialogs.length === 1, 'empty garden export');
      pass('empty gardens retain access to application settings and export');
    } else if (restore) {
      const current = await call('state');
      assert.equal(current.plantingUnitCount, previous.units);
      await desktops(previous.units);
      assert.deepEqual(
        current.flowers.map(({ id, shown, clusterId }) => ({ id, shown, clusterId })),
        previous.display,
      );
      for (const id of previous.hiddenIds) {
        const current = await select(id),
          before = initial.flowers.find((r) => r.id === id);
        assert.equal(current.display.shown, false);
        assert.deepEqual(appearance(current.flower), appearance(before.flower));
      }
      await paintState('tulip', ['tulip']);
      await toggleUI('sun', true);
      await paintState('sun', ['sun', 'tulip']);
      await toggleUI('sun', false);
      await paintState('tulip', ['tulip']);
      pass(
        'restart preserves a hidden cluster owner, the visible neighbour and repeatable independent restoration',
      );
    } else {
      let state = await call('state');
      assert.equal(state.maxFlowers, 5);
      assert.equal(state.plantingUnitCount, 5);
      await desktops(5);
      for (const id of ['paused', 'legacy']) {
        const current = await select(id),
          before = initial.flowers.find((r) => r.id === id);
        assert.equal(current.display.shown, false);
        assert.equal(current.clockQuestion, false);
        assert.deepEqual(appearance(current.flower), appearance(before.flower));
        await assert.rejects(display(id, true), /5|名额/);
      }
      pass(
        'hidden historical plants preserve their appearance, pause absence and consume no slots',
      );
      const baseline = await paintState('sun', ['sun', 'tulip']);
      const groupBefore = structuredClone(
        saved().clusters.find((c) => c.memberIds.includes('sun')),
      );
      await toggleUI('sun', false);
      assert.equal((await call('state')).plantingUnitCount, 5);
      const one = await paintState('tulip', ['tulip']);
      assert.equal(one.win.id, baseline.win.id, 'hiding the owner keeps its neighbour’s window');
      assert.deepEqual(one.roots.tulip, baseline.roots.tulip, 'neighbour position remains fixed');
      assert.deepEqual(
        saved().clusters.find((c) => c.id === groupBefore.id).layout,
        groupBefore.layout,
      );
      assert.equal(saved().flowers.find((r) => r.id === 'tulip').settings.hidden, false);
      assert.equal(
        (await select('sun')).display.canShow,
        true,
        'same group can restore at five occupied places',
      );
      await toggleUI('sun', true);
      await paintState('sun', ['sun', 'tulip']);
      pass(
        'the named button hides only one cluster member; the neighbour retains its window, position and appearance',
      );

      await toggleUI('sun', false);
      await toggleUI('tulip', false);
      await desktops(4);
      state = await call('plant', { kind: 'eggplant', name: '新种的茄子', pot: 'soil' });
      assert.equal(state.plantingUnitCount, 5);
      const added = state.activeFlowerId;
      await paintState(added);
      await assert.rejects(display('sun', true), /5|名额/);
      await toggleUI('cotton', false);
      for (let i = 0; i < 3; i++) {
        await toggleUI('sun', true);
        const painted = await paintState('sun', ['sun']);
        assert.ok(painted.count > 500);
        await toggleUI('tulip', true);
        await paintState('tulip', ['sun', 'tulip']);
        await toggleUI('sun', false);
        await paintState('tulip', ['tulip']);
        await toggleUI('tulip', false);
        await desktops(4);
      }
      await toggleUI('tulip', true);
      await paintState('tulip', ['tulip']);
      await screenshot('01-individual-display.png');
      pass(
        'all-hidden groups release one slot; repeated restoration waits for real paint and never restores hidden neighbours',
      );

      for (const id of ['young', 'berry']) {
        await select(id);
        await assert.rejects(display(id, false), /10|成熟|盛开/);
        await assert.rejects(
          call('settings-save', {
            flowerId: id,
            clusterId: (await call('state')).cluster?.id ?? null,
            hidden: true,
          }),
          /10|成熟|盛开/,
        );
      }
      await toggleUI('corn', false);
      await paintState('berry', ['berry']);
      assert.equal((await select('corn')).display.canShow, true);
      await toggleUI('corn', true);
      await paintState('corn', ['corn', 'berry']);
      await call('menu', { flowerId: 'corn' }, await desktopFor('corn'));
      const menuToggle = menuItems.find((item) => /隐藏/.test(item.label || ''));
      assert.ok(menuToggle);
      assert.match(menuToggle.label, /检查corn/);
      await menuToggle.click();
      assert.equal((await select('corn')).display.shown, false);
      assert.equal((await select('berry')).display.shown, true);
      await paintState('berry', ['berry']);
      await toggleUI('corn', true);
      await paintState('corn', ['corn', 'berry']);
      const deadBefore = appearance((await select('pea')).flower);
      await toggleUI('pea', false);
      await desktops(4);
      await toggleUI('pea', true);
      await paintState('pea');
      assert.deepEqual(appearance((await call('state')).flower), deadBefore);
      pass(
        'maturity belongs to each member, including crops, while dead plants can always be hidden',
      );

      await select('sun');
      const recovery = shortcuts.get('CommandOrControl+Shift+B');
      recovery();
      assert.equal((await select('sun')).display.shown, false);
      await paintState('tulip', ['tulip']);
      await assert.rejects(call('farewell', { flowerId: 'young' }), /移除|显示|支持/);
      await toggleUI('corn', false);
      state = await select('corn');
      await call('split-cluster', { flowerId: 'corn', clusterId: state.cluster.id, all: true });
      assert.equal((await call('state')).plantingUnitCount, 5);
      assert.equal((await select('corn')).display.shown, false);
      await assert.rejects(display('corn', true), /5|名额/);
      await paintState('berry');
      pass(
        'splitting preserves each member’s display choice and shortcuts cannot restore hidden plants',
      );

      await select('sun');
      await run(
        'document.querySelector("[data-page=settings]").click();document.querySelector("#memory").click()',
      );
      await until(() => dialogs.length === 1, 'plant image dialog');
      await run('document.querySelector("#export").click()');
      await until(() => dialogs.length === 2, 'garden export dialog');
      state = await call('state');
      assert.equal(state.flowers.length, 10);
      assert.ok(
        saved().book.entries.every(
          (e) => e.active && !e.events.some((event) => event.stage === 'removed'),
        ),
      );
      await screenshot('02-hidden-owner-settings.png');
      pass('image export and the full history remain available for individually hidden plants');
      fs.writeFileSync(
        restartPath,
        JSON.stringify(
          {
            profile,
            units: state.plantingUnitCount,
            display: state.flowers.map(({ id, shown, clusterId }) => ({ id, shown, clusterId })),
            hiddenIds: state.flowers.filter((item) => !item.shown).map((item) => item.id),
          },
          null,
          2,
        ),
      );
    }
    assert.deepEqual(errors, []);
    fs.writeFileSync(
      path.join(
        output,
        empty ? 'empty-report.json' : restore ? 'restart-report.json' : 'report.json',
      ),
      JSON.stringify({ passed: true, sourceRoot, profile, checks, errors }, null, 2),
    );
  } catch (error) {
    failed = true;
    console.error(error);
    fs.writeFileSync(
      path.join(
        output,
        empty ? 'empty-report.json' : restore ? 'restart-report.json' : 'report.json',
      ),
      JSON.stringify(
        { passed: false, sourceRoot, profile, checks, errors, error: String(error.stack || error) },
        null,
        2,
      ),
    );
  } finally {
    clearTimeout(watchdog);
    app.quit();
    setTimeout(() => app.exit(failed ? 1 : 0), 300);
  }
});
