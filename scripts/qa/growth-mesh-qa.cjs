const { qaDirectory } = require('../lib/release-paths.cjs');
const { app, BrowserWindow } = require('electron');
const path = require('node:path'),
  fs = require('node:fs'),
  assert = require('node:assert/strict');
const root = path.join(__dirname, '../..'),
  out = qaDirectory(root, 'daily-growth');
app.setPath('userData', path.join(app.getPath('temp'), `bloom-growth-mesh-qa-${process.pid}`));
app.commandLine.appendSwitch('disable-renderer-backgrounding');

async function inspect(expectedKinds) {
  const art = await import('../../rendering/plant-mesh-renderer.js'),
    adapter = await import('../../rendering/plant-renderer.js'),
    growth = await import('../../rendering/growth-profile.js'),
    rigging = await import('../../rendering/plant-rig.js');
  await art.ready;
  await adapter.ready;
  const kinds = art.species.map(({ id }) => id),
    stages = ['seedling', 'bud', 'bloom'],
    times = [0, 2.1, 4.8],
    progresses = [0, 0.5, 0.99];
  if (
    JSON.stringify(kinds) !== JSON.stringify(expectedKinds) ||
    kinds.some((kind) => !growth.schedules[kind])
  )
    throw Error('All catalog production growth schedules must be ready before this suite runs');
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 1000;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const desktop = document.createElement('canvas');
  desktop.width = 560;
  desktop.height = 720;
  const dc = desktop.getContext('2d', { willReadFrequently: true });
  const shot = (kind, stage, time, profile) => {
    ctx.clearRect(0, 0, 1000, 1000);
    ctx.drawImage(art.frame(kind, stage, time, profile), 0, 0);
    return ctx.getImageData(0, 0, 1000, 1000).data;
  };
  const copied = () => {
    const c = document.createElement('canvas');
    c.width = c.height = 1000;
    c.getContext('2d').drawImage(canvas, 0, 0);
    return c;
  };
  function differences(a, b, y0 = 0, width = 1000, height = 1000) {
    let changed = 0;
    for (let i = y0 * width * 4; i < width * height * 4; i += 4)
      if (a[i] !== b[i] || a[i + 1] !== b[i + 1] || a[i + 2] !== b[i + 2] || a[i + 3] !== b[i + 3])
        changed++;
    return changed;
  }
  function components(data) {
    const marked = new Uint8Array(1000000),
      queue = new Int32Array(1000000),
      result = [];
    for (let i = 0; i < marked.length; i++) {
      if (marked[i] || data[i * 4 + 3] < 64) continue;
      let head = 0,
        tail = 1;
      queue[0] = i;
      marked[i] = 1;
      let l = 1000,
        t = 1000,
        r = 0,
        b = 0;
      while (head < tail) {
        const at = queue[head++],
          x = at % 1000,
          y = Math.floor(at / 1000);
        l = Math.min(l, x);
        t = Math.min(t, y);
        r = Math.max(r, x);
        b = Math.max(b, y);
        for (let dy = -1; dy <= 1; dy++)
          for (let dx = -1; dx <= 1; dx++) {
            if ((!dx && !dy) || x + dx < 0 || x + dx >= 1000 || y + dy < 0 || y + dy >= 1000)
              continue;
            const next = at + dy * 1000 + dx;
            if (!marked[next] && data[next * 4 + 3] >= 64) {
              marked[next] = 1;
              queue[tail++] = next;
            }
          }
      }
      if (tail >= 64) result.push({ pixels: tail, box: { l, t, r, b } });
    }
    return result.sort((a, b) => b.pixels - a.pixels);
  }
  function edges(data) {
    let count = 0;
    for (let y = 0; y < 1000; y++)
      for (let x = 0; x < 1000; x++)
        if ((x < 2 || y < 2 || x > 997 || y > 997) && data[(y * 1000 + x) * 4 + 3] > 16) count++;
    return count;
  }
  function movedPoint(asset, point, time, profile) {
    const [x, y] = point,
      angles = rigging.poseFor(asset.rig, time),
      base = growth.stemPoint(x, y, asset.rig.groundTop, profile);
    let [nx, ny] = base;
    for (let bi = 0; bi < asset.rig.branches.length; bi++) {
      const branch = asset.rig.branches[bi],
        dx = branch.end[0] - branch.root[0],
        dy = branch.end[1] - branch.root[1],
        length = Math.hypot(dx, dy),
        ux = dx / length,
        uy = dy / length;
      const q0 = (x - branch.root[0]) * ux + (y - branch.root[1]) * uy;
      if (q0 <= 0) continue;
      const weight = rigging.weightFor(branch, asset.rig, x, y),
        organ = growth.organGrowth(branch, profile),
        angle = angles[bi] + organ.angle;
      const [q, v] = growth.organCoordinates(
          q0,
          -(x - branch.root[0]) * uy + (y - branch.root[1]) * ux,
          length,
          organ,
        ),
        phi = (angle * Math.min(q, length)) / length,
        c = Math.cos(phi),
        s = Math.sin(phi),
        radius = length / angle;
      const a = angle ? radius * s + Math.max(0, q - length) * c - v * s : q,
        b = angle ? radius * (1 - c) + Math.max(0, q - length) * s + v * c : v;
      const attached = growth.stemAttachedPoint(x, y, branch, asset.rig.groundTop, profile);
      nx += (branch.root[0] + ux * a - uy * b - base[0] + (attached[0] - x)) * weight;
      ny += (branch.root[1] + uy * a + ux * b - base[1] + (attached[1] - y)) * weight;
    }
    return [nx, ny];
  }
  const sheet = document.createElement('canvas');
  sheet.width = 1620;
  sheet.height = kinds.length * stages.length * 220 + 44;
  const sc = sheet.getContext('2d');
  sc.fillStyle = '#f7f5ee';
  sc.fillRect(0, 0, sheet.width, sheet.height);
  sc.fillStyle = '#344739';
  sc.font = '19px sans-serif';
  sc.fillText('Growth / joint continuity · full-source 1000 px render · crest at 2.1 s', 18, 28);
  const reports = [],
    contacts = [];
  let row = 0;
  for (const kind of kinds)
    for (const stage of stages) {
      const asset = art.assets[kind][stage],
        base = shot(kind, stage, 0, null),
        ground = Math.ceil(asset.rig.groundTop * 1000),
        reference = times.map((time) => components(shot(kind, stage, time, null))),
        poses = [];
      const joint =
        asset.rig.branches.find(
          (branch) => branch.channel === 'bud' || branch.channel === 'flower',
        ) || asset.rig.branches[0];
      const jointSheet = document.createElement('canvas');
      jointSheet.width = 3 * 290;
      jointSheet.height = (asset.rig.branches.length + 1) * 260 + 48;
      const jc = jointSheet.getContext('2d');
      jc.fillStyle = '#f7f5ee';
      jc.fillRect(0, 0, jointSheet.width, jointSheet.height);
      jc.font = '17px sans-serif';
      jc.fillStyle = '#344739';
      jc.fillText(kind + ' / ' + stage + ' / motion crest 2.1 s', 16, 27);
      for (let pi = 0; pi < progresses.length; pi++) {
        const p = progresses[pi],
          schedule = growth.schedules[kind],
          days =
            stage === 'seedling'
              ? p * schedule.bud
              : stage === 'bud'
                ? schedule.bud + p * (schedule.bloom - schedule.bud)
                : schedule.bloom + p * 3;
        const flower = { kind, growth: days * growth.DAY, wilt: 0 },
          profile = growth.growthProfile(flower),
          neutral = shot(kind, stage, 0, profile),
          pose = [];
        for (let ti = 0; ti < times.length; ti++) {
          const time = times[ti],
            pixels = shot(kind, stage, time, profile),
            islands = components(pixels),
            referenceSignificant = reference[ti].filter((c) => c.pixels >= 200).length,
            significant = islands.filter((c) => c.pixels >= 200).length;
          let paintedGroundChanges = 0;
          const groundSamples = [];
          for (let i = ground * 1000 * 4; i < pixels.length; i += 4)
            if (
              base[i] !== pixels[i] ||
              base[i + 1] !== pixels[i + 1] ||
              base[i + 2] !== pixels[i + 2] ||
              base[i + 3] !== pixels[i + 3]
            ) {
              if (base[i + 3] > 0) paintedGroundChanges++;
              if (groundSamples.length < 8)
                groundSamples.push({
                  x: (i / 4) % 1000,
                  y: Math.floor(i / 4 / 1000),
                  before: Array.from(base.slice(i, i + 4)),
                  after: Array.from(pixels.slice(i, i + 4)),
                });
            }
          // Ground is painted soil, not every transparent pixel beside the
          // mound below its highest point. A rigid low leaf may enter that air.
          const report = {
            kind,
            stage,
            progress: p,
            time,
            days,
            groundChanges: paintedGroundChanges,
            groundBandChanges: differences(base, pixels, ground),
            groundSamples,
            edgeVisiblePixels: edges(pixels),
            endpointChanges: time === 4.8 ? differences(neutral, pixels) : null,
            significantComponents: significant,
            referenceSignificantComponents: referenceSignificant,
            components: islands,
          };
          reports.push(report);
          pose.push(copied());
        }
        poses.push(pose);
        const cx = pi * 540,
          cy = 44 + row * 220,
          [jx, jy] = movedPoint(asset, joint.end, 2.1, profile);
        sc.fillStyle = '#344739';
        sc.font = '16px sans-serif';
        sc.fillText(kind + ' / ' + stage + ' / ' + Math.round(p * 100) + '%', cx + 12, cy + 20);
        sc.drawImage(pose[1], 0, 0, 1000, 1000, cx + 5, cy + 28, 190, 190);
        sc.drawImage(pose[1], jx - 115, jy - 135, 230, 185, cx + 205, cy + 32, 320, 178);
        sc.strokeStyle = '#c8cdbb';
        sc.strokeRect(cx + 204, cy + 31, 322, 180);
        for (let bi = 0; bi < asset.rig.branches.length; bi++) {
          const branch = asset.rig.branches[bi],
            [x, y] = growth.stemPoint(branch.root[0], branch.root[1], asset.rig.groundTop, profile),
            top = 48 + bi * 260;
          jc.fillStyle = '#344739';
          jc.font = '13px sans-serif';
          jc.fillText(branch.id + ' · ' + Math.round(p * 100) + '%', pi * 290 + 10, top + 18);
          jc.drawImage(pose[1], x - 125, y - 170, 250, 225, pi * 290 + 14, top + 28, 262, 225);
        }
        const endTop = 48 + asset.rig.branches.length * 260;
        jc.fillStyle = '#344739';
        jc.font = '13px sans-serif';
        jc.fillText(
          joint.id + ' distal neck · ' + Math.round(p * 100) + '%',
          pi * 290 + 10,
          endTop + 18,
        );
        jc.drawImage(pose[1], jx - 125, jy - 135, 250, 225, pi * 290 + 14, endTop + 28, 262, 225);
        // The decorative pot and fixed soil remain independent of growth and gesture.
        adapter.paint(desktop, flower, 'cream', 1, 0);
        const potNeutral = dc.getImageData(0, 0, 560, 720).data;
        adapter.paint(desktop, flower, 'cream', 1, 2.1 / 4.8);
        const potCrest = dc.getImageData(0, 0, 560, 720).data;
        reports.push({
          kind,
          stage,
          progress: p,
          potChanges: differences(potNeutral, potCrest, Math.ceil(720 * 0.87), 560, 720),
        });
      }
      for (let p = 1; p < poses.length; p++) {
        ctx.clearRect(0, 0, 1000, 1000);
        ctx.drawImage(poses[p - 1][0], 0, 0);
        const before = ctx.getImageData(0, 0, 1000, 1000).data;
        ctx.clearRect(0, 0, 1000, 1000);
        ctx.drawImage(poses[p][0], 0, 0);
        const after = ctx.getImageData(0, 0, 1000, 1000).data;
        reports.push({
          kind,
          stage,
          from: progresses[p - 1],
          to: progresses[p],
          growthChangedPixels: differences(before, after),
        });
      }
      contacts.push({
        name: kind + '-' + stage,
        png: jointSheet.toDataURL('image/png').split(',')[1],
      });
      row++;
    }
  return {
    renders: kinds.length * stages.length * times.length * progresses.length,
    reports,
    contacts,
    joints: sheet.toDataURL('image/png').split(',')[1],
  };
}

app.whenReady().then(async () => {
  fs.mkdirSync(out, { recursive: true });
  const win = new BrowserWindow({
    show: false,
    width: 960,
    height: 720,
    webPreferences: { backgroundThrottling: false, contextIsolation: true, nodeIntegration: false },
  });
  try {
    await win.loadFile(path.join(root, 'src/renderer/previews/plant-motion.html'));
    const result = await win.webContents.executeJavaScript(
      '(' +
        inspect.toString() +
        ')(' +
        JSON.stringify(require('../../src/data/species.json').map(({ id }) => id)) +
        ')',
    );
    const failures = result.reports.filter(
      (r) =>
        r.groundChanges ||
        r.edgeVisiblePixels ||
        r.endpointChanges ||
        r.potChanges ||
        (r.growthChangedPixels !== undefined && r.growthChangedPixels < 100) ||
        r.significantComponents > r.referenceSignificantComponents,
    );
    fs.writeFileSync(
      path.join(out, 'mesh-report.json'),
      JSON.stringify(
        {
          createdAt: new Date().toISOString(),
          renders: result.renders,
          failures,
          reports: result.reports,
        },
        null,
        2,
      ),
    );
    fs.writeFileSync(path.join(out, 'joints.png'), Buffer.from(result.joints, 'base64'));
    for (const contact of result.contacts)
      fs.writeFileSync(
        path.join(out, 'joints-' + contact.name + '.png'),
        Buffer.from(contact.png, 'base64'),
      );
    console.log(
      JSON.stringify(
        {
          renders: result.renders,
          failures: failures.map((r) => ({ ...r, components: undefined })),
          report: path.join(out, 'mesh-report.json'),
          joints: path.join(out, 'joints.png'),
        },
        null,
        2,
      ),
    );
    assert.equal(failures.length, 0, 'Growth mesh integrity checks failed');
    app.exit(0);
  } catch (error) {
    console.error(error.stack || error);
    app.exit(1);
  }
});
