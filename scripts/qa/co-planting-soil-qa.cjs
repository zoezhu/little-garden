// Run with: npx electron scripts/qa/co-planting-soil-qa.cjs [--sources-only]
// All full renders use native logical pixels (size 220), with the same 306px
// canvas height. Close-ups enlarge their root-region crop uniformly by 2x.
const { app, BrowserWindow } = require('electron');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { pathToFileURL } = require('node:url');
const { normalizeGarden } = require('../../src/domain/garden.cjs');
const { mergeClusters } = require('../../src/domain/co-planting.cjs');
const { create, DAY } = require('../../src/domain/lifecycle.cjs');
const { DEFAULT_SETTINGS } = require('../../src/domain/preferences.cjs');
const { clusterDimensions } = require('../../src/main/co-planting-placement.cjs');
const spacingConfig = require('../../src/data/co-planting-spacing.json');
const { qaDirectory } = require('../lib/release-paths.cjs');

const root = path.join(__dirname, '../..'),
  output = qaDirectory(root, 'co-planting-soil'),
  temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'bloom-co-planting-soil-')),
  sourcesOnly = process.argv.includes('--sources-only');
app.setPath('userData', path.join(temporary, 'profile'));
app.commandLine.appendSwitch('disable-renderer-backgrounding');

function fixture(count) {
  const now = Date.UTC(2026, 10, 30, 4),
    kinds = ['sunflower', 'tulip', 'daisy', 'cosmos', 'lavender'];
  let garden = normalizeGarden(
    {
      flowers: kinds.slice(0, count).map((kind, index) => ({
        id: `soil-${index}`,
        flower: {
          ...create(kind, `土壤预览 ${index + 1}`, now - 120 * DAY),
          checked: now,
          lastSeen: now,
          bloomed: now - 8 * DAY,
          wilt: 0,
        },
        settings: { ...DEFAULT_SETTINGS, pot: 'soil', size: 220 },
      })),
    },
    DEFAULT_SETTINGS,
  );
  for (let index = 1; index < count; index++)
    garden = mergeClusters(garden, `soil-${index}`, 'soil-0', { seed: 37 });
  const cluster = garden.clusters[0];
  // Cluster IDs are production-generated; use a fixed review ID so the fixture
  // JSON itself is also reproducible. Neither art nor layout depends on this ID.
  cluster.id = `soil-review-${count}`;
  return {
    ...cluster,
    members: cluster.memberIds.map((id) => ({
      ...garden.flowers.find((record) => record.id === id),
      mirrored: false,
    })),
  };
}

// Serialized into a real Electron renderer; these are the production sources.
async function sourcePreview(urls) {
  const renderer = await import(urls.renderer),
    { soilSource } = await import(urls.cutout),
    { canvasBounds } = await import(urls.bounds);
  await renderer.ready;
  window.soilQA = { paintCluster: renderer.paintCluster, canvasBounds };
  const sources = ['sunflower', 'tulip'].map((kind) => {
    const source = soilSource(kind, 'bloom'),
      box = canvasBounds(source),
      crop = document.createElement('canvas');
    crop.width = box.r - box.l + 4;
    crop.height = box.b - box.t + 4;
    crop
      .getContext('2d')
      .drawImage(
        source,
        box.l,
        box.t,
        box.r - box.l,
        box.b - box.t,
        2,
        2,
        box.r - box.l,
        box.b - box.t,
      );
    return { kind, box, sourceSize: [source.width, source.height], crop };
  });
  const contact = document.createElement('canvas');
  contact.width = Math.max(...sources.map(({ crop }) => crop.width)) + 48;
  contact.height = sources.reduce((height, { crop }) => height + crop.height + 64, 0) + 24;
  const ctx = contact.getContext('2d');
  ctx.fillStyle = '#f7f5ed';
  ctx.fillRect(0, 0, contact.width, contact.height);
  ctx.fillStyle = '#354336';
  ctx.font = '18px -apple-system, "PingFang SC", sans-serif';
  let y = 24;
  for (const { kind, crop } of sources) {
    ctx.fillText(`${kind} / bloom · soilSource · 原始 1:1`, 24, y + 20);
    ctx.drawImage(crop, 24, y + 36);
    y += crop.height + 64;
  }
  return {
    report: sources.map(({ crop, ...data }) => ({ ...data, cropSize: [crop.width, crop.height] })),
    images: [
      { name: 'source-soils.png', png: contact.toDataURL().split(',')[1] },
      ...sources.map(({ kind, crop }) => ({
        name: `source-soil-${kind}.png`,
        png: crop.toDataURL().split(',')[1],
      })),
    ],
  };
}

function renderReview(cases, defaultSpacing) {
  const { paintCluster, canvasBounds } = window.soilQA,
    images = [],
    reports = [],
    previews = [];
  const details = (scene) =>
    scene.members
      .map((member) => ({
        id: member.id,
        root: member.root,
        height: member.height,
        factor: member.factor,
        lean: member.lean,
        layout: member.layout,
      }))
      .sort((a, b) => a.id.localeCompare(b.id));
  for (const item of cases) {
    const variants = [];
    for (const dimensions of item.dimensions) {
      const canvas = document.createElement('canvas');
      canvas.width = dimensions.width;
      canvas.height = dimensions.height - 35;
      const cluster = { ...item.cluster, spacing: dimensions.spacing },
        before = JSON.stringify(cluster),
        scene = paintCluster(canvas, cluster),
        first = canvas.toDataURL(),
        firstDetails = details(scene),
        repeated = paintCluster(canvas, cluster),
        ctx = canvas.getContext('2d'),
        box = canvasBounds(canvas),
        edges = [
          ctx.getImageData(0, 0, canvas.width, 1),
          ctx.getImageData(0, canvas.height - 1, canvas.width, 1),
          ctx.getImageData(0, 0, 1, canvas.height),
          ctx.getImageData(canvas.width - 1, 0, 1, canvas.height),
        ],
        clippedEdges = edges
          .map((image, index) =>
            image.data.some((value, i) => i % 4 === 3 && value > 20)
              ? ['top', 'bottom', 'left', 'right'][index]
              : null,
          )
          .filter(Boolean),
        name = `${item.count}-plants-${dimensions.spacing}`,
        bounds = scene.rootBounds,
        cropBox = {
          x: Math.max(0, Math.floor(bounds.left * canvas.width) - 8),
          y: Math.max(0, Math.floor(bounds.top * canvas.height) - 12),
          right: Math.min(canvas.width, Math.ceil(bounds.right * canvas.width) + 8),
          bottom: Math.min(canvas.height, Math.ceil(bounds.bottom * canvas.height) + 8),
        },
        zoom = document.createElement('canvas');
      zoom.width = (cropBox.right - cropBox.x) * 2;
      zoom.height = (cropBox.bottom - cropBox.y) * 2;
      zoom
        .getContext('2d')
        .drawImage(
          canvas,
          cropBox.x,
          cropBox.y,
          zoom.width / 2,
          zoom.height / 2,
          0,
          0,
          zoom.width,
          zoom.height,
        );
      images.push({ name: `${name}-full.png`, png: first.split(',')[1] });
      images.push({ name: `${name}-soil-2x.png`, png: zoom.toDataURL().split(',')[1] });
      // The final composite contains stems too, so these alpha samples are
      // diagnostics for human review, deliberately not a soil-support assertion.
      const rootSamples = firstDetails.map(({ id, root: point }) => {
        const x = Math.max(0, Math.min(canvas.width - 7, Math.round(point.x) - 3)),
          y = Math.max(0, Math.min(canvas.height - 4, Math.round(point.y) + 1)),
          pixels = ctx.getImageData(x, y, 7, 4).data;
        return {
          id,
          sample: { x, y, width: 7, height: 4 },
          opaqueFraction:
            pixels.filter((value, index) => index % 4 === 3 && value > 70).length / 28,
        };
      });
      variants.push({
        spacing: dimensions.spacing,
        width: canvas.width,
        height: canvas.height,
        stablePixels: first === canvas.toDataURL(),
        stableRoots: JSON.stringify(firstDetails) === JSON.stringify(details(repeated)),
        inputUnchanged: before === JSON.stringify(cluster),
        clippedEdges,
        artworkBounds: box,
        rootBounds: bounds,
        members: firstDetails,
        cropBox,
        rootSamples,
      });
      previews.push({ count: item.count, spacing: dimensions.spacing, canvas });
    }
    reports.push({ count: item.count, seed: item.cluster.seed, variants });
  }
  const width = Math.max(...previews.map(({ canvas }) => canvas.width)) + 48,
    height = Math.max(...previews.map(({ canvas }) => canvas.height)) + 76,
    contact = document.createElement('canvas');
  const columns = cases[0].dimensions.length;
  contact.width = width * columns;
  contact.height = height * cases.length;
  const ctx = contact.getContext('2d');
  ctx.fillStyle = '#f7f5ed';
  ctx.fillRect(0, 0, contact.width, contact.height);
  ctx.fillStyle = '#354336';
  ctx.font = '18px -apple-system, "PingFang SC", sans-serif';
  previews.forEach(({ count, spacing, canvas }, index) => {
    const x = (index % columns) * width,
      y = Math.floor(index / columns) * height;
    ctx.fillText(`${count} 株 · ${spacing}% · 原始 1:1`, x + 24, y + 30);
    // No fit-to-cell resizing: all variants keep the exact native height.
    ctx.drawImage(canvas, x + (width - canvas.width) / 2, y + 52);
  });
  images.push({ name: 'soil-comparison.png', png: contact.toDataURL().split(',')[1] });
  const review = document.createElement('canvas');
  review.width = 1000;
  review.height = 720;
  const previewContext = review.getContext('2d');
  previewContext.fillStyle = '#f7f5ed';
  previewContext.fillRect(0, 0, review.width, review.height);
  previewContext.fillStyle = '#354336';
  previewContext.font = '17px -apple-system, "PingFang SC", sans-serif';
  for (const [count, spacing, x, y, areaWidth, label] of [
    [2, defaultSpacing, 0, 0, 500, `两株 · 新合栽默认${defaultSpacing}%`],
    [5, defaultSpacing, 500, 0, 500, `五株 · 新合栽默认${defaultSpacing}%`],
    [5, 100, 0, 360, 1000, '五株 · 100%参考间距'],
  ]) {
    const { canvas } = previews.find((item) => item.count === count && item.spacing === spacing);
    previewContext.fillText(label, x + 24, y + 30);
    previewContext.drawImage(canvas, x + (areaWidth - canvas.width) / 2, y + 40);
  }
  images.push({ name: 'soil-review.png', png: review.toDataURL().split(',')[1] });
  return { reports, images };
}

function verify(reports) {
  for (const { count, variants } of reports) {
    const normal = variants.find((variant) => variant.spacing === 100);
    for (const variant of variants) {
      const label = `${count} plants / ${variant.spacing}%`;
      assert.equal(variant.stablePixels, true, `${label}: repeated pixels are stable`);
      assert.equal(variant.stableRoots, true, `${label}: repeated geometry is stable`);
      assert.equal(variant.inputUnchanged, true, `${label}: saved appearance is unchanged`);
      assert.deepEqual(variant.clippedEdges, [], `${label}: artwork is not clipped`);
      for (let index = 0; index < variant.members.length; index++) {
        const member = variant.members[index],
          reference = normal.members[index];
        for (const key of ['height', 'factor', 'lean'])
          assert.ok(Math.abs(member[key] - reference[key]) < 1e-8, `${label}: stable ${key}`);
        assert.deepEqual(member.layout, reference.layout, `${label}: saved shape is stable`);
        assert.ok(Math.abs(member.root.y - reference.root.y) < 1e-8, `${label}: stable root Y`);
        assert.ok(
          Math.abs(
            (member.root.x - variant.width / 2) / (variant.spacing / 100) -
              (reference.root.x - normal.width / 2),
          ) < 1e-8,
          `${label}: root X changes only by the selected spacing`,
        );
      }
    }
  }
}

app.whenReady().then(async () => {
  fs.mkdirSync(output, { recursive: true });
  const html = path.join(temporary, 'soil.html');
  fs.writeFileSync(html, '<!doctype html><meta charset="utf-8"><title>合栽土壤 QA</title>');
  const win = new BrowserWindow({
      show: false,
      webPreferences: { contextIsolation: true, sandbox: true, backgroundThrottling: false },
    }),
    urls = Object.fromEntries(
      [
        ['renderer', 'co-planting-renderer.js'],
        ['cutout', 'plant-cutout.js'],
        ['bounds', 'canvas-bounds.js'],
      ].map(([key, file]) => [key, pathToFileURL(path.join(root, 'src/rendering', file)).href]),
    ),
    errors = [],
    timeout = setTimeout(() => app.exit(1), 90000);
  win.webContents.on('console-message', (event) => {
    if (event.level === 'error' || event.level === 3) errors.push(event.message);
  });
  const saveImages = (images) => {
    for (const { name, png } of images)
      fs.writeFileSync(path.join(output, name), Buffer.from(png, 'base64'));
  };
  let failed = false,
    reports = [];
  try {
    await win.loadFile(html);
    const sources = await win.webContents.executeJavaScript(
      `(${sourcePreview.toString()})(${JSON.stringify(urls)})`,
    );
    saveImages(sources.images);
    fs.writeFileSync(
      path.join(output, 'source-report.json'),
      JSON.stringify(sources.report, null, 2),
    );
    if (!sourcesOnly) {
      const cases = [2, 3, 5].map((count) => ({
        count,
        cluster: fixture(count),
        dimensions: [...new Set([25, 40, 50, spacingConfig.default, 100, 160])]
          .sort((a, b) => a - b)
          .map((spacing) => ({
            spacing,
            ...clusterDimensions(220, count, spacing),
          })),
      }));
      fs.writeFileSync(path.join(output, 'fixtures.json'), JSON.stringify(cases, null, 2));
      const result = await win.webContents.executeJavaScript(
        `(${renderReview.toString()})(${JSON.stringify(cases)}, ${JSON.stringify(spacingConfig.default)})`,
      );
      reports = result.reports;
      saveImages(result.images);
      verify(reports);
    }
    assert.deepEqual(errors, []);
    console.log(
      `CO-PLANTING SOIL QA PASS: ${sourcesOnly ? 'source crops' : reports.reduce((sum, item) => sum + item.variants.length, 0) + ' variants'}; ${output}`,
    );
  } catch (error) {
    failed = true;
    errors.push(error.stack);
    console.error(error.stack);
  } finally {
    fs.writeFileSync(
      path.join(output, sourcesOnly ? 'source-status.json' : 'report.json'),
      JSON.stringify(
        {
          passed: !failed,
          pixelScale: 1,
          closeupScale: 2,
          rootSupport: 'Composite alpha samples are informational; inspect the soil close-ups.',
          reports,
          errors,
        },
        null,
        2,
      ),
    );
    clearTimeout(timeout);
    win.destroy();
    fs.rmSync(temporary, { recursive: true, force: true });
    app.exit(failed ? 1 : 0);
  }
});
