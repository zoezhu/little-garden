const artwork = require('../../src/data/artwork.json');
const { resolveMediaTools } = require('../lib/media-tools.cjs');
const { qaDirectory } = require('../lib/release-paths.cjs');
const { app, BrowserWindow } = require('electron');
const path = require('node:path'),
  fs = require('node:fs'),
  assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { pathToFileURL } = require('node:url');

const root = path.join(__dirname, '../..'),
  out = qaDirectory(root, 'plant-motion'),
  dest = path.join(out, 'exports');
const framesDirectory = qaDirectory(root, 'plant-motion', 'frames');
const show = process.argv.includes('--show'),
  exportAssets = process.argv.includes('--export');
const overlaysOnly = process.argv.includes('--overlays-only');
const requestedSpecies = process.argv.find((value) => value.startsWith('--species='))?.slice(10);
const ffmpeg = exportAssets ? resolveMediaTools().ffmpeg : null;
app.setPath('userData', path.join(app.getPath('temp'), `bloom-organic-preview-${process.pid}`));
app.commandLine.appendSwitch('disable-renderer-backgrounding');
function bounded(promise, label, ms = 60000) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(Error(label + ' timed out after ' + ms + ' ms')), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}
function execute(win, script, label) {
  return bounded(win.webContents.executeJavaScript(script), label);
}
function savePng(file, value) {
  fs.writeFileSync(file, Buffer.from(value, 'base64'));
}
function expression(method, ...args) {
  return (
    'window.organicPreview.' +
    method +
    '(' +
    args.map((value) => JSON.stringify(value)).join(',') +
    ')'
  );
}
function assertSingleGesture(file, frameCount) {
  const data = fs.readFileSync(file);
  for (let offset = 8; offset + 12 <= data.length; offset += data.readUInt32BE(offset) + 12) {
    if (data.toString('ascii', offset + 4, offset + 8) !== 'acTL') continue;
    assert.equal(data.readUInt32BE(offset + 8), frameCount, 'APNG frame count');
    assert.equal(data.readUInt32BE(offset + 12), 1, 'APNG must play exactly once');
    return;
  }
  assert.fail('Missing APNG animation-control chunk: ' + file);
}

async function inspectAll(win, kinds, stages) {
  const contacts = path.join(out, 'contacts'),
    joints = path.join(out, 'joints'),
    overlays = path.join(out, 'overlays');
  for (const dir of [contacts, joints, overlays]) fs.mkdirSync(dir, { recursive: true });
  const reports = [];
  for (const kind of kinds) {
    for (const stage of stages) {
      const report = await execute(
        win,
        expression('qaAsset', kind.id, stage),
        'QA ' + kind.id + '/' + stage,
      );
      reports.push(report);
      fs.writeFileSync(
        path.join(out, kind.id + '-' + stage + '.json'),
        JSON.stringify(report, null, 2),
      );
      savePng(
        path.join(overlays, kind.id + '-' + stage + '.png'),
        await execute(
          win,
          expression('exportOverlay', kind.id, stage),
          'rig overlay ' + kind.id + '/' + stage,
        ),
      );
      savePng(
        path.join(joints, kind.id + '-' + stage + '.png'),
        await execute(
          win,
          expression('exportJoints', kind.id, stage),
          'joint contact ' + kind.id + '/' + stage,
        ),
      );
      console.log(
        `QA ${kind.id}/${stage}: movement=${report.movingPixels}, soil=${report.groundChanges}, endpoints=${report.endpointChanges}, visible edge=${report.edgeVisiblePixels}`,
      );
    }
    savePng(
      path.join(contacts, kind.id + '.png'),
      await execute(win, expression('exportContact', kind.id), 'species contact ' + kind.id),
    );
  }
  const failures = reports.flatMap((report) => {
    const problems = [];
    if (report.transparent <= 0) problems.push('no transparency');
    if (report.opaque <= 100) problems.push('plant missing');
    if (report.edgeVisiblePixels) problems.push('visible clipping');
    if (report.movingPixels <= 100) problems.push('no perceptible local movement');
    if (report.endpointChanges) problems.push('endpoints do not return to neutral');
    if (report.neutralRepeatChanges) problems.push('unstable neutral');
    if (report.groundTop === null) problems.push('missing ground line');
    if (report.groundChanges) problems.push('soil changed');
    return problems.length ? [{ kind: report.kind, stage: report.stage, problems }] : [];
  });
  let approvedCosmos = null;
  if (kinds.some((kind) => kind.id === 'cosmos')) {
    approvedCosmos = await execute(
      win,
      'window.organicPreview.qaApprovedCosmos()',
      'exact approved cosmos comparison',
    );
    fs.writeFileSync(
      path.join(out, 'approved-cosmos.json'),
      JSON.stringify(approvedCosmos, null, 2),
    );
    if (approvedCosmos.totalChangedPixels)
      failures.push({
        kind: 'cosmos',
        stage: 'bloom',
        problems: ['approved reference pixels changed'],
      });
    console.log(
      `APPROVED COSMOS: ${approvedCosmos.poses} poses at 1000 px; ${approvedCosmos.totalChangedPixels} changed pixels`,
    );
  }
  let performance = null;
  if (!requestedSpecies) {
    performance = await execute(
      win,
      'window.organicPreview.performanceReport()',
      'native three-stage playback performance',
    );
    fs.writeFileSync(path.join(out, 'performance.json'), JSON.stringify(performance, null, 2));
    console.log(
      `PERFORMANCE: three-stage ${performance.species.map((item) => item.kind + '=' + item.averageMs.toFixed(1) + 'ms').join(', ')}; overview=${performance.overview.averageMs.toFixed(1)}ms`,
    );
  }
  const overlapAudit = await execute(
    win,
    `import('../../rendering/plant-mesh-renderer.js').then(art=>${JSON.stringify(kinds.map((kind) => kind.id))}.flatMap(kind=>${JSON.stringify(stages)}.map(stage=>art.auditInfluences(kind,stage))))`,
    'painted-region influence overlap audit',
  );
  fs.writeFileSync(
    path.join(out, 'overlap-audit.json'),
    JSON.stringify(
      {
        createdAt: new Date().toISOString(),
        note: 'Read-only diagnostic, not a hard failure. Small shared movement at a shared branch root may be intentional.',
        states: overlapAudit,
      },
      null,
      2,
    ),
  );
  for (const state of overlapAudit)
    for (const pair of state.pairs)
      if (pair.largestSharedPull > 5)
        console.log(
          `OVERLAP REVIEW ${state.kind}/${state.stage}: ${pair.branches.join(' + ')}; ${pair.largestSharedPull.toFixed(2)} px at ${JSON.stringify(pair.sample)}`,
        );
  fs.writeFileSync(
    path.join(out, 'report.json'),
    JSON.stringify(
      {
        createdAt: new Date().toISOString(),
        states: reports.length,
        failures,
        approvedCosmos,
        performance,
        overlapAudit,
        reports,
      },
      null,
      2,
    ),
  );
  assert.equal(failures.length, 0, 'Organic motion QA failed: ' + JSON.stringify(failures));
  console.log(
    `QA PASS: ${reports.length} states; sampled motion, fixed soil, exact endpoints, clear visible boundaries`,
  );
  return reports;
}

async function inspectOverviewPlayback(win) {
  const report = await execute(
    win,
    `(()=>{const preview=window.organicPreview;preview.enableOverviewVideo(false);preview.setView('overview');preview.play();const result={realtimeRunning:preview.state.playing,videoRunning:preview.state.overviewVideoPlaying,galleryVisible:!document.querySelector('#gallery').hidden,notice:document.querySelector('#status').textContent,videoLoops:document.querySelector('#overview-video').loop};preview.setSpecies('rose');return result;})()`,
    'overview no-video behavior',
  );
  assert.equal(
    report.realtimeRunning,
    false,
    'Overview must not fall back to all-stage realtime renders',
  );
  assert.equal(report.videoRunning, false, 'Missing overview video must not pretend to play');
  assert.equal(report.galleryVisible, true, 'Static overview must remain available');
  assert.match(
    report.notice,
    /先选择一种花/,
    'Missing overview video must offer single-flower preview',
  );
  assert.equal(report.videoLoops, false, 'Overview video must not automatically loop');
  fs.writeFileSync(path.join(out, 'playback-ui.json'), JSON.stringify(report, null, 2));
}

async function exportOverview(win, frameCount, fps) {
  const poses = path.join(out, 'overview-poses'),
    sequence = path.join(out, 'overview-sequence');
  fs.mkdirSync(poses, { recursive: true });
  fs.mkdirSync(sequence, { recursive: true });
  for (let index = 0; index < frameCount; index++) {
    savePng(
      path.join(poses, 'motion-' + String(index).padStart(3, '0') + '.png'),
      await execute(
        win,
        expression('exportScene', 1 + index / fps, { savedFrame: index }),
        'overview pose ' + index,
      ),
    );
    if (index % 36 === 0) console.log(`OVERVIEW ${index + 1}/${frameCount}`);
  }
  for (const [name, time] of [
    ['before', 0],
    ['between', 6.3],
    ['after', 12.3],
    ['quiet', 13],
  ])
    savePng(
      path.join(poses, name + '.png'),
      await execute(win, expression('exportScene', time, { savedFrame: 0 }), name + ' overview'),
    );
  for (let index = 0; index <= 13 * fps; index++) {
    let source;
    if (index === 13 * fps) source = 'quiet.png';
    else if (index >= fps && index < fps + frameCount)
      source = 'motion-' + String(index - fps).padStart(3, '0') + '.png';
    else if (index >= 7 * fps && index < 7 * fps + frameCount)
      source = 'motion-' + String(index - 7 * fps).padStart(3, '0') + '.png';
    else source = index < fps ? 'before.png' : index < 7 * fps ? 'between.png' : 'after.png';
    const target = path.join(sequence, String(index).padStart(3, '0') + '.png');
    if (fs.existsSync(target)) fs.unlinkSync(target);
    fs.linkSync(path.join(poses, source), target);
  }
  const video = path.join(dest, 'review.mp4');
  execFileSync(
    ffmpeg,
    [
      '-y',
      '-loglevel',
      'error',
      '-framerate',
      String(fps),
      '-i',
      path.join(sequence, '%03d.png'),
      '-frames:v',
      String(13 * fps + 1),
      '-c:v',
      'libx264',
      '-preset',
      'medium',
      '-crf',
      '17',
      '-pix_fmt',
      'yuv420p',
      '-movflags',
      '+faststart',
      video,
    ],
    { timeout: 120000 },
  );
  fs.copyFileSync(path.join(poses, 'motion-063.png'), path.join(dest, 'overview.png'));
  const runtimeVideo = path.join(root, artwork.overviewVideo);
  fs.mkdirSync(path.dirname(runtimeVideo), { recursive: true });
  fs.copyFileSync(video, runtimeVideo);
  console.log('OVERVIEW EXPORTED: ' + runtimeVideo);
}

async function exportAll(win, kinds, stages, allSpecies) {
  const gestureDuration = await execute(
      win,
      'window.organicPreview.gestureDuration',
      'gesture duration',
    ),
    fps = 30,
    frameCount = Math.round(gestureDuration * fps);
  assert.equal(gestureDuration, 4.8, 'Overview timing expects the approved 4.8 s gesture');
  const animated = path.join(dest, 'animated'),
    contacts = path.join(dest, 'contacts'),
    joints = path.join(dest, 'joints');
  for (const dir of [dest, animated, contacts, joints]) fs.mkdirSync(dir, { recursive: true });
  const manifest = {
    createdAt: new Date().toISOString(),
    gestureDuration,
    fps,
    frames: frameCount,
    plays: 1,
    bubbleDuration: 13,
    gestureStarts: [1, 7],
    species: kinds,
    stages,
    states: [],
  };
  for (const kind of kinds) {
    fs.copyFileSync(
      path.join(out, 'contacts', kind.id + '.png'),
      path.join(contacts, kind.id + '.png'),
    );
    for (const stage of stages) {
      const id = kind.id + '-' + stage,
        frames = path.join(framesDirectory, id);
      fs.mkdirSync(frames, { recursive: true });
      for (let index = 0; index < frameCount; index++) {
        const seconds = (index / (frameCount - 1)) * gestureDuration;
        savePng(
          path.join(frames, String(index).padStart(3, '0') + '.png'),
          await execute(
            win,
            expression('exportPlant', kind.id, stage, seconds, 480),
            'export ' + id + ' ' + index,
          ),
        );
      }
      const file = path.join(animated, id + '.png');
      execFileSync(
        ffmpeg,
        [
          '-y',
          '-loglevel',
          'error',
          '-framerate',
          String(fps),
          '-i',
          path.join(frames, '%03d.png'),
          '-frames:v',
          String(frameCount),
          '-plays',
          '1',
          '-f',
          'apng',
          file,
        ],
        { timeout: 60000 },
      );
      assertSingleGesture(file, frameCount);
      fs.copyFileSync(path.join(out, 'joints', id + '.png'), path.join(joints, id + '.png'));
      manifest.states.push({
        species: kind.id,
        stage,
        file: 'animated/' + id + '.png',
        width: 480,
        height: 480,
      });
      console.log(
        `APNG EXPORTED ${manifest.states.length}/${kinds.length * stages.length}: ${id}; ${frameCount} frames`,
      );
    }
  }
  fs.writeFileSync(path.join(dest, 'manifest.json'), JSON.stringify(manifest, null, 2));
  fs.copyFileSync(path.join(out, 'report.json'), path.join(dest, 'qa-report.json'));
  if (kinds.length === allSpecies.length) await exportOverview(win, frameCount, fps);
  else console.log('Subset export complete; full overview is generated only with all species.');
}

app.whenReady().then(async () => {
  fs.mkdirSync(out, { recursive: true });
  const win = new BrowserWindow({
    width: 1080,
    height: 710,
    minWidth: 820,
    minHeight: 610,
    show: false,
    backgroundColor: '#f7f5ee',
    title: '一小株 · 花与叶的慢慢舒展',
    webPreferences: { backgroundThrottling: false, contextIsolation: true, nodeIntegration: false },
  });
  let failed = false;
  try {
    await bounded(
      win.loadFile(path.join(root, 'src/renderer/previews/plant-motion.html'), {
        query: { framesRoot: pathToFileURL(framesDirectory + path.sep).href },
      }),
      'load organic preview',
    );
    await execute(win, 'window.organicPreview.ready', 'wait for all catalogued stages');
    const { species, stages } = await execute(
      win,
      '({species:window.organicPreview.species,stages:window.organicPreview.stages})',
      'flower inventory',
    );
    const kinds = requestedSpecies
      ? species.filter((kind) => kind.id === requestedSpecies)
      : species;
    assert.ok(kinds.length, 'Unknown --species filter');
    if (overlaysOnly) {
      const folder = path.join(out, 'overlays');
      fs.mkdirSync(folder, { recursive: true });
      for (const kind of kinds)
        for (const stage of stages)
          savePng(
            path.join(folder, kind.id + '-' + stage + '.png'),
            await execute(
              win,
              expression('exportOverlay', kind.id, stage),
              'rig overlay ' + kind.id + '/' + stage,
            ),
          );
      console.log('OVERLAYS READY: ' + folder);
      app.exit(0);
      return;
    }
    await inspectAll(win, kinds, stages);
    await inspectOverviewPlayback(win);
    if (!requestedSpecies)
      savePng(
        path.join(out, 'overview.png'),
        await execute(win, expression('exportScene', 3.1), 'all-stage overview'),
      );
    if (exportAssets) await exportAll(win, kinds, stages, species);
    const videoAvailable = fs.existsSync(path.join(root, artwork.overviewVideo));
    await execute(
      win,
      expression('enableOverviewVideo', videoAvailable),
      'overview video availability',
    );
    if (videoAvailable) {
      const video = await execute(
        win,
        `new Promise((resolve,reject)=>{const video=document.querySelector('#overview-video'),done=()=>resolve({width:video.videoWidth,height:video.videoHeight,duration:video.duration,loop:video.loop,readyState:video.readyState});if(video.readyState>=2)done();else{video.addEventListener('loadeddata',done,{once:true});video.addEventListener('error',()=>reject(Error('Native overview video cannot decode')),{once:true});}})`,
        'native overview video decode',
      );
      assert.equal(video.width, 100 + 210 * species.length);
      assert.equal(video.height, 1120);
      assert.ok(video.duration >= 13 && video.duration < 13.1);
      assert.equal(video.loop, false);
      fs.writeFileSync(path.join(out, 'video-playback.json'), JSON.stringify(video, null, 2));
    }
    await execute(
      win,
      expression('setSpecies', requestedSpecies ? kinds[0].id : 'rose'),
      'select preview flower',
    );
    await execute(win, expression('setGesture', 2.1, { speaking: true }), 'preview pose');
    await execute(
      win,
      'new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))',
      'native layout',
    );
    await new Promise((resolve) => setTimeout(resolve, 240));
    const screenshot = await bounded(
      win.webContents.capturePage(),
      'capture native preview',
      15000,
    );
    fs.writeFileSync(path.join(out, 'native-preview.png'), screenshot.toPNG());
    if (show) {
      win.show();
      win.focus();
      await execute(win, 'window.organicPreview.play()', 'play fresh preview');
      console.log(
        `PREVIEW OPEN pid=${process.pid}; independent userData; production garden unchanged`,
      );
    }
  } catch (error) {
    failed = true;
    console.error(error.stack || error);
  } finally {
    if (failed || !show) app.exit(failed ? 1 : 0);
  }
});
app.on('window-all-closed', () => app.quit());
