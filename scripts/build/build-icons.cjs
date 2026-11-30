const { app, BrowserWindow } = require('electron');
const fs = require('node:fs'),
  path = require('node:path'),
  os = require('node:os');
const { execFileSync } = require('node:child_process');
const root = path.join(__dirname, '../..'),
  icons = path.join(root, 'assets/icons');
app.setPath('userData', path.join(os.tmpdir(), 'bloom-icons-' + process.pid));

async function render(source) {
  const original = new Image();
  original.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(source);
  await original.decode();
  const master = document.createElement('canvas');
  master.width = master.height = 1024;
  const ctx = master.getContext('2d');
  ctx.beginPath();
  ctx.roundRect(64, 64, 896, 896, 896 * 0.23);
  ctx.clip();
  ctx.drawImage(original, 64, 64, 896, 896);
  const images = {};
  for (const size of [16, 24, 32, 48, 64, 128, 256, 512, 1024]) {
    const c = document.createElement('canvas');
    c.width = c.height = size;
    const x = c.getContext('2d');
    x.imageSmoothingQuality = 'high';
    x.drawImage(master, 0, 0, size, size);
    images[size] = c.toDataURL('image/png').split(',')[1];
  }
  const xml = new DOMParser().parseFromString(source, 'image/svg+xml');
  xml.querySelector('rect').remove();
  xml.querySelector('circle').remove();
  xml.querySelectorAll('path').forEach((p) => p.setAttribute('fill', '#000000'));
  xml.documentElement.setAttribute('viewBox', '120 100 800 800');
  const symbol = new Image();
  symbol.src =
    'data:image/svg+xml;charset=utf-8,' +
    encodeURIComponent(new XMLSerializer().serializeToString(xml));
  await symbol.decode();
  const tray = document.createElement('canvas');
  tray.width = tray.height = 64;
  const tc = tray.getContext('2d');
  tc.drawImage(symbol, 0, 0, 64, 64);
  tc.globalCompositeOperation = 'destination-out';
  tc.beginPath();
  tc.arc(((560 - 120) / 800) * 64, ((418 - 100) / 800) * 64, (57 / 800) * 64, 0, Math.PI * 2);
  tc.fill();
  return {
    images,
    tray: tray.toDataURL('image/png').split(',')[1],
    samples: [ctx.getImageData(0, 0, 1, 1).data[3], ctx.getImageData(512, 64, 1, 1).data[3]],
  };
}

function writeIco(images) {
  const entries = [16, 24, 32, 48, 64, 128, 256].map((size) => ({
    size,
    png: Buffer.from(images[size], 'base64'),
  }));
  const header = Buffer.alloc(6 + 16 * entries.length);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(entries.length, 4);
  let offset = header.length;
  entries.forEach(({ size, png }, i) => {
    const p = 6 + i * 16;
    header[p] = header[p + 1] = size === 256 ? 0 : size;
    header.writeUInt16LE(1, p + 4);
    header.writeUInt16LE(32, p + 6);
    header.writeUInt32LE(png.length, p + 8);
    header.writeUInt32LE(offset, p + 12);
    offset += png.length;
  });
  fs.writeFileSync(
    path.join(icons, 'app.ico'),
    Buffer.concat([header, ...entries.map((e) => e.png)]),
  );
}

const timeout = setTimeout(() => app.exit(1), 30000);
app.whenReady().then(async () => {
  let temp;
  try {
    const source = fs.readFileSync(path.join(icons, 'app.svg'), 'utf8');
    const win = new BrowserWindow({
      show: false,
      width: 200,
      height: 200,
      webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true },
    });
    await win.loadURL('about:blank');
    const result = await win.webContents.executeJavaScript(
      '(' + render.toString() + ')(' + JSON.stringify(source) + ')',
    );
    if (result.samples[0] !== 0 || result.samples[1] !== 255)
      throw Error('Invalid icon transparency');
    fs.writeFileSync(path.join(icons, 'app.png'), Buffer.from(result.images[1024], 'base64'));
    fs.writeFileSync(path.join(icons, 'tray.png'), Buffer.from(result.tray, 'base64'));
    writeIco(result.images);
    if (process.platform === 'darwin') {
      temp = fs.mkdtempSync(path.join(os.tmpdir(), 'bloom-iconset-'));
      const iconset = path.join(temp, 'icon.iconset');
      fs.mkdirSync(iconset);
      for (const size of [16, 32, 128, 256, 512])
        for (const scale of [1, 2])
          fs.writeFileSync(
            path.join(iconset, 'icon_' + size + 'x' + size + (scale === 2 ? '@2x' : '') + '.png'),
            Buffer.from(result.images[size * scale], 'base64'),
          );
      execFileSync('/usr/bin/iconutil', [
        '-c',
        'icns',
        iconset,
        '-o',
        path.join(icons, 'app.icns'),
      ]);
    }
    console.log('Built original-palette app icons and transparent tray template.');
    clearTimeout(timeout);
  } catch (error) {
    console.error(error);
    process.exitCode = 1;
    clearTimeout(timeout);
  } finally {
    if (temp) fs.rmSync(temp, { recursive: true, force: true });
    app.exit(process.exitCode || 0);
  }
});
