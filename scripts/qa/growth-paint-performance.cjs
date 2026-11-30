const { qaDirectory } = require('../lib/release-paths.cjs');
// Read-only rendering benchmark. No production preload or garden storage.
const { app, BrowserWindow } = require('electron');
const path = require('node:path'),
  fs = require('node:fs');
const root = path.join(__dirname, '../..'),
  out = qaDirectory(root, 'daily-growth');
app.setPath(
  'userData',
  path.join(app.getPath('temp'), `bloom-growth-paint-performance-${process.pid}`),
);
app.commandLine.appendSwitch('disable-renderer-backgrounding');

async function inspect() {
  const art = await import('../../rendering/plant-renderer.js'),
    organic = await import('../../rendering/plant-mesh-renderer.js'),
    growth = await import('../../rendering/growth-profile.js');
  await art.ready;
  await organic.ready;
  const kinds = ['sunflower', 'daisy', 'tulip'];
  const flowers = kinds.map((kind) => ({
    kind,
    growth: ((growth.schedules[kind].bud + growth.schedules[kind].bloom) / 2) * growth.DAY,
    wilt: 0,
  }));
  const canvases = flowers.map(() => {
    const c = document.createElement('canvas');
    c.width = 560;
    c.height = 720;
    return c;
  });
  const next = () => new Promise((resolve) => requestAnimationFrame(resolve));
  const sampleCount = 20;
  const summary = (times) => {
    const sorted = [...times].sort((a, b) => a - b);
    return {
      samples: times.length,
      averageMs: times.reduce((a, b) => a + b, 0) / times.length,
      p95Ms: sorted[Math.ceil(0.95 * sorted.length) - 1],
      minMs: sorted[0],
      maxMs: sorted.at(-1),
      timesMs: times,
    };
  };
  const single = [];
  for (let kindIndex = 0; kindIndex < kinds.length; kindIndex++) {
    for (let i = 0; i < 10; i++) {
      await next();
      art.paint(canvases[kindIndex], flowers[kindIndex], 'soil', 1, 0.01 + i * 0.037);
    }
    const times = [];
    for (let i = 0; i < sampleCount; i++) {
      await next();
      const start = performance.now();
      art.paint(canvases[kindIndex], flowers[kindIndex], 'soil', 1, 0.04 + i * 0.041);
      times.push(performance.now() - start);
    }
    single.push({
      kind: kinds[kindIndex],
      growthDays: flowers[kindIndex].growth / growth.DAY,
      ...summary(times),
    });
  }
  for (let i = 0; i < 10; i++) {
    await next();
    for (let k = 0; k < 3; k++)
      art.paint(canvases[k], flowers[k], 'soil', 1, 0.01 + i * 0.037 + k * 0.002);
  }
  const batch = [];
  for (let i = 0; i < sampleCount; i++) {
    await next();
    const start = performance.now();
    for (let k = 0; k < 3; k++)
      art.paint(canvases[k], flowers[k], 'soil', 1, 0.04 + i * 0.041 + k * 0.002);
    batch.push(performance.now() - start);
  }
  // Same authored animation without the new daily-growth profile: this is an
  // in-process reference, not a historical build or an image-encoding timing.
  const baseline = [];
  for (let kindIndex = 0; kindIndex < kinds.length; kindIndex++) {
    const kind = kinds[kindIndex],
      canvas = canvases[kindIndex],
      ctx = canvas.getContext('2d'),
      asset = organic.assets[kind].bud,
      box = asset.displayBox || asset.box;
    const targetH = 720 * 0.8,
      targetW = (targetH * (box.r - box.l)) / (box.b - box.t),
      factor = targetH / (box.b - box.t),
      x = (560 - targetW) / 2,
      y = 720 * 0.92 - targetH;
    const draw = (progress) => {
      ctx.clearRect(0, 0, 560, 720);
      ctx.drawImage(
        organic.frame(kind, 'bud', progress * 4.8, null),
        x - box.l * factor,
        y - box.t * factor,
        asset.width * factor,
        asset.height * factor,
      );
    };
    for (let i = 0; i < 10; i++) {
      await next();
      draw(0.01 + i * 0.037);
    }
    const times = [];
    for (let i = 0; i < sampleCount; i++) {
      await next();
      const start = performance.now();
      draw(0.04 + i * 0.041);
      times.push(performance.now() - start);
    }
    baseline.push({ kind, ...summary(times) });
  }
  const animationChecks = flowers.map((flower, k) => {
    const canvas = canvases[k],
      ctx = canvas.getContext('2d');
    art.paint(canvas, flower, 'soil', 1, 0);
    const neutral = ctx.getImageData(0, 0, 560, 720).data;
    art.paint(canvas, flower, 'soil', 1, 2.1 / 4.8);
    const crest = ctx.getImageData(0, 0, 560, 720).data;
    let changedPixels = 0,
      visiblePixels = 0;
    for (let i = 0; i < neutral.length; i += 4) {
      if (neutral[i + 3] > 16) visiblePixels++;
      if (
        neutral[i] !== crest[i] ||
        neutral[i + 1] !== crest[i + 1] ||
        neutral[i + 2] !== crest[i + 2] ||
        neutral[i + 3] !== crest[i + 3]
      )
        changedPixels++;
    }
    if (visiblePixels < 100 || changedPixels < 100)
      throw Error('Benchmark used a missing/static flower: ' + flower.kind);
    return { kind: flower.kind, visiblePixels, changedPixels };
  });
  return {
    createdAt: new Date().toISOString(),
    canvas: { width: 560, height: 720 },
    stage: 'bud',
    stageProgress: 0.5,
    sampleCount,
    measurement:
      'performance.now immediately around paint only; no readback, encoding, snapshot, or PNG; each sample has different gesture progress; 10 warmup frames; separate untimed pixel checks prove real animation',
    userAgent: navigator.userAgent,
    single,
    threeSequential: {
      ...summary(batch),
      averagePerPlantMs: batch.reduce((a, b) => a + b, 0) / batch.length / 3,
    },
    withoutGrowthProfileBaseline: baseline,
    animationChecks,
  };
}

app.whenReady().then(async () => {
  const win = new BrowserWindow({
    show: false,
    width: 960,
    height: 720,
    webPreferences: { backgroundThrottling: false, contextIsolation: true, nodeIntegration: false },
  });
  try {
    await win.loadFile(path.join(root, 'src/renderer/previews/plant-motion.html'));
    const report = await win.webContents.executeJavaScript('(' + inspect.toString() + ')()');
    fs.mkdirSync(out, { recursive: true });
    fs.writeFileSync(path.join(out, 'paint-performance.json'), JSON.stringify(report, null, 2));
    console.log(JSON.stringify(report, null, 2));
    app.exit(0);
  } catch (error) {
    console.error(error.stack || error);
    app.exit(1);
  }
});
