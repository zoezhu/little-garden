const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

// Execute the real desktop renderer module with only its imports substituted.
// Timers, animation frames and state broadcasts remain observable at runtime;
// these checks deliberately do not assert source-code spellings.
const renderer = fs
  .readFileSync(path.join(__dirname, '../../src/renderer/desktop/desktop-flower.js'), 'utf8')
  .replace(/^import\s+[\s\S]*?;\s*$/gm, '');
const dependencies = Promise.all([
  import('../../src/renderer/desktop/note-motion.js'),
  import('../../src/rendering/gesture-poses.js'),
  import('../../src/renderer/desktop/plant-greeting.js'),
  import('../../src/renderer/desktop/idle-motion.js'),
  import('../../src/rendering/interaction-motion.js'),
]);

function eventTarget(extra = {}) {
  const handlers = new Map(),
    classes = new Set();
  return {
    ...extra,
    addEventListener(name, callback) {
      const list = handlers.get(name) || [];
      list.push(callback);
      handlers.set(name, list);
    },
    dispatch(name, event = {}) {
      for (const callback of handlers.get(name) || []) callback(event);
    },
    classList: {
      add(name) {
        classes.add(name);
      },
      remove(name) {
        classes.delete(name);
      },
      contains(name) {
        return classes.has(name);
      },
    },
  };
}

async function desktop(options = {}) {
  const [
    { noteMotion },
    { GESTURE_DURATION },
    { plantGreeting, notePresentation },
    { idleMotion },
    { interactionDurationMs },
  ] = await dependencies;
  let now = 0,
    id = 0,
    currentProgress = 0,
    currentFlower,
    listener,
    noteListener,
    idleSamples = 0;
  const jobs = new Map(),
    frames = new Map(),
    paints = [],
    calls = [];
  let state = {
    facing: options.facing ?? 'right',
    mirrored: options.mirrored ?? false,
    flower: options.noFlower
      ? null
      : {
          kind: 'sunflower',
          name: '小黄',
          planted: 12345,
          growth: 86400000,
          wilt: 0,
          dead: !!options.dead,
        },
    settings: {
      pot: 'soil',
      pass: !!options.pass,
      hidden: !!options.hidden,
      reminders: options.reminders ?? 6,
    },
    visible: options.visible ?? true,
    clockQuestion: !!options.clockQuestion,
  };
  const schedule = (callback, delay, interval = false, kind = 'interaction') => {
    const key = ++id;
    jobs.set(key, { callback, at: now + delay, interval: interval ? delay : 0, kind });
    return key;
  };
  const timers = {
    setTimeout: (callback, delay) => schedule(callback, delay),
    clearTimeout: (key) => jobs.delete(key),
    setInterval: (callback, delay) => schedule(callback, delay, true),
    clearInterval: (key) => jobs.delete(key),
  };
  const context2d = {
    getImageData(x, y, width, height) {
      const data = new Uint8ClampedArray(width * height * 4);
      // An animated silhouette moves sideways. State updates must measure the
      // neutral painting, not report these changing bounds to the native window.
      const left = options.silhouetteLeft ?? (currentProgress > 0 && currentProgress < 1 ? 6 : 10);
      if (currentFlower)
        for (let row = 0; row < height; row++)
          for (let col = 0; col < width; col++) {
            if (
              x + col >= left &&
              x + col < (options.silhouetteRight ?? 30) &&
              y + row >= 15 &&
              y + row < 45
            )
              data[(row * width + col) * 4 + 3] = 255;
          }
      return { width, height, data };
    },
  };
  const captures = new Set();
  const canvas = eventTarget({
    style: {},
    width: 40,
    height: 50,
    clientWidth: 40,
    clientHeight: 50,
    offsetTop: 35,
    offsetLeft: 0,
    getContext: () => context2d,
    setPointerCapture(id) {
      captures.add(id);
    },
    hasPointerCapture: (id) => captures.has(id),
    releasePointerCapture(id) {
      if (captures.delete(id)) canvas.dispatch('lostpointercapture', { pointerId: id });
    },
    getBoundingClientRect: () => ({ left: 0, top: 35, width: 40, height: 50 }),
  });
  const note = eventTarget({ style: {}, textContent: '', offsetHeight: 10, offsetWidth: 30 });
  const noteName = eventTarget({ textContent: '', hidden: true }),
    noteText = eventTarget({ textContent: '', hidden: true });
  const elements = {
    '#plant': canvas,
    '#note': note,
    '#note-name': noteName,
    '#note-text': noteText,
  };
  const document = eventTarget({
    body: { style: {} },
    visibilityState: 'visible',
    querySelector: (selector) => elements[selector] || null,
    createRange: () => ({ selectNodeContents() {}, getClientRects: () => [{ width: 2 }] }),
  });
  const api = {
    call(action, data) {
      calls.push({ at: now, action, data });
      if (action === 'root-bounds' || action === 'plant-bounds')
        state = {
          ...state,
          [action === 'root-bounds' ? 'rootBounds' : 'flowerBounds']: structuredClone(data),
        };
      if (action === 'state' && options.initialBroadcast)
        listener(
          structuredClone({ ...state, flower: { ...state.flower, ...options.initialBroadcast } }),
        );
      return Promise.resolve(action === 'state' ? structuredClone(state) : undefined);
    },
    listen(callback) {
      listener = callback;
    },
    note(callback) {
      noteListener = callback;
    },
  };
  const window = eventTarget({ bloom: api, innerWidth: 40 });
  const reducedMotion = eventTarget({ matches: !!options.reducedMotion });
  const paint = (_canvas, flower, pot, scale = 1, progress = 0, interaction = null) => {
    currentProgress = progress;
    currentFlower = flower;
    paints.push({ at: now, flower, pot, scale, progress, interaction });
  };
  await vm.runInNewContext(
    '(async()=>{' + renderer + '\n})()',
    {
      window,
      document,
      paint,
      singleRootBounds: () => null,
      paintCluster: (_canvas, cluster, options) => {
        const shown = cluster.members.filter(
          (item) => item.shown !== false && item.settings?.hidden !== true,
        );
        const member = shown.find((item) => item.id === options.activeId) || shown[0];
        paint(
          _canvas,
          member?.flower || null,
          cluster.settings.pot,
          1,
          options.progress,
          options.interaction,
        );
        return {
          rootBounds: { left: 0.1, right: 0.9, top: 0.8, bottom: 0.95 },
          members: shown.map((item) => ({
            id: item.id,
            bounds: { left: 0.1, right: 0.9, top: 0.3, bottom: 0.9 },
          })),
        };
      },
      clusterHit: (scene) => scene?.members.at(-1)?.id,
      ready: Promise.resolve(),
      gestureDurationMs: GESTURE_DURATION * 1000,
      noteMotion: (callback) => noteMotion(callback, timers),
      plantGreeting,
      idleMotion: (play, config) =>
        idleMotion(play, {
          ...config,
          timers: {
            setTimeout: (callback, delay) => schedule(callback, delay, false, 'idle'),
            clearTimeout: timers.clearTimeout,
          },
          random: () => {
            const values = options.idleRandom || [0.5];
            return values[Math.min(idleSamples++, values.length - 1)];
          },
          now: () => now,
        }),
      interactionDurationMs,
      notePresentation: (callbacks) => notePresentation(callbacks, timers),
      performance: { now: () => now },
      matchMedia: () => reducedMotion,
      getComputedStyle: () => ({
        paddingLeft: '13px',
        paddingRight: '13px',
        borderLeftWidth: '1px',
        borderRightWidth: '1px',
      }),
      ...timers,
      requestAnimationFrame(callback) {
        const key = ++id;
        frames.set(key, callback);
        return key;
      },
      cancelAnimationFrame: (key) => frames.delete(key),
      console,
    },
    { filename: 'desktop-flower.js' },
  );
  return {
    get state() {
      return state;
    },
    canvas,
    note,
    noteName,
    noteText,
    window,
    document,
    paints,
    calls,
    reducedMotion,
    get pendingFrames() {
      return frames.size;
    },
    get pendingTimers() {
      return jobs.size;
    },
    get pendingInteractionTimers() {
      return [...jobs.values()].filter((job) => job.kind === 'interaction').length;
    },
    get pendingIdleTimers() {
      return [...jobs.values()].filter((job) => job.kind === 'idle').length;
    },
    get nextIdleAt() {
      return Math.min(
        ...[...jobs.values()].filter((job) => job.kind === 'idle').map((job) => job.at),
      );
    },
    get idleSamples() {
      return idleSamples;
    },
    speak(text = '慢慢来，我也晃晃叶子。') {
      noteListener(text);
    },
    update(next = state) {
      state = structuredClone(next);
      listener(structuredClone(state));
    },
    pointer(type, overrides = {}) {
      const event = {
        button: 0,
        pointerId: 1,
        clientX: 20,
        clientY: 60,
        screenX: 100,
        screenY: 100,
        defaultPrevented: false,
        preventDefault() {
          this.defaultPrevented = true;
        },
        ...overrides,
      };
      canvas.dispatch(type, event);
      return event;
    },
    at(time) {
      assert.ok(time >= now, 'fake clock must not go backwards');
      while (true) {
        const next = [...jobs.entries()]
          .filter(([, job]) => job.at <= time)
          .sort((a, b) => a[1].at - b[1].at || a[0] - b[0])[0];
        if (!next) break;
        const [key, job] = next;
        now = job.at;
        if (job.interval) job.at += job.interval;
        else jobs.delete(key);
        job.callback();
      }
      now = time;
      return this;
    },
    resumeAt(time) {
      assert.ok(time >= now);
      now = time;
      const due = [...jobs.entries()]
        .filter(([, job]) => job.at <= time)
        .sort((a, b) => a[1].at - b[1].at || a[0] - b[0]);
      for (const [key, job] of due) {
        if (!jobs.has(key)) continue;
        if (job.interval) job.at = time + job.interval;
        else jobs.delete(key);
        job.callback();
      }
      return this;
    },
    frame() {
      const scheduled = [...frames.entries()];
      for (const [key, callback] of scheduled) if (frames.delete(key)) callback(now);
      return this;
    },
  };
}

const close = (actual, expected, message) =>
  assert.ok(Math.abs(actual - expected) < 1e-10, message + ': ' + actual + ' versus ' + expected);

test('a newer broadcast wins over the pending initial state response', async () => {
  const d = await desktop({ initialBroadcast: { name: '新名字', growth: 2 * 86400000 } });
  assert.equal(d.paints.at(-1).flower.name, '新名字');
  assert.equal(d.paints.at(-1).flower.growth, 2 * 86400000);
  doubleClick(d);
  assert.equal(d.noteName.textContent, '新名字');
});

test('desktop bubble plays two full 4.8 s gestures at 1 s and 7 s, then hides at 13 s', async () => {
  const d = await desktop();
  d.speak();
  const initialPaints = d.paints.length;
  assert.equal(d.note.classList.contains('shown'), true);
  d.at(999).frame();
  assert.equal(d.paints.length, initialPaints, 'no motion before the observation delay');
  d.at(1000).frame();
  assert.equal(d.pendingFrames, 1);
  assert.equal(d.paints.at(-1).progress, 0);
  d.at(3400).frame();
  close(d.paints.at(-1).progress, 0.5, 'first gesture midpoint');
  d.at(5799).frame();
  close(d.paints.at(-1).progress, 4799 / 4800, 'first gesture is not compressed to 1.8 s');
  d.at(5800).frame();
  assert.equal(d.pendingFrames, 0);
  assert.equal(d.paints.at(-1).progress, 0);
  const settled = d.paints.length;
  d.at(6999).frame();
  assert.equal(d.paints.length, settled, 'quiet gap between gestures');
  d.at(7000).frame();
  assert.equal(d.pendingFrames, 1);
  assert.equal(d.paints.at(-1).progress, 0);
  d.at(9400).frame();
  close(d.paints.at(-1).progress, 0.5, 'second gesture midpoint');
  d.at(11800).frame();
  assert.equal(d.pendingFrames, 0);
  assert.equal(d.paints.at(-1).progress, 0);
  d.at(12999);
  assert.equal(d.note.classList.contains('shown'), true);
  d.at(13000);
  assert.equal(d.note.classList.contains('shown'), false);
  const ended = d.paints.length;
  d.at(20000).frame();
  assert.equal(d.paints.length, ended, 'no implicit animation loop');
  assert.equal(d.pendingInteractionTimers, 0);
  assert.equal(d.pendingIdleTimers, 1);
});

test('a state broadcast measures neutral bounds and restores the current 4.8 s pose without restarting', async () => {
  const d = await desktop();
  d.speak();
  d.at(1000).frame();
  d.at(3400).frame();
  const before = d.paints.length,
    boundsBefore = d.calls.filter((call) => call.action === 'plant-bounds').length;
  d.update({ ...d.state, flower: { ...d.state.flower, growth: 2 * 86400000 } });
  assert.equal(d.paints.length, before + 2, 'state render paints neutral, then the in-flight pose');
  assert.equal(d.paints.at(-2).progress, 0);
  close(d.paints.at(-1).progress, 0.5, 'state restoration shares the complete gesture duration');
  assert.equal(
    d.calls.filter((call) => call.action === 'plant-bounds').length,
    boundsBefore,
    'moving leaf bounds do not reposition the native window',
  );
  d.at(4600).frame();
  close(d.paints.at(-1).progress, 0.75, 'gesture clock was not reset by the state update');
  d.at(5800).frame();
  assert.equal(d.pendingFrames, 0);
});

test('dragging cancels an active gesture and its pending repeat, then restores the neutral flower', async () => {
  const d = await desktop();
  d.speak();
  d.at(1000).frame();
  d.at(2200).frame();
  assert.ok(d.paints.at(-1).progress > 0);
  d.pointer('pointerdown');
  assert.equal(d.pendingFrames, 0);
  assert.equal(d.paints.at(-1).progress, 0);
  assert.equal(
    d.canvas.classList.contains('dragging'),
    false,
    'a press alone must remain a click candidate',
  );
  assert.equal(d.calls.filter((call) => call.action === 'drag-start').length, 0);
  d.pointer('pointermove', { clientX: 23, screenX: 103 });
  assert.equal(
    d.canvas.classList.contains('dragging'),
    false,
    'small click jitter must not drag the window',
  );
  d.pointer('pointermove', { clientX: 25, screenX: 105 });
  assert.equal(d.canvas.classList.contains('dragging'), true);
  assert.equal(d.calls.at(-1).action, 'drag-start');
  d.at(2220);
  assert.equal(d.calls.at(-1).action, 'drag');
  d.pointer('pointerup');
  assert.equal(d.calls.at(-1).action, 'drag-end');
  assert.equal(d.canvas.classList.contains('dragging'), false);
  const settled = d.paints.length;
  d.at(8000).frame();
  assert.equal(d.paints.length, settled, 'drag cancellation removes the second gesture');
  d.at(13000);
  assert.equal(d.note.classList.contains('shown'), false);
  assert.equal(d.pendingInteractionTimers, 0);
});

for (const [name, options] of [
  ['dead flower', { dead: true }],
  ['reduced motion', { reducedMotion: true }],
  ['no flower', { noFlower: true }],
]) {
  test(name + ' suppresses gestures while preserving the finite bubble lifetime', async () => {
    const d = await desktop(options);
    d.speak();
    const initial = d.paints.length;
    d.at(1000).frame();
    d.at(7000).frame();
    assert.equal(d.pendingFrames, 0);
    assert.equal(d.paints.length, initial);
    d.at(13000);
    assert.equal(d.note.classList.contains('shown'), false);
    assert.equal(d.pendingTimers, 0);
  });
}

test('a replacement note resets its observation delay and lifetime without stacking timed gestures', async () => {
  const d = await desktop();
  d.speak('first');
  d.at(500);
  d.speak('second');
  d.at(1000).frame();
  assert.equal(d.pendingFrames, 0, 'first note timer was cancelled');
  d.at(1500).frame();
  assert.equal(d.pendingFrames, 1);
  d.at(6300).frame();
  assert.equal(d.pendingFrames, 0);
  d.at(7000).frame();
  assert.equal(d.pendingFrames, 0, 'old second-gesture timer was cancelled');
  d.at(7500).frame();
  assert.equal(d.pendingFrames, 1);
  d.at(12300).frame();
  assert.equal(d.pendingFrames, 0);
  d.at(13000);
  assert.equal(
    d.note.classList.contains('shown'),
    true,
    'replacement note owns a new 13 s lifetime',
  );
  d.at(13500);
  assert.equal(d.note.classList.contains('shown'), false);
  assert.equal(d.pendingInteractionTimers, 0);
});

test('pagehide cancels gesture frames, repeat and note timers; visibility remains forwarded to the main process', async () => {
  const d = await desktop();
  d.document.visibilityState = 'hidden';
  d.document.dispatch('visibilitychange');
  assert.equal(d.calls.at(-1).action, 'visibility');
  assert.equal(d.calls.at(-1).data, false);
  d.document.visibilityState = 'visible';
  d.document.dispatch('visibilitychange');
  assert.equal(d.calls.at(-1).data, true);
  d.speak();
  d.at(1000).frame();
  d.at(2200).frame();
  d.window.dispatch('pagehide');
  assert.equal(d.pendingFrames, 0);
  assert.equal(d.pendingTimers, 0);
  assert.equal(d.paints.at(-1).progress, 0);
  const ended = d.paints.length;
  d.at(20000).frame();
  assert.equal(d.paints.length, ended);
});

function doubleClick(d, overrides = {}) {
  for (let click = 0; click < 2; click++) {
    d.pointer('pointerdown', overrides);
    d.pointer('pointerup', overrides);
  }
  return d.pointer('dblclick', overrides);
}

test('double-click responds immediately with its own action, name and words without moving the window', async () => {
  const d = await desktop(),
    before = structuredClone(d.state);
  const event = doubleClick(d);
  assert.equal(event.defaultPrevented, true);
  assert.equal(d.note.classList.contains('shown'), true);
  assert.equal(d.note.classList.contains('introducing'), true);
  assert.equal(d.noteName.textContent, '小黄');
  assert.equal(d.noteName.hidden, false);
  assert.equal(d.noteText.hidden, true);
  assert.equal(d.canvas.hasPointerCapture(1), false);
  assert.equal(
    d.calls.some((call) => ['settings', 'drag-start', 'drag', 'drag-end'].includes(call.action)),
    false,
  );
  d.at(599).frame();
  assert.equal(d.noteText.hidden, true);
  assert.equal(d.pendingFrames, 0);
  d.at(600).frame();
  assert.equal(d.note.classList.contains('introducing'), false);
  assert.equal(d.noteName.textContent, '小黄');
  assert.equal(d.noteText.textContent, '嗨，看到你了。');
  assert.equal(d.noteText.hidden, false);
  assert.equal(d.pendingFrames, 1);
  assert.equal(d.paints.at(-1).interaction, 'wave');
  d.at(1800).frame();
  close(d.paints.at(-1).progress, 0.5, 'active wave has its own 2.4s duration');
  d.at(3000).frame();
  assert.equal(d.pendingFrames, 0);
  assert.equal(d.paints.at(-1).progress, 0);
  const ended = d.paints.length;
  d.at(7600).frame();
  assert.equal(d.paints.length, ended, 'no old seven-second gesture');
  d.at(13599);
  assert.equal(d.note.classList.contains('shown'), true);
  d.at(13600);
  assert.equal(d.note.classList.contains('shown'), false);
  assert.equal(d.pendingInteractionTimers, 0);
  assert.deepEqual(d.state, before, 'greeting does not edit growth, the flower name or settings');
});

for (const [turn, action, duration] of [
  [0, 'wave', 2400],
  [1, 'nod', 2200],
  [2, 'peek', 2800],
]) {
  test(
    action + ' restores its own pose after a state broadcast without changing native bounds',
    async () => {
      const d = await desktop();
      for (let n = 0; n <= turn; n++) doubleClick(d);
      d.at(600).frame();
      assert.equal(d.paints.at(-1).interaction, action);
      d.at(600 + duration / 2).frame();
      close(d.paints.at(-1).progress, 0.5, 'action midpoint');
      const before = d.calls.filter((call) => call.action === 'plant-bounds').length;
      d.update({ ...d.state, flower: { ...d.state.flower, growth: 2 * 86400000 } });
      assert.equal(d.paints.at(-2).progress, 0);
      assert.equal(d.paints.at(-1).interaction, action);
      close(d.paints.at(-1).progress, 0.5, 'state broadcast retains active duration');
      assert.equal(d.calls.filter((call) => call.action === 'plant-bounds').length, before);
      d.at(600 + duration).frame();
      assert.equal(d.pendingFrames, 0);
      assert.equal(d.paints.at(-1).progress, 0);
    },
  );
}

test('a single click is not a drag or greeting; small pointer jitter stays below the drag threshold', async () => {
  const d = await desktop();
  d.pointer('pointerdown');
  d.pointer('pointermove', { clientX: 23, clientY: 61, screenX: 103, screenY: 101 });
  d.pointer('pointerup');
  d.at(20000).frame();
  assert.equal(d.pendingInteractionTimers, 0);
  assert.equal(d.pendingFrames, 0);
  assert.equal(d.note.classList.contains('shown'), false);
  assert.equal(d.canvas.classList.contains('dragging'), false);
  assert.equal(
    d.calls.some((call) => ['settings', 'drag-start', 'drag', 'drag-end'].includes(call.action)),
    false,
  );
});

for (const [name, options, event] of [
  ['transparent canvas area', {}, { clientX: 3, clientY: 38 }],
  ['outside canvas', {}, { clientX: -1, clientY: 60 }],
  ['right mouse button', {}, { button: 2 }],
  ['mouse passthrough', { pass: true }, {}],
  ['missing flower', { noFlower: true }, {}],
]) {
  test(name + ' cannot trigger a desktop greeting or a drag', async () => {
    const d = await desktop(options);
    doubleClick(d, event);
    d.at(20000).frame();
    assert.equal(d.note.classList.contains('shown'), false);
    assert.equal(d.pendingInteractionTimers, 0);
    assert.equal(d.pendingFrames, 0);
    assert.equal(d.canvas.hasPointerCapture(1), false);
    assert.equal(
      d.calls.some((call) => ['settings', 'drag-start', 'drag', 'drag-end'].includes(call.action)),
      false,
    );
  });
}

test('drag completion suppresses the immediate synthetic double-click but later deliberate greetings work', async () => {
  const d = await desktop();
  d.pointer('pointerdown');
  d.pointer('pointermove', { clientX: 25, screenX: 105 });
  d.at(20);
  d.pointer('pointerup');
  assert.equal(d.calls.at(-1).action, 'drag-end');
  d.pointer('dblclick');
  d.at(469);
  d.pointer('dblclick');
  assert.equal(d.note.classList.contains('shown'), false);
  assert.equal(d.pendingInteractionTimers, 0);
  d.at(471);
  doubleClick(d);
  assert.equal(d.note.classList.contains('shown'), true);
  assert.equal(d.noteName.textContent, '小黄');
  assert.equal(d.calls.filter((call) => call.action === 'drag-start').length, 1);
});

test('a repeated double-click replaces the old response and uses the current renamed flower', async () => {
  const d = await desktop();
  doubleClick(d);
  d.at(300);
  d.update({ ...d.state, flower: { ...d.state.flower, name: '金豆' } });
  doubleClick(d);
  assert.equal(d.noteName.textContent, '金豆');
  d.at(600);
  assert.equal(d.noteText.hidden, true, 'old delay is cancelled');
  d.at(900).frame();
  assert.equal(d.noteName.textContent, '金豆');
  assert.equal(d.noteText.textContent, '嗯，收到。');
  assert.equal(d.pendingFrames, 1);
  assert.equal(d.paints.at(-1).interaction, 'nod');
  d.at(2000).frame();
  close(d.paints.at(-1).progress, 0.5, 'new nod replaces the cancelled wave');
  d.at(3100).frame();
  assert.equal(d.pendingFrames, 0);
  const settled = d.paints.length;
  d.at(7900).frame();
  assert.equal(d.paints.length, settled, 'no old automatic repeat');
  d.at(13600);
  assert.equal(d.note.classList.contains('shown'), true);
  d.at(13900);
  assert.equal(d.note.classList.contains('shown'), false);
  assert.equal(d.pendingInteractionTimers, 0);
});

for (const [name, interrupt] of [
  ['pagehide', (d) => d.window.dispatch('pagehide')],
  [
    'native visibility loss',
    (d) => {
      d.document.visibilityState = 'hidden';
      d.document.dispatch('visibilitychange');
    },
  ],
  [
    'temporary hiding',
    (d) => d.update({ ...d.state, settings: { ...d.state.settings, hidden: true } }),
  ],
  [
    'passthrough enabled',
    (d) => d.update({ ...d.state, settings: { ...d.state.settings, pass: true } }),
  ],
  ['fully covered state', (d) => d.update({ ...d.state, visible: false })],
  [
    'a replacement plant',
    (d) => d.update({ ...d.state, flower: { ...d.state.flower, planted: 98765 } }),
  ],
  ['plant removal', (d) => d.update({ ...d.state, flower: null })],
]) {
  test(name + ' cancels a pending name-to-message transition', async () => {
    const d = await desktop();
    doubleClick(d);
    d.at(300);
    interrupt(d);
    assert.equal(d.note.classList.contains('shown'), false);
    assert.equal(d.pendingInteractionTimers, 0);
    assert.equal(d.pendingFrames, 0);
    const before = d.paints.length;
    d.at(20000).frame();
    assert.equal(d.paints.length, before);
  });
  test(name + ' releases an in-progress drag without waiting for pointerup', async () => {
    const d = await desktop();
    d.pointer('pointerdown');
    d.pointer('pointermove', { clientX: 25 });
    d.at(20);
    assert.equal(d.canvas.classList.contains('dragging'), true);
    interrupt(d);
    assert.equal(d.canvas.classList.contains('dragging'), false);
    assert.equal(d.canvas.hasPointerCapture(1), false);
    assert.equal(d.calls.filter((call) => call.action === 'drag-cancel').length, 1);
    assert.equal(d.pendingInteractionTimers, 0);
    const dragCalls = d.calls.filter((call) => call.action === 'drag').length;
    d.at(20000).frame();
    assert.equal(d.calls.filter((call) => call.action === 'drag').length, dragCalls);
    d.pointer('pointerup');
    assert.equal(d.calls.filter((call) => call.action === 'drag-cancel').length, 1);
  });
}

for (const event of ['pointercancel', 'lostpointercapture']) {
  test(event + ' ends dragging and clears every gesture timer', async () => {
    const d = await desktop();
    d.speak();
    d.at(1000).frame();
    d.pointer('pointerdown');
    d.pointer('pointermove', { clientX: 25, screenX: 105 });
    assert.equal(d.canvas.classList.contains('dragging'), true);
    d.pointer(event);
    assert.equal(d.canvas.classList.contains('dragging'), false);
    assert.equal(d.canvas.hasPointerCapture(1), false);
    assert.equal(d.calls.at(-1).action, 'drag-cancel');
    assert.equal(d.pendingInteractionTimers, 0);
    assert.equal(d.pendingFrames, 0);
    const before = d.calls.length;
    d.at(20000).frame();
    assert.equal(d.calls.length, before);
  });
}

for (const [name, options] of [
  ['dead flower', { dead: true }],
  ['reduced motion', { reducedMotion: true }],
]) {
  test(name + ' still shows the name and greeting but never sways on a double-click', async () => {
    const d = await desktop(options);
    doubleClick(d);
    d.at(600);
    assert.equal(d.noteName.textContent, '小黄');
    assert.equal(d.noteText.hidden, false);
    if (options.dead)
      assert.equal(d.noteText.textContent, '这株向日葵已停止生长，记录留在花册里。');
    const before = d.paints.length;
    d.at(1600).frame();
    d.at(7600).frame();
    assert.equal(d.pendingFrames, 0);
    assert.equal(d.paints.length, before);
    d.at(13600);
    assert.equal(d.note.classList.contains('shown'), false);
    assert.equal(d.pendingTimers, 0);
  });
}

const IDLE_WAIT = 45 * 60000;

test('desktop idle plays two original 4.8s gestures without a bubble, then samples its next long wait', async () => {
  const d = await desktop(),
    before = structuredClone(d.state),
    initial = d.paints.length,
    calls = d.calls.length;
  assert.equal(d.nextIdleAt, IDLE_WAIT);
  assert.equal(d.pendingIdleTimers, 1);
  assert.equal(d.pendingInteractionTimers, 0);
  d.at(IDLE_WAIT - 1).frame();
  assert.equal(d.paints.length, initial);
  assert.equal(d.pendingFrames, 0);
  d.at(IDLE_WAIT).frame();
  assert.equal(d.pendingFrames, 1);
  assert.equal(d.note.classList.contains('shown'), false);
  assert.equal(d.paints.at(-1).interaction, null);
  assert.equal(d.nextIdleAt, IDLE_WAIT + 4800 + 6500);
  d.at(IDLE_WAIT + 2400).frame();
  close(d.paints.at(-1).progress, 0.5, 'idle uses the original 4.8 s motion');
  d.at(IDLE_WAIT + 4800).frame();
  assert.equal(d.pendingFrames, 0);
  assert.equal(d.paints.at(-1).progress, 0);
  const firstFinished = d.paints.length;
  d.at(IDLE_WAIT + 11299).frame();
  assert.equal(
    d.paints.length,
    firstFinished,
    'the 6.5 s sampled gap follows the completed gesture',
  );
  d.at(IDLE_WAIT + 11300).frame();
  assert.equal(d.pendingFrames, 1);
  assert.equal(d.paints.at(-1).interaction, null);
  d.at(IDLE_WAIT + 13700).frame();
  close(d.paints.at(-1).progress, 0.5, 'second idle action keeps the same original duration');
  d.at(IDLE_WAIT + 16100).frame();
  assert.equal(d.pendingFrames, 0);
  assert.equal(d.nextIdleAt, IDLE_WAIT * 2 + 16100);
  assert.equal(d.idleSamples, 3);
  assert.equal(d.pendingIdleTimers, 1);
  assert.equal(d.pendingInteractionTimers, 0);
  assert.equal(d.note.classList.contains('shown'), false);
  assert.equal(d.noteText.textContent, '');
  assert.equal(d.calls.length, calls);
  assert.deepEqual(d.state, before, 'idle movement does not write flower growth or settings');
});

test('ordinary state broadcasts and disabled reminders do not postpone or disable the idle pair', async () => {
  const d = await desktop({ reminders: 0, idleRandom: [0, 1, 0.5] });
  assert.equal(d.nextIdleAt, 30 * 60000);
  for (let minute = 1; minute < 30; minute++) {
    d.at(minute * 60000);
    d.update({ ...d.state, flower: { ...d.state.flower, growth: 86400000 + minute * 60000 } });
    assert.equal(d.nextIdleAt, 30 * 60000);
  }
  assert.equal(d.idleSamples, 1);
  d.at(30 * 60000).frame();
  assert.equal(d.pendingFrames, 1);
  assert.equal(d.nextIdleAt, 30 * 60000 + 14800);
  assert.equal(d.note.classList.contains('shown'), false);
});

test('an automatic note owns its original 1s/7s motion schedule when an idle opportunity falls inside it', async () => {
  const d = await desktop();
  d.at(IDLE_WAIT - 500);
  d.speak('普通提醒');
  d.at(IDLE_WAIT).frame();
  assert.equal(d.pendingFrames, 0, 'idle must not act while the note is visible');
  assert.equal(d.nextIdleAt, IDLE_WAIT * 2);
  d.at(IDLE_WAIT + 500).frame();
  assert.equal(d.pendingFrames, 1);
  assert.equal(d.paints.at(-1).interaction, null);
  d.at(IDLE_WAIT + 2900).frame();
  close(d.paints.at(-1).progress, 0.5, 'first reminder action retains its own clock');
  d.at(IDLE_WAIT + 5300).frame();
  assert.equal(d.pendingFrames, 0);
  d.at(IDLE_WAIT + 6500).frame();
  assert.equal(d.pendingFrames, 1);
  d.at(IDLE_WAIT + 11300).frame();
  assert.equal(d.pendingFrames, 0);
  d.at(IDLE_WAIT + 12500);
  assert.equal(d.note.classList.contains('shown'), false);
  assert.equal(d.pendingInteractionTimers, 0);
  assert.equal(d.pendingIdleTimers, 1);
});

test('holding the plant skips an idle opportunity without replaying immediately after release', async () => {
  const d = await desktop();
  d.at(IDLE_WAIT - 1);
  d.pointer('pointerdown');
  d.at(IDLE_WAIT).frame();
  assert.equal(d.pendingFrames, 0);
  assert.equal(d.nextIdleAt, IDLE_WAIT * 2);
  d.pointer('pointerup');
  d.at(IDLE_WAIT + 20000).frame();
  assert.equal(d.pendingFrames, 0);
  assert.equal(d.note.classList.contains('shown'), false);
});

test('an automatic note between the idle pair suppresses its second action without disturbing the note', async () => {
  const d = await desktop();
  d.at(IDLE_WAIT).frame();
  d.at(IDLE_WAIT + 4800).frame();
  d.at(IDLE_WAIT + 5000);
  d.speak('休息一下');
  d.at(IDLE_WAIT + 6000).frame();
  d.at(IDLE_WAIT + 10800).frame();
  assert.equal(d.pendingFrames, 0);
  d.at(IDLE_WAIT + 11300).frame();
  assert.equal(d.pendingFrames, 0, 'idle second action yields to the existing note');
  assert.equal(d.nextIdleAt, IDLE_WAIT * 2 + 11300);
  d.at(IDLE_WAIT + 12000).frame();
  assert.equal(
    d.pendingFrames,
    1,
    'automatic second action still starts seven seconds after its note',
  );
});

test('desktop visibility loss cancels an idle pair and returning starts a fresh full wait', async () => {
  const d = await desktop();
  d.at(IDLE_WAIT).frame();
  d.at(IDLE_WAIT + 2400).frame();
  d.document.visibilityState = 'hidden';
  d.document.dispatch('visibilitychange');
  assert.equal(d.pendingFrames, 0);
  assert.equal(d.pendingTimers, 0);
  d.at(IDLE_WAIT * 3).frame();
  assert.equal(d.pendingFrames, 0);
  d.document.visibilityState = 'visible';
  d.document.dispatch('visibilitychange');
  assert.equal(d.nextIdleAt, IDLE_WAIT * 4);
  assert.equal(d.pendingIdleTimers, 1);
  assert.equal(d.note.classList.contains('shown'), false);
  d.at(IDLE_WAIT * 4 - 1).frame();
  assert.equal(d.pendingFrames, 0);
  d.at(IDLE_WAIT * 4).frame();
  assert.equal(d.pendingFrames, 1);
});

test('native renderer sleep skips both a stale first action and a stale second action without catch-up', async () => {
  const d = await desktop();
  d.resumeAt(IDLE_WAIT + 1001).frame();
  assert.equal(d.pendingFrames, 0);
  assert.equal(d.nextIdleAt, IDLE_WAIT * 2 + 1001);
  d.at(IDLE_WAIT * 2 + 1001).frame();
  assert.equal(d.pendingFrames, 1);
  d.at(IDLE_WAIT * 2 + 5801).frame();
  assert.equal(d.pendingFrames, 0);
  const wake = IDLE_WAIT * 2 + 60000;
  d.resumeAt(wake).frame();
  assert.equal(d.pendingFrames, 0);
  assert.equal(d.nextIdleAt, wake + IDLE_WAIT);
  assert.equal(d.pendingIdleTimers, 1);
});

for (const [name, options] of [
  ['dead', { dead: true }],
  ['missing', { noFlower: true }],
  ['hidden', { hidden: true }],
  ['covered', { visible: false }],
  ['clock question', { clockQuestion: true }],
  ['reduced motion', { reducedMotion: true }],
]) {
  test(name + ' desktop state does not arm an idle timer', async () => {
    const d = await desktop(options);
    assert.equal(d.pendingIdleTimers, 0);
    assert.equal(d.idleSamples, 0);
    d.at(IDLE_WAIT * 2).frame();
    assert.equal(d.pendingFrames, 0);
    assert.equal(d.note.classList.contains('shown'), false);
  });
}

test('changing reduced-motion preference cancels current idle animation and restarts only when enabled', async () => {
  const d = await desktop();
  d.at(IDLE_WAIT).frame();
  d.at(IDLE_WAIT + 1000).frame();
  d.reducedMotion.matches = true;
  d.reducedMotion.dispatch('change');
  assert.equal(d.pendingFrames, 0);
  assert.equal(d.pendingIdleTimers, 0);
  d.at(IDLE_WAIT * 2);
  d.reducedMotion.matches = false;
  d.reducedMotion.dispatch('change');
  assert.equal(d.nextIdleAt, IDLE_WAIT * 3);
});

test('mouse passthrough still allows independent silent idle movement', async () => {
  const d = await desktop({ pass: true });
  assert.equal(d.pendingIdleTimers, 1);
  d.at(IDLE_WAIT).frame();
  assert.equal(d.pendingFrames, 1);
  assert.equal(d.note.classList.contains('shown'), false);
  assert.equal(d.paints.at(-1).interaction, null);
});

test('a deliberate greeting cancels the second idle action and starts a fresh long wait', async () => {
  const d = await desktop();
  d.at(IDLE_WAIT).frame();
  d.at(IDLE_WAIT + 500).frame();
  doubleClick(d);
  assert.equal(d.pendingFrames, 0);
  assert.equal(d.nextIdleAt, IDLE_WAIT * 2 + 500);
  d.at(IDLE_WAIT + 1100).frame();
  assert.equal(d.paints.at(-1).interaction, 'wave');
  d.at(IDLE_WAIT + 3500).frame();
  assert.equal(d.pendingFrames, 0);
  const settled = d.paints.length;
  d.at(IDLE_WAIT + 11300).frame();
  assert.equal(d.paints.length, settled);
  assert.equal(d.pendingIdleTimers, 1);
});

test('a dead plant’s static greeting survives routine broadcasts for its full lifetime', async () => {
  const d = await desktop({ dead: true });
  doubleClick(d);
  d.at(600);
  d.at(10000);
  d.update();
  assert.equal(d.note.classList.contains('shown'), true);
  assert.equal(d.pendingFrames, 0);
  d.at(13600);
  assert.equal(d.note.classList.contains('shown'), false);
  assert.equal(d.pendingTimers, 0);
});

test('a scheduled reminder cannot replace a deliberate greeting or start its old motion timers', async () => {
  const d = await desktop();
  doubleClick(d);
  d.at(300);
  d.speak('不应出现');
  assert.equal(d.note.classList.contains('introducing'), true);
  d.at(600).frame();
  d.at(1200).frame();
  d.speak('不应抢播');
  assert.equal(d.noteText.textContent, '嗨，看到你了。');
  assert.equal(d.paints.at(-1).interaction, 'wave');
  d.at(3000).frame();
  const settled = d.paints.length;
  d.at(8200).frame();
  assert.equal(d.paints.length, settled);
  d.at(13600);
  assert.equal(d.note.classList.contains('shown'), false);
  assert.equal(d.pendingInteractionTimers, 0);
  d.speak('新的自动提醒');
  d.at(14600).frame();
  assert.equal(d.paints.at(-1).interaction, null);
  assert.equal(d.pendingFrames, 1);
});

test('desktop transparency composites plant and bubble together without altering the artwork', async () => {
  const d = await desktop();
  assert.equal(d.document.body.style.opacity, '1');
  d.update({ ...d.state, settings: { ...d.state.settings, transparency: 60 } });
  assert.equal(d.document.body.style.opacity, '0.4');
  doubleClick(d);
  d.at(600);
  assert.equal(d.note.classList.contains('shown'), true);
  assert.equal(d.document.body.style.opacity, '0.4');
  assert.ok(
    d.paints.every((paint) => paint.scale === 1),
    'canvas drawing remains full strength',
  );
  d.update({ ...d.state, settings: { ...d.state.settings, transparency: 100 } });
  assert.equal(d.document.body.style.opacity, '0');
  assert.equal(d.note.classList.contains('shown'), false);
  assert.equal(d.pendingIdleTimers, 0);
  d.update({ ...d.state, settings: { ...d.state.settings, transparency: 0 } });
  assert.equal(d.document.body.style.opacity, '1');
  assert.ok(d.pendingIdleTimers > 0);
});

test('mirrored flowers retain correct hit pixels, bubble anchoring and canonical saved bounds', async () => {
  const d = await desktop({
    facing: 'left',
    mirrored: true,
    silhouetteLeft: 4,
    silhouetteRight: 17,
  });
  assert.equal(d.canvas.style.transform, 'scaleX(-1)');
  const bounds = d.calls.filter((call) => call.action === 'plant-bounds');
  assert.equal(bounds[0].data.left, 0.1, 'placement stores original rather than mirrored pixels');
  assert.equal(bounds[0].data.right, 0.425);
  assert.equal(doubleClick(d, { clientX: 8 }).defaultPrevented, false);
  assert.equal(doubleClick(d, { clientX: 30 }).defaultPrevented, true);
  assert.equal(d.note.style.transform, undefined, 'text and bubble are not mirrored');
  assert.equal(d.note.style.left, '6px', 'bubble follows the mirrored silhouette');
  d.update({ ...d.state, facing: 'right', mirrored: false });
  assert.equal(d.canvas.style.transform, '');
  assert.equal(d.note.style.left, '4px');
  const updatedBounds = d.calls.filter((call) => call.action === 'plant-bounds');
  assert.equal(updatedBounds.length, bounds.length + 1, 'mirror changes recheck native placement');
  assert.deepEqual(updatedBounds.at(-1).data, bounds[0].data);
  assert.equal(doubleClick(d, { clientX: 30 }).defaultPrevented, false);
  assert.equal(doubleClick(d, { clientX: 8 }).defaultPrevented, true);
});

test('native-left and front artwork use the explicit mirror decision rather than the facing name', async () => {
  const left = await desktop({ facing: 'left', mirrored: false });
  assert.equal(left.canvas.style.transform, '');
  left.update({ ...left.state, facing: 'right', mirrored: true });
  assert.equal(left.canvas.style.transform, 'scaleX(-1)');
  left.update({ ...left.state, facing: 'front', mirrored: false });
  assert.equal(left.canvas.style.transform, '');
});

function groupedState(d) {
  const second = { ...d.state.flower, kind: 'tulip', name: '粉粉', planted: 67890 };
  return {
    ...d.state,
    recordId: 'first',
    mirrored: true,
    cluster: {
      id: 'together',
      memberIds: ['first', 'second'],
      settings: { ...d.state.settings, pot: 'soil' },
      members: [
        { id: 'first', flower: d.state.flower, mirrored: true },
        { id: 'second', flower: second, mirrored: false },
      ],
    },
  };
}

test('reordering a potted group restores cleared bounds even when both outlines stay unchanged', async () => {
  const d = await desktop(),
    next = groupedState(d),
    reports = () =>
      d.calls.filter(({ action }) => ['root-bounds', 'plant-bounds'].includes(action));
  next.settings.pot = next.cluster.settings.pot = 'cream';
  next.cluster.spacing = 55;
  next.cluster.layout = { first: { x: 0.2 }, second: { x: 0.8 } };
  next.rootBounds = next.flowerBounds = null;
  d.update(next);
  const original = structuredClone(d.state),
    before = reports().length;
  d.update();
  assert.equal(reports().length, before, 'saved bounds confirm the initial cluster reports');

  const swapped = structuredClone(d.state);
  [swapped.cluster.layout.first.x, swapped.cluster.layout.second.x] = [
    swapped.cluster.layout.second.x,
    swapped.cluster.layout.first.x,
  ];
  swapped.rootBounds = swapped.flowerBounds = null;
  d.update(swapped);
  assert.deepEqual(
    reports()
      .slice(before)
      .map(({ action }) => action),
    ['root-bounds', 'plant-bounds'],
    'main must recover both bounds after invalidating the previous arrangement',
  );
  assert.deepEqual(d.state.rootBounds, original.rootBounds, 'the pot opening did not change');
  assert.deepEqual(d.state.flowerBounds, original.flowerBounds, 'the silhouette did not change');
  d.update();
  d.window.dispatch('resize');
  d.update();
  assert.equal(
    reports().length,
    before + 2,
    'saved bounds prevent repeated reports on ticks and resize',
  );
});

for (const [field, action] of [
  ['rootBounds', 'root-bounds'],
  ['flowerBounds', 'plant-bounds'],
]) {
  test(`a missing ${field} refreshes only its own report`, async () => {
    const d = await desktop();
    d.update(groupedState(d));
    d.update();
    const before = d.calls.length;
    d.update({ ...d.state, [field]: null });
    assert.deepEqual(
      d.calls.slice(before).map((call) => call.action),
      [action],
    );
    d.update();
    assert.equal(d.calls.length, before + 1, 'confirmed bounds resume normal deduplication');
  });
}

test('a shared garden greets the clicked member and keeps its animation through broadcasts', async () => {
  const d = await desktop(),
    next = groupedState(d);
  d.update(next);
  assert.equal(
    d.canvas.style.transform,
    '',
    'members are mirrored separately, never the whole group',
  );
  assert.ok(
    d.calls.some((call) => call.action === 'root-bounds'),
    'soil region is reported for drag merging',
  );
  doubleClick(d);
  assert.equal(d.noteName.textContent, '粉粉', 'the clicked tulip owns the greeting');
  d.at(600).frame();
  d.at(1500).frame();
  assert.equal(d.paints.at(-1).flower.kind, 'tulip');
  const progress = d.paints.at(-1).progress;
  d.update(next);
  assert.equal(d.paints.at(-1).flower.kind, 'tulip');
  assert.equal(d.paints.at(-1).progress, progress);
  const event = { clientX: 20, clientY: 60, preventDefault() {} };
  d.document.dispatch('contextmenu', event);
  assert.equal(d.calls.at(-1).action, 'menu');
  assert.equal(d.calls.at(-1).data.flowerId, 'second');
});

test('a shared garden routes a reminder to its own member without stealing an active greeting', async () => {
  const d = await desktop(),
    next = groupedState(d);
  d.update(next);
  d.speak({ flowerId: 'second', text: '轻轻舒展一下。' });
  d.at(1000).frame();
  assert.equal(d.paints.at(-1).flower.kind, 'tulip');
  doubleClick(d);
  d.at(1600).frame();
  d.speak({ flowerId: 'first', text: '不抢这句话。' });
  d.at(2200).frame();
  assert.equal(d.noteName.textContent, '粉粉');
  assert.equal(d.paints.at(-1).flower.kind, 'tulip');
});

test('a living group member keeps its idle movement when the window owner has died', async () => {
  const d = await desktop({ dead: true }),
    next = groupedState(d);
  next.cluster.members[1].flower.dead = false;
  d.update(next);
  assert.equal(d.pendingIdleTimers, 1);
  d.at(IDLE_WAIT).frame();
  assert.equal(d.paints.at(-1).flower.kind, 'tulip');
  assert.equal(d.pendingFrames, 1);
});

test('a hidden owner leaves its shown neighbour interactive and excludes hidden notes and idle movement', async () => {
  const d = await desktop(),
    next = groupedState(d);
  next.settings.hidden = true;
  next.visible = false;
  next.desktopVisible = true;
  next.cluster.members[0].shown = false;
  next.cluster.members[1].shown = true;
  d.update(next);
  assert.equal(d.pendingIdleTimers, 1);
  d.at(IDLE_WAIT).frame();
  assert.equal(d.paints.at(-1).flower.kind, 'tulip');
  d.speak({ flowerId: 'first', text: '隐藏的花不应提醒。' });
  assert.equal(d.note.classList.contains('shown'), false);
  doubleClick(d);
  assert.equal(d.noteName.textContent, '粉粉');
  d.document.dispatch('contextmenu', { clientX: 20, clientY: 60, preventDefault() {} });
  assert.equal(d.calls.at(-1).data.flowerId, 'second');
});

test('desktop painting acknowledges only completed pixels and each requested display revision once', async () => {
  const d = await desktop(),
    acknowledgements = () => d.calls.filter((call) => call.action === 'desktop-ready');
  assert.equal(acknowledgements().length, 1);
  assert.equal(acknowledgements()[0].data.version, 0);
  d.update({ ...d.state, paintVersion: 4 });
  assert.equal(acknowledgements().length, 2);
  assert.equal(acknowledgements()[1].data.version, 4);
  d.update();
  assert.equal(acknowledgements().length, 2);
  const blank = await desktop({ noFlower: true });
  assert.equal(
    blank.calls.some((call) => call.action === 'desktop-ready'),
    false,
  );
});
