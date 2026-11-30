const { qaDirectory } = require('../lib/release-paths.cjs');
// Independent production-renderer QA. Never reads or writes the real garden.
const { app, BrowserWindow } = require('electron');
const path = require('node:path'),
  fs = require('node:fs'),
  assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const root = path.join(__dirname, '../..'),
  output = qaDirectory(root, 'local-growth');
app.setPath('userData', path.join(app.getPath('temp'), 'bloom-local-growth-qa-' + process.pid));
app.commandLine.appendSwitch('disable-renderer-backgrounding');

function sourceVersions() {
  return Object.fromEntries(
    [
      'src/rendering/plant-renderer.js',
      'src/rendering/plant-mesh-renderer.js',
      'src/rendering/growth-profile.js',
      'src/data/species.json',
      'src/renderer/desktop/note-motion.js',
      'src/renderer/desktop/desktop-flower.js',
    ].map((file) => [
      file,
      createHash('sha256')
        .update(fs.readFileSync(path.join(root, file)))
        .digest('hex'),
    ]),
  );
}
function bounded(promise, label, ms = 60000) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(Error(label + ' timed out')), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}
function execute(win, script, label) {
  return bounded(win.webContents.executeJavaScript(script), label);
}
function expression(method, ...args) {
  return (
    'window.localGrowthQA.' +
    method +
    '(' +
    args.map((value) => JSON.stringify(value)).join(',') +
    ')'
  );
}
function savePng(name, data) {
  fs.writeFileSync(path.join(output, name), Buffer.from(data, 'base64'));
}

async function installQA() {
  const adapter = await import('../../rendering/plant-renderer.js'),
    organic = await import('../../rendering/plant-mesh-renderer.js'),
    catalog = await import('../../data/species.js'),
    growth = await import('../../rendering/growth-profile.js'),
    notes = await import('../desktop/note-motion.js');
  await adapter.ready;
  await organic.ready;
  const DAY = 86400000,
    origin = Date.UTC(2026, 0, 1),
    dimensions = [
      { width: 160, height: 213, label: 'native-small' },
      { width: 560, height: 720, label: 'production-source' },
    ];
  const cvs = (width, height) => {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    return canvas;
  };
  const canvases = new Map(dimensions.map((size) => [size.label, cvs(size.width, size.height)]));
  function flower(kind, age) {
    return {
      kind: kind.id,
      growth: Math.min(age, kind.days) * DAY,
      planted: origin,
      checked: origin + age * DAY,
      bloomed: age >= kind.days ? origin + kind.days * DAY : null,
      wilt: 0,
      dead: false,
    };
  }
  function render(kind, age, size, pot = 'soil', progress = 0) {
    // The desktop always paints its 560 × 720 backing store, then CSS displays
    // that backing at 160 × 213. Never repaint directly at the CSS dimensions.
    const backing = canvases.get('production-source'),
      canvas = canvases.get(size.label),
      ctx = backing.getContext('2d', { willReadFrequently: true }),
      original = ctx.drawImage,
      transforms = [];
    const ratioX = size.width / backing.width,
      ratioY = size.height / backing.height;
    ctx.drawImage = function (image, ...args) {
      if (image.width === 1000 && image.height === 1000) {
        const source =
          args.length === 2
            ? [0, 0, image.width, image.height]
            : args.length === 4
              ? [0, 0, image.width, image.height]
              : args.slice(0, 4);
        const target =
          args.length === 2
            ? [args[0], args[1], image.width, image.height]
            : args.length === 4
              ? args
              : args.slice(4, 8);
        const [sx, sy, sw, sh] = source,
          [x, y, w, h] = target,
          m = ctx.getTransform();
        const offsetX = x - (sx * w) / sw,
          offsetY = y - (sy * h) / sh,
          a = (m.a * w) / sw,
          b = (m.b * w) / sw,
          c = (m.c * h) / sh,
          d = (m.d * h) / sh,
          e = m.a * offsetX + m.c * offsetY + m.e,
          f = m.b * offsetX + m.d * offsetY + m.f;
        transforms.push({
          x: e * ratioX,
          y: f * ratioY,
          scaleX: a * ratioX,
          scaleY: d * ratioY,
          matrix: [a * ratioX, b * ratioY, c * ratioX, d * ratioY, e * ratioX, f * ratioY],
        });
      }
      return original.call(ctx, image, ...args);
    };
    try {
      adapter.paint(backing, flower(kind, age), pot, 1, progress);
    } finally {
      ctx.drawImage = original;
    }
    if (transforms.length !== 1)
      throw Error(
        'Expected one full transparent plant painting for ' +
          kind.id +
          '; got ' +
          transforms.length,
      );
    const target = canvas.getContext('2d', { willReadFrequently: true });
    if (canvas !== backing) {
      target.clearRect(0, 0, size.width, size.height);
      target.drawImage(backing, 0, 0, size.width, size.height);
    }
    return {
      canvas,
      data: target.getImageData(0, 0, size.width, size.height).data,
      camera: transforms[0],
    };
  }
  function sameCamera(a, b) {
    return (
      ['x', 'y', 'scaleX', 'scaleY'].every((key) => Math.abs(a[key] - b[key]) < 1e-10) &&
      a.matrix.every((value, index) => Math.abs(value - b.matrix[index]) < 1e-10)
    );
  }
  function green(data, offset) {
    return (
      data[offset + 3] > 16 &&
      data[offset + 1] > data[offset] * 0.94 &&
      data[offset + 1] > data[offset + 2] + 5
    );
  }
  function stats(data, size) {
    let left = size.width,
      top = size.height,
      right = -1,
      bottom = -1,
      visible = 0,
      edgeVisible = 0,
      greenPixels = 0,
      greenArea = 0;
    for (let offset = 0; offset < data.length; offset += 4) {
      if (data[offset + 3] <= 16) continue;
      const pixel = offset / 4,
        x = pixel % size.width,
        y = Math.floor(pixel / size.width);
      visible++;
      left = Math.min(left, x);
      top = Math.min(top, y);
      right = Math.max(right, x);
      bottom = Math.max(bottom, y);
      if (x < 2 || x >= size.width - 2 || y < 2 || y >= size.height - 2) edgeVisible++;
      if (green(data, offset)) {
        greenPixels++;
        greenArea += data[offset + 3] / 255;
      }
    }
    return {
      visible,
      edgeVisible,
      greenPixels,
      greenArea,
      bounds: visible
        ? { left, top, right, bottom, width: right - left + 1, height: bottom - top + 1 }
        : null,
    };
  }
  function differences(a, b, size, { fromY = 0, onlyGreen = false, mask = null } = {}) {
    let changedPixels = 0,
      visibleChangedPixels = 0,
      maxChannelDelta = 0,
      sampledVisiblePixels = 0;
    for (
      let offset = Math.max(0, Math.ceil(fromY)) * size.width * 4;
      offset < a.length;
      offset += 4
    ) {
      if (mask && !mask[offset / 4]) continue;
      if (onlyGreen && !green(a, offset) && !green(b, offset)) continue;
      const visible = Math.max(a[offset + 3], b[offset + 3]) > 16;
      if (visible) sampledVisiblePixels++;
      let delta = 0;
      for (let channel = 0; channel < 4; channel++)
        delta = Math.max(delta, Math.abs(a[offset + channel] - b[offset + channel]));
      if (delta) {
        changedPixels++;
        if (visible && delta > 2) visibleChangedPixels++;
        maxChannelDelta = Math.max(maxChannelDelta, delta);
      }
    }
    return { changedPixels, visibleChangedPixels, maxChannelDelta, sampledVisiblePixels };
  }
  function groundRow(kind, stage, camera) {
    const asset = organic.assets[kind.id][stage],
      sourceGround = asset.rig?.groundTop * 1000;
    if (!Number.isFinite(sourceGround))
      throw Error('Missing soil boundary for ' + kind.id + '/' + stage);
    return Math.ceil(camera.y + Math.ceil(sourceGround) * camera.scaleY);
  }
  function soilMask(kind, stage, size, camera) {
    const asset = organic.assets[kind.id][stage],
      ground = Math.ceil(asset.rig.groundTop * 1000),
      source = cvs(1000, 1000),
      sc = source.getContext('2d');
    sc.drawImage(asset.source, 0, 0);
    sc.clearRect(0, 0, 1000, ground);
    // Mask only authored soil, not the transparent air beside the mound. A low
    // leaf may grow into that air without moving a single existing soil pixel.
    const backing = cvs(560, 720),
      ctx = backing.getContext('2d'),
      rx = size.width / 560,
      ry = size.height / 720,
      m = camera.matrix;
    ctx.setTransform(m[0] / rx, m[1] / ry, m[2] / rx, m[3] / ry, m[4] / rx, m[5] / ry);
    ctx.drawImage(source, 0, 0);
    const projected = size.width === 560 ? backing : cvs(size.width, size.height),
      pc = projected.getContext('2d', { willReadFrequently: true });
    if (projected !== backing) pc.drawImage(backing, 0, 0, size.width, size.height);
    const data = pc.getImageData(0, 0, size.width, size.height).data,
      mask = new Uint8Array(size.width * size.height);
    let count = 0;
    for (let pixel = 0; pixel < mask.length; pixel++)
      if (data[pixel * 4 + 3] > 16) {
        mask[pixel] = 1;
        count++;
      }
    return { mask, count };
  }
  function stageDays(kind) {
    return [
      { stage: 'seedling', start: 0, end: kind.stages[1] - 1 },
      { stage: 'bud', start: kind.stages[1], end: kind.days - 1 },
      { stage: 'bloom', start: kind.days, end: kind.days + 6 },
    ];
  }
  function inspectSpecies(id) {
    const kind = catalog.speciesList.find((item) => item.id === id);
    if (!kind) throw Error('Unknown flower ' + id);
    const reports = [],
      failures = [],
      notice = (stage, size, age, problem, details) =>
        failures.push({ kind: id, stage, size: size.label, age, problem, ...details });
    for (const range of stageDays(kind))
      for (const size of dimensions) {
        const days = [],
          pairs = [],
          poses = [];
        let previous, firstStats, soilPixels;
        for (let age = range.start; age <= range.end; age++) {
          if (growth.growthProfile(flower(kind, age)).stage !== range.stage)
            notice(range.stage, size, age, 'catalog and production growth stage disagree');
          const current = render(kind, age, size),
            measure = stats(current.data, size),
            soilFromY = groundRow(kind, range.stage, current.camera);
          if (!soilPixels) soilPixels = soilMask(kind, range.stage, size, current.camera);
          const potted = render(kind, age, size, 'cream'),
            soil = differences(current.data, current.data, size, { mask: soilPixels.mask });
          if (!measure.visible) notice(range.stage, size, age, 'missing plant');
          if (measure.edgeVisible)
            notice(range.stage, size, age, 'resting plant clips canvas', {
              edgeVisible: measure.edgeVisible,
            });
          if (!soil.sampledVisiblePixels)
            notice(range.stage, size, age, 'soil assertion samples no visible pixels', {
              soilFromY,
            });
          const day = { age, camera: current.camera, soilFromY, ...measure };
          days.push(day);
          if (!firstStats) firstStats = measure;
          if (previous) {
            const soilDiff = differences(previous.data, current.data, size, {
                mask: soilPixels.mask,
              }),
              potDiff = differences(previous.potData, potted.data, size, {
                fromY: Math.ceil(size.height * 0.87) + 6,
              });
            const plantDiff = differences(previous.data, current.data, size),
              leafDiff = differences(previous.data, current.data, size, { onlyGreen: true });
            const heightDelta = measure.bounds.height - previous.measure.bounds.height,
              topDelta = previous.measure.bounds.top - measure.bounds.top;
            const pair = {
              from: age - 1,
              to: age,
              cameraStable: sameCamera(previous.camera, current.camera),
              soil: soilDiff,
              pot: potDiff,
              plant: plantDiff,
              leaves: leafDiff,
              heightDelta,
              topDelta,
              greenAreaDelta: measure.greenArea - previous.measure.greenArea,
            };
            pairs.push(pair);
            if (!pair.cameraStable)
              notice(
                range.stage,
                size,
                age,
                'daily camera changed; whole image was rescaled or recentered',
              );
            if (soilDiff.changedPixels)
              notice(range.stage, size, age, 'soil moved or changed', {
                changedPixels: soilDiff.changedPixels,
              });
            if (potDiff.changedPixels)
              notice(range.stage, size, age, 'decorative pot moved or changed', {
                changedPixels: potDiff.changedPixels,
              });
            if (!plantDiff.visibleChangedPixels)
              notice(range.stage, size, age, 'no visible daily change');
            if (range.stage !== 'bloom' && !leafDiff.visibleChangedPixels)
              notice(range.stage, size, age, 'green leaf contour/appearance did not change');
            if (range.stage !== 'bloom' && size.label === 'production-source' && topDelta < -1)
              notice(range.stage, size, age, 'growing plant became shorter', { topDelta });
          }
          previous = {
            data: current.data,
            potData: potted.data,
            camera: current.camera,
            soilFromY,
            measure,
          };
        }
        if (
          range.stage !== 'bloom' &&
          size.label === 'production-source' &&
          range.end > range.start
        ) {
          const last = days.at(-1);
          if (last.bounds.height <= firstStats.bounds.height)
            notice(range.stage, size, range.end, 'pre-bloom stage never gains visible height');
          if (last.greenArea <= firstStats.greenArea)
            notice(range.stage, size, range.end, 'pre-bloom green tissue never gains visible area');
        }
        const ages = [
          ...new Set([range.start, Math.floor((range.start + range.end) / 2), range.end]),
        ];
        for (const age of ages) {
          const neutral = render(kind, age, size),
            potNeutral = render(kind, age, size, 'cream');
          for (const progress of [0, 0.125, 0.25, 0.375, 2.1 / 4.8, 0.5, 0.625, 0.75, 0.875, 1]) {
            const sample = render(kind, age, size, 'soil', progress),
              measure = stats(sample.data, size),
              delta = differences(neutral.data, sample.data, size),
              soil = differences(neutral.data, sample.data, size, { mask: soilPixels.mask }),
              pot = render(kind, age, size, 'cream', progress),
              potDelta = differences(potNeutral.data, pot.data, size, {
                fromY: Math.ceil(size.height * 0.87) + 6,
              });
            const pose = {
              age,
              progress,
              seconds: (progress * adapter.gestureDurationMs) / 1000,
              cameraStable: sameCamera(neutral.camera, sample.camera),
              visible: measure.visible,
              edgeVisible: measure.edgeVisible,
              changedPixels: delta.changedPixels,
              soilChangedPixels: soil.changedPixels,
              potChangedPixels: potDelta.changedPixels,
            };
            poses.push(pose);
            if (!pose.cameraStable)
              notice(range.stage, size, age, 'gesture changes whole-image camera', { progress });
            if (measure.edgeVisible)
              notice(range.stage, size, age, 'gesture clips canvas', {
                progress,
                edgeVisible: measure.edgeVisible,
              });
            if (soil.changedPixels)
              notice(range.stage, size, age, 'gesture moves soil', {
                progress,
                changedPixels: soil.changedPixels,
              });
            if (potDelta.changedPixels)
              notice(range.stage, size, age, 'gesture moves pot', {
                progress,
                changedPixels: potDelta.changedPixels,
              });
            if ((progress === 0 || progress === 1) && delta.changedPixels)
              notice(range.stage, size, age, 'gesture endpoint differs from resting growth pose', {
                progress,
                changedPixels: delta.changedPixels,
              });
          }
          if (
            !poses.some(
              (pose) =>
                pose.age === age &&
                pose.progress > 0 &&
                pose.progress < 1 &&
                pose.changedPixels > 0,
            )
          )
            notice(range.stage, size, age, 'gesture has no movement');
        }
        reports.push({
          kind: id,
          stage: range.stage,
          size,
          authoredSoilPixels: soilPixels.count,
          days,
          pairs,
          poses,
        });
      }
    for (const size of dimensions) {
      const group = reports.filter((report) => report.size.label === size.label),
        camera = group[0].days[0].camera;
      for (const report of group) {
        const next = report.days[0].camera;
        if (
          Math.abs(next.scaleX - camera.scaleX) > 1e-10 ||
          Math.abs(next.scaleY - camera.scaleY) > 1e-10
        )
          notice(
            report.stage,
            size,
            report.days[0].age,
            'stage transition changes whole-image scale',
          );
      }
    }
    return { kind: id, name: kind.name, reports, failures };
  }
  function timing() {
    let nextId = 0;
    const scheduled = new Map(),
      cancelled = [],
      delivered = [];
    const timers = {
      setTimeout(fn, delay) {
        const id = ++nextId;
        scheduled.set(id, { fn, delay });
        return id;
      },
      clearTimeout(id) {
        cancelled.push(id);
        scheduled.delete(id);
      },
    };
    let now = 0;
    const motion = notes.noteMotion(() => delivered.push(now), timers);
    motion.start();
    const starts = [...scheduled.values()].map((value) => value.delay);
    for (const task of [...scheduled.values()].sort((a, b) => a.delay - b.delay)) {
      now = task.delay;
      task.fn();
    }
    motion.start();
    motion.cancel();
    return {
      gestureDurationMs: adapter.gestureDurationMs,
      gestureStarts: starts,
      deliveredAt: delivered,
      cancelledCount: cancelled.length,
      pendingAfterCancel: scheduled.size,
    };
  }
  function sunflowerContact() {
    const kind = catalog.speciesList.find((item) => item.id === 'sunflower'),
      canvas = cvs(1560, 1190),
      ctx = canvas.getContext('2d'),
      images = [],
      metrics = [];
    ctx.fillStyle = '#f7f5ee';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    const text = (value, x, y, font = 16, color = '#7f8d70', align = 'left') => {
      ctx.fillStyle = color;
      ctx.font = font + 'px "PingFang SC",sans-serif';
      ctx.textAlign = align;
      ctx.fillText(value, x, y);
    };
    text('SUNFLOWER / A LITTLE GROWTH, NOT A BIGGER PICTURE', 36, 40, 13, '#91a17f');
    text('向日葵 · 第 0、1、2 天', 36, 84, 30, '#424f40');
    text('固定相机、固定土壤基线；只让茎和叶子长大，不按每株的可见范围重新缩放。', 36, 116, 15);
    text('真实桌面大小 · 560 × 720 原画布等效显示为 160 × 213', 36, 159, 17, '#667b55');
    for (let age = 0; age < 3; age++) {
      const small = render(kind, age, dimensions[0]),
        copy = cvs(160, 213);
      copy.getContext('2d').drawImage(small.canvas, 0, 0);
      const large = render(kind, age, dimensions[1]),
        largeCopy = cvs(560, 720);
      largeCopy.getContext('2d').drawImage(large.canvas, 0, 0);
      images.push({ small: copy, large: largeCopy });
      metrics.push(stats(small.data, dimensions[0]));
    }
    const baseline = 185 + metrics[0].bounds.bottom + 1;
    ctx.strokeStyle = '#b8c4a6';
    ctx.setLineDash([5, 5]);
    ctx.beginPath();
    ctx.moveTo(36, baseline);
    ctx.lineTo(1524, baseline);
    ctx.stroke();
    ctx.setLineDash([]);
    for (let age = 0; age < 3; age++) {
      const center = 260 + age * 520;
      ctx.drawImage(images[age].small, center - 80, 185);
      text('第 ' + age + ' 天', center, 440, 18, '#5e7650', 'center');
      text(
        '可见株高 ' +
          metrics[age].bounds.height +
          ' px · 绿色组织 ' +
          metrics[age].greenPixels +
          ' px',
        center,
        467,
        12,
        '#919d83',
        'center',
      );
    }
    text('放大观察 · 原生 560 × 720 绘制画布，三张统一显示尺寸', 36, 520, 17, '#667b55');
    const largeStats = stats(render(kind, 0, dimensions[1]).data, dimensions[1]),
      largeBaseline = 548 + ((largeStats.bounds.bottom + 1) * 400) / 560;
    ctx.strokeStyle = '#b8c4a6';
    ctx.setLineDash([5, 5]);
    ctx.beginPath();
    ctx.moveTo(36, largeBaseline);
    ctx.lineTo(1524, largeBaseline);
    ctx.stroke();
    ctx.setLineDash([]);
    for (let age = 0; age < 3; age++) {
      const center = 260 + age * 520;
      ctx.drawImage(images[age].large, center - 200, 548, 400, (720 * 400) / 560);
      text('第 ' + age + ' 天', center, 1098, 18, '#5e7650', 'center');
    }
    text(
      '虚线为同一土壤底边。预览与检查全部使用独立时间，不改变桌面小花的存档。',
      36,
      1155,
      14,
      '#96a18a',
    );
    return {
      png: canvas.toDataURL('image/png').split(',')[1],
      metrics,
      individual: images.map((image, day) => ({
        day,
        small: image.small.toDataURL('image/png').split(',')[1],
        large: image.large.toDataURL('image/png').split(',')[1],
      })),
    };
  }
  window.localGrowthQA = {
    species: catalog.speciesList.map(({ id, name }) => ({ id, name })),
    inspectSpecies,
    timing,
    sunflowerContact,
  };
  return true;
}

app.whenReady().then(async () => {
  fs.mkdirSync(output, { recursive: true });
  const win = new BrowserWindow({
    show: false,
    width: 960,
    height: 720,
    webPreferences: {
      backgroundThrottling: false,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  let failed = false;
  try {
    const rendererSources = sourceVersions();
    await bounded(
      win.loadFile(path.join(root, 'src/renderer/previews/plant-motion.html')),
      'load isolated renderer',
    );
    await execute(win, 'window.organicPreview.ready', 'prepare sources');
    await execute(win, '(' + installQA.toString() + ')()', 'install local-growth inspection');
    const species = await execute(win, 'window.localGrowthQA.species', 'get all flower kinds');
    assert.deepEqual(
      species.map(({ id }) => id),
      require('../../src/data/species.json').map(({ id }) => id),
      'All catalog species must be checked',
    );
    const results = [];
    for (const kind of species) {
      const result = await execute(
        win,
        expression('inspectSpecies', kind.id),
        'inspect local growth ' + kind.id,
      );
      results.push(result);
      fs.writeFileSync(path.join(output, kind.id + '.json'), JSON.stringify(result, null, 2));
      console.log(
        kind.id +
          ': ' +
          result.reports.reduce((n, r) => n + r.pairs.length, 0) +
          ' daily pairs; ' +
          result.reports.reduce((n, r) => n + r.poses.length, 0) +
          ' gesture frames; ' +
          result.failures.length +
          ' failures',
      );
    }
    const timing = await execute(win, expression('timing'), 'verify bubble gesture timing');
    assert.equal(timing.gestureDurationMs, 4800);
    assert.deepEqual(timing.gestureStarts, [1000, 7000]);
    assert.deepEqual(timing.deliveredAt, [1000, 7000]);
    assert.equal(timing.pendingAfterCancel, 0);
    const bubbleDurationMs = await execute(
      win,
      "import('../desktop/plant-greeting.js').then(module=>module.NOTE_VISIBLE_MS)",
      'read production bubble lifetime',
    );
    assert.equal(bubbleDurationMs, 13000, 'Production bubble must remain visible for 13 seconds');
    const contact = await execute(
      win,
      expression('sunflowerContact'),
      'export day-zero/one/two contact',
    );
    savePng('sunflower-days-0-1-2.png', contact.png);
    for (const image of contact.individual) {
      savePng('sunflower-day-' + image.day + '-160x213.png', image.small);
      savePng('sunflower-day-' + image.day + '-560x720.png', image.large);
    }
    const failures = results.flatMap((result) => result.failures),
      sourcesStable = JSON.stringify(rendererSources) === JSON.stringify(sourceVersions());
    const summary = {
      createdAt: new Date().toISOString(),
      readOnly: true,
      sourceVersions: rendererSources,
      sourcesStable,
      checks: {
        sizes: [
          { width: 160, height: 213 },
          { width: 560, height: 720 },
        ],
        renderPath:
          'Always paint the actual production 560 × 720 backing store; the native-small group downsamples that backing to the CSS display size 160 × 213, without repainting at a different aspect ratio.',
        camera:
          'Intercept the actual 1000 px painting drawImage transform and project it to each display size; same-stage days and all gesture poses must keep exactly the same camera. Scale also remains identical across stages.',
        soil: 'Compare every RGBA pixel under a fixed mask of the authored source soil at/below rig.groundTop, projected through the exact production backing/display path. Transparent air beside the mound is not soil. No top-row avoidance margin.',
        leafGrowth:
          'Green tissue area and changed leaf-contour pixels are measured independently of the whole-plant bounds.',
        pot: 'Every pixel below the decorative pot rim is stable between days and during gestures.',
        timing: { ...timing, bubbleDurationMs },
      },
      species: results.length,
      dailyPairs: results.reduce(
        (n, r) => n + r.reports.reduce((sum, item) => sum + item.pairs.length, 0),
        0,
      ),
      gestureFrames: results.reduce(
        (n, r) => n + r.reports.reduce((sum, item) => sum + item.poses.length, 0),
        0,
      ),
      sunflower: contact.metrics,
      failures,
      results,
    };
    fs.writeFileSync(path.join(output, 'report.json'), JSON.stringify(summary, null, 2));
    assert.ok(sourcesStable, 'Renderer changed while QA was running; rerun after the freeze');
    assert.equal(
      failures.length,
      0,
      'Local growth QA failed: ' + JSON.stringify(failures.slice(0, 20)),
    );
    console.log(
      'LOCAL GROWTH PASS: ' +
        summary.species +
        ' species; ' +
        summary.dailyPairs +
        ' daily comparisons; ' +
        summary.gestureFrames +
        ' gesture frames; stable soil/pots/cameras; ' +
        output,
    );
  } catch (error) {
    failed = true;
    console.error(error.stack || error);
  } finally {
    app.exit(failed ? 1 : 0);
  }
});
app.on('window-all-closed', () => app.quit());
