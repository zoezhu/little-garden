// Render the review page without altering the fifteen original transparent PNGs.
const { app, BrowserWindow } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'bloom-alpine-review-')));
app.whenReady().then(async () => {
  app.dock?.hide();
  const win = new BrowserWindow({
    width: 1360,
    height: 2100,
    show: false,
    backgroundColor: '#f7f5ed',
    webPreferences: { offscreen: true, contextIsolation: true, sandbox: true },
  });
  try {
    await win.loadFile(path.join(__dirname, 'index.html'));
    const report = await win.webContents.executeJavaScript(`(async () => {
      await document.fonts.ready;
      const images = [...document.images];
      await Promise.all(images.map(image => image.decode()));
      return {
        width: document.documentElement.scrollWidth,
        height: document.documentElement.scrollHeight,
        images: images.map(image => ({file: image.getAttribute('src'), width: image.naturalWidth, height: image.naturalHeight})),
      };
    })()`);
    if (report.images.length !== 15 || report.images.some(image => !image.width || !image.height))
      throw new Error('All fifteen assets must load before exporting the review.');
    win.setContentSize(report.width, report.height);
    await win.webContents.executeJavaScript('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
    const screenshot = await win.webContents.capturePage({x: 0, y: 0, width: report.width, height: report.height});
    fs.writeFileSync(path.join(__dirname, 'overview.png'), screenshot.toPNG());
    fs.writeFileSync(path.join(__dirname, 'review-layout.json'), JSON.stringify(report, null, 2) + '\n');
    console.log(JSON.stringify({passed: true, images: report.images.length, width: report.width, height: report.height}));
    app.exit(0);
  } catch (error) {
    console.error(error);
    app.exit(1);
  }
});
