const { qaDirectory } = require('../lib/release-paths.cjs');
const { readAsset } = require('../lib/protected-assets.cjs');
// Isolated production renderer audit. Never loads main/preload or a real garden.
// Usage: Electron scripts/qa/pot-assets-qa.cjs [--archive=/absolute/app.asar]
const { app, BrowserWindow } = require('electron');
const fs = require('node:fs'),
  path = require('node:path'),
  os = require('node:os'),
  crypto = require('node:crypto');
const { pathToFileURL } = require('node:url');
const root = path.join(__dirname, '../..');
const archiveArg = process.argv.find((value) => value.startsWith('--archive='));
const archiveIndex = process.argv.indexOf('--archive');
const archive =
  archiveArg?.slice(10) || (archiveIndex >= 0 ? process.argv[archiveIndex + 1] : null);
const sourceRoot = archive ? path.resolve(archive) : root;
const out = qaDirectory(root, 'pot-assets' + (archive ? '-packaged' : ''));
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'bloom-pot-assets-qa-'));
app.setPath('userData', path.join(profile, 'profile'));
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.on('window-all-closed', () => {});

async function inspect(urls, denyWebGL, expectedKinds) {
  const checks = [],
    failures = [],
    records = [],
    contacts = {},
    diagnostics = [];
  const check = (pass, label, data) => {
    checks.push({ pass: !!pass, label, ...(data === undefined ? {} : { data }) });
    if (!pass) failures.push(label);
  };
  // Readback-heavy QA must use one deterministic 2D backing mode throughout.
  // Otherwise Chromium migrates a frequently sampled canvas from GPU to CPU
  // mid-test and its interpolation rounding masquerades as changed artwork.
  const originalGetContext = HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.getContext = function (type, ...args) {
    if (denyWebGL && /webgl/i.test(type)) return null;
    if (denyWebGL && type === '2d')
      return originalGetContext.call(this, type, { ...args[0], willReadFrequently: true });
    return originalGetContext.call(this, type, ...args);
  };
  const art = await import(urls.art),
    sources = await import(urls.sources),
    growth = await import(urls.growth),
    rig = await import(urls.rig);
  await Promise.all([art.ready, sources.ready]);
  const organic = denyWebGL ? null : await import(urls.organic);
  const potModule = await import(urls.pot);
  await potModule.ready;
  const kinds = sources.species.map((item) => item.id),
    stages = ['seedling', 'bud', 'bloom'],
    pots = ['soil', 'cream', 'clay', 'black', 'enamel', 'pixel'];
  const make = (width = 560, height = 720) => {
    const canvas = Object.assign(document.createElement('canvas'), { width, height });
    canvas.getContext('2d', { willReadFrequently: true });
    return canvas;
  };
  const pixels = (canvas) =>
    canvas
      .getContext('2d', { willReadFrequently: true })
      .getImageData(0, 0, canvas.width, canvas.height);
  const hash = (data) => {
    let n = 2166136261;
    for (const value of data) n = Math.imul(n ^ value, 16777619);
    return n >>> 0;
  };
  const originalHashes = Object.fromEntries(
    kinds.flatMap((kind) =>
      stages.map((stage) => [
        kind + '/' + stage,
        hash(pixels(sources.assets[kind][stage].source).data),
      ]),
    ),
  );
  const bounds = (frame) => {
    const { width, height, data } = frame;
    let l = width,
      t = height,
      r = 0,
      b = 0,
      count = 0;
    for (let y = 0; y < height; y++)
      for (let x = 0; x < width; x++)
        if (data[(y * width + x) * 4 + 3] > 16) {
          l = Math.min(l, x);
          t = Math.min(t, y);
          r = Math.max(r, x + 1);
          b = Math.max(b, y + 1);
          count++;
        }
    return { l, t, r, b, count };
  };
  const delta = (a, b, top = 0, bottom = a.height) => {
    let material = 0,
      changed = 0,
      max = 0;
    for (
      let i = Math.max(0, Math.ceil(top)) * a.width * 4;
      i < Math.min(a.height, Math.ceil(bottom)) * a.width * 4;
      i += 4
    ) {
      let d = Math.abs(a.data[i + 3] - b.data[i + 3]);
      for (let ch = 0; ch < 3; ch++)
        d = Math.max(
          d,
          Math.abs((a.data[i + ch] * a.data[i + 3]) / 255 - (b.data[i + ch] * b.data[i + 3]) / 255),
        );
      if (d > 0) changed++;
      if (d > 3) material++;
      max = Math.max(max, d);
    }
    return { material, changed, max };
  };
  const flowerAt = (kind, days) => ({
    kind,
    growth: days * growth.DAY,
    wilt: 0,
    dead: false,
    bloomed: null,
  });
  const oldGround = (kind, stage) =>
    (kind === 'cosmos' && stage === 'bloom' ? 0.842 : rig.rigs[kind + '/' + stage].groundTop) *
    1000;
  // The previous soil compositor is preserved here as an independent baseline.
  function oldSoil(canvas, flower, progress = 0) {
    const ctx = canvas.getContext('2d'),
      w = canvas.width,
      h = canvas.height,
      kind = flower.kind;
    const profile = growth.growthProfile(flower),
      stage = profile.stage,
      asset = sources.assets[kind][stage],
      seed = sources.assets[kind].seedling,
      box = seed.displayBox || seed.box;
    let above = 0,
      below = 0;
    for (const [name, item] of Object.entries(sources.assets[kind])) {
      const root = oldGround(kind, name);
      above = Math.max(above, root - item.box.t);
      below = Math.max(below, item.box.b - root);
    }
    const factor = Math.min(
        (h * 0.8 * 0.56) / (box.b - box.t),
        (w - 16) / 1000,
        (h * 0.8) / (above + below + 40),
      ),
      x = w / 2 - 500 * factor,
      rootY = h * 0.92 - (seed.box.b - oldGround(kind, 'seedling')) * factor,
      y = rootY - oldGround(kind, stage) * factor;
    ctx.clearRect(0, 0, w, h);
    ctx.save();
    if (flower.dead) ctx.filter = 'grayscale(1) brightness(.65)';
    else if (flower.wilt > 0) ctx.filter = 'saturate(' + (1 - flower.wilt * 0.65) + ')';
    const lean = flower.dead ? 0.18 : (flower.wilt || 0) * 0.12;
    ctx.translate(w / 2, h * 0.92);
    ctx.rotate(lean);
    ctx.translate(-w / 2, -h * 0.92);
    ctx.drawImage(
      organic
        ? organic.frame(kind, stage, flower.dead ? 0 : progress * 4.8, profile)
        : asset.source,
      x,
      y,
      asset.width * factor,
      asset.height * factor,
    );
    ctx.restore();
  }
  function outside(flower, pot, progress = 0) {
    const pad = 180,
      c = make(560 + pad * 2, 720 + pad * 2),
      ctx = c.getContext('2d');
    ctx.translate(pad, pad);
    const viewport = { width: 560, height: 720 },
      proxy = new Proxy(ctx, {
        get(target, key) {
          if (key === 'canvas') return viewport;
          const value = target[key];
          return typeof value === 'function' ? value.bind(target) : value;
        },
        set(target, key, value) {
          target[key] = value;
          return true;
        },
      });
    art.paint({ ...viewport, getContext: () => proxy }, flower, pot, 1, progress);
    const frame = pixels(c);
    let count = 0;
    for (let y = 0; y < c.height; y++)
      for (let x = 0; x < c.width; x++)
        if (
          (x < pad || x >= pad + 560 || y < pad || y >= pad + 720) &&
          frame.data[(y * c.width + x) * 4 + 3] > 16
        )
          count++;
    return count;
  }
  check(
    JSON.stringify(kinds) === JSON.stringify(expectedKinds),
    'all catalog flowers are exercised',
  );
  check(art.gestureDurationMs === 4800, 'original passive gesture duration is retained');
  check(
    potModule.potDefinitions && Object.keys(potModule.potDefinitions).length === 5,
    'all five authored pot definitions are available',
  );
  const potImages = [];
  for (const pot of pots.slice(1)) {
    const entry = potModule.potAssets[pot],
      image = entry?.image || entry?.source || entry;
    check(
      !!image && image.width > 500 && image.height > 400,
      pot + ': full-resolution transparent PNG loaded',
    );
    const c = make(image.width, image.height);
    c.getContext('2d').drawImage(image, 0, 0);
    const data = pixels(c).data;
    let transparent = 0,
      painted = 0;
    for (let i = 3; i < data.length; i += 4) {
      if (!data[i]) transparent++;
      if (data[i] > 16) painted++;
    }
    check(
      transparent > image.width * image.height * 0.05 && painted > 1000,
      pot + ': authored image has real alpha transparency, not a white rectangle',
    );
    potImages.push({
      id: pot,
      width: image.width,
      height: image.height,
      url: image.src || null,
      transparent,
      painted,
      definition: potModule.potDefinitions[pot],
    });
  }
  for (const stage of stages) {
    const sheet = make(1080, 50 + kinds.length * 254),
      sc = sheet.getContext('2d');
    sc.fillStyle = '#f7f5ef';
    sc.fillRect(0, 0, sheet.width, sheet.height);
    sc.fillStyle = '#4f5d48';
    sc.font = '17px sans-serif';
    pots.forEach((pot, i) => sc.fillText(pot, i * 180 + 18, 28));
    for (const [row, kind] of kinds.entries()) {
      const schedule = growth.schedules[kind],
        start = stage === 'seedling' ? 0 : stage === 'bud' ? schedule.bud : schedule.bloom,
        end =
          stage === 'seedling'
            ? schedule.bud
            : stage === 'bud'
              ? schedule.bloom
              : schedule.bloom + 3,
        days = start + (end - start) * 0.45,
        flower = flowerAt(kind, days),
        next = flowerAt(kind, days + 0.25);
      check(
        growth.growthProfile(flower).stage === stage && growth.growthProfile(next).stage === stage,
        kind + '/' + stage + ': fixtures remain in the biological stage',
      );
      let originalSoil;
      for (const [column, pot] of pots.entries()) {
        const key = kind + '/' + stage + '/' + pot,
          c = make(),
          baseline = make();
        art.paint(c, flower, pot);
        const neutral = pixels(c),
          box = bounds(neutral),
          neutralPng = c.toDataURL();
        check(box.count > 200, key + ': visible production artwork');
        check(
          box.l > 0 && box.t > 0 && box.r < 560 && box.b < 720,
          key + ': visible silhouette has breathing room on all canvas edges',
          box,
        );
        check(outside(flower, pot) === 0, key + ': complete neutral pot/handle/flower fits canvas');
        if (pot === 'soil') {
          originalSoil = neutral;
          oldSoil(baseline, flower);
          check(
            delta(neutral, pixels(baseline)).max === 0,
            key + ': soil appearance is pixel-identical to previous compositor',
          );
        }
        const layout = pot === 'soil' ? null : potModule.potLayout(kind, stage, pot, 560, 720, 1);
        if (layout) {
          const asset = sources.assets[kind][stage],
            seed = sources.assets[kind].seedling,
            display = seed.displayBox || seed.box;
          let above = 0,
            below = 0;
          for (const [name, item] of Object.entries(sources.assets[kind])) {
            const root = oldGround(kind, name);
            above = Math.max(above, root - item.box.t);
            below = Math.max(below, item.box.b - root);
          }
          const factor = Math.min(
            (720 * 0.8 * 0.56) / (display.b - display.t),
            (560 - 16) / 1000,
            (720 * 0.8) / (above + below + 40),
          );
          check(
            Math.abs(layout.factor - factor) < 1e-9,
            key + ': pot does not change original flower scale',
          );
          const original = make(),
            oc = original.getContext('2d');
          oc.drawImage(
            organic ? organic.frame(kind, stage, 0, growth.growthProfile(flower)) : asset.source,
            layout.plant.x,
            layout.plant.y,
            1000 * factor,
            1000 * factor,
          );
          const upperEnd = Math.floor(
            Math.min(layout.visiblePotBounds.t, layout.plant.y + layout.anchor.soilCutY * factor) -
              3,
          );
          const flowerDifference = delta(neutral, pixels(original), 0, upperEnd);
          check(
            flowerDifference.material === 0,
            key + ': upper flower retains exact source color and anatomical proportions',
            flowerDifference,
          );
          const potImage = potImages.find((entry) => entry.id === pot);
          check(
            Math.abs(layout.pot.width / layout.pot.height - potImage.width / potImage.height) <
              1e-9,
            key + ': pot PNG scales uniformly without stretching',
          );
          check(
            layout.visiblePotBounds.l > 0 &&
              layout.visiblePotBounds.t > 0 &&
              layout.visiblePotBounds.r < 560 &&
              layout.visiblePotBounds.b < 720,
            key + ': complete authored alpha bounds including handle and base fit viewport',
            layout.visiblePotBounds,
          );
        }
        const lowerBand = layout?.visiblePotBounds
          ? Math.ceil(
              layout.visiblePotBounds.b -
                (layout.visiblePotBounds.b - layout.visiblePotBounds.t) * 0.35,
            )
          : Math.max(box.t, box.b - Math.max(10, Math.floor((box.b - box.t) * 0.12)));
        const bodyCount = (() => {
          let n = 0;
          for (let i = Math.ceil(lowerBand) * 560 * 4 + 3; i < neutral.data.length; i += 4)
            if (neutral.data[i] > 16) n++;
          return n;
        })();
        check(bodyCount > 50, key + ': stationary base audit includes visible pixels');
        art.paint(c, next, pot);
        const tomorrow = pixels(c),
          daily = delta(neutral, tomorrow),
          dailyBase = delta(neutral, tomorrow, lowerBand);
        if (!denyWebGL)
          check(daily.material > 5, key + ': anatomical daily growth remains visible');
        check(dailyBase.material === 0, key + ': base is not enlarged by daily growth', dailyBase);
        art.paint(c, flower, pot, 1, 2.1 / 4.8);
        const peak = pixels(c),
          motion = delta(neutral, peak),
          motionBase = delta(neutral, peak, lowerBand);
        check(
          denyWebGL ? motion.max === 0 : motion.material > 5,
          key + ': original organic animation remains functional',
        );
        check(
          motionBase.material === 0,
          key + ': base does not move with leaves/petals',
          motionBase,
        );
        check(
          outside(flower, pot, 2.1 / 4.8) === 0,
          key + ': complete moving silhouette fits canvas',
        );
        art.paint(c, flower, pot, 1, 1);
        check(delta(neutral, pixels(c)).max === 0, key + ': gesture returns exactly to neutral');
        if (!denyWebGL && pot !== 'soil')
          for (const action of ['wave', 'nod', 'peek']) {
            art.paint(c, flower, pot, 1, 0.42, action);
            const active = pixels(c);
            check(
              delta(neutral, active).material > 5,
              key + ': active ' + action + ' still moves botanical parts',
            );
            check(
              delta(neutral, active, lowerBand).material === 0,
              key + ': active ' + action + ' leaves the pot fixed',
            );
            art.paint(c, flower, pot, 1, 1, action);
            check(
              delta(neutral, pixels(c)).max === 0,
              key + ': active ' + action + ' returns to neutral',
            );
          }
        const dead = { ...flower, dead: true, wilt: 1 };
        art.paint(c, dead, pot);
        const deadFrame = pixels(c);
        art.paint(c, dead, pot, 1, 0.44);
        check(delta(deadFrame, pixels(c)).max === 0, key + ': dead plants do not animate');
        if (pot !== 'soil') {
          check(
            delta(neutral, deadFrame, lowerBand).max === 0,
            key + ': decorative pot retains original color and position when flower dies',
          );
          art.paint(c, { ...flower, wilt: 0.7 }, pot);
          check(
            delta(neutral, pixels(c), lowerBand).max === 0,
            key + ': decorative pot retains original color and position when flower wilts',
          );
          art.paint(c, flower, 'soil');
          check(
            delta(originalSoil, pixels(c)).max === 0,
            key +
              ': switching back to soil restores full original soil texture without stale plant-only cache',
          );
          art.paint(c, flower, pot);
          check(
            delta(neutral, pixels(c)).max === 0,
            key + ': switching back to pot restores masked plant texture without stale soil cache',
          );
        } else {
          oldSoil(baseline, dead);
          check(
            delta(deadFrame, pixels(baseline)).max === 0,
            key + ': old soil death appearance is preserved',
          );
        }
        art.paint(c, flower, pot);
        sc.drawImage(c, column * 180, row * 254 + 50, 180, 231.43);
        sc.fillStyle = '#69745e';
        sc.font = '12px sans-serif';
        sc.fillText(kind, column * 180 + 12, row * 254 + 290);
        if (pot === 'cream' || pot === 'enamel')
          diagnostics.push({
            key: key.replaceAll('/', '-'),
            neutral: neutralPng,
            peak: (() => {
              art.paint(c, flower, pot, 1, 2.1 / 4.8);
              return c.toDataURL();
            })(),
          });
        records.push({
          key,
          days,
          bounds: box,
          layout,
          lowerBand,
          bodyCount,
          daily,
          dailyBase,
          motion,
          motionBase,
        });
      }
    }
    contacts[stage + '.png'] = sheet.toDataURL();
  }
  for (const kind of kinds)
    for (const stage of stages)
      check(
        hash(pixels(sources.assets[kind][stage].source).data) ===
          originalHashes[kind + '/' + stage],
        kind + '/' + stage + ': original flower painting and color untouched',
      );
  const c = make();
  art.paint(c, flowerAt('sunflower', 0), 'cream');
  art.paint(c, null, 'cream');
  check(bounds(pixels(c)).count === 0, 'clearing a flower also clears its pot');
  return {
    mode: denyWebGL ? 'no-webgl' : 'normal',
    checks,
    failures,
    records,
    contacts,
    diagnostics,
    potImages,
    potExports: Object.keys(potModule),
  };
}

app.whenReady().then(async () => {
  let win,
    failed = false;
  const errors = [];
  const watchdog = setTimeout(() => {
    console.error('POT ASSETS QA timed out');
    app.exit(1);
  }, 240000);
  try {
    fs.mkdirSync(out, { recursive: true });
    const protectedPaths = [
      'src/rendering/plant-sources.js',
      'src/rendering/atlas-sources.js',
      'src/rendering/plant-mesh-renderer.js',
      'src/rendering/growth-profile.js',
      'src/rendering/plant-rig.js',
      'src/rendering/plant-renderer.js',
      'src/rendering/pot-renderer.js',
      'src/rendering/plant-cutout.js',
      'src/rendering/cosmos-bloom-renderer.js',
    ];
    const hashes = () =>
      Object.fromEntries(
        protectedPaths.map((file) => [
          file,
          crypto
            .createHash('sha256')
            .update(fs.readFileSync(path.join(sourceRoot, file)))
            .digest('hex'),
        ]),
      );
    const before = hashes(),
      urls = Object.fromEntries(
        [
          ['art', 'plant-renderer.js'],
          ['sources', 'plant-sources.js'],
          ['growth', 'growth-profile.js'],
          ['rig', 'plant-rig.js'],
          ['organic', 'plant-mesh-renderer.js'],
          ['pot', 'pot-renderer.js'],
        ].map(([key, file]) => [
          key,
          pathToFileURL(path.join(sourceRoot, 'src/rendering', file)).href,
        ]),
      );
    const approvedHashes = require('../../test/fixtures/visual/approved-pots.json'),
      artwork = require('../../src/data/artwork.json'),
      assetHashes = {};
    const hashFile = (file) =>
      crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
    for (const [id, expected] of Object.entries(approvedHashes)) {
      const actual = archive
        ? crypto.createHash('sha256').update(readAsset(sourceRoot, artwork.pots[id])).digest('hex')
        : hashFile(path.join(sourceRoot, artwork.pots[id]));
      if (actual !== expected)
        throw Error(id + ': production PNG differs from the approved design');
      assetHashes[id] = actual;
    }
    const html = path.join(profile, 'renderer.html');
    fs.writeFileSync(
      html,
      '<!doctype html><html><head><base href="' +
        pathToFileURL(path.join(sourceRoot, 'src/rendering/')).href +
        '"></head><body></body></html>',
    );
    const reports = [];
    for (const denyWebGL of [false, true]) {
      win = new BrowserWindow({
        show: false,
        width: 1080,
        height: 800,
        webPreferences: {
          contextIsolation: true,
          nodeIntegration: false,
          sandbox: true,
          backgroundThrottling: false,
        },
      });
      win.webContents.on('console-message', (event) => {
        if (event.level === 'error' || event.level === 3) errors.push(event.message);
      });
      await win.loadFile(html);
      const result = await win.webContents.executeJavaScript(
        '(' +
          inspect.toString() +
          ')(' +
          JSON.stringify(urls) +
          ',' +
          denyWebGL +
          ',' +
          JSON.stringify(require('../../src/data/species.json').map(({ id }) => id)) +
          ')',
      );
      for (const [name, png] of Object.entries(result.contacts))
        fs.writeFileSync(
          path.join(out, (denyWebGL ? 'fallback-' : '') + name),
          Buffer.from(png.split(',')[1], 'base64'),
        );
      if (!denyWebGL)
        for (const item of result.diagnostics)
          for (const state of ['neutral', 'peak'])
            fs.writeFileSync(
              path.join(out, item.key + '-' + state + '.png'),
              Buffer.from(item[state].split(',')[1], 'base64'),
            );
      delete result.contacts;
      delete result.diagnostics;
      reports.push(result);
      fs.writeFileSync(path.join(out, result.mode + '.json'), JSON.stringify(result, null, 2));
      console.log(
        result.mode +
          ': ' +
          result.checks.filter((item) => item.pass).length +
          '/' +
          result.checks.length +
          ' checks',
      );
      if (result.failures.length) {
        failed = true;
        console.error(result.failures.slice(0, 40).join('\n'));
        if (result.failures.length > 40)
          console.error(
            'Additional failures: ' + (result.failures.length - 40) + ' (see report JSON)',
          );
      }
      win.destroy();
      win = null;
    }
    const after = hashes();
    if (JSON.stringify(before) !== JSON.stringify(after))
      throw Error('QA modified protected source files');
    if (errors.length) throw Error('Renderer errors: ' + errors.join('\n'));
    fs.writeFileSync(
      path.join(out, 'report.json'),
      JSON.stringify(
        {
          createdAt: new Date().toISOString(),
          sourceRoot,
          profile,
          sourceUnchanged: true,
          assetHashes,
          errors,
          reports,
        },
        null,
        2,
      ),
    );
    console.log('POT ASSETS QA ' + (failed ? 'FAILED' : 'PASS') + ': ' + out);
  } catch (error) {
    failed = true;
    console.error(error.stack || error);
    fs.mkdirSync(out, { recursive: true });
    fs.writeFileSync(
      path.join(out, 'error.json'),
      JSON.stringify({ error: String(error.stack || error), errors }, null, 2),
    );
  } finally {
    clearTimeout(watchdog);
    if (win && !win.isDestroyed()) win.destroy();
    app.exit(failed ? 1 : 0);
  }
});
