// Production rendering at the desktop's real backing and CSS sizes. No garden is loaded.
const { app, BrowserWindow } = require('electron');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { qaDirectory } = require('../lib/release-paths.cjs');

const root = path.resolve(__dirname, '../..');
const argument = (name) =>
  process.argv
    .find((value) => value.startsWith(`--${name}=`))
    ?.split('=')
    .slice(1)
    .join('=');
const label = argument('label') || 'current';
if (!/^[a-z0-9-]+$/i.test(label)) throw Error('Use a simple --label name');
const comparisonLabel = argument('compare');
if (comparisonLabel && !/^[a-z0-9-]+$/i.test(comparisonLabel))
  throw Error('Use a simple --compare name');
const fallback = process.argv.includes('--fallback');
const sourceRoot = argument('archive') ? path.resolve(argument('archive')) : root;
const output = qaDirectory(root, `stage-proportions-${label}`);
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'bloom-proportions-qa-'));
app.setPath('userData', path.join(profile, 'profile'));
app.commandLine.appendSwitch('disable-renderer-backgrounding');

async function inspect(urls, options) {
  if (options.fallback) {
    const original = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (type, ...args) {
      return /webgl/i.test(type) ? null : original.call(this, type, ...args);
    };
  }
  const [art, mesh, catalog, growth, proportions, cutout] = await Promise.all([
    import(urls.art),
    options.fallback ? null : import(urls.mesh),
    import(urls.catalog),
    import(urls.growth),
    urls.proportions ? import(urls.proportions) : null,
    import(urls.cutout),
  ]);
  await art.ready;
  if (mesh) await mesh.ready;
  const canvasOf = (w, h) => {
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    return c;
  };
  const backing = canvasOf(560, 720),
    small = canvasOf(160, 213),
    foliageBacking = canvasOf(560, 720);
  const ctx = backing.getContext('2d', { willReadFrequently: true });
  const sc = small.getContext('2d', { willReadFrequently: true });
  const fc = foliageBacking.getContext('2d');
  const comparisonSheets = await Promise.all(
    (options.comparisonSheets || []).map(
      (url) =>
        new Promise((resolve, reject) => {
          const image = new Image();
          image.onload = () => {
            const c = canvasOf(image.naturalWidth, image.naturalHeight);
            c.getContext('2d').drawImage(image, 0, 0);
            resolve(c);
          };
          image.onerror = reject;
          image.src = url;
        }),
    ),
  );
  const compare = (picture, index, column, foliage, unscaledFoliage) => {
    if (!comparisonSheets.length) return null;
    if (!options.comparisonRecords[index]) return null;
    const row = index % 5,
      prior = comparisonSheets[Math.floor(index / 5)]
        .getContext('2d')
        .getImageData(column * 200 + 20, 72 + row * 263, 160, 213).data,
      current = canvasOf(160, 213),
      cc = current.getContext('2d');
    cc.fillStyle = '#f7f5ee';
    cc.fillRect(0, 0, 160, 213);
    cc.drawImage(picture, 0, 0);
    const next = cc.getImageData(0, 0, 160, 213).data,
      // Earlier cutouts misclassified low leaf tips as soil. Use the corrected
      // mask at its old size when deciding which pixels belong to fixed ground.
      oldFoliage = unscaledFoliage || options.comparisonRecords[index].measurements[column].foliage,
      outside = (x, y, box) =>
        x < box.left - 1 || x > box.right + 1 || y < box.top - 1 || y > box.bottom + 1;
    let changed = 0,
      outsideFoliage = 0,
      anyOutsideFoliage = 0,
      maxOutsideDifference = 0;
    for (let y = 0; y < 213; y++)
      for (let x = 0; x < 160; x++) {
        const i = (y * 160 + x) * 4;
        if (next.slice(i, i + 4).every((value, channel) => value === prior[i + channel])) continue;
        changed++;
        if (outside(x, y, oldFoliage) && outside(x, y, foliage)) {
          const difference = Math.max(
            ...next.slice(i, i + 4).map((value, channel) => Math.abs(value - prior[i + channel])),
          );
          anyOutsideFoliage++;
          maxOutsideDifference = Math.max(maxOutsideDifference, difference);
          if (difference > 1) outsideFoliage++;
        }
      }
    return {
      changedPixels: changed,
      changedOutsideFoliage: outsideFoliage,
      anyOutsideFoliage,
      maxOutsideDifference,
    };
  };
  const difference = (before, after, foliageBoxes = []) => {
    const a = before.getContext('2d').getImageData(0, 0, 160, 213).data,
      b = after.getContext('2d').getImageData(0, 0, 160, 213).data;
    let changed = 0,
      material = 0,
      maximum = 0,
      fixedMaterial = 0,
      fixedMaximum = 0;
    for (let i = 0; i < a.length; i += 4) {
      let delta = Math.abs(a[i + 3] - b[i + 3]);
      for (let channel = 0; channel < 3; channel++)
        delta = Math.max(
          delta,
          Math.abs(a[i + channel] * a[i + 3] - b[i + channel] * b[i + 3]) / 255,
        );
      if (delta) changed++;
      if (delta > 1) material++;
      maximum = Math.max(maximum, delta);
      const x = (i / 4) % 160,
        y = Math.floor(i / 4 / 160);
      if (
        foliageBoxes.length &&
        foliageBoxes.every(
          (box) => x < box.left - 1 || x > box.right + 1 || y < box.top - 1 || y > box.bottom + 1,
        )
      ) {
        if (delta > 1) fixedMaterial++;
        fixedMaximum = Math.max(fixedMaximum, delta);
      }
    }
    return { changed, material, maximum, fixedMaterial, fixedMaximum };
  };
  const DAY = 86400000,
    origin = Date.UTC(2026, 0, 1);
  const flowerAt = (kind, age) => ({
    kind: kind.id,
    growth: Math.min(kind.days, age) * DAY,
    checked: origin + age * DAY,
    planted: origin,
    bloomed: age >= kind.days ? origin + kind.days * DAY : null,
    wilt: 0,
    dead: false,
  });
  const stats = (c) => {
    const pixels = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
    let left = c.width,
      top = c.height,
      right = -1,
      bottom = -1,
      area = 0,
      edge = 0;
    for (let y = 0; y < c.height; y++)
      for (let x = 0; x < c.width; x++) {
        if (pixels[(y * c.width + x) * 4 + 3] <= 16) continue;
        area++;
        left = Math.min(left, x);
        top = Math.min(top, y);
        right = Math.max(right, x);
        bottom = Math.max(bottom, y);
        if (!x || !y || x === c.width - 1 || y === c.height - 1) edge++;
      }
    return {
      left,
      top,
      right,
      bottom,
      width: right - left + 1,
      height: bottom - top + 1,
      area,
      edge,
    };
  };
  const project = (source) => {
    sc.clearRect(0, 0, 160, 213);
    sc.drawImage(source, 0, 0, 160, 213);
    return stats(small);
  };
  function render(flower, pot = 'soil', progress = 0, action = null) {
    const calls = [],
      original = ctx.drawImage;
    ctx.drawImage = function (image, ...args) {
      if (image.width === 1000 && image.height === 1000)
        calls.push({ args, transform: Array.from(this.getTransform().toFloat64Array()) });
      return original.call(this, image, ...args);
    };
    try {
      art.paint(backing, flower, pot, 1, progress, action);
    } finally {
      ctx.drawImage = original;
    }
    const whole = project(backing);
    const picture = canvasOf(160, 213);
    picture.getContext('2d').drawImage(small, 0, 0);
    const p = growth.growthProfile(flower),
      call = calls[0];
    let unscaledFoliage;
    fc.setTransform(1, 0, 0, 1, 0, 0);
    fc.clearRect(0, 0, 560, 720);
    if (call) {
      const m = call.transform;
      fc.setTransform(m[0], m[1], m[4], m[5], m[12], m[13]);
      const frame = mesh
        ? mesh.frame(
            flower.kind,
            p.stage,
            (progress * art.gestureDurationMs) / 1000,
            p,
            action ? { action, progress, strength: 1 } : null,
            true,
          )
        : cutout.plantSource(flower.kind, p.stage);
      fc.drawImage(frame, ...call.args);
      unscaledFoliage = project(foliageBacking);
      fc.save();
      fc.setTransform(1, 0, 0, 1, 0, 0);
      fc.clearRect(0, 0, 560, 720);
      fc.restore();
      fc.drawImage(
        proportions
          ? proportions.proportionedFrame(frame, flower.kind, p.stage, p.plantScale, true)
          : frame,
        ...call.args,
      );
    }
    const foliage = project(foliageBacking);
    return { whole, foliage, unscaledFoliage, picture, camera: call };
  }
  const headings = ['刚种下', '幼苗末期', '出现花苞', '盛开'];
  const contacts = [],
    records = [],
    pots = [],
    motions = [],
    failures = [];
  let sheet, sheetContext;
  for (const [index, kind] of catalog.speciesList.entries()) {
    if (index % 5 === 0) {
      sheet = canvasOf(800, 1390);
      sheetContext = sheet.getContext('2d');
      sheetContext.fillStyle = '#f7f5ee';
      sheetContext.fillRect(0, 0, sheet.width, sheet.height);
      sheetContext.font = '17px sans-serif';
      sheetContext.fillStyle = '#465343';
      headings.forEach((name, column) => sheetContext.fillText(name, column * 200 + 60, 30));
      contacts.push(sheet);
    }
    const ages = [0, kind.stages[1] - 1e-5, kind.stages[1], kind.days + 3];
    const row = index % 5,
      measurements = [];
    sheetContext.fillStyle = '#465343';
    sheetContext.font = '17px sans-serif';
    sheetContext.fillText(kind.name, 15, 64 + row * 263);
    for (const [column, age] of ages.entries()) {
      const flower = flowerAt(kind, age),
        result = render(flower),
        comparison = compare(result.picture, index, column, result.foliage, result.unscaledFoliage);
      if (result.whole.edge || !result.whole.area)
        failures.push(`${kind.id}/${column}: clipping or empty image`);
      if ((index < 10 || column === 3) && comparison?.changedPixels)
        failures.push(`${kind.id}/${column}: unchanged species or bloom pixels changed`);
      if (comparison?.changedOutsideFoliage)
        failures.push(`${kind.id}/${column}: fixed region outside foliage changed`);
      sheetContext.drawImage(result.picture, column * 200 + 20, 72 + row * 263);
      sheetContext.font = '11px sans-serif';
      sheetContext.fillStyle = '#829074';
      sheetContext.fillText(
        `枝叶 ${result.foliage.width}×${result.foliage.height} · ${result.foliage.area}px`,
        column * 200 + 20,
        298 + row * 263,
      );
      measurements.push({
        age,
        stage: growth.growthProfile(flower).stage,
        whole: result.whole,
        foliage: result.foliage,
        unscaledFoliage: result.unscaledFoliage,
        comparison,
      });
    }
    const start = measurements[0].foliage,
      bloom = measurements[3].foliage;
    records.push({
      kind: kind.id,
      name: kind.name,
      measurements,
      seedlingToBloom: {
        width: start.width / bloom.width,
        height: start.height / bloom.height,
        area: start.area / bloom.area,
      },
    });
    for (const pot of ['cream', 'clay', 'black', 'enamel', 'pixel']) {
      const result = render(flowerAt(kind, 0), pot);
      const foliageDifference = {
        width: result.foliage.width - measurements[0].foliage.width,
        height: result.foliage.height - measurements[0].foliage.height,
      };
      pots.push({
        kind: kind.id,
        pot,
        whole: result.whole,
        foliage: result.foliage,
        foliageDifference,
      });
      if (result.whole.edge || !result.whole.area)
        failures.push(`${kind.id}/${pot}: clipping or empty image`);
      if (
        index >= 10 &&
        (Math.abs(foliageDifference.width) > 2 || Math.abs(foliageDifference.height) > 2)
      )
        failures.push(`${kind.id}/${pot}: soil and pot apply different plant scale`);
    }
    if (index >= 10) {
      for (const age of [0, kind.stages[1], kind.days + 3]) {
        const flower = flowerAt(kind, age),
          baseline = render(flower),
          stage = growth.growthProfile(flower).stage;
        for (const action of [null, 'wave', 'nod', 'peek']) {
          const progress = action === 'peek' ? 0.62 : action ? 0.29 : 2.1 / 4.8,
            active = render(flower, 'soil', progress, action),
            end = render(flower, 'soil', 1, action),
            move = difference(baseline.picture, active.picture, [baseline.foliage, active.foliage]),
            rest = difference(baseline.picture, end.picture),
            fixedCamera =
              JSON.stringify(baseline.camera) === JSON.stringify(active.camera) &&
              JSON.stringify(baseline.camera) === JSON.stringify(end.camera);
          motions.push({
            kind: kind.id,
            stage,
            action: action || 'reminder',
            move,
            rest,
            fixedCamera,
            edge: active.whole.edge,
          });
          const name = `${kind.id}/${stage}/${action || 'reminder'}`;
          if (options.fallback ? move.maximum !== 0 : move.material <= 8)
            failures.push(
              `${name}: unexpected ${options.fallback ? 'fallback movement' : 'lack of movement'}`,
            );
          if (rest.maximum !== 0)
            failures.push(`${name}: animation does not return exactly to rest`);
          if (!fixedCamera) failures.push(`${name}: animation changes drawing camera`);
          if (move.fixedMaterial)
            failures.push(`${name}: animation moves fixed soil outside foliage`);
          if (active.whole.edge) failures.push(`${name}: animation clips at canvas edge`);
        }
      }
    }
  }
  let towerComparison = null;
  if (comparisonSheets.length) {
    const towerIndex = catalog.speciesList.findIndex((kind) => kind.id === 'rheum-nobile'),
      towerRow = towerIndex % 5,
      contactIndex = Math.floor(towerIndex / 5),
      c = canvasOf(720, 530),
      cc = c.getContext('2d');
    cc.fillStyle = '#f7f5ee';
    cc.fillRect(0, 0, c.width, c.height);
    cc.fillStyle = '#465343';
    cc.font = '20px sans-serif';
    cc.fillText('塔黄 · 修改前', 95, 36);
    cc.fillText('塔黄 · 修改后', 455, 36);
    // Enlarge the actual same-size desktop crops equally; this is not an
    // independent mockup or a separately normalized plant illustration.
    cc.drawImage(
      comparisonSheets[contactIndex],
      20,
      72 + towerRow * 263,
      160,
      213,
      20,
      70,
      320,
      426,
    );
    cc.drawImage(contacts[contactIndex], 20, 72 + towerRow * 263, 160, 213, 380, 70, 320, 426);
    towerComparison = c.toDataURL('image/png').split(',')[1];
  }
  return {
    records,
    pots,
    motions,
    failures,
    towerComparison,
    contacts: contacts.map((c) => c.toDataURL('image/png').split(',')[1]),
  };
}

app.whenReady().then(async () => {
  app.dock?.hide();
  fs.mkdirSync(output, { recursive: true });
  const page = path.join(profile, 'renderer.html');
  fs.writeFileSync(page, '<!doctype html><meta charset="utf-8"><body></body>');
  const win = new BrowserWindow({
    show: false,
    width: 1000,
    height: 800,
    webPreferences: {
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
    },
  });
  const errors = [];
  const watchdog = setTimeout(() => app.exit(1), 180000);
  let report = {};
  try {
    win.webContents.on('console-message', (event) => {
      if (event.level === 'error' || event.level === 3) errors.push(event.message);
    });
    await win.loadFile(page);
    const urls = Object.fromEntries(
      Object.entries({
        art: 'src/rendering/plant-renderer.js',
        mesh: 'src/rendering/plant-mesh-renderer.js',
        catalog: 'src/data/species.js',
        growth: 'src/rendering/growth-profile.js',
        cutout: 'src/rendering/plant-cutout.js',
      }).map(([key, file]) => [key, pathToFileURL(path.join(sourceRoot, file)).href]),
    );
    const proportionPath = path.join(sourceRoot, 'src/rendering/plant-proportions.js');
    if (fs.existsSync(proportionPath)) urls.proportions = pathToFileURL(proportionPath).href;
    const options = { fallback };
    if (comparisonLabel) {
      const directory = qaDirectory(root, `stage-proportions-${comparisonLabel}`);
      options.comparisonRecords = JSON.parse(
        fs.readFileSync(path.join(directory, 'report.json'), 'utf8'),
      ).records;
      options.comparisonSheets = Array.from(
        { length: Math.ceil(options.comparisonRecords.length / 5) },
        (_, index) => pathToFileURL(path.join(directory, `contact-${index + 1}.png`)).href,
      );
    }
    report = await win.webContents.executeJavaScript(
      `(${inspect.toString()})(${JSON.stringify(urls)},${JSON.stringify(options)})`,
    );
    for (const [index, data] of report.contacts.entries())
      fs.writeFileSync(path.join(output, `contact-${index + 1}.png`), Buffer.from(data, 'base64'));
    delete report.contacts;
    if (report.towerComparison)
      fs.writeFileSync(
        path.join(output, 'tower-comparison.png'),
        Buffer.from(report.towerComparison, 'base64'),
      );
    delete report.towerComparison;
  } catch (error) {
    errors.push(error.stack || String(error));
  } finally {
    clearTimeout(watchdog);
    report = {
      passed: !errors.length && !report.failures?.length,
      label,
      fallback,
      comparisonLabel,
      sourceRoot,
      createdAt: new Date().toISOString(),
      ...report,
      errors,
    };
    fs.writeFileSync(path.join(output, 'report.json'), JSON.stringify(report, null, 2) + '\n');
    console.log(
      JSON.stringify({
        passed: report.passed,
        records: report.records?.length,
        failures: report.failures,
        errors,
        output,
      }),
    );
    win.destroy();
    fs.rmSync(profile, { recursive: true, force: true });
    app.exit(report.passed ? 0 : 1);
  }
});
