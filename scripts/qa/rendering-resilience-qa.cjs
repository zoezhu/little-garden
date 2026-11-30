// Isolated renderer regression: no production main/preload or real garden.
const { app, BrowserWindow } = require('electron');
const fs = require('node:fs'),
  path = require('node:path'),
  os = require('node:os');
const { pathToFileURL } = require('node:url');
const root = path.join(__dirname, '../..');
const archive = process.argv
  .find((value) => value.startsWith('--archive='))
  ?.slice('--archive='.length);
const sourceRoot = archive ? path.resolve(archive) : root;
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'bloom-rendering-resilience-'));
app.setPath('userData', path.join(profile, 'profile'));
app.on('window-all-closed', () => {});

async function inspect(urls) {
  const contexts = [],
    checks = [];
  const check = (condition, message) => {
    checks.push({ message, pass: !!condition });
    if (!condition) throw Error(message);
  };
  const original = HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.getContext = function (type, ...args) {
    const context = original.call(this, type, ...args);
    if (type === 'webgl' && context) contexts.push(context);
    return context;
  };
  let approved, art;
  try {
    approved = await import(urls.continuous);
    await approved.ready;
    art = await import(urls.art);
    await art.ready;
  } finally {
    HTMLCanvasElement.prototype.getContext = original;
  }
  check(contexts.length === 2, 'cosmos and general plants use separate WebGL contexts');
  const [cosmosContext, generalContext] = contexts;
  const canvas = document.createElement('canvas');
  canvas.width = 560;
  canvas.height = 720;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const flower = {
    kind: 'cosmos',
    growth: 8 * 86400000,
    bloomed: Date.UTC(2026, 0, 9),
    checked: Date.UTC(2026, 0, 9),
    wilt: 0,
    dead: false,
  };
  const visible = () => {
    const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    let count = 0;
    for (let i = 3; i < data.length; i += 4) if (data[i] > 16) count++;
    return count;
  };
  art.paint(canvas, flower, 'soil');
  check(visible() > 1000, 'cosmos initially renders visible plant pixels');
  const extension = cosmosContext.getExtension('WEBGL_lose_context');
  check(!!extension, 'test context can simulate GPU loss');
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(Error('context-loss event timed out')), 3000);
    cosmosContext.canvas.addEventListener(
      'webglcontextlost',
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true },
    );
    extension.loseContext();
  });
  check(
    cosmosContext.isContextLost() && !generalContext.isContextLost(),
    'only the cosmos-specific context is lost',
  );
  let error;
  try {
    approved.render(ctx, 0);
  } catch (caught) {
    error = caught;
  }
  check(
    error?.message.includes('context unavailable'),
    'the failed renderer reports context loss instead of drawing blank pixels',
  );
  art.paint(canvas, flower, 'soil');
  const fallbackPixels = visible();
  check(
    fallbackPixels > 1000,
    'production painter keeps the cosmos visible using its original still painting',
  );
  const plantOnlyCanvas = document.createElement('canvas');
  plantOnlyCanvas.width = 560;
  plantOnlyCanvas.height = 720;
  art.paint(plantOnlyCanvas, flower, 'cream');
  const potData = plantOnlyCanvas.getContext('2d').getImageData(0, 0, 560, 720).data;
  let abovePot = 0;
  for (let y = 0; y < 400; y++)
    for (let x = 0; x < 560; x++) if (potData[(y * 560 + x) * 4 + 3] > 16) abovePot++;
  check(abovePot > 100, 'potted fallback retains the flower above the container');
  art.paint(canvas, { ...flower, kind: 'sunflower' }, 'soil');
  check(visible() > 1000, 'other plants remain visible after the fallback');
  return { checks, fallbackPixels, abovePot };
}

app.whenReady().then(async () => {
  let win;
  try {
    const html = path.join(profile, 'renderer.html');
    fs.writeFileSync(html, '<!doctype html><meta charset="utf-8"><body></body>');
    win = new BrowserWindow({
      show: false,
      webPreferences: {
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        backgroundThrottling: false,
      },
    });
    await win.loadFile(html);
    const urls = {
      art: pathToFileURL(path.join(sourceRoot, 'src/rendering/plant-renderer.js')).href,
      continuous: pathToFileURL(path.join(sourceRoot, 'src/rendering/cosmos-bloom-renderer.js'))
        .href,
    };
    const report = await win.webContents.executeJavaScript(
      '(' + inspect.toString() + ')(' + JSON.stringify(urls) + ')',
    );
    console.log(JSON.stringify({ sourceRoot, ...report }, null, 2));
    app.exit(0);
  } catch (error) {
    console.error(error.stack || error);
    app.exit(1);
  }
});
