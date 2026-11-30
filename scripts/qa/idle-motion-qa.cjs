const { qaDirectory } = require('../lib/release-paths.cjs');
// Real desktop-flower.js + plant-renderer.js with a renderer-only virtual clock and mock IPC.
// Never imports main/app.cjs, opens settings, or accesses the user's garden.
const { app, BrowserWindow } = require('electron');
const fs = require('node:fs'),
  path = require('node:path'),
  os = require('node:os'),
  assert = require('node:assert/strict');
const { pathToFileURL } = require('node:url'),
  { createHash } = require('node:crypto');
const root = path.join(__dirname, '../..');
const argument = process.argv.find((value) => value.startsWith('--archive='));
const archiveIndex = process.argv.indexOf('--archive');
const archive =
  argument?.slice(10) ||
  (archiveIndex >= 0 &&
  process.argv[archiveIndex + 1] &&
  !process.argv[archiveIndex + 1].startsWith('--')
    ? process.argv[archiveIndex + 1]
    : archiveIndex >= 0
      ? path.join(root, 'release/mac-arm64/一小株.app/Contents/Resources/app.asar')
      : null);
const sourceRoot = archive ? path.resolve(archive) : root,
  out = qaDirectory(root, 'idle-motion' + (archive ? '-packaged' : ''));
const temporaryProfile = fs.mkdtempSync(path.join(os.tmpdir(), 'bloom-idle-motion-qa-'));
app.setPath('userData', path.join(temporaryProfile, 'profile'));
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.on('window-all-closed', () => {});
const files = [
  'src/renderer/desktop/desktop-flower.js',
  'src/renderer/desktop/desktop-flower.html',
  'src/rendering/plant-renderer.js',
  'src/rendering/plant-mesh-renderer.js',
  'src/rendering/cosmos-bloom-renderer.js',
  'src/rendering/growth-profile.js',
  'src/rendering/interaction-motion.js',
  'src/renderer/desktop/idle-motion.js',
  'src/renderer/desktop/note-motion.js',
  'src/renderer/desktop/plant-greeting.js',
];
const sourceVersions = () =>
  Object.fromEntries(
    files.map((file) => [
      file,
      createHash('sha256')
        .update(fs.readFileSync(path.join(sourceRoot, file)))
        .digest('hex'),
    ]),
  );
function bounded(promise, label, ms = 90000) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(Error(label + ' timed out')), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

async function installClock(flowerURL, seed) {
  const epoch = Date.UTC(2026, 0, 5, 10),
    tasks = new Map(),
    scheduled = [],
    fired = [],
    calls = [],
    rafStarts = [],
    mediaListeners = new Set();
  let now = 0,
    nextId = 0,
    insideRAF = false,
    visibility = 'visible',
    reduced = false,
    listener,
    noteListener,
    randomSeed = seed >>> 0;
  const state = {
    flower: {
      id: 'idle-qa-plant',
      kind: 'sunflower',
      name: '测试向日葵',
      growth: 7 * 86400000,
      planted: epoch - 7 * 86400000,
      checked: epoch,
      wilt: 0,
      dead: false,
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
      systemContext: true,
    },
    visible: true,
    clockQuestion: null,
  };
  Math.random = () => {
    randomSeed = (Math.imul(randomSeed, 1664525) + 1013904223) >>> 0;
    return randomSeed / 4294967296;
  };
  Date.now = () => epoch + now;
  Object.defineProperty(performance, 'now', { value: () => now, configurable: true });
  Object.defineProperty(document, 'visibilityState', { get: () => visibility, configurable: true });
  Object.defineProperty(document, 'hidden', {
    get: () => visibility !== 'visible',
    configurable: true,
  });
  const originalMedia = window.matchMedia.bind(window);
  const media = {
    get matches() {
      return reduced;
    },
    media: '(prefers-reduced-motion: reduce)',
    addEventListener(type, fn) {
      if (type === 'change') mediaListeners.add(fn);
    },
    removeEventListener(type, fn) {
      mediaListeners.delete(fn);
    },
    addListener(fn) {
      mediaListeners.add(fn);
    },
    removeListener(fn) {
      mediaListeners.delete(fn);
    },
  };
  window.matchMedia = (query) =>
    query.includes('prefers-reduced-motion') ? media : originalMedia(query);
  function schedule(kind, callback, delay, args = []) {
    const id = ++nextId,
      task = {
        id,
        kind,
        callback,
        args,
        delay: Math.max(0, Number(delay) || 0),
        created: now,
        due: now + Math.max(0, Number(delay) || 0),
      };
    tasks.set(id, task);
    if (kind !== 'raf')
      scheduled.push({ id, kind, delay: task.delay, created: now, due: task.due });
    return id;
  }
  window.setTimeout = (callback, delay, ...args) => schedule('timer', callback, delay, args);
  window.clearTimeout = (id) => tasks.delete(id);
  window.setInterval = (callback, delay, ...args) => schedule('interval', callback, delay, args);
  window.clearInterval = (id) => tasks.delete(id);
  window.requestAnimationFrame = (callback) => {
    if (!insideRAF) rafStarts.push({ at: now, callback: callback.name });
    return schedule('raf', callback, 16);
  };
  window.cancelAnimationFrame = (id) => tasks.delete(id);
  function run(task) {
    tasks.delete(task.id);
    if (task.kind !== 'raf') fired.push({ id: task.id, delay: task.delay, due: task.due, at: now });
    if (task.kind === 'raf') {
      insideRAF = true;
      try {
        task.callback(now);
      } finally {
        insideRAF = false;
      }
    } else {
      task.callback(...task.args);
      if (task.kind === 'interval') tasks.set(task.id, { ...task, due: now + task.delay });
    }
  }
  function advance(ms) {
    const end = now + ms;
    let executed = 0;
    while (true) {
      const next = [...tasks.values()]
        .filter((task) => task.due <= end)
        .sort((a, b) => a.due - b.due || a.id - b.id)[0];
      if (!next) break;
      if (++executed > 50000) throw Error('Virtual clock runaway');
      now = Math.max(now, next.due);
      run(next);
    }
    now = end;
    return executed;
  }
  function snapshot() {
    const c = document.querySelector('#plant'),
      data = c
        .getContext('2d', { willReadFrequently: true })
        .getImageData(0, 0, c.width, c.height).data;
    let hash = 2166136261,
      visible = 0;
    for (let i = 0; i < data.length; i++) {
      hash = Math.imul(hash ^ data[i], 16777619);
      if (i % 4 === 3 && data[i] > 16) visible++;
    }
    return {
      now,
      hash: hash >>> 0,
      visible,
      noteShown: document.querySelector('#note').classList.contains('shown'),
      noteText: document.querySelector('#note').textContent,
      starts: rafStarts.map((value) => ({ ...value })),
      pending: [...tasks.values()].map(({ id, kind, delay, created, due }) => ({
        id,
        kind,
        delay,
        created,
        due,
      })),
      calls: calls.map((value) => ({ ...value })),
    };
  }
  window.bloom = {
    async call(action, data) {
      calls.push({ action, data, at: now });
      if (action === 'state') return structuredClone(state);
    },
    listen(fn) {
      listener = fn;
    },
    note(fn) {
      noteListener = fn;
    },
  };
  window.idleMotionQA = {
    advance,
    jump(ms) {
      now += ms;
    },
    flush() {
      return advance(0);
    },
    snapshot,
    nextLong() {
      return (
        [...tasks.values()]
          .filter((task) => task.kind === 'timer' && task.delay >= 1800000)
          .sort((a, b) => a.due - b.due)[0]?.due ?? null
      );
    },
    setState(patch) {
      for (const [key, value] of Object.entries(patch)) {
        if ((key === 'settings' || key === 'flower') && value)
          state[key] = { ...state[key], ...value };
        else state[key] = value;
      }
      listener(structuredClone(state));
    },
    setVisibility(value) {
      visibility = value;
      document.dispatchEvent(new Event('visibilitychange'));
    },
    setReduced(value) {
      reduced = value;
      for (const fn of mediaListeners) fn({ matches: value, media: media.media });
    },
    sendNote(text) {
      noteListener(text);
    },
    logs() {
      return { scheduled, fired, rafStarts, calls, now };
    },
    png() {
      return document.querySelector('#plant').toDataURL('image/png').split(',')[1];
    },
    cleanup() {
      window.dispatchEvent(new Event('pagehide'));
    },
  };
  await import(flowerURL);
  return snapshot();
}

function runSuite() {
  const q = window.idleMotionQA,
    checks = [],
    failures = [],
    records = {};
  const check = (condition, message, details) => {
    checks.push({ message, pass: !!condition, ...details });
    if (!condition) failures.push(message);
  };
  const MIN = 1800000,
    MAX = 3600000,
    DURATION = 4800;
  const quiet = (label) => {
    const s = q.snapshot();
    check(!s.noteShown, label + ': no speaking bubble');
    check(!s.calls.some((call) => call.action === 'settings'), label + ': settings never opened');
    return s;
  };
  const baseline = quiet('initial'),
    firstDue = q.nextLong();
  check(baseline.visible > 100, 'real production canvas contains a flower');
  check(firstDue >= MIN && firstDue <= MAX, 'first idle wait lies in 30–60 minutes');
  check(
    baseline.calls.find((call) => call.action === 'state') !== undefined,
    'real flower renderer requested its mocked state',
  );
  q.advance(firstDue - 1);
  check(q.snapshot().starts.length === 0, 'no gesture before the first long wait expires');
  q.advance(1);
  const firstStart = q.snapshot().starts.at(-1)?.at;
  check(firstStart === firstDue, 'first idle gesture starts at the random due time');
  q.advance(2100);
  const peak = quiet('first crest');
  check(
    peak.hash !== baseline.hash,
    'real canvas visibly moves during first gesture with reminders disabled',
  );
  const firstPeakPNG = q.png();
  q.advance(DURATION - 2100);
  const between = quiet('first gesture complete');
  check(between.hash === baseline.hash, 'first gesture returns exactly to its initial canvas');
  const secondTimer = between.pending.find(
    (task) =>
      task.kind === 'timer' && task.due > firstDue && task.delay >= 7800 && task.delay <= 14800,
  );
  check(
    !!secondTimer,
    'second gesture is queued 4.8 s plus a random 3–10 s rest after the first start',
  );
  const secondDue = secondTimer?.due ?? firstDue + 7800,
    gap = secondDue - firstDue - DURATION;
  check(
    gap >= 3000 && gap <= 10000,
    'the quiet gap is measured from the end of the first gesture',
    { gapMs: gap },
  );
  q.advance(secondDue - q.snapshot().now - 1);
  check(q.snapshot().starts.length === 1, 'the flower stays still until the second gesture');
  check(q.snapshot().hash === baseline.hash, 'rest gap has unchanged canvas');
  q.advance(1);
  check(q.snapshot().starts.length === 2, 'exactly two idle gestures start in the pair');
  q.advance(2100);
  const secondPeak = quiet('second crest');
  check(secondPeak.hash !== baseline.hash, 'real canvas visibly moves during second gesture');
  q.advance(DURATION - 2100);
  const ending = quiet('pair complete');
  check(ending.hash === baseline.hash, 'second gesture returns exactly to initial canvas');
  const nextDue = q.nextLong();
  check(
    nextDue - ending.now >= MIN && nextDue - ending.now <= MAX,
    'fresh long wait starts only after the second gesture finishes',
  );
  records.pair = {
    firstDue,
    firstStart,
    secondDue,
    gapMs: gap,
    nextDue,
    baseline,
    peak,
    secondPeak,
    ending,
  };
  records.images = { neutral: q.png(), firstPeak: firstPeakPNG };
  for (let cycle = 0; cycle < 6; cycle++) {
    const due = q.nextLong();
    q.advance(due - q.snapshot().now);
    const pending = q
      .snapshot()
      .pending.find((task) => task.kind === 'timer' && task.delay >= 7800 && task.delay <= 14800);
    q.advance(pending.due + DURATION - q.snapshot().now);
  }
  const longSamples = q
      .logs()
      .scheduled.filter((task) => task.kind === 'timer' && task.delay >= MIN)
      .map((task) => task.delay),
    gaps = q
      .logs()
      .scheduled.filter(
        (task) => task.kind === 'timer' && task.delay >= 7800 && task.delay <= 14800,
      )
      .map((task) => task.delay - DURATION);
  check(
    longSamples.length >= 8 && longSamples.every((delay) => delay >= MIN && delay <= MAX),
    'sampled random waits all remain 30–60 minutes',
    { samples: longSamples },
  );
  check(new Set(longSamples).size > 1, 'idle waits are randomized rather than one fixed interval');
  check(
    gaps.every((delay) => delay >= 3000 && delay <= 10000) && new Set(gaps).size > 1,
    'pair pauses are randomized within 3–10 seconds',
    { samples: gaps },
  );
  records.intervals = { longSamples, gaps };

  function suppressed(label, disable, enable) {
    disable();
    const before = q.snapshot();
    check(q.nextLong() === null, label + ': long idle timeout is cancelled');
    q.advance(MAX + 20000);
    const after = q.snapshot();
    check(after.starts.length === before.starts.length, label + ': no idle gesture runs');
    check(after.hash === before.hash, label + ': canvas does not animate');
    check(!after.noteShown, label + ': no bubble appears');
    enable();
    const due = q.nextLong();
    check(
      due - after.now >= MIN && due - after.now <= MAX,
      label + ': reactivation schedules a fresh wait without catch-up',
    );
  }
  suppressed(
    'temporarily hidden',
    () => q.setState({ settings: { hidden: true } }),
    () => q.setState({ settings: { hidden: false } }),
  );
  suppressed(
    'covered desktop flower',
    () => q.setState({ visible: false }),
    () => q.setState({ visible: true }),
  );
  suppressed(
    'document not visible',
    () => q.setVisibility('hidden'),
    () => q.setVisibility('visible'),
  );
  suppressed(
    'dead flower',
    () => q.setState({ flower: { dead: true } }),
    () => q.setState({ flower: { dead: false } }),
  );
  suppressed(
    'reduced motion',
    () => q.setReduced(true),
    () => q.setReduced(false),
  );
  suppressed(
    'clock needs confirmation',
    () => q.setState({ clockQuestion: { reason: 'test' } }),
    () => q.setState({ clockQuestion: null }),
  );

  const busyDue = q.nextLong();
  q.advance(busyDue - q.snapshot().now - 100);
  q.sendNote('忙的时候，不打断你。');
  const busyStart = q.snapshot();
  q.advance(100);
  const busyAtDue = q.snapshot();
  check(
    busyAtDue.noteShown && busyAtDue.noteText.includes('忙的时候'),
    'idle deadline does not hide or replace an active speech bubble',
  );
  check(
    busyAtDue.starts.length === busyStart.starts.length,
    'idle action does not start while a bubble owns the gesture channel',
  );
  check(
    q.nextLong() - busyAtDue.now >= MIN,
    'busy idle deadline skips the pair and schedules another long wait',
  );
  q.advance(13000);
  const afterNote = q.snapshot();
  check(!afterNote.noteShown, 'ordinary speech bubble still expires normally');
  const noteStarts = afterNote.starts
    .slice(busyStart.starts.length)
    .map((start) => start.at - (busyDue - 100));
  check(
    JSON.stringify(noteStarts) === JSON.stringify([1000, 7000]),
    'automatic bubble retains its original 1 s / 7 s gesture timing',
    { noteStarts },
  );
  records.busy = { busyDue, noteStarts };

  const sleepDue = q.nextLong(),
    beforeSleep = q.snapshot();
  q.jump(sleepDue - beforeSleep.now + 2 * 60 * 60 * 1000);
  q.flush();
  const afterSleep = q.snapshot();
  check(
    afterSleep.starts.length === beforeSleep.starts.length,
    'a sleep-overdue timer never replays missed idle gestures',
  );
  check(!afterSleep.noteShown, 'resuming from sleep adds no bubble');
  check(
    q.nextLong() - afterSleep.now >= MIN && q.nextLong() - afterSleep.now <= MAX,
    'sleep recovery starts a fresh randomized wait',
  );
  records.sleep = {
    due: sleepDue,
    before: beforeSleep.now,
    after: afterSleep.now,
    next: q.nextLong(),
  };
  q.setState({ settings: { pass: true } });
  check(q.nextLong() !== null, 'mouse-through alone does not disable ambient companionship');
  q.setState({ settings: { pass: false } });
  check(
    !document.querySelector('input,select,button'),
    'idle feature adds no controls or user settings to the flower window',
  );
  check(
    !q
      .logs()
      .calls.some(
        (call) =>
          /settings|save|plant|farewell/.test(call.action) && call.action !== 'plant-bounds',
      ),
    'harness makes no mutating garden or settings request',
  );
  q.cleanup();
  check(q.snapshot().pending.length === 0, 'pagehide cancels pending idle, note and frame work');
  return { checks, failures, records, logs: q.logs() };
}

app.whenReady().then(async () => {
  const windows = [],
    watchdog = setTimeout(() => {
      console.error('IDLE MOTION QA timed out');
      app.exit(1);
    }, 180000);
  let exitCode = 0;
  try {
    fs.mkdirSync(out, { recursive: true });
    const before = sourceVersions();
    const html = fs
      .readFileSync(path.join(sourceRoot, 'src/renderer/desktop/desktop-flower.html'), 'utf8')
      .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
      .replace(
        '<head>',
        '<head><base href="' +
          pathToFileURL(path.join(sourceRoot, 'src/renderer/desktop/')).href +
          '">',
      );
    const page = path.join(temporaryProfile, 'flower-test.html');
    fs.writeFileSync(page, html);
    const flowerURL = pathToFileURL(
      path.join(sourceRoot, 'src/renderer/desktop/desktop-flower.js'),
    ).href;
    async function launch(seed) {
      const win = new BrowserWindow({
        show: false,
        width: 160,
        height: 248,
        webPreferences: {
          contextIsolation: true,
          nodeIntegration: false,
          sandbox: true,
          backgroundThrottling: false,
        },
      });
      windows.push(win);
      await bounded(win.loadFile(page), 'load real flower HTML');
      const initial = await bounded(
        win.webContents.executeJavaScript(
          '(' + installClock.toString() + ')(' + JSON.stringify(flowerURL) + ',' + seed + ')',
        ),
        'import real flower renderer',
      );
      return { win, initial };
    }
    const primary = await launch(3419),
      result = await bounded(
        primary.win.webContents.executeJavaScript('(' + runSuite.toString() + ')()'),
        'real idle gesture suite',
      );
    for (const [name, png] of Object.entries(result.records.images))
      fs.writeFileSync(path.join(out, name + '.png'), Buffer.from(png, 'base64'));
    delete result.records.images;
    fs.writeFileSync(path.join(out, 'primary.json'), JSON.stringify(result, null, 2));
    console.log(
      'PRIMARY IDLE: ' +
        result.checks.filter((check) => check.pass).length +
        '/' +
        result.checks.length +
        ' checks',
    );
    primary.win.destroy();
    const independent = [];
    for (const seed of [7, 811, 4903]) {
      const { win } = await launch(seed);
      independent.push(
        await win.webContents.executeJavaScript(
          '({due:window.idleMotionQA.nextLong(),state:window.idleMotionQA.snapshot()})',
        ),
      );
    }
    const independentDue = independent.map((value) => value.due),
      independentPass =
        new Set(independentDue).size === 3 &&
        independentDue.every((due) => due >= 1800000 && due <= 3600000);
    result.checks.push({
      message: 'three independent flower renderers have unsynchronized random idle deadlines',
      pass: independentPass,
      dueTimes: independentDue,
    });
    if (!independentPass)
      result.failures.push('independent renderers synchronized their idle deadlines');
    const stable = JSON.stringify(before) === JSON.stringify(sourceVersions());
    result.checks.push({
      message: 'tested renderer sources remained unchanged throughout QA',
      pass: stable,
    });
    if (!stable) result.failures.push('source files changed during QA; rerun after freeze');
    const report = {
      createdAt: new Date().toISOString(),
      sourceRoot,
      archive,
      temporaryProfile,
      readOnly: true,
      virtualClock: true,
      sourceVersions: before,
      sourcesStable: stable,
      ...result,
      independentDue,
    };
    fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 2));
    console.log(
      'IDLE MOTION QA ' +
        (result.failures.length ? 'FAILED' : 'PASS') +
        ': ' +
        result.checks.filter((check) => check.pass).length +
        '/' +
        result.checks.length +
        ' checks; ' +
        out,
    );
    if (result.failures.length) console.error(result.failures.join('\n'));
    assert.equal(result.failures.length, 0, 'Idle gesture integration failures');
  } catch (error) {
    exitCode = 1;
    console.error(error.stack || error);
    fs.mkdirSync(out, { recursive: true });
    fs.writeFileSync(
      path.join(out, 'error.json'),
      JSON.stringify(
        { error: String(error), stack: error.stack, sourceRoot, temporaryProfile },
        null,
        2,
      ),
    );
  } finally {
    clearTimeout(watchdog);
    for (const win of windows) if (!win.isDestroyed()) win.destroy();
    app.exit(exitCode);
  }
});
