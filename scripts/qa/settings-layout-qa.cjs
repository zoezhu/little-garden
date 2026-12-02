const { qaDirectory } = require('../lib/release-paths.cjs');
// Exercise real menu windows with an isolated garden. Never reads the user's save.
// Usage: electron scripts/qa/settings-layout-qa.cjs [--archive=/path/to/app.asar]
const electron = require('electron');
const { app, BrowserWindow, screen } = electron;
const fs = require('node:fs'),
  path = require('node:path'),
  os = require('node:os');
const assert = require('node:assert/strict'),
  Module = require('node:module');
const root = path.join(__dirname, '../..');
const archiveArg = process.argv.find((arg) => arg.startsWith('--archive='));
const sourceRoot = archiveArg ? path.resolve(archiveArg.slice(10)) : root;
const catalog = require(path.join(sourceRoot, 'src/data/species.json'));
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'bloom-settings-layout-qa-'));
const out = qaDirectory(root, 'settings-layout' + (archiveArg ? '-packaged' : ''));
const { create } = require(path.join(sourceRoot, 'src/domain/lifecycle.cjs'));
const now = Date.now(),
  flower = create('sunflower', 'QA 原来的小花', now);
const fixture = {
  version: 2,
  activeFlowerId: 'original',
  settings: {},
  flowers: [
    {
      id: 'original',
      flower,
      settings: {
        pot: 'cream',
        size: 160,
        transparency: 0,
        facing: 'auto',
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
fs.writeFileSync(path.join(profile, 'garden.json'), JSON.stringify(fixture));
let tray, settingsWindow, flowerWindow;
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
async function until(predicate, label, timeout = 15000) {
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
async function run(script, win = settingsWindow) {
  return win.webContents.executeJavaScript(script);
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
    return Date.now() - since >= 400 && settingsWindow.getBounds();
  }, 'stable menu window');
}
async function page(name) {
  await run(`document.querySelector('[data-page="${name}"]').click()`);
  await delay(120);
  return settle();
}
function withinWorkArea() {
  const bounds = settingsWindow.getBounds(),
    area = screen.getDisplayMatching(bounds).workArea;
  assert.ok(bounds.x >= area.x && bounds.y >= area.y, 'window origin stays in work area');
  assert.ok(
    bounds.x + bounds.width <= area.x + area.width &&
      bounds.y + bounds.height <= area.y + area.height,
    'window bottom and right stay in work area',
  );
  return { bounds, area };
}
async function layout() {
  return {
    bounds: settingsWindow.getBounds(),
    ...(await run(
      `(()=>{const main=document.querySelector('main');return{viewportHeight:innerHeight,mainHeight:main.clientHeight,contentHeight:main.scrollHeight,scrollTop:main.scrollTop};})()`,
    )),
  };
}
async function visible(selector) {
  return run(
    `(()=>{const e=document.querySelector(${JSON.stringify(selector)}),r=e.getBoundingClientRect();return !e.hidden&&r.height>0&&r.top>=42&&r.bottom<=innerHeight&&r.left>=0&&r.right<=innerWidth;})()`,
  );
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

app.whenReady().then(async () => {
  let failed = false;
  const watchdog = setTimeout(() => {
    console.error('Settings layout QA timed out');
    app.exit(1);
  }, 120000);
  try {
    await until(() => tray, 'tray');
    tray.emit('click');
    settingsWindow = await until(() => windows('garden-window')[0], 'menu window');
    await until(
      async () =>
        !settingsWindow.webContents.isLoadingMainFrame() &&
        (await run('!!document.querySelector("#add-flower").onclick')),
      'interactive status',
    );
    flowerWindow = await until(() => windows('desktop-flower')[0], 'flower window');
    await until(
      async () =>
        !flowerWindow.webContents.isLoadingMainFrame() &&
        (await run('!!window.bloom', flowerWindow)),
      'flower loaded',
    );
    await delay(300);
    await settle();
    const original = settingsWindow.getBounds(),
      flowerBounds = flowerWindow.getBounds();
    assert.equal(original.width, 600);
    assert.equal(original.height, 320);
    measurements.status = await layout();
    await capture('01-status.png');
    pass('The status page retains its original 600 × 320 window', measurements.status);

    await page('settings');
    measurements.settings = await layout();
    assert.equal(measurements.settings.bounds.width, original.width);
    assert.ok(measurements.settings.bounds.height > original.height, 'settings grows vertically');
    assert.ok(
      measurements.settings.mainHeight > measurements.status.mainHeight * 1.4,
      'settings gets materially more room',
    );
    assert.ok(
      measurements.settings.contentHeight - measurements.settings.mainHeight <
        measurements.settings.contentHeight - measurements.status.mainHeight,
      'less settings content needs scrolling',
    );
    assert.ok(await visible('#size'), 'size control is directly visible');
    withinWorkArea();
    await capture('02-settings.png');
    await run('document.querySelector("#vacation-start").scrollIntoView({block:"center"})');
    assert.ok(await visible('#vacation-start'), 'last settings controls remain reachable');
    pass(
      'Settings expands to fit content, retains width and keeps all controls reachable',
      measurements.settings,
    );

    let resizeCount = 0;
    const resized = () => resizeCount++;
    settingsWindow.on('resize', resized);
    const scrollBefore = await run('document.querySelector("main").scrollTop');
    for (let i = 0; i < 3; i++) {
      await call('settings-save', {});
      await delay(100);
    }
    await settle();
    assert.equal(resizeCount, 0, 'unchanged state broadcasts must not resize');
    assert.equal(
      await run('document.querySelector("main").scrollTop'),
      scrollBefore,
      'broadcasts preserve scroll position',
    );
    pass('Repeated saved-state updates preserve menu size and scroll position');

    await run(
      'document.querySelector("#vacation-return").value="";document.querySelector("#vacation-start").click()',
    );
    await until(
      async () => await run('document.querySelector("#message").textContent.includes("回来日期")'),
      'validation message',
    );
    await settle();
    const messageResizes = resizeCount;
    await delay(600);
    assert.equal(resizeCount, messageResizes, 'message layout does not loop');
    withinWorkArea();
    assert.ok(
      (await run('document.querySelector("main").scrollTop')) >= scrollBefore,
      'showing a message does not reset scroll to top',
    );
    measurements.message = await layout();
    pass('Validation messages settle without resize loops or a scroll reset', measurements.message);
    settingsWindow.removeListener('resize', resized);

    assert.deepEqual(
      await run('Array.from(document.querySelectorAll("[data-page]"), el => el.dataset.page)'),
      ['status', 'book', 'settings'],
    );
    assert.equal(await run('!!document.querySelector("#ending,#farewell,#goodbye")'), false);
    for (const selector of ['#plant-display', '#memory', '#export']) {
      await run(
        `document.querySelector(${JSON.stringify(selector)}).scrollIntoView({block:"center"})`,
      );
      assert.ok(await visible(selector), selector + ' remains reachable in settings');
    }
    assert.equal(await run('document.querySelector("#plant-display").tagName'), 'BUTTON');
    assert.equal(await run('document.querySelector("#plant-display").dataset.shown'), 'true');
    assert.equal(await run('document.querySelector("#plant-display").disabled'), true);
    assert.equal(
      await run('document.querySelector("#plant-display").textContent'),
      `隐藏「${flower.name}」`,
    );
    await run('document.querySelector("#plant-display").click()');
    assert.equal(
      (await call('state')).settings.hidden,
      false,
      'an ineligible plant stays displayed',
    );
    assert.match(await run('document.querySelector("#plant-display-help").textContent'), /10天/);
    assert.equal(await run('!!document.querySelector("#plant-memory #memory")'), true);
    assert.equal(await run('!!document.querySelector("#app-settings #export")'), true);
    await capture('03-export-settings.png');
    pass(
      'Three navigation tabs expose display, saved images and export in settings without removal controls',
    );
    await page('status');
    assert.equal(settingsWindow.getBounds().height, original.height);
    assert.equal(settingsWindow.getBounds().width, original.width);
    pass('Returning to status restores its original size');

    await run('document.querySelector("#add-flower").click()');
    await settle();
    measurements.planting = await layout();
    assert.ok(measurements.planting.bounds.height > original.height);
    assert.equal(measurements.planting.bounds.width, original.width);
    assert.ok(await visible('#cancel-plant'));
    assert.equal(await run('document.querySelectorAll("[data-kind]").length'), catalog.length);
    await capture('04-planting.png');
    await run(
      'document.querySelector("#plant").scrollIntoView({block:"center"});document.querySelector("#name").value="保留选花草稿";document.querySelector("[data-kind=rose]").click()',
    );
    assert.ok(await visible('#plant'), 'plant button can be reached');
    const draftScroll = await run('document.querySelector("main").scrollTop'),
      draftBounds = settingsWindow.getBounds();
    await call('settings-save', {});
    await settle();
    assert.deepEqual(settingsWindow.getBounds(), draftBounds);
    assert.equal(await run('document.querySelector("main").scrollTop'), draftScroll);
    assert.equal(await run('document.querySelector("#name").value'), '保留选花草稿');
    assert.equal(await run('document.querySelector("[data-kind].selected").dataset.kind'), 'rose');
    pass(
      'Adding a plant expands the picker and retains the draft and scroll on updates',
      measurements.planting,
    );
    await run('document.querySelector("#cancel-plant").click()');
    await settle();
    assert.equal(settingsWindow.getBounds().height, original.height);
    pass('Canceling planting restores the status window');

    const area = screen.getDisplayMatching(settingsWindow.getBounds()).workArea;
    settingsWindow.setPosition(
      area.x + Math.max(0, area.width - original.width - 8),
      area.y + area.height - original.height,
    );
    await page('settings');
    const bottom = withinWorkArea();
    assert.ok(
      bottom.bounds.y < area.y + area.height - original.height,
      'window moves upward when growing near screen bottom',
    );
    measurements.bottom = bottom;
    await capture('05-bottom-clamped.png');
    pass('Expanding near the screen bottom stays within the work area', bottom);

    await page('status');
    settingsWindow.setBounds({ x: area.x + 20, y: area.y + 20, width: 720, height: 320 });
    await delay(100);
    await page('settings');
    assert.equal(settingsWindow.getBounds().width, 720, 'a user-chosen width is retained');
    withinWorkArea();
    await page('status');
    assert.equal(settingsWindow.getBounds().width, 720);
    assert.equal(settingsWindow.getBounds().height, 320);
    pass('Tab changes retain a user-chosen width while restoring status height');
    assert.deepEqual(
      flowerWindow.getBounds(),
      flowerBounds,
      'menu layout cannot move or resize the desktop flower',
    );
    const saved = JSON.parse(fs.readFileSync(path.join(profile, 'garden.json')));
    assert.equal(saved.flowers.length, 1);
    assert.equal(saved.flowers[0].flower.name, flower.name);
    assert.deepEqual(saved.flowers[0].settings, fixture.flowers[0].settings);
    assert.equal(errors.length, 0, errors.join('\n'));
    pass('The original flower window and saved settings remain unchanged');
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
