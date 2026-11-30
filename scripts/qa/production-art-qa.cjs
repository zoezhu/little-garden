const { qaDirectory } = require('../lib/release-paths.cjs');
/* Isolated renderer regression checks. Never loads main/app.cjs or the user's garden. */
const { app, BrowserWindow } = require('electron');
const fs = require('node:fs'),
  path = require('node:path'),
  os = require('node:os');
const { pathToFileURL } = require('node:url');
const root = path.join(__dirname, '../..'),
  out = qaDirectory(root, 'production-art');
const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'bloom-production-art-qa-'));
app.setPath('userData', path.join(sandbox, 'profile'));
app.on('window-all-closed', () => {});

async function suite(urls, denyWebGL, expectedKinds) {
  const failures = [],
    warnings = [],
    checks = [];
  const check = (condition, message) => {
    checks.push({ message, pass: !!condition });
    if (!condition) failures.push(message);
  };
  if (denyWebGL) {
    const original = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (type, ...args) {
      return /webgl/i.test(type) ? null : original.call(this, type, ...args);
    };
  }
  const a = await import(urls.art),
    sources = await import(urls.sources),
    growth = await import(urls.growth);
  await Promise.all([a.ready, sources.ready]);
  check(a.gestureDurationMs === 4800, 'production gesture uses the complete 4800 ms motion');
  const kinds = sources.species.map(({ id }) => id),
    stages = ['seedling', 'bud', 'bloom'];
  check(
    JSON.stringify(kinds) === JSON.stringify(expectedKinds),
    'all catalogued species are covered',
  );
  for (const kind of kinds)
    check(!!growth.schedules[kind], kind + ': production growth schedule exists');
  const pots = ['soil', 'clay', 'cream', 'black', 'enamel', 'pixel'];
  const config = growth.schedules,
    day = 86400000,
    planted = Date.UTC(2026, 0, 5, 9);
  const flowerAt = (kind, days) => ({
    kind,
    growth: Math.min(days, config[kind].bloom) * day,
    planted,
    checked: planted + days * day,
    bloomed: days >= config[kind].bloom ? planted + config[kind].bloom * day : null,
    wilt: 0,
    dead: false,
  });
  const make = (w = 560, h = 720) => {
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    return c;
  };
  const read = (c) =>
    c.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, c.width, c.height);
  const box = (data) => {
    const { width: w, height: h, data: p } = data;
    let l = w,
      t = h,
      r = 0,
      b = 0,
      count = 0;
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++)
        if (p[(y * w + x) * 4 + 3] > 12) {
          l = Math.min(l, x);
          t = Math.min(t, y);
          r = Math.max(r, x + 1);
          b = Math.max(b, y + 1);
          count++;
        }
    return { l, t, r, b, count };
  };
  const delta = (one, two, top = 0) => {
    let changed = 0,
      material = 0,
      max = 0,
      total = 0,
      samples = 0;
    for (let i = Math.max(0, Math.ceil(top)) * one.width * 4; i < one.data.length; i += 4) {
      const aa = one.data[i + 3] / 255,
        ba = two.data[i + 3] / 255;
      let value = Math.abs(one.data[i + 3] - two.data[i + 3]);
      for (let channel = 0; channel < 3; channel++)
        value = Math.max(value, Math.abs(one.data[i + channel] * aa - two.data[i + channel] * ba));
      if (value > 0) changed++;
      if (value > 3) material++;
      max = Math.max(max, value);
      total += value;
      samples++;
    }
    return { changed, material, max, mean: total / Math.max(1, samples) };
  };
  const components = (data) => {
    const { width: w, height: h, data: p } = data,
      seen = new Uint8Array(w * h),
      queue = new Int32Array(w * h),
      areas = [];
    for (let start = 0; start < seen.length; start++) {
      if (seen[start] || p[start * 4 + 3] < 24) continue;
      let head = 0,
        tail = 1;
      queue[0] = start;
      seen[start] = 1;
      while (head < tail) {
        const i = queue[head++],
          x = i % w,
          y = Math.floor(i / w);
        for (let dy = -1; dy <= 1; dy++)
          for (let dx = -1; dx <= 1; dx++) {
            const xx = x + dx,
              yy = y + dy,
              j = yy * w + xx;
            if (xx >= 0 && xx < w && yy >= 0 && yy < h && !seen[j] && p[j * 4 + 3] >= 24) {
              seen[j] = 1;
              queue[tail++] = j;
            }
          }
      }
      if (tail >= 24) areas.push(tail);
    }
    return areas.sort((x, y) => y - x);
  };
  function outsideViewport(flower, pot, progress) {
    const width = 560,
      height = 720,
      pad = 120,
      c = make(width + pad * 2, height + pad * 2),
      ctx = c.getContext('2d');
    ctx.translate(pad, pad);
    a.paint({ width, height, getContext: () => ctx }, flower, pot, 1, progress);
    const p = read(c).data;
    let count = 0;
    for (let y = 0; y < c.height; y++)
      for (let x = 0; x < c.width; x++) {
        if (x >= pad && x < pad + width && y >= pad && y < pad + height) continue;
        // The historical decorative pot intentionally meets the bottom edge.
        if (pot !== 'soil' && y >= pad + height) continue;
        if (p[(y * c.width + x) * 4 + 3] > 12) count++;
      }
    return count;
  }
  const records = [],
    dailyRecords = [],
    contacts = {};
  const contact = make(1800, 55 + kinds.length * 375),
    cg = contact.getContext('2d');
  cg.fillStyle = '#f7f5ed';
  cg.fillRect(0, 0, contact.width, contact.height);
  cg.fillStyle = '#4a5745';
  cg.font = '20px sans-serif';
  cg.fillText(
    denyWebGL
      ? 'WebGL unavailable · static painting fallback'
      : 'Daily growth · stage start / today / today moving',
    30,
    32,
  );
  let cell = 0;
  for (const kind of kinds)
    for (const [stageIndex, stage] of stages.entries()) {
      const stageStart =
        stageIndex === 0 ? 0 : stageIndex === 1 ? config[kind].bud : config[kind].bloom;
      // Put both samples inside even a short two-day bud stage. Its exact
      // midpoint plus one day is already the next stage, not an intra-stage pair.
      const stageEnd =
        stageIndex === 0
          ? config[kind].bud
          : stageIndex === 1
            ? config[kind].bloom
            : config[kind].bloom + 3;
      const days = stageStart + (stageEnd - stageStart - 1) / 2;
      const flower = flowerAt(kind, days),
        startFlower = flowerAt(kind, stageStart),
        nextFlower = flowerAt(kind, days + 1);
      const profile = growth.growthProfile(flower),
        nextProfile = growth.growthProfile(nextFlower);
      check(
        profile.stage === stage && nextProfile.stage === stage,
        kind + '/' + stage + ': daily fixture stays in one biological stage',
      );
      check(
        profile.layoutScale === nextProfile.layoutScale,
        kind + '/' + stage + ': daily growth keeps a fixed compositor scale',
      );
      for (const pot of pots) {
        const key = kind + '/' + stage + '/' + pot,
          c = make(),
          start = make();
        a.paint(c, flower, pot);
        a.paint(start, startFlower, pot);
        const neutral = read(c),
          neutralBox = box(neutral),
          startBox = box(read(start));
        check(neutralBox.count > 100, key + ': visible neutral art');
        a.paint(c, nextFlower, pot);
        const next = read(c),
          dailyDifference = delta(neutral, next);
        check(box(next).count > 100, key + ': next-day art remains visible');
        if (!denyWebGL)
          check(
            dailyDifference.material > 20,
            key + ': next-day proportions are visibly different',
          );
        a.paint(c, flower, pot, 1, 1);
        const ending = read(c),
          endDifference = delta(neutral, ending);
        check(endDifference.max === 0, key + ": exact return to the same day's neutral pose");
        a.paint(c, flower, pot, 1, 2.1 / 4.8);
        const peak = read(c),
          movement = delta(neutral, peak);
        check(
          denyWebGL ? movement.max === 0 : movement.material > 20,
          key + (denyWebGL ? ': visible static fallback' : ': visibly different moving pose'),
        );
        // Supplemental lower-ground check. local-growth-qa also projects the
        // authored soil boundary and checks that complete band pixel-for-pixel.
        const fixedTop =
          pot === 'soil'
            ? neutralBox.b - Math.max(5, Math.floor((neutralBox.b - neutralBox.t) * 0.06))
            : Math.ceil(720 * 0.87) + 6;
        const soil = delta(neutral, peak, fixedTop),
          dailySoil = delta(neutral, next, fixedTop);
        check(
          soil.material === 0,
          key + ': fixed ground/pot has no material pixel movement (' + soil.material + ')',
        );
        // Fixed camera: both soil and decorative pots stay unchanged every day.
        check(
          dailySoil.material === 0,
          key + ': soil/pot is unchanged across growing days (' + dailySoil.material + ')',
        );
        let startComponents, peakComponents;
        if (pot === 'soil') {
          startComponents = components(neutral);
          peakComponents = components(peak);
          const newlyDetached = peakComponents.length - startComponents.length;
          // Thresholded connectivity is diagnostic, not a substitute for visual QA.
          if (newlyDetached > 0)
            warnings.push(
              key + ': component count ' + startComponents.length + ' -> ' + peakComponents.length,
            );
          check(newlyDetached <= 1, key + ': no multiple new detached painted pieces');
          const x = (cell % 3) * 600,
            y = 55 + Math.floor(cell / 3) * 375;
          cg.fillStyle = '#58664e';
          cg.font = '17px sans-serif';
          cg.fillText(kind + ' · ' + stage, x + 15, y + 20);
          cg.drawImage(start, x + 10, y + 35, 185, 238);
          a.paint(c, flower, pot);
          cg.drawImage(c, x + 205, y + 35, 185, 238);
          a.paint(c, flower, pot, 1, 2.1 / 4.8);
          cg.drawImage(c, x + 400, y + 35, 185, 238);
          cg.fillStyle = '#929b85';
          cg.font = '13px sans-serif';
          cg.fillText('本阶段初始', x + 55, y + 300);
          cg.fillText('当天静止', x + 260, y + 300);
          cg.fillText('当天动作', x + 455, y + 300);
          cell++;
        }
        const clipping = {
          neutral: outsideViewport(flower, pot, 0),
          peak: outsideViewport(flower, pot, 2.1 / 4.8),
        };
        check(
          clipping.neutral === 0,
          key + ': no painted neutral art outside production canvas (' + clipping.neutral + ')',
        );
        check(
          clipping.peak === 0,
          key + ': no painted motion outside production canvas (' + clipping.peak + ')',
        );
        records.push({
          key,
          days,
          profile,
          neutralBox,
          startBox,
          dailyDifference,
          endDifference,
          movement,
          soil,
          dailySoil,
          clipping,
          startComponents,
          peakComponents,
        });
      }
    }
  // Boundary-day stage selection, null clearing, dead-state stillness and scale contract.
  for (const kind of kinds) {
    if (!denyWebGL) {
      const c = make();
      a.paint(c, flowerAt(kind, 0));
      let previous = read(c);
      for (let days = 1; days <= config[kind].bloom + 10; days++) {
        a.paint(c, flowerAt(kind, days));
        const next = read(c),
          difference = delta(previous, next);
        check(
          difference.material > 20,
          kind +
            ': day ' +
            (days - 1) +
            ' → ' +
            days +
            ' has subtle but real visible growth/posture change',
        );
        dailyRecords.push({ kind, day: days, difference });
        previous = next;
      }
    }
    for (const days of [
      0,
      config[kind].bud - 1e-6,
      config[kind].bud,
      config[kind].bloom - 1e-6,
      config[kind].bloom,
      config[kind].bloom + 3,
      config[kind].bloom + 30,
    ]) {
      const c = make(),
        f = flowerAt(kind, days);
      a.paint(c, f);
      check(box(read(c)).count > 0, kind + ': visible at stage boundary ' + days + ' d');
    }
    const c = make(),
      dead = { ...flowerAt(kind, config[kind].bloom + 3), wilt: 1, dead: true };
    a.paint(c, dead, 'soil');
    const neutral = read(c);
    a.paint(c, dead, 'soil', 1, 0.44);
    check(delta(neutral, read(c)).max === 0, kind + ': dead flowers do not animate');
    a.paint(c, null);
    check(box(read(c)).count === 0, kind + ': null flower clears old painting');
    const f = flowerAt(kind, config[kind].bloom + 3);
    a.paint(c, f);
    const full = box(read(c));
    a.paint(c, f, 'soil', 0.5);
    const half = box(read(c));
    check(
      Math.abs((half.b - half.t) / (full.b - full.t) - 0.5) < 0.02,
      kind + ': scale parameter stays proportional',
    );
  }
  let cosmosApproved = null;
  if (!denyWebGL) {
    const organic = await import(urls.organic),
      approved = await import(urls.approved);
    await approved.ready;
    const expected = make(1000, 1000),
      actual = make(1000, 1000),
      profile = growth.growthProfile(flowerAt('cosmos', config.cosmos.bloom + 3));
    cosmosApproved = [];
    for (const seconds of [0, 0.3, 0.8, 1.4, 2.1, 2.8, 3.6, 4.3, 4.8]) {
      approved.render(expected.getContext('2d'), seconds, { width: 1000, height: 1000 });
      actual.getContext('2d').clearRect(0, 0, 1000, 1000);
      actual.getContext('2d').drawImage(organic.frame('cosmos', 'bloom', seconds, profile), 0, 0);
      const difference = delta(read(expected), read(actual));
      cosmosApproved.push({ seconds, difference });
      check(
        difference.max === 0,
        'cosmos/bloom: identity growth preserves every approved animation pixel at ' +
          seconds +
          ' s',
      );
    }
  }
  contacts[denyWebGL ? 'fallback.png' : 'contact.png'] = contact
    .toDataURL('image/png')
    .split(',')[1];
  return {
    mode: denyWebGL ? 'no-webgl' : 'normal',
    checks,
    failures,
    warnings,
    records,
    dailyRecords,
    cosmosApproved,
    contacts,
  };
}

app.whenReady().then(async () => {
  const windows = [];
  let exitCode = 0;
  const watchdog = setTimeout(() => {
    console.error('PRODUCTION ART QA timed out');
    app.exit(1);
  }, 180000);
  try {
    fs.mkdirSync(out, { recursive: true });
    const html = path.join(sandbox, 'renderer.html');
    fs.writeFileSync(
      html,
      '<!doctype html><html><head><base href="' +
        pathToFileURL(path.join(root, 'src/rendering/')).href +
        '"></head><body></body></html>',
    );
    const urls = Object.fromEntries(
      [
        ['art', 'plant-renderer.js'],
        ['sources', 'plant-sources.js'],
        ['growth', 'growth-profile.js'],
        ['organic', 'plant-mesh-renderer.js'],
        ['approved', 'cosmos-bloom-renderer.js'],
      ].map(([key, file]) => [key, pathToFileURL(path.join(root, 'src/rendering', file)).href]),
    );
    const reports = [];
    for (const denyWebGL of [false, true]) {
      const win = new BrowserWindow({
        show: false,
        width: 1000,
        height: 800,
        webPreferences: {
          contextIsolation: true,
          nodeIntegration: false,
          sandbox: true,
          backgroundThrottling: false,
        },
      });
      windows.push(win);
      win.webContents.on('console-message', (_event, _level, message) => {
        if (/fallback|WebGL|Error/i.test(message)) console.log('renderer:', message);
      });
      await win.loadFile(html);
      const result = await win.webContents.executeJavaScript(
        '(' +
          suite.toString() +
          ')(' +
          JSON.stringify(urls) +
          ',' +
          denyWebGL +
          ',' +
          JSON.stringify(require('../../src/data/species.json').map(({ id }) => id)) +
          ')',
      );
      for (const [name, png] of Object.entries(result.contacts))
        fs.writeFileSync(path.join(out, name), Buffer.from(png, 'base64'));
      delete result.contacts;
      reports.push(result);
      fs.writeFileSync(path.join(out, result.mode + '.json'), JSON.stringify(result, null, 2));
      console.log(
        result.mode +
          ': ' +
          result.checks.filter((check) => check.pass).length +
          '/' +
          result.checks.length +
          ' checks passed; ' +
          result.warnings.length +
          ' connectivity diagnostics',
      );
      if (result.failures.length) {
        exitCode = 1;
        console.error(result.failures.join('\n'));
      }
      win.destroy();
    }
    fs.writeFileSync(
      path.join(out, 'report.json'),
      JSON.stringify({ temporaryUserData: sandbox, reports }, null, 2),
    );
    console.log('PRODUCTION ART QA ' + (exitCode ? 'FAILED' : 'PASS') + ': ' + out);
  } catch (error) {
    exitCode = 1;
    console.error(error);
  } finally {
    clearTimeout(watchdog);
    for (const win of windows) if (!win.isDestroyed()) win.destroy();
    app.exit(exitCode);
  }
});
