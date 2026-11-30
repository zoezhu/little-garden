const { qaDirectory } = require('../lib/release-paths.cjs');
// Read-only source-space geometry audit; never imports the app main/preload.
const { app, BrowserWindow } = require('electron');
const fs = require('node:fs'),
  path = require('node:path');
const root = path.join(__dirname, '../..'),
  out = qaDirectory(root, 'daily-growth');
app.setPath('userData', path.join(app.getPath('temp'), `bloom-source-framing-qa-${process.pid}`));

async function inspect() {
  const art = await import('../../rendering/plant-mesh-renderer.js'),
    growth = await import('../../rendering/growth-profile.js');
  await art.ready;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 1000;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  function bounds(data, y0 = 0) {
    let l = 1000,
      t = 1000,
      r = 0,
      b = 0,
      count = 0;
    for (let y = y0; y < 1000; y++)
      for (let x = 0; x < 1000; x++)
        if (data[(y * 1000 + x) * 4 + 3] > 16) {
          l = Math.min(l, x);
          t = Math.min(t, y);
          r = Math.max(r, x + 1);
          b = Math.max(b, y + 1);
          count++;
        }
    return { l, t, r, b, width: r - l, height: b - t, count };
  }
  const sheet = document.createElement('canvas');
  sheet.width = 1200;
  sheet.height = art.species.length * 350 + 40;
  const sc = sheet.getContext('2d');
  sc.fillStyle = '#f7f5ee';
  sc.fillRect(0, 0, sheet.width, sheet.height);
  sc.fillStyle = '#344739';
  sc.font = '20px sans-serif';
  sc.fillText('Raw whole sources: no daily fit / source grid 1000 px / ground lock marked', 12, 28);
  const records = [];
  for (let ki = 0; ki < art.species.length; ki++) {
    const kind = art.species[ki].id,
      first = art.assets[kind].seedling,
      display = first.displayBox || first.box,
      factor = (720 * 0.8 * 0.56) / (display.b - display.t);
    const camera = {
      factor,
      x: (560 - (display.r - display.l) * factor) / 2 - display.l * factor,
      y: 720 * 0.92 - display.b * factor,
    };
    const states = [];
    for (let si = 0; si < art.stages.length; si++) {
      const stage = art.stages[si],
        asset = art.assets[kind][stage],
        data = asset.source
          .getContext('2d', { willReadFrequently: true })
          .getImageData(0, 0, 1000, 1000).data,
        ground = Math.ceil(asset.rig.groundTop * 1000),
        soil = bounds(data, ground),
        whole = bounds(data);
      let rootWeight = 0,
        rootX = 0,
        rootY = 0;
      for (let y = ground - 5; y < Math.min(1000, ground + 20); y++)
        for (let x = 0; x < 1000; x++) {
          const i = (y * 1000 + x) * 4,
            r = data[i],
            g = data[i + 1],
            b = data[i + 2],
            a = data[i + 3];
          if (a > 64 && g > r * 0.91 && g > b * 1.13) {
            rootWeight += a;
            rootX += x * a;
            rootY += y * a;
          }
        }
      const growthRenders = [];
      for (const progress of [0, 0.5, 0.99])
        for (const seconds of [0, 2.1, 4.8]) {
          const schedule = growth.schedules[kind],
            days =
              stage === 'seedling'
                ? schedule.bud * progress
                : stage === 'bud'
                  ? schedule.bud + (schedule.bloom - schedule.bud) * progress
                  : schedule.bloom + 3 * progress,
            profile = growth.growthProfile({ kind, growth: days * growth.DAY, wilt: 0 });
          ctx.clearRect(0, 0, 1000, 1000);
          ctx.drawImage(art.frame(kind, stage, seconds, profile), 0, 0);
          const visible = bounds(ctx.getImageData(0, 0, 1000, 1000).data);
          const viewport = {
            l: camera.x + visible.l * factor,
            t: camera.y + visible.t * factor,
            r: camera.x + visible.r * factor,
            b: camera.y + visible.b * factor,
          };
          growthRenders.push({
            progress,
            seconds,
            visible,
            viewport,
            fits: viewport.l >= 0 && viewport.t >= 0 && viewport.r <= 560 && viewport.b <= 720,
          });
        }
      states.push({
        stage,
        whole,
        ground,
        soil,
        approximateRoot: rootWeight ? { x: rootX / rootWeight, y: rootY / rootWeight } : null,
        displayBox: asset.displayBox || asset.box,
        sourceGround: asset.sourceGround,
        growthRenders,
      });
      const x = si * 400,
        y = ki * 350 + 40;
      sc.fillStyle = '#344739';
      sc.font = '16px sans-serif';
      sc.fillText(kind + ' / ' + stage, x + 12, y + 23);
      sc.drawImage(asset.source, x + 40, y + 35, 300, 300);
      sc.strokeStyle = '#ae7777';
      sc.beginPath();
      sc.moveTo(x + 40, y + 35 + ground * 0.3);
      sc.lineTo(x + 340, y + 35 + ground * 0.3);
      sc.stroke();
      sc.fillText(
        'soil ' + soil.width + ' × ' + soil.height + ' / bottom ' + soil.b,
        x + 12,
        y + 341,
      );
    }
    records.push({
      kind,
      camera,
      soilWidths: states.map((s) => s.soil.width),
      soilBottoms: states.map((s) => s.soil.b),
      states,
    });
  }
  return { records, sourceContact: sheet.toDataURL('image/png').split(',')[1] };
}

app.whenReady().then(async () => {
  const win = new BrowserWindow({
    show: false,
    webPreferences: { contextIsolation: true, nodeIntegration: false, backgroundThrottling: false },
  });
  try {
    await win.loadFile(path.join(root, 'src/renderer/previews/plant-motion.html'));
    const report = await win.webContents.executeJavaScript('(' + inspect.toString() + ')()');
    fs.mkdirSync(out, { recursive: true });
    fs.writeFileSync(
      path.join(out, 'source-framing.png'),
      Buffer.from(report.sourceContact, 'base64'),
    );
    delete report.sourceContact;
    fs.writeFileSync(path.join(out, 'source-framing.json'), JSON.stringify(report, null, 2));
    console.log(
      JSON.stringify(
        report.records.map((r) => ({
          kind: r.kind,
          factor: r.camera.factor,
          soilWidths: r.soilWidths,
          soilBottoms: r.soilBottoms,
          groundTops: r.states.map((s) => s.ground),
          roots: r.states.map((s) => s.approximateRoot),
          outside: r.states.flatMap((s) =>
            s.growthRenders.filter((g) => !g.fits).map((g) => ({ stage: s.stage, ...g })),
          ),
        })),
        null,
        2,
      ),
    );
    app.exit(0);
  } catch (error) {
    console.error(error.stack || error);
    app.exit(1);
  }
});
