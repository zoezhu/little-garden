// Exercise the real window with isolated flowers; never read the user's profile.
// Usage: electron scripts/qa/species-details-qa.cjs [--archive=/path/to/app.asar]
const electron = require('electron');
const { app, BrowserWindow, screen } = electron;
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const Module = require('node:module');
const assert = require('node:assert/strict');
const { qaDirectory } = require('../lib/release-paths.cjs');
const root = path.join(__dirname, '../..');
const archiveArg = process.argv.find((arg) => arg.startsWith('--archive='));
const sourceRoot = archiveArg ? path.resolve(archiveArg.slice(10)) : root;
const catalog = require(path.join(sourceRoot, 'src/data/species.json'));
const { create, DAY } = require(path.join(sourceRoot, 'src/domain/lifecycle.cjs'));
const { DEFAULT_SETTINGS } = require(path.join(sourceRoot, 'src/domain/preferences.cjs'));
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'bloom-species-details-qa-'));
const out = qaDirectory(root, 'species-details' + (archiveArg ? '-packaged' : ''));
const longName = '一二三四五六七八九十甲乙';
const now = Date.now();
const fixtureKinds = ['sunflower', 'daffodil', 'saussurea-laniceps'];
function mature(kind, name) {
  return {
    ...create(kind, name, now - 100 * DAY),
    checked: now,
    lastSeen: now,
    bloomed: now - 12 * DAY,
    growth: catalog.find(({ id }) => id === kind).days * DAY,
  };
}
const fixture = {
  version: 2,
  activeFlowerId: 'fixture-0',
  settings: {},
  flowers: [
    ...fixtureKinds.map((kind, index) => ({
      id: 'fixture-' + index,
      flower: mature(kind, ['小葵', longName, '绒绒'][index]),
      settings: { ...DEFAULT_SETTINGS, reminders: 0, top: false, size: 160 },
      position: { x: 80 + index * 180, y: 120, width: 160, height: 248 },
      lastNote: now,
      clockQuestion: false,
    })),
    ...catalog.map((kind) => ({
      id: 'species-' + kind.id,
      flower: mature(kind.id, longName),
      settings: { ...DEFAULT_SETTINGS, hidden: true, reminders: 0, top: false, size: 160 },
      position: { x: 280, y: 120, width: 160, height: 248 },
      lastNote: now,
      clockQuestion: false,
    })),
  ],
};
app.setPath('userData', profile);
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.getLoginItemSettings = () => ({ openAtLogin: false });
app.setLoginItemSettings = () => assert.fail('The details page cannot change login settings');
fs.mkdirSync(out, { recursive: true });
fs.writeFileSync(path.join(profile, 'garden.json'), JSON.stringify(fixture));
let tray, window;
const checks = [],
  errors = [],
  layouts = [],
  layoutFailures = [];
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
async function until(predicate, label, timeout = 20000) {
  const started = Date.now();
  while (Date.now() - started < timeout) {
    const value = await predicate();
    if (value) return value;
    await delay(50);
  }
  throw Error('Timed out: ' + label);
}
const run = (source) => window.webContents.executeJavaScript(source);
const call = (action, data) =>
  run(`window.bloom.call(${JSON.stringify(action)},${JSON.stringify(data)})`);
function pass(label, details) {
  checks.push({ label, details });
  console.log('PASS ' + label);
}
async function settle() {
  let prior,
    since = Date.now();
  await until(() => {
    const next = JSON.stringify(window.getBounds());
    if (next !== prior) {
      prior = next;
      since = Date.now();
    }
    return Date.now() - since > 300;
  }, 'stable window dimensions');
}
async function page(name) {
  await run(`document.querySelector('[data-page="${name}"]').click()`);
  await settle();
}
async function capture(name) {
  window.show();
  window.focus();
  await delay(100);
  const image = await window.webContents.capturePage(undefined, {
    stayHidden: true,
    stayAwake: true,
  });
  fs.writeFileSync(path.join(out, name), image.toPNG());
}
function snapshot() {
  const $ = (selector) => document.querySelector(selector);
  const rect = (element) => {
    const { x, y, width, height, top, right, bottom, left } = element.getBoundingClientRect();
    return { x, y, width, height, top, right, bottom, left };
  };
  return {
    heading: $('#heading').textContent,
    genus: $('#hero-genus').textContent,
    taxon: $('#hero-taxon').textContent,
    habitat: $('#hero-habitat').textContent,
    origin: $('#hero-origin').textContent,
    description: $('#description').textContent,
    dimensions: { width: innerWidth, height: innerHeight },
    header: rect($('header')),
    hero: rect($('.hero > div')),
    fields: ['#heading', '#hero-botany', '#description', '#status'].map((selector) => ({
      selector,
      ...rect($(selector)),
      scrollWidth: $(selector).scrollWidth,
      clientWidth: $(selector).clientWidth,
    })),
    controls: ['#add-flower', '#flower-switcher']
      .filter((selector) => !$(selector).hidden)
      .map((selector) => ({ selector, ...rect($(selector)) })),
  };
}
const read = () => run('(' + snapshot.toString() + ')()');
function expectKind(value, kind, name) {
  assert.equal(value.heading, name);
  for (const field of ['genus', 'taxon', 'habitat']) assert.equal(value[field], kind.botany[field]);
  assert.equal(value.origin, kind.origin);
  assert.ok(
    kind.botany.introductions.includes(value.description),
    kind.id + ' uses its own approved text',
  );
}
function checkLayout(label, value) {
  layouts.push({ label, ...value });
  const issues = [];
  if (value.hero.top < value.header.bottom - 1) issues.push('text overlaps header');
  if (value.hero.bottom > value.dimensions.height - 4) issues.push('text leaves viewport');
  for (const field of value.fields) {
    if (field.scrollWidth > field.clientWidth + 1)
      issues.push(field.selector + ' overflows horizontally');
    if (field.left < 0 || field.right > value.dimensions.width + 1)
      issues.push(field.selector + ' leaves viewport');
    for (const control of value.controls) {
      if (
        field.left < control.right &&
        field.right > control.left &&
        field.top < control.bottom &&
        field.bottom > control.top
      )
        issues.push(field.selector + ' overlaps ' + control.selector);
    }
  }
  if (issues.length) layoutFailures.push({ label, issues, value });
}
async function setDay(offset, hour = 12) {
  const at = new Date(2026, 10, 2 + offset, hour).getTime();
  await run(`Date.now=()=>${at};globalThis.dispatchEvent(new Event('focus'))`);
  return read();
}
app.whenReady().then(async () => {
  let failed = false;
  const watchdog = setTimeout(() => {
    console.error('Species details QA timed out');
    app.exit(1);
  }, 180000);
  try {
    assert.ok(catalog.length > 0);
    assert.equal(new Set(catalog.map((kind) => kind.id)).size, catalog.length);
    for (const kind of catalog) {
      for (const field of ['genus', 'taxon', 'habitat']) assert.ok(kind.botany[field]?.trim());
      assert.ok(kind.origin?.trim(), kind.id + ' planting origin');
      assert.equal(kind.botany.introductions.length, 3);
      assert.equal(new Set(kind.botany.introductions).size, 3);
      for (const text of kind.botany.introductions) {
        assert.ok([...text].length >= 25 && [...text].length <= 45, kind.id + ' concise copy');
        assert.doesNotMatch(text, /https?:|\]\(|陪伴/);
      }
    }
    pass(
      'All catalog species have complete classification and three distinct concise introductions',
    );
    await until(() => tray, 'tray');
    tray.emit('click');
    window = await until(
      () =>
        BrowserWindow.getAllWindows().find((win) =>
          win.webContents.getURL().endsWith('/garden-window.html'),
        ),
      'garden window',
    );
    await until(
      async () =>
        !window.webContents.isLoadingMainFrame() &&
        (await run(
          "!document.body.hasAttribute('data-loading') && !!document.querySelector('#add-flower').onclick",
        )),
      'ready page',
    );
    await settle();
    assert.deepEqual([window.getBounds().width, window.getBounds().height], [600, 320]);
    for (let index = 0; index < fixtureKinds.length; index++) {
      await call('select-flower', 'fixture-' + index);
      await page('status');
      const value = await read();
      expectKind(
        value,
        catalog.find((kind) => kind.id === fixtureKinds[index]),
        fixture.flowers[index].flower.name,
      );
      checkLayout('fixture-' + fixtureKinds[index], value);
      await capture(['01-sunflower.png', '02-long-name.png', '03-snow-rabbit.png'][index]);
    }
    pass(
      'Switching three real plants updates species metadata and approved descriptions independently',
    );
    for (const flowerId of ['fixture-1', 'fixture-2'])
      await call('plant-display', { flowerId, clusterId: null, shown: false });
    await page('status');
    await run("document.querySelector('#add-flower').click()");
    await settle();
    const picker = await run(
      `Array.from(document.querySelectorAll('.species [data-kind]'),button=>{const canvas=button.querySelector('canvas'),pixels=canvas.getContext('2d').getImageData(0,0,canvas.width,canvas.height).data,colors=new Set(),alphas=new Set();for(let i=0;i<pixels.length;i+=4){alphas.add(pixels[i+3]);if(pixels[i+3])colors.add(Array.from(pixels.slice(i,i+3)).join(','));}return {id:button.dataset.kind,genus:button.querySelector('.species-genus').textContent,taxon:button.querySelector('.species-taxon').textContent,habitat:button.querySelector('.species-habitat').textContent,origin:button.querySelector('.species-origin').textContent,accessibleName:button.getAttribute('aria-label'),colors:colors.size,alphas:[...alphas].sort((a,b)=>a-b),width:button.clientWidth,scrollWidth:button.scrollWidth};})`,
    );
    assert.equal(picker.length, catalog.length);
    for (const value of picker) {
      const kind = catalog.find((entry) => entry.id === value.id);
      for (const field of ['genus', 'taxon', 'habitat'])
        assert.equal(value[field], kind.botany[field]);
      assert.equal(value.origin, kind.origin);
      assert.ok(value.accessibleName.includes(kind.origin));
      assert.ok(value.colors >= 4 && value.colors <= 32);
      assert.deepEqual(value.alphas, [0, 255]);
      assert.ok(value.scrollWidth <= value.width + 1);
    }
    const bounds = window.getBounds(),
      work = screen.getDisplayMatching(window.getBounds()).workArea;
    assert.ok(bounds.height > 320 && bounds.height <= work.height);
    await capture('04-picker.png');
    await run("document.querySelector('#cancel-plant').click()");
    await settle();
    pass(
      'Picker displays all classification labels with original crisp pixel artwork and fits the display',
      picker,
    );
    for (const kind of catalog) {
      const flowerId = 'species-' + kind.id;
      await call('plant-display', { flowerId, clusterId: null, shown: true });
      await call('select-flower', flowerId);
      await page('status');
      const descriptions = [];
      for (let offset = 0; offset < 3; offset++) {
        const value = await setDay(offset);
        expectKind(value, kind, longName);
        descriptions.push(value.description);
        checkLayout(kind.id + '-day-' + offset, value);
        assert.equal(
          (await setDay(offset, 23)).description,
          value.description,
          'same local date remains stable',
        );
      }
      assert.equal(new Set(descriptions).size, 3, kind.id + ' shows all three texts');
      assert.equal(
        (await setDay(3)).description,
        descriptions[0],
        kind.id + ' repeats after three days',
      );
      await page('book');
      await page('status');
      assert.equal((await read()).description, descriptions[0], 'navigation retains the local day');
      tray.emit('click');
      await delay(30);
      assert.equal((await read()).description, descriptions[0], 'reopening retains the local day');
      await call('plant-display', { flowerId, clusterId: null, shown: false });
    }
    pass(
      `All ${catalog.length * 3} introductions rotate by local date, survive navigation/reopening, and stay with the correct species`,
    );
    if (layoutFailures.length) {
      console.error(
        JSON.stringify(
          layoutFailures.map(({ label, issues }) => ({ label, issues })),
          null,
          2,
        ),
      );
      throw Error(layoutFailures.length + ' layout cases overlap or overflow');
    }
    pass(
      `All ${catalog.length * 3} paragraphs fit with twelve-character names without covering navigation or flower controls`,
    );
    const saved = JSON.parse(fs.readFileSync(path.join(profile, 'garden.json')));
    assert.equal(saved.flowers.length, fixture.flowers.length);
    assert.equal(saved.flowers.filter(({ settings }) => !settings.hidden).length, 1);
    assert.equal(saved.flowers[0].id, 'fixture-0');
    assert.equal(saved.flowers[0].flower.name, '小葵');
    assert.equal(errors.length, 0, errors.join('\n'));
  } catch (error) {
    failed = true;
    errors.push(error.stack || String(error));
    console.error(error);
  } finally {
    fs.writeFileSync(
      path.join(out, 'report.json'),
      JSON.stringify(
        { passed: !failed, sourceRoot, profile, checks, layouts, layoutFailures, errors },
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
