const { qaDirectory } = require('../lib/release-paths.cjs');
// Exercise the real desktop renderer and painting engine with a disposable,
// read-only IPC stand-in. No production main process or garden is loaded.
// Electron scripts/qa/facing-animation-qa.cjs [--archive=/absolute/app.asar] [--species=id]
const { app, BrowserWindow } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const assert = require('node:assert/strict');
const { pathToFileURL } = require('node:url');

const root = path.resolve(__dirname, '../..');
const argument = (name) =>
  process.argv.find((value) => value.startsWith(name + '='))?.slice(name.length + 1);
const archive = argument('--archive');
const sourceRoot = archive ? path.resolve(archive) : root;
const requestedSpecies = argument('--species');
const output = qaDirectory(root, 'facing-animation' + (archive ? '-packaged' : ''));
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'bloom-facing-animation-qa-'));
app.setPath('userData', profile);
app.on('window-all-closed', () => {});
const url = (file) => pathToFileURL(path.join(sourceRoot, file)).href;
const checks = [],
  errors = [],
  records = [];
const pass = (label, details) => {
  checks.push({ label, details });
  console.log('PASS ' + label);
};

function compareMirrors(leftImage, rightImage) {
  const size = leftImage.getSize();
  assert.deepEqual(rightImage.getSize(), size);
  const left = leftImage.toBitmap(),
    right = rightImage.toBitmap();
  let mismatch = 0,
    maximumDifference = 0,
    visible = 0;
  for (let y = 0; y < size.height; y++)
    for (let x = 0; x < size.width; x++) {
      const a = (y * size.width + x) * 4,
        b = (y * size.width + size.width - 1 - x) * 4;
      if (left[a + 3] > 16) visible++;
      let differs = false;
      for (let channel = 0; channel < 4; channel++) {
        const difference = Math.abs(left[a + channel] - right[b + channel]);
        maximumDifference = Math.max(maximumDifference, difference);
        if (difference > 1) differs = true;
      }
      if (differs) mismatch++;
    }
  assert.ok(visible > 100, 'The frame contains visible artwork');
  // Compositing can round a very small number of antialiased edge pixels.
  assert.ok(
    mismatch / (size.width * size.height) < 0.001,
    `Displayed frames are not mirrors: ${mismatch} pixels, maximum difference ${maximumDifference}`,
  );
  return { visible, mismatch, maximumDifference, ...size };
}

function html() {
  return `<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="${url('src/renderer/desktop/desktop-flower.css')}"></head><body>
<div id="note" role="status"><span id="note-name" hidden></span><span id="note-text" hidden></span></div>
<canvas id="plant" width="560" height="720"></canvas>
<script type="module">
import * as art from ${JSON.stringify(url('src/rendering/plant-renderer.js'))};
import { assets } from ${JSON.stringify(url('src/rendering/plant-sources.js'))};
import { speciesList } from ${JSON.stringify(url('src/data/species.js'))};
let stateListener, noteListener;
// Keep the idle timer paused while sampling exact motion progress values.
const initial = { flower: { kind: 'sunflower', name: '朝向动画测试', planted: 1, growth: 0, checked: 1, wilt: 0, dead: false }, settings: { pot: 'cream', transparency: 0, pass: false, hidden: false, reminders: 0 }, visible: false, facing: 'left', mirrored: false };
window.bloom = { call: async (action) => action === 'state' ? initial : undefined, listen: (callback) => stateListener = callback, note: (callback) => noteListener = callback };
// This audit reads pixels hundreds of times. Choose a CPU canvas up front so
// Chromium does not switch rendering backends halfway through a frame pair.
document.querySelector('#plant').getContext('2d', { willReadFrequently: true });
await import(${JSON.stringify(url('src/renderer/desktop/desktop-flower.js'))});
await art.ready;
const canvas = document.querySelector('#plant');
const fnv = (pixels) => { let value = 2166136261; for (const byte of pixels) value = Math.imul(value ^ byte, 16777619); return value >>> 0; };
window.facingAnimationQA = {
  species: speciesList,
  sources() { return Object.fromEntries(Object.entries(assets).flatMap(([kind, stages]) => Object.entries(stages).map(([stage, entry]) => [kind + '/' + stage, fnv(entry.source.getContext('2d').getImageData(0, 0, entry.source.width, entry.source.height).data)]))); },
  async frame(flower, sample, mirrored) {
    stateListener({ ...initial, flower, mirrored, facing: mirrored ? 'right' : 'left' });
    art.paint(canvas, flower, 'cream', 1, sample.progress, sample.action);
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    return { raw: fnv(canvas.getContext('2d').getImageData(0,0,canvas.width,canvas.height).data), transform: getComputedStyle(canvas).transform, crop: { x: 0, y: 35, width: innerWidth, height: innerHeight - 35 } };
  },
  async bubble(flower, mirrored) {
    stateListener({ ...initial, flower: { ...flower, dead: true }, mirrored, facing: mirrored ? 'right' : 'left' });
    const pixels = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
    let point;
    for(let y=0;y<canvas.height && !point;y++) for(let x=0;x<canvas.width;x++) if(pixels[(y*canvas.width+x)*4+3]>200) { point={x,y}; break; }
    const rect=canvas.getBoundingClientRect();
    const event=new MouseEvent('dblclick',{bubbles:true,button:0,clientX:rect.left+(mirrored?canvas.width-point.x-0.5:point.x+0.5)*rect.width/canvas.width,clientY:rect.top+(point.y+0.5)*rect.height/canvas.height});
    canvas.dispatchEvent(event);
    await new Promise((resolve)=>setTimeout(resolve,650));
    const note=document.querySelector('#note'), name=document.querySelector('#note-name'), text=document.querySelector('#note-text');
    return { name:name.textContent, text:text.textContent, shown:note.classList.contains('shown'), nameHidden:name.hidden, textHidden:text.hidden, noteTransform:getComputedStyle(note).transform, nameTransform:getComputedStyle(name).transform, textTransform:getComputedStyle(text).transform, canvasTransform:getComputedStyle(canvas).transform };
  },
  ready: true
};
</script></body></html>`;
}

app.whenReady().then(async () => {
  let win,
    failed = false;
  const watchdog = setTimeout(() => {
    console.error('Facing animation QA timed out');
    app.exit(1);
  }, 180000);
  try {
    fs.mkdirSync(output, { recursive: true });
    const page = path.join(profile, 'renderer.html');
    fs.writeFileSync(page, html());
    win = new BrowserWindow({
      show: false,
      frame: false,
      transparent: true,
      hasShadow: false,
      width: 280,
      height: 400,
      useContentSize: true,
      backgroundColor: '#00000000',
      webPreferences: {
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        backgroundThrottling: false,
      },
    });
    win.webContents.on('console-message', (event) => {
      if (event.level === 'error' || event.level === 3) errors.push(event.message);
    });
    await win.loadFile(page);
    const run = (script) => win.webContents.executeJavaScript(script);
    const started = Date.now();
    while (!(await run('Boolean(window.facingAnimationQA?.ready)'))) {
      if (Date.now() - started > 30000) throw Error('Renderer initialization timed out');
      await new Promise((resolve) => setTimeout(resolve, 40));
    }
    const catalog = await run('window.facingAnimationQA.species');
    const species = requestedSpecies
      ? catalog.filter((entry) => entry.id === requestedSpecies)
      : catalog;
    assert.ok(species.length > 0, 'Requested species exists');
    const before = await run('window.facingAnimationQA.sources()');
    const day = 86400000,
      now = 1800000000000;
    const samples = [
      { id: 'rest', progress: 0, action: null },
      { id: 'ordinary', progress: 0.42, action: null },
      { id: 'wave', progress: 0.37, action: 'wave' },
      { id: 'nod', progress: 0.37, action: 'nod' },
      { id: 'peek', progress: 0.62, action: 'peek' },
      { id: 'wilt', progress: 0.42, action: null, wilt: 0.6 },
      { id: 'dead', progress: 0.42, action: 'wave', wilt: 1, dead: true },
    ];
    const frame = (flower, sample, mirrored) =>
      run(
        `window.facingAnimationQA.frame(${JSON.stringify(flower)},${JSON.stringify(sample)},${mirrored})`,
      );
    for (const kind of species) {
      for (const stage of ['seedling', 'bud', 'bloom']) {
        const age =
          stage === 'seedling'
            ? kind.stages[1] * 0.75
            : stage === 'bud'
              ? (kind.stages[1] + kind.days) / 2
              : kind.days + 3;
        const flower = {
          kind: kind.id,
          name: '朝向动画测试',
          planted: now - age * day,
          growth: age * day,
          checked: now,
          wilt: 0,
          dead: false,
          ...(stage === 'bloom' ? { bloomed: now - 3 * day } : {}),
        };
        let restingHash;
        for (const sample of samples) {
          const current = { ...flower, wilt: sample.wilt ?? 0, dead: sample.dead ?? false };
          const original = await frame(current, sample, false);
          assert.equal(
            original.transform,
            'none',
            kind.id + '/' + stage + ': native-left artwork must not be flipped',
          );
          const a = await win.webContents.capturePage(original.crop, {
            stayHidden: true,
            stayAwake: true,
          });
          const mirrored = await frame(current, sample, true);
          assert.equal(mirrored.transform, 'matrix(-1, 0, 0, 1, 0, 0)');
          const b = await win.webContents.capturePage(mirrored.crop, {
            stayHidden: true,
            stayAwake: true,
          });
          if (original.raw !== mirrored.raw) {
            fs.writeFileSync(path.join(output, 'mismatch-original.png'), a.toPNG());
            fs.writeFileSync(path.join(output, 'mismatch-mirrored.png'), b.toPNG());
          }
          assert.equal(
            original.raw,
            mirrored.raw,
            `${kind.id}/${stage}/${sample.id}: orientation must not alter raw painting or motion poses`,
          );
          const pixels = compareMirrors(a, b);
          if (sample.id === 'rest') restingHash = original.raw;
          else if (!['wilt', 'dead'].includes(sample.id))
            assert.notEqual(
              original.raw,
              restingHash,
              `${kind.id}/${stage}/${sample.id}: animation must move`,
            );
          records.push({ kind: kind.id, stage, sample: sample.id, raw: original.raw, ...pixels });
          if (kind.id === 'sunflower' && stage === 'bloom' && sample.id === 'wave') {
            fs.writeFileSync(path.join(output, 'sunflower-wave-original.png'), a.toPNG());
            fs.writeFileSync(path.join(output, 'sunflower-wave-mirrored.png'), b.toPNG());
          }
        }
      }
      pass(
        kind.name +
          ': all three stages and seven motion/health samples follow the same pixel reflection',
      );
    }
    assert.deepEqual(
      await run('window.facingAnimationQA.sources()'),
      before,
      'Source paintings remain unchanged after all animation samples',
    );
    pass('All decoded source paintings retain their original pixels');
    const flower = {
      kind: 'sunflower',
      name: '朝向动画测试',
      planted: now - 12 * day,
      growth: 12 * day,
      checked: now,
      bloomed: now - 3 * day,
      wilt: 0,
      dead: false,
    };
    for (const mirrored of [false, true]) {
      const bubble = await run(
        `window.facingAnimationQA.bubble(${JSON.stringify(flower)},${mirrored})`,
      );
      assert.equal(bubble.name, flower.name);
      assert.ok(bubble.text.length > 0 && bubble.shown && !bubble.nameHidden && !bubble.textHidden);
      for (const field of ['noteTransform', 'nameTransform', 'textTransform'])
        assert.equal(bubble[field], 'none');
    }
    pass('Real double-click names, messages and bubble remain upright in both orientations');
    assert.equal(errors.length, 0, errors.join('\n'));
  } catch (error) {
    failed = true;
    errors.push(error.stack || String(error));
    console.error(error);
  } finally {
    fs.writeFileSync(
      path.join(output, 'report.json'),
      JSON.stringify({ passed: !failed, sourceRoot, checks, records, errors }, null, 2),
    );
    clearTimeout(watchdog);
    if (win && !win.isDestroyed()) win.destroy();
    fs.rmSync(profile, { recursive: true, force: true });
    app.exit(failed ? 1 : 0);
  }
});
