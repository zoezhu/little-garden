// Native-size visual review. Reads the live garden only to clone its appearance;
// Electron always runs with an isolated profile and never loads the main app.
// electron scripts/qa/co-planting-soil-reference-qa.cjs [--baseline]
const { app, BrowserWindow, nativeImage } = require('electron');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { pathToFileURL } = require('node:url');
const { normalizeGarden } = require('../../src/domain/garden.cjs');
const { mergeClusters } = require('../../src/domain/co-planting.cjs');
const { create, DAY } = require('../../src/domain/lifecycle.cjs');
const { flowerFacing } = require('../../src/domain/flower-facing.cjs');
const { DEFAULT_SETTINGS } = require('../../src/domain/preferences.cjs');
const { clusterDimensions } = require('../../src/main/co-planting-placement.cjs');
const { singleDimensions } = require('../../src/shared/planting-geometry.js');
const spacingConfig = require('../../src/data/co-planting-spacing.json');
const { qaDirectory } = require('../lib/release-paths.cjs');
const root = path.join(__dirname, '../..'),
  output = qaDirectory(root, 'co-planting-soil-reference'),
  temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'bloom-soil-reference-')),
  phase = process.argv.includes('--baseline') ? 'before' : 'after',
  live = JSON.parse(
    fs.readFileSync(
      path.join(os.homedir(), 'Library/Application Support/bloom-desktop/garden.json'),
    ),
  );
app.setPath('userData', path.join(temporary, 'profile'));
app.commandLine.appendSwitch('disable-renderer-backgrounding');

function presentation(garden, group) {
  return {
    ...group,
    members: group.memberIds.map((id) => {
      const record = garden.flowers.find((item) => item.id === id);
      return {
        ...record,
        ...flowerFacing(record.flower, record.settings.facing, record.facingDirection),
      };
    }),
  };
}

function fixture(count) {
  const now = Date.UTC(2026, 10, 30, 4),
    kinds = ['sunflower', 'tulip', 'daisy', 'cosmos', 'lavender'];
  let garden = normalizeGarden(
    {
      flowers: kinds.slice(0, count).map((kind, index) => ({
        id: `soil-reference-${index}`,
        flower: {
          ...create(kind, `土壤对比 ${index + 1}`, now - 120 * DAY),
          checked: now,
          lastSeen: now,
          bloomed: now - 8 * DAY,
          wilt: 0,
        },
        settings: { ...DEFAULT_SETTINGS, pot: 'soil', size: 160 },
      })),
    },
    DEFAULT_SETTINGS,
  );
  for (let index = 1; index < count; index++)
    garden = mergeClusters(garden, `soil-reference-${index}`, 'soil-reference-0', { seed: 37 });
  return presentation(garden, garden.clusters[0]);
}

async function review(urls, cases) {
  const renderer = await import(urls.cluster),
    single = await import(urls.single),
    { canvasBounds } = await import(urls.bounds);
  await renderer.ready;
  const results = [],
    images = [],
    cells = [];
  for (const item of cases) {
    const input = JSON.stringify(item),
      canvas = document.createElement('canvas'),
      visible = document.createElement('canvas');
    visible.width = item.width;
    visible.height = item.height - 35;
    canvas.width = item.cluster ? visible.width * 2 : 560;
    canvas.height = item.cluster ? visible.height * 2 : 720;
    const draw = () =>
      item.cluster
        ? renderer.paintCluster(canvas, item.cluster)
        : single.paint(canvas, item.member.flower, 'soil');
    const scene = draw(),
      first = canvas.toDataURL();
    draw();
    const stablePixels = first === canvas.toDataURL(),
      context = visible.getContext('2d');
    if (!item.cluster && item.member.mirrored) {
      context.translate(visible.width, 0);
      context.scale(-1, 1);
    }
    context.drawImage(canvas, 0, 0, visible.width, visible.height);
    context.setTransform(1, 0, 0, 1, 0, 0);
    const bounds = scene?.rootBounds || renderer.singleRootBounds(canvas, item.member.flower),
      box = canvasBounds(visible),
      pixels = visible.getContext('2d').getImageData(0, 0, visible.width, visible.height).data,
      clipped = [];
    for (let x = 0; x < visible.width; x++) {
      if (pixels[x * 4 + 3] > 20) clipped.push('top');
      if (pixels[((visible.height - 1) * visible.width + x) * 4 + 3] > 20) clipped.push('bottom');
    }
    for (let y = 0; y < visible.height; y++) {
      if (pixels[y * visible.width * 4 + 3] > 20) clipped.push('left');
      if (pixels[(y * visible.width + visible.width - 1) * 4 + 3] > 20) clipped.push('right');
    }
    const crop = document.createElement('canvas'),
      left = Math.max(0, Math.floor(bounds.left * visible.width) - 8),
      right = Math.min(visible.width, Math.ceil(bounds.right * visible.width) + 8),
      top = Math.max(0, Math.floor(bounds.top * visible.height) - 10),
      bottom = Math.min(visible.height, Math.ceil(bounds.bottom * visible.height) + 6);
    crop.width = (right - left) * 2;
    crop.height = (bottom - top) * 2;
    crop
      .getContext('2d')
      .drawImage(visible, left, top, right - left, bottom - top, 0, 0, crop.width, crop.height);
    results.push({
      label: item.label,
      width: visible.width,
      height: visible.height,
      spacing: item.cluster?.spacing,
      seed: item.cluster?.seed,
      size: item.cluster?.settings.size || item.member.settings.size,
      kinds: item.cluster?.members.map((member) => member.flower.kind) || [item.member.flower.kind],
      stablePixels,
      inputUnchanged: input === JSON.stringify(item),
      clippedEdges: [...new Set(clipped)],
      box,
      rootBounds: bounds,
    });
    images.push({ name: `${item.id}.png`, png: visible.toDataURL().split(',')[1] });
    cells.push({ ...item, canvas: visible, crop });
  }
  const contact = document.createElement('canvas');
  contact.width = 1140;
  contact.height = 1160;
  const context = contact.getContext('2d');
  context.fillStyle = '#fbfaf4';
  context.fillRect(0, 0, contact.width, contact.height);
  context.fillStyle = '#2a3c3e';
  context.font = '18px -apple-system, "PingFang SC", sans-serif';
  context.fillText('合栽前原始土壤 / 合栽后 · size 160 · 实际桌面 1:1（没有放大）', 24, 30);
  for (let row = 0; row < 4; row++) {
    context.fillStyle = row % 2 ? '#75b7dc' : '#fbfaf4';
    context.fillRect(0, 50 + row * 275, contact.width, 275);
  }
  for (const cell of cells) {
    const x = cell.x,
      y = 50 + cell.row * 275;
    context.fillStyle = '#273a3c';
    context.font = '16px -apple-system, "PingFang SC", sans-serif';
    context.fillText(cell.label, x, y + 26);
    context.drawImage(cell.canvas, x, y + 48);
  }
  images.push({ name: 'native-comparison.png', png: contact.toDataURL().split(',')[1] });
  const detail = document.createElement('canvas');
  detail.width = 1400;
  detail.height = cells.reduce((sum, cell) => sum + Math.max(80, cell.crop.height) + 52, 0);
  const zoom = detail.getContext('2d');
  let y = 0;
  for (const [index, cell] of cells.entries()) {
    const height = Math.max(80, cell.crop.height) + 52;
    zoom.fillStyle = index % 2 ? '#75b7dc' : '#fbfaf4';
    zoom.fillRect(0, y, detail.width, height);
    zoom.fillStyle = '#273a3c';
    zoom.font = '18px -apple-system, "PingFang SC", sans-serif';
    zoom.fillText(`${cell.label} · 土壤局部等比例 2x`, 24, y + 25);
    zoom.drawImage(cell.crop, 24, y + 40);
    y += height;
  }
  images.push({ name: 'soil-details.png', png: detail.toDataURL().split(',')[1] });
  return { results, images };
}

app.whenReady().then(async () => {
  const out = path.join(output, phase);
  fs.mkdirSync(out, { recursive: true });
  const pair = fixture(2),
    five = fixture(5),
    cases = [];
  for (const [index, kind] of ['sunflower', 'tulip', 'rheum-nobile'].entries()) {
    const saved = live.flowers.find((item) => item.flower.kind === kind),
      member = saved || pair.members.find((item) => item.flower.kind === kind);
    assert.ok(member, `Need ${kind} single reference`);
    cases.push({
      id: `single-${kind}`,
      label: `原始单株 · ${kind} · size 160`,
      member: {
        ...member,
        ...flowerFacing(member.flower, member.settings.facing, member.facingDirection),
      },
      ...singleDimensions(160),
      row: 0,
      x: 24 + index * 380,
    });
  }
  for (const [index, spacing] of [spacingConfig.default, 100, 160].entries())
    cases.push({
      id: `pair-${spacing}`,
      label: `向日葵 + 郁金香 · ${spacing}% · size 160`,
      cluster: { ...pair, spacing },
      ...clusterDimensions(160, 2, spacing),
      row: 1,
      x: 24 + index * 380,
    });
  for (const [index, spacing] of [spacingConfig.default, 160].entries())
    cases.push({
      id: `five-${spacing}`,
      label: `五株混合 · ${spacing}% · size 160`,
      cluster: { ...five, spacing },
      ...clusterDimensions(160, 5, spacing),
      row: 2,
      x: index ? 450 : 24,
    });
  const current = live.clusters.find((group) => group.settings.pot === 'soil');
  assert.ok(current, 'Need an existing soil cluster for the actual saved-appearance comparison');
  cases.push({
    id: 'current',
    label: `当前小葵 + 小香 · ${current.spacing}% · size ${current.settings.size}`,
    cluster: presentation(live, current),
    ...clusterDimensions(current.settings.size, current.memberIds.length, current.spacing),
    row: 3,
    x: 24,
  });
  cases.push({
    id: 'current-default',
    label: `相同随机高度 · 默认${spacingConfig.default}% · size ${current.settings.size}`,
    cluster: { ...presentation(live, current), spacing: spacingConfig.default },
    ...clusterDimensions(current.settings.size, current.memberIds.length, spacingConfig.default),
    row: 3,
    x: 420,
  });
  const baselineFixtures = path.join(output, 'before/fixtures.json');
  // Compare one frozen appearance even if the user adjusts their live garden
  // while the renderer is being revised. Nothing writes back to that garden.
  if (phase === 'after' && fs.existsSync(baselineFixtures))
    cases.splice(0, cases.length, ...JSON.parse(fs.readFileSync(baselineFixtures)));
  const html = path.join(temporary, 'review.html');
  fs.writeFileSync(html, '<!doctype html><meta charset="utf-8"><title>原始土壤对比</title>');
  const win = new BrowserWindow({
      show: false,
      webPreferences: { contextIsolation: true, sandbox: true, backgroundThrottling: false },
    }),
    urls = Object.fromEntries(
      [
        ['cluster', 'co-planting-renderer.js'],
        ['single', 'plant-renderer.js'],
        ['bounds', 'canvas-bounds.js'],
      ].map(([key, file]) => [key, pathToFileURL(path.join(root, 'src/rendering', file)).href]),
    ),
    errors = [],
    timeout = setTimeout(() => app.exit(1), 90000);
  win.webContents.on('console-message', (event) => {
    if (event.level === 'error' || event.level === 3) errors.push(event.message);
  });
  let failed = false;
  try {
    await win.loadFile(html);
    const result = await win.webContents.executeJavaScript(
      `(${review.toString()})(${JSON.stringify(urls)},${JSON.stringify(cases)})`,
    );
    for (const { name, png } of result.images)
      fs.writeFileSync(path.join(out, name), Buffer.from(png, 'base64'));
    for (const item of result.results) {
      assert.equal(item.stablePixels, true, `${item.label}: deterministic repaint`);
      assert.equal(item.inputUnchanged, true, `${item.label}: saved appearance unchanged`);
      assert.deepEqual(item.clippedEdges, [], `${item.label}: no canvas-edge clipping`);
    }
    if (phase === 'after')
      for (const [index, item] of cases.entries()) {
        const beforeFile = path.join(output, 'before', `${item.id}.png`);
        if (!fs.existsSync(beforeFile)) continue;
        const old = nativeImage.createFromPath(beforeFile),
          current = nativeImage.createFromPath(path.join(out, `${item.id}.png`)),
          dimensions = old.getSize(),
          before = old.toBitmap(),
          after = current.toBitmap();
        assert.deepEqual(current.getSize(), dimensions, `${item.label}: same desktop dimensions`);
        let changedPixels = 0,
          firstChangedY = dimensions.height;
        for (let offset = 0; offset < before.length; offset += 4)
          if (
            before.subarray(offset, offset + 4).some((channel, i) => channel !== after[offset + i])
          ) {
            changedPixels++;
            firstChangedY = Math.min(firstChangedY, Math.floor(offset / 4 / dimensions.width));
          }
        result.results[index].difference = { changedPixels, firstChangedY };
        if (!item.cluster)
          assert.equal(
            changedPixels,
            0,
            `${item.label}: original single-plant pixels remain exact`,
          );
        else if (changedPixels)
          assert.ok(
            firstChangedY > dimensions.height * 0.65,
            `${item.label}: change stays near the soil`,
          );
      }
    assert.deepEqual(errors, []);
    fs.writeFileSync(
      path.join(out, 'report.json'),
      JSON.stringify({ passed: true, results: result.results, errors }, null, 2),
    );
    fs.writeFileSync(path.join(out, 'fixtures.json'), JSON.stringify(cases, null, 2));
    console.log(`SOIL REFERENCE QA PASS: ${cases.length} cases; ${out}`);
  } catch (error) {
    failed = true;
    errors.push(error.stack);
    fs.writeFileSync(
      path.join(out, 'report.json'),
      JSON.stringify({ passed: false, errors }, null, 2),
    );
    console.error(error.stack);
  } finally {
    clearTimeout(timeout);
    win.destroy();
    fs.rmSync(temporary, { recursive: true, force: true });
    app.exit(failed ? 1 : 0);
  }
});
