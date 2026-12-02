const { qaDirectory } = require('../lib/release-paths.cjs');
const electron = require('electron');
const { app, BrowserWindow } = electron;
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Module = require('node:module');
const { MAX_FLOWERS, normalizeGarden } = require('../../src/domain/garden.cjs');
const { create, DAY, species } = require('../../src/domain/lifecycle.cjs');
const { DEFAULT_SETTINGS } = require('../../src/domain/preferences.cjs');
const { clusterDimensions } = require('../../src/main/co-planting-placement.cjs');
const spacingConfig = require('../../src/data/co-planting-spacing.json');
const root = path.join(__dirname, '../..');
const out = qaDirectory(root, 'co-planting');
const userData = path.join(app.getPath('temp'), 'bloom-co-planting-qa');
const file = path.join(userData, 'garden.json');
const expectedFile = path.join(out, 'restart-expected.json');
const restore = process.argv.includes('--restore');
const checks = [],
  trays = [],
  errors = [];
app.setPath('userData', userData);
app.commandLine.appendSwitch('disable-renderer-backgrounding');
fs.mkdirSync(userData, { recursive: true });
fs.mkdirSync(out, { recursive: true });
if (!restore) {
  const now = Date.now();
  // Five biological members exercise the largest group independently of the
  // current number of desktop planting units.
  const records = [];
  for (const [i, kind] of [
    'sunflower',
    'tulip',
    'sunflower',
    'sunflower',
    'lithops-lesliei',
  ].entries()) {
    const r = {
      id: `legacy-co-planting-${i}`,
      flower: create(kind, `合栽检查 ${i + 1}`, now),
      settings: { ...DEFAULT_SETTINGS },
      lastNote: now,
    };
    Object.assign(r.flower, {
      planted: now - 100 * DAY,
      bloomed: now - 12 * DAY,
      growth: species[kind].days * DAY,
      checked: now,
      lastSeen: now,
    });
    r.settings.reminders = 0;
    r.position = { x: 100 + i * 235, y: 300, width: 220, height: 341 };
    records.push(r);
  }
  const garden = normalizeGarden({ flowers: records }, DEFAULT_SETTINGS);
  fs.writeFileSync(file, JSON.stringify(garden, null, 2));
} else assert.ok(fs.existsSync(expectedFile), 'Run initial QA first');
const CapturingTray = new Proxy(electron.Tray, {
  construct(Target, args) {
    const tray = new Target(...args);
    trays.push(tray);
    return tray;
  },
});
const wrapped = new Proxy(electron, {
  get(target, key) {
    return key === 'Tray' ? CapturingTray : Reflect.get(target, key);
  },
});
const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
  return request === 'electron' ? wrapped : originalLoad.call(this, request, parent, isMain);
};
try {
  require('../../src/main/app.cjs');
} finally {
  Module._load = originalLoad;
}
app.on('web-contents-created', (_event, contents) => {
  contents.on('console-message', (_event, _level, message) => {
    if (/Uncaught|Error:/.test(message)) errors.push(message);
  });
});
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(test, label, timeout = 20000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    const value = await test();
    if (value) return value;
    await delay(80);
  }
  throw Error(`${label} timed out`);
}
function windows(page) {
  return BrowserWindow.getAllWindows().filter(
    (w) => !w.isDestroyed() && w.webContents.getURL().includes(`/${page}.html`),
  );
}
async function run(win, code) {
  return win.webContents.executeJavaScript(code);
}
async function call(win, action, data) {
  return run(win, `window.bloom.call(${JSON.stringify(action)}, ${JSON.stringify(data)})`);
}
async function desktopEntries(count) {
  const wins = await until(
    () => windows('desktop-flower').length === count && windows('desktop-flower'),
    `${count} desktop windows`,
  );
  const entries = [];
  for (const win of wins) {
    await until(
      async () => !win.webContents.isLoadingMainFrame() && (await run(win, '!!window.bloom')),
      'desktop ready',
    );
    const state = await until(async () => {
      const s = await call(win, 'state');
      return s.rootBounds && s;
    }, 'root bounds');
    entries.push({ win, state });
  }
  return entries;
}
function rect(entry) {
  const b = entry.win.getBounds(),
    r = entry.state.rootBounds;
  return {
    x: b.x + ((r.left + r.right) * b.width) / 2,
    y: b.y + 35 + ((r.top + r.bottom) * (b.height - 35)) / 2,
  };
}
async function merge(sourceId, targetId, count) {
  const entries = await desktopEntries(count);
  const source = entries.find((e) => e.state.recordId === sourceId);
  const target = entries.find(
    (e) => e.state.recordId === targetId || e.state.cluster?.memberIds.includes(targetId),
  );
  const a = rect(source),
    b = rect(target),
    bounds = source.win.getBounds();
  source.win.setPosition(Math.round(bounds.x + b.x - a.x), Math.round(bounds.y + b.y - a.y));
  await call(source.win, 'drag-start');
  await call(source.win, 'drag');
  await delay(100);
  assert.equal(
    await run(source.win, 'document.querySelector("#co-plant-hint")?.hidden'),
    false,
    'soil overlap previews merging',
  );
  // The source renderer is destroyed after a successful merge; its pending IPC
  // promise need not resolve. Observe the resulting native windows instead.
  void call(source.win, 'drag-end').catch(() => {});
  await desktopEntries(count - 1);
}
async function picture(win, name) {
  await delay(200);
  fs.writeFileSync(path.join(out, name), (await win.webContents.capturePage()).toPNG());
}
function pass(label) {
  checks.push(label);
  console.log(`PASS ${label}`);
}
app.whenReady().then(async () => {
  let failed = false;
  const watchdog = setTimeout(() => app.exit(1), 120000);
  try {
    await until(() => trays[0], 'tray');
    trays[0].emit('click');
    const settings = await until(() => windows('garden-window')[0], 'settings');
    await until(
      async () =>
        !settings.webContents.isLoadingMainFrame() && (await run(settings, '!!window.bloom')),
      'settings ready',
    );
    assert.equal(app.getPath('userData'), userData);
    if (!restore) {
      const initial = await call(settings, 'state'),
        ids = initial.flowers.map((f) => f.id);
      assert.equal(initial.plantingUnitCount, 5, 'legacy plants are retained');
      assert.equal(initial.canPlant, initial.plantingUnitCount < MAX_FLOWERS);
      await desktopEntries(5);
      await merge(ids[0], ids[1], 5);
      let entry = (await desktopEntries(4)).find((e) => e.state.cluster);
      assert.equal(
        entry.state.cluster.spacing,
        spacingConfig.default,
        'new groups use the default spacing',
      );
      await picture(entry.win, '01-two-flowers.png');
      pass('mature sunflower and tulip merge through native drag IPC into one shared window');
      await call(settings, 'select-flower', ids[0]);
      await run(settings, 'document.querySelector("[data-page=settings]").click()');
      await until(
        async () =>
          await run(
            settings,
            '!!document.querySelector("#co-planting-spacing") && !document.querySelector("#co-planting-group").hidden',
          ),
        'spacing slider',
      );
      const twoLayout = structuredClone(entry.state.cluster.layout),
        twoBounds = entry.win.getBounds();
      for (const spacing of [25, 160]) {
        await run(
          settings,
          `(()=>{const slider=document.querySelector('#co-planting-spacing');slider.value=${spacing};slider.dispatchEvent(new Event('input',{bubbles:true}));slider.dispatchEvent(new Event('change',{bubbles:true}));})()`,
        );
        const adjusted = await until(async () => {
          const value = await call(entry.win, 'state');
          return value.cluster?.spacing === spacing && value;
        }, `spacing ${spacing} saved`);
        const expected = clusterDimensions(adjusted.settings.size, 2, spacing);
        await until(
          () => entry.win.getBounds().width === expected.width,
          'spacing resizes desktop',
        );
        const bounds = entry.win.getBounds();
        assert.equal(bounds.height, twoBounds.height, 'spacing does not resize plant height');
        assert.ok(Math.abs(bounds.x + bounds.width / 2 - twoBounds.x - twoBounds.width / 2) <= 2);
        assert.deepEqual(adjusted.cluster.layout, twoLayout, 'spacing preserves random appearance');
        assert.ok(
          (
            await run(settings, 'document.querySelector("#co-planting-spacing-value").textContent')
          ).includes(String(spacing)),
        );
        await picture(entry.win, `01-spacing-${spacing}.png`);
      }
      pass(
        'actual spacing slider moves from 25% to 160%, resizes one native group, and preserves height and random appearance',
      );
      for (let i = 2; i < ids.length; i++) await merge(ids[i], ids[1], 6 - i);
      [entry] = await desktopEntries(1);
      assert.equal(entry.state.cluster.memberIds.length, 5);
      assert.equal(entry.state.cluster.spacing, 160, 'joining companions retain target spacing');
      const parameters = ids
        .filter(
          (id) => entry.state.cluster.members.find((m) => m.id === id).flower.kind === 'sunflower',
        )
        .map((id) => {
          const p = entry.state.cluster.layout[id];
          return p.variation * p.stem;
        });
      assert.ok(
        Math.max(...parameters) - Math.min(...parameters) > 0.08,
        'same species has visible height differences',
      );
      await picture(entry.win, '02-five-flowers.png');
      await call(settings, 'select-flower', ids[2]);
      await run(settings, 'document.querySelector("[data-page=settings]").click()');
      await until(
        async () =>
          await run(settings, 'document.querySelectorAll("#co-planting-members li").length===5'),
        'group settings',
      );
      await run(settings, 'document.querySelector("#co-planting").scrollIntoView({block:"start"})');
      await picture(settings, '03-settings.png');
      pass(
        'five members keep biological sizes, same-species variation, and individual settings identities',
      );
      const group = entry.state.cluster;
      await call(settings, 'settings-save', {
        flowerId: ids[2],
        clusterId: group.id,
        pot: 'cream',
      });
      await delay(300);
      await picture(entry.win, '04-shared-pot.png');
      const potted = await call(entry.win, 'state');
      fs.writeFileSync(
        expectedFile,
        JSON.stringify(
          {
            ids,
            cluster: {
              id: potted.cluster.id,
              memberIds: potted.cluster.memberIds,
              seed: potted.cluster.seed,
              layout: potted.cluster.layout,
              settings: potted.cluster.settings,
              spacing: potted.cluster.spacing,
            },
            flowers: potted.cluster.members.map((m) => ({
              id: m.id,
              flower: m.flower,
              settings: m.settings,
            })),
          },
          null,
          2,
        ),
      );
      pass(
        'shared container changes leave each original flower settings intact and persist layout',
      );
    } else {
      const expected = JSON.parse(fs.readFileSync(expectedFile, 'utf8'));
      const [entry] = await desktopEntries(1);
      for (const key of ['id', 'memberIds', 'seed', 'layout', 'settings', 'spacing'])
        assert.deepEqual(
          entry.state.cluster[key],
          expected.cluster[key],
          `restart preserves ${key}`,
        );
      for (const member of entry.state.cluster.members)
        assert.deepEqual(
          member.settings,
          expected.flowers.find((m) => m.id === member.id).settings,
        );
      await picture(entry.win, '05-restarted.png');
      pass('real restart restores one grouped window and identical saved random appearance');
      await call(settings, 'split-cluster', {
        flowerId: expected.ids[4],
        clusterId: expected.cluster.id,
      });
      let entries = await desktopEntries(2);
      assert.equal(
        entries.find((e) => e.state.cluster).state.cluster.spacing,
        expected.cluster.spacing,
      );
      assert.equal(
        entries.find((e) => e.state.recordId === expected.ids[4]).state.settings.pot,
        'soil',
      );
      const owner = entries.find((e) => e.state.cluster).state.recordId;
      await call(settings, 'split-cluster', { flowerId: owner, clusterId: expected.cluster.id });
      await desktopEntries(3);
      await call(settings, 'plant-display', { flowerId: owner, clusterId: null, shown: false });
      entries = await desktopEntries(2);
      const remainder = entries.find((e) => e.state.cluster);
      assert.equal(remainder.state.cluster.memberIds.length, 3);
      assert.notEqual(remainder.state.recordId, owner);
      await picture(remainder.win, '06-owner-separated.png');
      pass(
        'splitting restores original settings and separating an owner transfers the shared window',
      );
      for (let count = 2; count < MAX_FLOWERS - 1; count++)
        await call(settings, 'plant', { kind: 'rose', name: `拆分名额 ${count + 1}`, pot: 'soil' });
      await desktopEntries(MAX_FLOWERS - 1);
      const blocked = await call(settings, 'select-flower', remainder.state.recordId);
      assert.equal(blocked.cluster.splitAll.allowed, false);
      assert.equal(blocked.cluster.splitAll.resultingCount, MAX_FLOWERS + 1);
      const rejection = await run(
        settings,
        `(async()=>{try{await window.bloom.call('split-cluster',${JSON.stringify({ flowerId: remainder.state.recordId, clusterId: remainder.state.cluster.id, all: true })});return null;}catch(error){return error.message;}})()`,
      );
      assert.match(
        rejection,
        new RegExp(String(MAX_FLOWERS)),
        `splitting into ${MAX_FLOWERS + 1} units is rejected`,
      );
      await call(settings, 'plant-display', {
        flowerId: expected.ids[4],
        clusterId: null,
        shown: false,
      });
      await desktopEntries(MAX_FLOWERS - 2);
      await call(settings, 'split-cluster', {
        flowerId: remainder.state.recordId,
        clusterId: remainder.state.cluster.id,
        all: true,
      });
      entries = await desktopEntries(MAX_FLOWERS);
      assert.ok(entries.every((e) => !e.state.cluster && e.state.settings.pot === 'soil'));
      pass(
        `over-capacity splitting is blocked until hiding frees enough space for ${MAX_FLOWERS} independent plantings`,
      );
    }
    assert.deepEqual(errors, [], 'no renderer errors');
  } catch (error) {
    failed = true;
    console.error(error.stack);
    errors.push(error.stack);
  } finally {
    clearTimeout(watchdog);
    fs.writeFileSync(
      path.join(out, restore ? 'restore-report.json' : 'report.json'),
      JSON.stringify({ passed: !failed, userData, checks, errors }, null, 2),
    );
    app.once('will-quit', (event) => {
      event.preventDefault();
      app.exit(failed ? 1 : 0);
    });
    app.quit();
  }
});
