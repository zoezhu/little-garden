// Export the README image through the same layout and renderer as the desktop.
// electron scripts/preview/readme-hero.cjs
const { app, BrowserWindow } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { normalizeGarden } = require('../../src/domain/garden.cjs');
const { mergeClusters } = require('../../src/domain/co-planting.cjs');
const { create, DAY, species } = require('../../src/domain/lifecycle.cjs');
const { DEFAULT_SETTINGS } = require('../../src/domain/preferences.cjs');
const { flowerFacing } = require('../../src/domain/flower-facing.cjs');

const root = path.resolve(__dirname, '../..'),
  output = path.join(root, 'docs/images'),
  temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'bloom-readme-hero-')),
  recipe = {
    kinds: ['lavender', 'meconopsis-grandis', 'rose', 'oxalis-triangularis', 'convallaria-majalis'],
    facings: ['original', 'mirrored', 'original', 'original', 'original'],
    seed: 11494,
    spacing: 70,
    size: 280,
    bloomAgeDays: 8,
    date: Date.UTC(2026, 11, 1),
    width: 1600,
    height: 760,
    padding: 32,
    renderScale: 3,
  };

app.setPath('userData', path.join(temporary, 'profile'));
app.commandLine.appendSwitch('disable-renderer-backgrounding');

function fixture() {
  let garden = normalizeGarden(
    {
      flowers: recipe.kinds.map((kind, index) => ({
        id: `hero-${index}`,
        flower: {
          ...create(kind, '', recipe.date - (species[kind].days + recipe.bloomAgeDays) * DAY),
          checked: recipe.date,
          lastSeen: recipe.date,
          bloomed: recipe.date - recipe.bloomAgeDays * DAY,
          growth: species[kind].days * DAY,
        },
        settings: { ...DEFAULT_SETTINGS, size: recipe.size, facing: recipe.facings[index] },
        position: { x: index * 300, y: 0, width: recipe.size, height: 434 },
      })),
    },
    DEFAULT_SETTINGS,
  );
  for (let index = 1; index < recipe.kinds.length; index++)
    garden = mergeClusters(garden, `hero-${index}`, 'hero-0', { seed: recipe.seed });
  const cluster = garden.clusters[0];
  return {
    ...cluster,
    id: 'readme-hero',
    spacing: recipe.spacing,
    members: cluster.memberIds.map((id) => {
      const record = garden.flowers.find((item) => item.id === id);
      return { ...record, ...flowerFacing(record.flower, record.settings.facing) };
    }),
  };
}

async function render(rootURL, cluster, recipe) {
  const { ready, paintCluster } = await import(rootURL + 'src/rendering/co-planting-renderer.js'),
    { clusterDimensions, NOTE_MARGIN } = await import(rootURL + 'src/shared/planting-geometry.js'),
    { canvasBounds } = await import(rootURL + 'src/rendering/canvas-bounds.js');
  await ready;
  const dimensions = clusterDimensions(recipe.size, cluster.members.length, recipe.spacing),
    canvas = document.createElement('canvas'),
    input = JSON.stringify(cluster);
  canvas.width = dimensions.width * recipe.renderScale;
  canvas.height = (dimensions.height - NOTE_MARGIN) * recipe.renderScale;
  paintCluster(canvas, cluster);
  const first = canvas.toDataURL();
  paintCluster(canvas, cluster);
  if (first !== canvas.toDataURL() || input !== JSON.stringify(cluster))
    throw Error('The product preview must preserve its appearance and inputs.');
  const bounds = canvasBounds(canvas);
  if (bounds.l <= 0 || bounds.t <= 0 || bounds.r >= canvas.width || bounds.b >= canvas.height)
    throw Error('The native drawing clipped a plant or the soil.');
  // Trim empty margins only. One uniform scale retains all plant/soil proportions.
  const crop = {
      left: Math.max(0, bounds.l - 8),
      top: Math.max(0, bounds.t - 8),
      right: Math.min(canvas.width, bounds.r + 8),
      bottom: Math.min(canvas.height, bounds.b + 8),
    },
    width = crop.right - crop.left,
    height = crop.bottom - crop.top,
    scale = Math.min(
      (recipe.width - recipe.padding * 2) / width,
      (recipe.height - recipe.padding * 2) / height,
    ),
    image = document.createElement('canvas');
  image.width = recipe.width;
  image.height = recipe.height;
  image
    .getContext('2d')
    .drawImage(
      canvas,
      crop.left,
      crop.top,
      width,
      height,
      (recipe.width - width * scale) / 2,
      (recipe.height - height * scale) / 2,
      width * scale,
      height * scale,
    );
  return { png: image.toDataURL().split(',')[1], dimensions, crop, scale };
}

app.whenReady().then(async () => {
  const win = new BrowserWindow({
      show: false,
      webPreferences: { contextIsolation: true, sandbox: true, backgroundThrottling: false },
    }),
    errors = [],
    timeout = setTimeout(() => app.exit(1), 60000);
  win.webContents.on('console-message', (event) => {
    if (event.level === 'error' || event.level === 3) errors.push(event.message);
  });
  let failed = false;
  try {
    const html = path.join(temporary, 'preview.html'),
      cluster = fixture();
    fs.writeFileSync(html, '<!doctype html><meta charset="utf-8"><title>一小株产品展示</title>');
    await win.loadFile(html);
    const result = await win.webContents.executeJavaScript(
      `(${render.toString()})(${JSON.stringify(pathToFileURL(root + path.sep).href)},${JSON.stringify(cluster)},${JSON.stringify(recipe)})`,
    );
    assert.deepEqual(errors, []);
    fs.mkdirSync(output, { recursive: true });
    fs.writeFileSync(path.join(output, 'flower-cluster.png'), Buffer.from(result.png, 'base64'));
    const { png: _png, ...framing } = result;
    fs.writeFileSync(
      path.join(output, 'flower-cluster.json'),
      JSON.stringify(
        {
          source: 'src/rendering/co-planting-renderer.js',
          command: 'node_modules/.bin/electron scripts/preview/readme-hero.cjs',
          recipe,
          layout: cluster.layout,
          framing,
          transparent: true,
          originalArtwork: true,
        },
        null,
        2,
      ) + '\n',
    );
    console.log(`README product image exported: ${path.join(output, 'flower-cluster.png')}`);
  } catch (error) {
    failed = true;
    console.error(error.stack);
  } finally {
    clearTimeout(timeout);
    win.destroy();
    fs.rmSync(temporary, { recursive: true, force: true });
    app.exit(failed ? 1 : 0);
  }
});
