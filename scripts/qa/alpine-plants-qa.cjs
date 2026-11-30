const { app, BrowserWindow } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { pathToFileURL } = require('node:url');
const { qaDirectory } = require('../lib/release-paths.cjs');

// Renderer-only integration audit. It never imports main/app.cjs or opens a
// garden save; even Chromium's profile lives in a disposable directory.
const root = path.resolve(__dirname, '../..');
const archiveArg = process.argv.find((arg) => arg.startsWith('--archive='));
const sourceRoot = archiveArg ? path.resolve(archiveArg.slice(10)) : root;
const newFive = process.argv.includes('--group=new-five');
const output = qaDirectory(
  root,
  (newFive ? 'new-five-plants' : 'alpine-plants') + (archiveArg ? '-packaged' : ''),
);
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'bloom-alpine-qa-'));
const alpine = [
  'saussurea-laniceps',
  'rheum-nobile',
  'meconopsis-grandis',
  'androsace-tapete',
  'gentiana-sino-ornata',
];
const requested = newFive
  ? [
      'oxalis-triangularis',
      'convallaria-majalis',
      'albuca-spiralis',
      'lithops-lesliei',
      'mimosa-pudica',
    ]
  : alpine;
app.setPath('userData', path.join(profile, 'profile'));
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.on('window-all-closed', () => {});

async function suite(urls, requested, denyWebGL) {
  const checks = [],
    records = [],
    failures = [];
  const check = (condition, label) => {
    checks.push({ label, passed: Boolean(condition) });
    if (!condition) failures.push(label);
  };
  if (denyWebGL) {
    const original = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (type, ...args) {
      return /webgl/i.test(type) ? null : original.call(this, type, ...args);
    };
  }
  const [art, source, growth, copy, pixel] = await Promise.all([
    import(urls.art),
    import(urls.source),
    import(urls.growth),
    import(urls.copy),
    import(urls.pixel),
  ]);
  await art.ready;
  const mesh = denyWebGL ? null : await import(urls.mesh);
  if (mesh) await mesh.ready;
  const canvasOf = (width, height = width) => {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    canvas.getContext('2d', { willReadFrequently: true });
    return canvas;
  };
  const pixels = (canvas) =>
    canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
  const hash = (data) => {
    let value = 2166136261;
    for (const byte of data) value = Math.imul(value ^ byte, 16777619);
    return value >>> 0;
  };
  const visible = (data) => {
    let count = 0;
    for (let i = 3; i < data.length; i += 4) if (data[i] > 16) count++;
    return count;
  };
  // Compare premultiplied channels so unpainted RGB noise never counts as motion.
  const difference = (base, next, width, fromY = 0) => {
    let changed = 0,
      material = 0,
      max = 0;
    for (let i = Math.ceil(fromY) * width * 4; i < base.length; i += 4) {
      let delta = Math.abs(base[i + 3] - next[i + 3]);
      for (let channel = 0; channel < 3; channel++)
        delta = Math.max(
          delta,
          Math.abs((base[i + channel] * base[i + 3] - next[i + channel] * next[i + 3]) / 255),
        );
      if (delta) changed++;
      if (delta > 3) material++;
      max = Math.max(max, delta);
    }
    return { changed, material, max };
  };
  const clipped = (data, width, height) => {
    let count = 0;
    for (let y = 0; y < height; y++)
      for (let x = 0; x < width; x++)
        if (
          (x === 0 || y === 0 || x === width - 1 || y === height - 1) &&
          data[(y * width + x) * 4 + 3] > 16
        )
          count++;
    return count;
  };
  const stages = ['seedling', 'bud', 'bloom'];
  const actions = [null, 'wave', 'nod', 'peek'];
  const sourceHashes = () =>
    Object.fromEntries(
      requested.flatMap((kind) =>
        stages.map((stage) => [
          kind + '/' + stage,
          hash(pixels(source.assets[kind][stage].source)),
        ]),
      ),
    );
  check(source.species.length === 20, 'all twenty species load through the production catalog');
  for (const kind of requested) {
    check(
      source.species.some((entry) => entry.id === kind),
      kind + ': production species exists',
    );
    check(Boolean(growth.schedules[kind]), kind + ': explicit growth schedule exists');
    check(Boolean(copy.bubbleCopyById[kind]), kind + ': own copy catalog exists');
  }
  if (failures.length)
    return { mode: denyWebGL ? 'fallback' : 'animated', checks, failures, records, contacts: {} };
  const before = sourceHashes();
  const contact = canvasOf(1500, 80 + requested.length * 3 * 270);
  const ctx = contact.getContext('2d');
  ctx.fillStyle = '#f7f5ee';
  ctx.fillRect(0, 0, contact.width, contact.height);
  ctx.fillStyle = '#424f40';
  ctx.font = '24px "PingFang SC", sans-serif';
  const group = requested.includes('oxalis-triangularis') ? '新植物' : '高原植物';
  ctx.fillText(group + (denyWebGL ? ' · 静态回退' : ' · 原画、提醒和主动互动'), 25, 40);
  const columnLabels = ['静止', '提醒动作', '挥叶回应', '轻点回应', '探看回应', '花盆定位'];
  ctx.font = '16px "PingFang SC", sans-serif';
  columnLabels.forEach((label, index) => ctx.fillText(label, index * 250 + 75, 72));
  const screen = canvasOf(560, 720);
  const raw = canvasOf(320);
  const day = 86400000,
    now = 1800000000000;
  let row = 0;
  for (const kind of requested) {
    const schedule = growth.schedules[kind];
    for (const stage of stages) {
      const age =
        stage === 'seedling'
          ? schedule.bud * 0.7
          : stage === 'bud'
            ? (schedule.bud + schedule.bloom) / 2
            : schedule.bloom + 3;
      const flower = {
        kind,
        name: source.species.find((entry) => entry.id === kind).name,
        planted: now - age * day,
        growth: Math.min(age, schedule.bloom) * day,
        checked: now,
        bloomed: stage === 'bloom' ? now - 3 * day : null,
        wilt: 0,
        dead: false,
      };
      const record = {
        kind,
        stage,
        age,
        motions: [],
        pots: [],
        overlap: mesh ? mesh.auditInfluences(kind, stage) : null,
      };
      check(
        growth.growthProfile(flower).stage === stage,
        kind + '/' + stage + ': fixture selects the right stage',
      );
      art.paint(screen, flower, 'soil', 1, 0);
      const baseline = pixels(screen);
      check(visible(baseline) > 100, kind + '/' + stage + ': visible production painting');
      const y = 80 + row * 270;
      ctx.fillStyle = '#647459';
      ctx.font = '14px "PingFang SC", sans-serif';
      ctx.fillText(flower.name + ' · ' + stage, 15, y + 18);
      ctx.drawImage(screen, 38, y + 27, 175, 225);
      for (const [index, action] of actions.entries()) {
        const progress = action === 'peek' ? 0.62 : action ? 0.29 : 2.1 / 4.8;
        art.paint(screen, flower, 'soil', 1, progress, action);
        const active = pixels(screen);
        const motion = difference(baseline, active, screen.width);
        check(
          denyWebGL ? motion.max === 0 : motion.material > 8,
          kind +
            '/' +
            stage +
            '/' +
            (action || 'reminder') +
            ': ' +
            (denyWebGL ? 'static fallback stays still' : 'individual action visibly moves'),
        );
        check(
          clipped(active, screen.width, screen.height) === 0,
          kind + '/' + stage + '/' + (action || 'reminder') + ': no canvas-edge clipping',
        );
        ctx.drawImage(screen, (index + 1) * 250 + 38, y + 27, 175, 225);
        art.paint(screen, flower, 'soil', 1, 1, action);
        const endpoint = difference(baseline, pixels(screen), screen.width);
        check(
          endpoint.max === 0,
          kind + '/' + stage + '/' + (action || 'reminder') + ': exact final rest',
        );
        art.paint(screen, flower, 'soil', 1, 0, action);
        check(
          difference(baseline, pixels(screen), screen.width).max === 0,
          kind + '/' + stage + '/' + (action || 'reminder') + ': exact initial rest',
        );
        let soil = null;
        if (mesh) {
          const rawFrame = (p) => {
            const rc = raw.getContext('2d');
            rc.clearRect(0, 0, raw.width, raw.height);
            rc.drawImage(
              mesh.frame(
                kind,
                stage,
                p * 4.8,
                null,
                action ? { action, progress: p, strength: 1 } : null,
              ),
              0,
              0,
              raw.width,
              raw.height,
            );
            return pixels(raw);
          };
          const still = rawFrame(0);
          const ground = Math.ceil((source.assets[kind][stage].rootY * raw.height) / 1000);
          soil = difference(still, rawFrame(progress), raw.width, ground);
          check(
            soil.max === 0,
            kind + '/' + stage + '/' + (action || 'reminder') + ': authored soil pixels stay fixed',
          );
        }
        record.motions.push({ action: action || 'reminder', motion, endpoint, soil });
      }
      for (const pot of ['cream', 'clay', 'black', 'enamel', 'pixel']) {
        art.paint(screen, flower, pot, 1, 0.37, 'wave');
        const count = visible(pixels(screen));
        check(count > 100, kind + '/' + stage + '/' + pot + ': potted rendering remains visible');
        record.pots.push({ pot, visiblePixels: count });
        if (pot === 'cream') ctx.drawImage(screen, 5 * 250 + 38, y + 27, 175, 225);
      }
      art.paint(screen, { ...flower, dead: true, wilt: 1 }, 'soil', 1, 0);
      const dead = pixels(screen);
      art.paint(screen, { ...flower, dead: true, wilt: 1 }, 'soil', 1, 0.37, 'wave');
      check(
        difference(dead, pixels(screen), screen.width).max === 0,
        kind + '/' + stage + ': dead plants remain motionless',
      );
      records.push(record);
      row++;
    }
  }
  const thumbnails = canvasOf(source.species.length * 96, 128);
  const tc = thumbnails.getContext('2d');
  tc.fillStyle = '#f7f5ee';
  tc.fillRect(0, 0, thumbnails.width, thumbnails.height);
  const thumb = canvasOf(96),
    hashes = new Map();
  for (const [index, species] of source.species.entries()) {
    pixel.paintPixelFlower(thumb, species.id);
    const data = pixels(thumb);
    check(visible(data) > 32, species.id + ': pixel seed-picker illustration is visible');
    const value = hash(data);
    check(
      !hashes.has(value),
      species.id + ': seed-picker illustration differs from every other kind',
    );
    hashes.set(value, species.id);
    tc.drawImage(thumb, index * 96, 0);
    tc.fillStyle = '#647459';
    tc.font = '10px "PingFang SC", sans-serif';
    tc.fillText(species.name, index * 96 + 2, 115);
  }
  check(
    JSON.stringify(before) === JSON.stringify(sourceHashes()),
    'all requested source paintings remain pixel-identical after rendering',
  );
  return {
    mode: denyWebGL ? 'fallback' : 'animated',
    checks,
    failures,
    records,
    contacts: {
      'motion-contact.png': contact.toDataURL('image/png').split(',')[1],
      'pixel-picker.png': thumbnails.toDataURL('image/png').split(',')[1],
    },
  };
}

app.whenReady().then(async () => {
  app.dock?.hide();
  let failed = false;
  const windows = [];
  const reports = [];
  const errors = [];
  const watchdog = setTimeout(() => app.exit(1), 180000);
  try {
    fs.mkdirSync(output, { recursive: true });
    const page = path.join(profile, 'renderer.html');
    fs.writeFileSync(page, '<!doctype html><html><meta charset="utf-8"><body></body></html>');
    const urls = Object.fromEntries(
      Object.entries({
        art: 'src/rendering/plant-renderer.js',
        mesh: 'src/rendering/plant-mesh-renderer.js',
        source: 'src/rendering/plant-sources.js',
        growth: 'src/rendering/growth-profile.js',
        copy: 'src/data/bubble-copy.js',
        pixel: 'src/renderer/garden/pixel-flowers.js',
      }).map(([key, file]) => [key, pathToFileURL(path.join(sourceRoot, file)).href]),
    );
    for (const denyWebGL of [false, true]) {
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
      windows.push(win);
      win.webContents.on('console-message', (event) => {
        if (event.level === 'error' || event.level === 3) errors.push(event.message);
      });
      await win.loadFile(page);
      const result = await win.webContents.executeJavaScript(
        '(' +
          suite.toString() +
          ')(' +
          JSON.stringify(urls) +
          ',' +
          JSON.stringify(requested) +
          ',' +
          denyWebGL +
          ')',
      );
      for (const [name, data] of Object.entries(result.contacts))
        fs.writeFileSync(path.join(output, result.mode + '-' + name), Buffer.from(data, 'base64'));
      delete result.contacts;
      reports.push(result);
      failed ||= result.failures.length > 0;
      console.log(
        result.mode +
          ': ' +
          result.checks.filter((check) => check.passed).length +
          '/' +
          result.checks.length +
          ' passed',
      );
      if (result.failures.length) console.error(result.failures.join('\n'));
      win.destroy();
    }
    failed ||= errors.length > 0;
  } catch (error) {
    failed = true;
    errors.push(error.stack || String(error));
    console.error(error);
  } finally {
    clearTimeout(watchdog);
    fs.writeFileSync(
      path.join(output, 'report.json'),
      JSON.stringify(
        { passed: !failed, createdAt: new Date().toISOString(), reports, errors },
        null,
        2,
      ),
    );
    for (const win of windows) if (!win.isDestroyed()) win.destroy();
    fs.rmSync(profile, { recursive: true, force: true });
    app.exit(failed ? 1 : 0);
  }
});
