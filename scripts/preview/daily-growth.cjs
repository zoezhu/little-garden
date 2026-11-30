const { qaDirectory } = require('../lib/release-paths.cjs');
const { app, BrowserWindow } = require('electron');
const path = require('node:path'),
  fs = require('node:fs'),
  assert = require('node:assert/strict');
const { createHash } = require('node:crypto');

const root = path.join(__dirname, '../..'),
  output = qaDirectory(root, 'daily-growth');
const show = process.argv.includes('--show'),
  requested = process.argv.find((value) => value.startsWith('--species='))?.slice(10);
app.setPath('userData', path.join(app.getPath('temp'), 'bloom-growth-preview-' + process.pid));
app.commandLine.appendSwitch('disable-renderer-backgrounding');
function bounded(promise, label, ms = 60000) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(Error(label + ' timed out')), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}
function execute(win, script, label) {
  return bounded(win.webContents.executeJavaScript(script), label);
}
function expression(method, ...args) {
  return (
    'window.growthPreview.' +
    method +
    '(' +
    args.map((value) => JSON.stringify(value)).join(',') +
    ')'
  );
}
function savePng(file, value) {
  fs.writeFileSync(file, Buffer.from(value, 'base64'));
}
function sourceVersions() {
  return Object.fromEntries(
    [
      'src/rendering/plant-renderer.js',
      'src/rendering/plant-mesh-renderer.js',
      'src/rendering/growth-profile.js',
      'src/data/species.json',
    ].map((file) => [
      file,
      createHash('sha256')
        .update(fs.readFileSync(path.join(root, file)))
        .digest('hex'),
    ]),
  );
}

app.whenReady().then(async () => {
  fs.mkdirSync(output, { recursive: true });
  const win = new BrowserWindow({
    width: 1090,
    height: 820,
    minWidth: 760,
    minHeight: 620,
    show: false,
    backgroundColor: '#f7f5ee',
    title: '一小株 · 每天长一点点',
    webPreferences: {
      backgroundThrottling: false,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  let failed = false;
  try {
    const rendererSources = sourceVersions();
    await bounded(
      win.loadFile(path.join(root, 'src/renderer/previews/daily-growth.html')),
      'load daily growth preview',
    );
    await execute(win, 'window.growthPreview.ready', 'prepare daily growth preview');
    const inventory = await execute(win, 'window.growthPreview.species', 'get flower inventory'),
      kinds = requested ? inventory.filter((kind) => kind.id === requested) : inventory;
    assert.ok(kinds.length, 'Unknown --species: ' + requested);
    assert.equal(
      new Set(inventory.map((kind) => kind.id)).size,
      inventory.length,
      'Flower inventory must have unique IDs',
    );
    for (const kind of inventory) {
      assert.ok(
        kind.days > kind.bud && kind.bud > kind.sprout,
        'Invalid growth stages for ' + kind.id,
      );
      assert.ok(kind.english && kind.name, 'Missing flower name for ' + kind.id);
    }
    const reports = [];
    for (const kind of kinds) {
      savePng(
        path.join(output, kind.id + '.png'),
        await execute(win, expression('exportContact', kind.id), 'export daily contact ' + kind.id),
      );
      const report = await execute(
        win,
        expression('qaSpecies', kind.id),
        'measure daily changes ' + kind.id,
      );
      reports.push(report);
      fs.writeFileSync(path.join(output, kind.id + '.json'), JSON.stringify(report, null, 2));
      const differences = report.days
        .slice(1)
        .map((day) => day.differenceFromYesterday.desktop.visibleChangedPixels);
      console.log(
        kind.id +
          ': ' +
          report.days.length +
          ' daily appearances; desktop changed pixels ' +
          differences.join(', '),
      );
    }
    const failures = reports.flatMap((report) =>
      report.days.flatMap((day) => {
        const problems = [];
        if (!day.full.visible || !day.desktop.visible) problems.push('plant missing');
        if (day.differenceFromYesterday?.desktop.visibleChangedPixels === 0)
          problems.push('no visible daily change at desktop scale');
        return problems.length ? [{ kind: report.kind, day: day.day, problems }] : [];
      }),
    );
    const ui = await execute(
      win,
      `(()=>{const preview=window.growthPreview;preview.setSpecies(${JSON.stringify(kinds[0].id)});preview.setAge(1,12);return{state:preview.state,ageLabel:document.querySelector('#age-label').textContent,todayLabel:document.querySelector('#today-label').textContent,tomorrowLabel:document.querySelector('#tomorrow-label').textContent,canvasCount:document.querySelectorAll('#gallery canvas').length};})()`,
      'check precise daily comparison controls',
    );
    assert.equal(ui.state.playing, false, 'Daily preview must not start automatic animation');
    assert.equal(ui.state.hour, 12);
    assert.equal(ui.state.cardCount, kinds[0].days + 7);
    assert.match(ui.tomorrowLabel, /第 2 天/);
    const sourcesStable = JSON.stringify(rendererSources) === JSON.stringify(sourceVersions());
    fs.writeFileSync(
      path.join(output, 'report.json'),
      JSON.stringify(
        {
          createdAt: new Date().toISOString(),
          readOnly: true,
          speciesCount: inventory.length,
          speciesIds: inventory.map((kind) => kind.id),
          normalization:
            'Fixed production 560 × 720 canvas and world-to-screen scale. Stems and individual organs grow; no daily silhouette fitting or soil zoom.',
          rendererSources,
          sourcesStable,
          failures,
          ui,
          reports,
        },
        null,
        2,
      ),
    );
    assert.ok(sourcesStable, 'Rendering sources changed during export; rerun the daily preview QA');
    assert.equal(failures.length, 0, 'Daily growth inspection failed: ' + JSON.stringify(failures));
    await execute(win, expression('setAge', 0, 0), 'reset preview to first day');
    console.log(
      'DAILY GROWTH PASS: ' + reports.length + ' flowers; read-only contacts in ' + output,
    );
    if (show) {
      win.show();
      win.focus();
      console.log(
        'PREVIEW OPEN pid=' + process.pid + '; isolated userData; production garden unchanged',
      );
    }
  } catch (error) {
    failed = true;
    console.error(error.stack || error);
  } finally {
    if (failed || !show) app.exit(failed ? 1 : 0);
  }
});
app.on('window-all-closed', () => app.quit());
