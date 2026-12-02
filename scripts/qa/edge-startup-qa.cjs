// Isolated regression for transparent margins placed beyond the screen edge.
const { app, BrowserWindow, screen } = require('electron');
const fs = require('node:fs'),
  path = require('node:path'),
  os = require('node:os'),
  assert = require('node:assert/strict');
const archiveArg = process.argv.find((arg) => arg.startsWith('--archive='));
const root = archiveArg ? path.resolve(archiveArg.slice(10)) : path.join(__dirname, '../..');
const { singleDimensions } = require(path.join(root, 'src/shared/planting-geometry.js'));
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'bloom-edge-startup-'));
app.setPath('userData', profile);
app.whenReady().then(async () => {
  const d = screen.getPrimaryDisplay().bounds,
    { width, height } = singleDimensions(160),
    desired = { x: d.x + d.width - width + 17, y: d.y + d.height - height + 6, width, height };
  const now = Date.now();
  fs.writeFileSync(
    path.join(profile, 'garden.json'),
    JSON.stringify({
      version: 2,
      activeFlowerId: 'edge',
      settings: {},
      flowers: [
        {
          id: 'edge',
          flower: {
            kind: 'sunflower',
            name: 'edge QA',
            planted: now - 86400000,
            checked: now,
            lastSeen: now,
            growth: 86400000,
            together: 0,
            wilt: 0,
            dead: false,
            bloomed: null,
          },
          settings: {
            pot: 'soil',
            size: 160,
            top: true,
            pass: false,
            hidden: false,
            reminders: 0,
            quietStart: 22,
            quietEnd: 9,
            systemContext: false,
          },
          position: desired,
          flowerBounds: { left: 0.196, top: 0.633, right: 0.781, bottom: 0.92 },
          lastNote: now,
          clockQuestion: false,
        },
      ],
    }),
  );
  require(path.join(root, 'src/main/app.cjs'));
  setTimeout(() => {
    try {
      const flower = BrowserWindow.getAllWindows().find((w) =>
        w.webContents.getURL().endsWith('/desktop-flower.html'),
      );
      assert.ok(flower);
      assert.deepEqual(flower.getBounds(), desired);
      assert.deepEqual(
        JSON.parse(fs.readFileSync(path.join(profile, 'garden.json'))).flowers[0].position,
        desired,
      );
      console.log('EDGE STARTUP PASS', JSON.stringify(desired));
      app.quit();
    } catch (e) {
      console.error(e);
      app.exit(1);
    }
  }, 2200);
});
