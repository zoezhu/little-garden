const { qaDirectory } = require('../lib/release-paths.cjs');
/* Checks the built ASAR preview without ever loading the production main process. */
// electron scripts/qa/packaged-preview-qa.cjs [--archive=/absolute/app.asar]
const { app, BrowserWindow } = require('electron');
const fs = require('node:fs'),
  path = require('node:path'),
  os = require('node:os');
const root = path.join(__dirname, '../..');
const archiveArgument = process.argv.find((value) => value.startsWith('--archive='));
const archive = archiveArgument
  ? path.resolve(archiveArgument.slice(10))
  : path.join(root, 'release/mac-arm64/一小株.app/Contents/Resources/app.asar');
const output = qaDirectory(root, 'production-art/packaged-preview.json');
const temporaryProfile = fs.mkdtempSync(path.join(os.tmpdir(), 'bloom-packaged-preview-qa-'));
app.setPath('userData', temporaryProfile);
app.on('window-all-closed', () => {});

async function inspect(expectedKinds) {
  const checks = [];
  const check = (condition, message) => {
    checks.push({ message, pass: !!condition });
  };
  const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  async function until(predicate, label, timeout = 15000) {
    const start = performance.now();
    while (!predicate()) {
      if (performance.now() - start > timeout) throw Error(label + ' timed out');
      await delay(40);
    }
  }
  await until(() => window.organicPreview, 'preview API');
  const preview = window.organicPreview;
  await preview.ready;
  const gallery = document.querySelector('#gallery'),
    video = document.querySelector('#overview-video'),
    panel = document.querySelector('#overview-player');
  check(
    JSON.stringify(preview.species.map(({ id }) => id)) === JSON.stringify(expectedKinds),
    'all catalog flower species are available in the built package',
  );
  check(preview.stages.length === 3, 'all 3 growth stages are available');
  check(preview.state.overviewVideoAvailable, 'overviewVideo=1 enables the bundled MP4');
  check(
    new URL(location.href).pathname.includes('app.asar'),
    'HTML and renderer modules are read from app.asar',
  );
  await until(() => video.readyState >= 2 || video.error, 'bundled video decode');
  const media = {
    src: video.currentSrc,
    width: video.videoWidth,
    height: video.videoHeight,
    duration: video.duration,
    loop: video.loop,
    readyState: video.readyState,
    error: video.error ? { code: video.error.code, message: video.error.message } : null,
  };
  check(!media.error, 'bundled MP4 decodes successfully');
  check(
    media.width === 100 + expectedKinds.length * 210 && media.height === 1120,
    'bundled MP4 fits every catalog species column',
  );
  check(
    media.duration >= 13 && media.duration < 13.1,
    'bundled MP4 duration is approximately 13 seconds',
  );
  check(media.loop === false, 'overview playback does not loop');
  function canvasState() {
    return Array.from(gallery.querySelectorAll('canvas'), (canvas) => {
      const pixels = canvas
        .getContext('2d', { willReadFrequently: true })
        .getImageData(0, 0, canvas.width, canvas.height).data;
      let opaque = 0,
        hash = 2166136261;
      for (let i = 0; i < pixels.length; i++) {
        hash = Math.imul(hash ^ pixels[i], 16777619);
        if (i % 4 === 3 && pixels[i] > 16) opaque++;
      }
      return { label: canvas.getAttribute('aria-label'), opaque, hash: hash >>> 0 };
    });
  }
  preview.setSpecies('cosmos');
  const cosmosStart = canvasState();
  check(
    preview.state.selected === 'cosmos' && !preview.state.overview,
    'cosmos can be selected in single-species mode',
  );
  check(
    cosmosStart.length === 3 && cosmosStart.every((canvas) => canvas.opaque > 100),
    'cosmos renders 3 nonempty stage canvases',
  );
  preview.play();
  await until(() => preview.state.elapsed >= 1.6, 'single-species animation advancing');
  const cosmosPlaying = { ...preview.state },
    cosmosMoving = canvasState();
  check(
    cosmosPlaying.playing && cosmosPlaying.elapsed < 13,
    'single-species play runs its timed live animation',
  );
  check(
    cosmosMoving.every((canvas, index) => canvas.hash !== cosmosStart[index].hash),
    'all 3 cosmos stages visibly change after the observation delay',
  );
  check(
    !gallery.hidden && panel.hidden,
    'single-species mode uses visible stage canvases, not the overview video',
  );
  preview.pause();
  check(!preview.state.playing, 'single-species pause stops live playback');

  preview.setView('overview');
  const overviewBefore = canvasState();
  check(
    overviewBefore.length === expectedKinds.length * preview.stages.length &&
      overviewBefore.every((canvas) => canvas.opaque > 100),
    'overview initially contains all catalog nonempty static stages',
  );
  preview.play();
  await until(() => !video.paused && video.currentTime > 0.1, 'native overview video playing');
  const startTime = video.currentTime;
  let galleryDrawCalls = 0;
  const originalDraw = CanvasRenderingContext2D.prototype.drawImage;
  CanvasRenderingContext2D.prototype.drawImage = function (...args) {
    if (gallery.contains(this.canvas)) galleryDrawCalls++;
    return originalDraw.apply(this, args);
  };
  try {
    await until(() => video.currentTime > startTime + 0.65, 'native video timeline advancing');
  } finally {
    CanvasRenderingContext2D.prototype.drawImage = originalDraw;
  }
  const overviewAfter = canvasState(),
    overviewState = { ...preview.state };
  const overview = {
    state: overviewState,
    currentTime: video.currentTime,
    startTime,
    galleryHidden: gallery.hidden,
    panelHidden: panel.hidden,
    galleryDrawCalls,
    canvasCount: overviewAfter.length,
  };
  check(
    overviewState.overview && overviewState.overviewVideoPlaying,
    'overview uses native video playback',
  );
  check(
    overviewState.playing === false,
    'overview does not run the live animation requestAnimationFrame loop',
  );
  check(
    gallery.hidden && !panel.hidden,
    'overview hides the stage canvas gallery and displays the video player',
  );
  check(galleryDrawCalls === 0, 'advancing overview video produces zero gallery canvas draw calls');
  check(
    overviewAfter.every((canvas, index) => canvas.hash === overviewBefore[index].hash),
    'all hidden stage canvases remain static during video playback',
  );
  preview.pause();
  check(video.paused, 'overview pause controls the native video');
  return {
    checks,
    failures: checks.filter((check) => !check.pass).map((check) => check.message),
    species: preview.species.map((species) => species.id),
    stages: preview.stages,
    media,
    cosmos: { start: cosmosStart, moving: cosmosMoving, playing: cosmosPlaying },
    overview,
  };
}

app.whenReady().then(async () => {
  let win,
    exitCode = 0;
  const watchdog = setTimeout(() => {
    console.error('PACKAGED PREVIEW QA timed out');
    app.exit(1);
  }, 90000);
  try {
    if (!fs.existsSync(archive)) throw Error('Built ASAR not found: ' + archive);
    win = new BrowserWindow({
      show: false,
      width: 1100,
      height: 800,
      webPreferences: {
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        backgroundThrottling: false,
      },
    });
    const rendererErrors = [];
    win.webContents.on('console-message', (event) => {
      if (event.level === 'error' || event.level === 3) rendererErrors.push(event.message);
    });
    await win.loadFile(path.join(archive, 'src/renderer/previews/plant-motion.html'), {
      query: { overviewVideo: '1' },
    });
    const result = await win.webContents.executeJavaScript(
      '(' +
        inspect.toString() +
        ')(' +
        JSON.stringify(require('../../src/data/species.json').map(({ id }) => id)) +
        ')',
      true,
    );
    const report = { archive, temporaryProfile, ...result, rendererErrors };
    fs.mkdirSync(path.dirname(output), { recursive: true });
    fs.writeFileSync(output, JSON.stringify(report, null, 2));
    console.log(
      'PACKAGED PREVIEW QA ' +
        (result.failures.length ? 'FAILED' : 'PASS') +
        ': ' +
        result.checks.filter((check) => check.pass).length +
        '/' +
        result.checks.length +
        ' checks; ' +
        output,
    );
    if (result.failures.length) {
      exitCode = 1;
      console.error(result.failures.join('\n'));
    }
  } catch (error) {
    exitCode = 1;
    console.error(error);
    fs.mkdirSync(path.dirname(output), { recursive: true });
    fs.writeFileSync(
      output,
      JSON.stringify({ archive, temporaryProfile, error: String(error) }, null, 2),
    );
  } finally {
    clearTimeout(watchdog);
    if (win && !win.isDestroyed()) win.destroy();
    app.exit(exitCode);
  }
});
