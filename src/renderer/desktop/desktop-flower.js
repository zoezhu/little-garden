import { ready, paint, gestureDurationMs } from '../../rendering/plant-renderer.js';
import { noteMotion } from './note-motion.js';
import { plantGreeting, notePresentation } from './plant-greeting.js';
import { idleMotion } from './idle-motion.js';
import { interactionDurationMs } from '../../rendering/interaction-motion.js';
import {
  paintCluster,
  clusterHit,
  singleRootBounds,
} from '../../rendering/co-planting-renderer.js';
const api = window.bloom,
  canvas = document.querySelector('#plant'),
  note = document.querySelector('#note'),
  noteName = document.querySelector('#note-name'),
  noteText = document.querySelector('#note-text'),
  rootHint = document.querySelector('#root-hint'),
  coPlantHint = document.querySelector('#co-plant-hint');
const singleCanvas = { width: canvas.width, height: canvas.height };
let clusterScene,
  rootShape,
  lastRootShape = '',
  hintActive = false,
  interactingId = null,
  idleMemberIndex = 0;
let state,
  drag = false,
  dragTimer,
  pointer,
  lastDragAt = -Infinity,
  greetingTurn = 0;
let animationFrame,
  gestureStart,
  gestureAction = null,
  gestureDuration = gestureDurationMs;
function shownMembers(s = state) {
  return (s?.cluster?.members || []).filter(
    (member) => member.shown !== false && member.settings?.hidden !== true,
  );
}
function displayed(s = state) {
  return s?.cluster ? shownMembers(s).length > 0 : !!s?.flower && !s.settings.hidden;
}
function surfaceVisible(s = state) {
  return (s?.cluster ? (s.desktopVisible ?? s.visible) : s?.visible) !== false;
}
function currentFlower() {
  if (state?.cluster) {
    const members = shownMembers();
    return (members.find((member) => member.id === interactingId) || members[0])?.flower;
  }
  return state?.flower;
}
function draw(progress = 0, interaction = null) {
  if (!state) return;
  if (state.cluster) {
    clusterScene = paintCluster(canvas, state.cluster, {
      activeId: interactingId || state.recordId,
      progress,
      interaction,
    });
  } else {
    clusterScene = null;
    paint(canvas, state.flower, state.settings.pot, 1, progress, interaction);
  }
}
function stopGesture() {
  cancelAnimationFrame(animationFrame);
  gestureStart = undefined;
  gestureAction = null;
  draw();
}
function animateGesture(now) {
  if (gestureStart === undefined) return;
  const progress = Math.min(1, (now - gestureStart) / gestureDuration);
  draw(progress, gestureAction);
  if (progress < 1) animationFrame = requestAnimationFrame(animateGesture);
  else stopGesture();
}
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
function startGesture(action = null) {
  if (drag || pointer || !currentFlower() || currentFlower().dead || reducedMotion.matches) return;
  stopGesture();
  gestureAction = action;
  gestureDuration = action ? interactionDurationMs(action) : gestureDurationMs;
  gestureStart = performance.now();
  animationFrame = requestAnimationFrame(animateGesture);
}
const motion = noteMotion(startGesture);
function idleEligible() {
  const alive = state?.cluster
    ? shownMembers().some((member) => !member.flower.dead && !member.clockQuestion)
    : state?.flower && !state.flower.dead && !state.clockQuestion;
  return !!(
    alive &&
    displayed() &&
    state.settings.transparency !== 100 &&
    surfaceVisible() &&
    document.visibilityState === 'visible' &&
    !reducedMotion.matches
  );
}
const idle = idleMotion(
  () => {
    if (state?.cluster) {
      const members = shownMembers().filter(
        (member) => !member.flower.dead && !member.clockQuestion,
      );
      if (!members.length) return;
      interactingId = members[idleMemberIndex++ % members.length].id;
    }
    startGesture();
  },
  {
    durationMs: gestureDurationMs,
    canPlay: () =>
      idleEligible() &&
      !drag &&
      !pointer &&
      !note.classList.contains('shown') &&
      gestureStart === undefined,
  },
);
reducedMotion.addEventListener?.('change', () => {
  if (reducedMotion.matches) {
    motion.cancel();
    stopGesture();
  }
  idle.setActive(idleEligible());
});
const presentation = notePresentation({
  showName(name) {
    noteName.textContent = name;
    noteName.hidden = false;
    noteText.textContent = '';
    noteText.hidden = true;
    note.classList.add('introducing');
    positionNote();
    note.classList.add('shown');
  },
  showMessage(text, name) {
    noteName.textContent = name;
    noteName.hidden = !name;
    noteText.textContent = text;
    noteText.hidden = false;
    note.classList.remove('introducing');
    positionNote();
    note.classList.add('shown');
  },
  hide() {
    note.classList.remove('shown');
  },
  startMotion(action) {
    if (action) startGesture(action);
    else motion.start();
  },
  stopMotion() {
    motion.cancel();
    stopGesture();
  },
});
await ready;
let lastShape = '',
  visibleShape,
  lastPaintVersion = -1;
function fitNoteWidth() {
  note.style.width = '';
  if (note.classList.contains('introducing') || noteText.hidden) return;
  // After wrapping, trim the unused end of the longest line while keeping
  // the same padding on both sides. The name can ellipsize within this width.
  const range = document.createRange();
  range.selectNodeContents(noteText);
  const widths = Array.from(range.getClientRects(), (rect) => rect.width);
  if (!widths.length) return;
  const style = getComputedStyle(note),
    insets = ['paddingLeft', 'paddingRight', 'borderLeftWidth', 'borderRightWidth'].reduce(
      (sum, key) => sum + parseFloat(style[key]),
      0,
    );
  note.style.width = Math.ceil(Math.max(...widths) + insets) + 'px';
}
function positionNote() {
  fitNoteWidth();
  if (!visibleShape) return;
  const shape =
    clusterScene?.members.find((member) => member.id === interactingId)?.bounds || visibleShape;
  const plantTop = canvas.offsetTop + shape.top * canvas.clientHeight;
  note.style.top = Math.max(2, Math.round(plantTop - note.offsetHeight - 8)) + 'px';
  const center = canvas.offsetLeft + ((shape.left + shape.right) * canvas.clientWidth) / 2;
  note.style.left =
    Math.max(4, Math.min(window.innerWidth - note.offsetWidth - 4, center - note.offsetWidth / 2)) +
    'px';
}
function positionHint() {
  if (!rootHint || !coPlantHint) return;
  rootHint.hidden = coPlantHint.hidden = !hintActive || !rootShape;
  if (!hintActive || !rootShape) return;
  const shape =
    !state?.cluster && state?.mirrored
      ? { ...rootShape, left: 1 - rootShape.right, right: 1 - rootShape.left }
      : rootShape;
  rootHint.style.left = shape.left * canvas.clientWidth + 'px';
  rootHint.style.top = canvas.offsetTop + shape.top * canvas.clientHeight + 'px';
  rootHint.style.width = (shape.right - shape.left) * canvas.clientWidth + 'px';
  rootHint.style.height = (shape.bottom - shape.top) * canvas.clientHeight + 'px';
  coPlantHint.style.left = ((shape.left + shape.right) / 2) * canvas.clientWidth + 'px';
  coPlantHint.style.top = canvas.offsetTop + shape.top * canvas.clientHeight - 5 + 'px';
}
window.addEventListener('resize', () => {
  if (state?.cluster) render(state);
  positionNote();
  positionHint();
});
function render(s) {
  const clusterChanged = state?.cluster?.id !== s.cluster?.id,
    geometryChanged = clusterChanged || state?.cluster?.spacing !== s.cluster?.spacing;
  // Main clears saved bounds after layout changes. Even an unchanged pot
  // opening or silhouette must be reported again so dragging can merge it.
  if (geometryChanged || !s.rootBounds) lastRootShape = '';
  if (geometryChanged || !s.flowerBounds) lastShape = '';
  const changed =
    state?.flower &&
    (!s.flower || state.flower.planted !== s.flower.planted || state.flower.kind !== s.flower.kind);
  if (changed) idle.cancel();
  if (
    !s.flower ||
    (!s.cluster && s.flower.dead && !state?.flower?.dead) ||
    (s.settings.pass && !state?.settings.pass) ||
    !displayed(s) ||
    (s.cluster &&
      interactingId &&
      !shownMembers(s).some((member) => member.id === interactingId)) ||
    s.settings.transparency === 100 ||
    !surfaceVisible(s) ||
    changed ||
    clusterChanged
  ) {
    presentation.cancel();
    // Native visibility or passthrough can change before a pointerup arrives.
    // Release capture and the drag timer together so the window cannot keep moving.
    release(true);
  }
  state = s;
  if (s.cluster) {
    const members = shownMembers(s);
    if (!members.some((member) => member.id === interactingId))
      interactingId = members[0]?.id || null;
  } else interactingId = s.recordId || null;
  if (s.cluster) {
    const ratio = Math.min(2, window.devicePixelRatio || 1),
      width = Math.max(1, Math.round(canvas.clientWidth * ratio)),
      height = Math.max(1, Math.round(canvas.clientHeight * ratio));
    if (canvas.width !== width) canvas.width = width;
    if (canvas.height !== height) canvas.height = height;
  } else if (clusterChanged) {
    canvas.width = singleCanvas.width;
    canvas.height = singleCanvas.height;
  }
  if (clusterChanged) {
    canvas.classList.remove('co-plant-enter');
    if (s.cluster) canvas.classList.add('co-plant-enter');
  }
  const transparency = Number.isInteger(s.settings.transparency)
    ? Math.max(0, Math.min(100, s.settings.transparency))
    : 0;
  // Composite the whole desktop layer once, preserving the bubble's own fade.
  document.body.style.opacity = String((100 - transparency) / 100);
  canvas.style.transform = !s.cluster && s.mirrored === true ? 'scaleX(-1)' : '';
  draw();
  rootShape = s.cluster
    ? clusterScene.rootBounds
    : singleRootBounds(canvas, s.flower, s.settings.pot);
  const rootKey = JSON.stringify([rootShape, !s.cluster && s.mirrored === true]);
  if (rootShape && rootKey !== lastRootShape) {
    lastRootShape = rootKey;
    api.call('root-bounds', rootShape);
  }
  positionHint();
  idle.setActive(idleEligible());
  if (!s.flower) {
    visibleShape = undefined;
    lastShape = '';
    return;
  }
  const w = canvas.width,
    h = canvas.height,
    p = canvas.getContext('2d').getImageData(0, 0, w, h).data;
  let l = w,
    t = h,
    r = -1,
    b = -1;
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++)
      if (p[(y * w + x) * 4 + 3] > 12) {
        l = Math.min(l, x);
        r = Math.max(r, x);
        t = Math.min(t, y);
        b = Math.max(b, y);
      }
  if (r < l) return;
  const shape = { left: l / w, top: t / h, right: (r + 1) / w, bottom: (b + 1) / h },
    // A stage can change its native orientation even with the same raw outline.
    key = JSON.stringify([shape, !s.cluster && s.mirrored === true]);
  visibleShape =
    !s.cluster && s.mirrored === true
      ? { ...shape, left: 1 - shape.right, right: 1 - shape.left }
      : shape;
  positionNote();
  if (key !== lastShape) {
    lastShape = key;
    api.call('plant-bounds', shape);
  }
  const paintVersion = s.paintVersion ?? 0;
  if (lastPaintVersion !== paintVersion) {
    lastPaintVersion = paintVersion;
    // The native window stays hidden until real pixels exist. Restoring a
    // cold renderer must not report success while all assets are still loading.
    void api.call('desktop-ready', { version: paintVersion }).catch(() => {});
  }
  if (gestureStart !== undefined)
    draw(Math.min(1, (performance.now() - gestureStart) / gestureDuration), gestureAction);
}
api.listen(render);
const initialState = await api.call('state');
// A broadcast received while the initial request was pending is newer.
if (!state) render(initialState);
api.note((message) => {
  const target = typeof message === 'object' ? message.flowerId : state?.recordId;
  if (!displayed() || (state?.cluster && !shownMembers().some((member) => member.id === target)))
    return;
  // A scheduled message must not change the owner of an active greeting.
  if (!note.classList.contains('shown') && target) interactingId = target;
  presentation.show(typeof message === 'string' ? message : message.text);
});
api.coPlantHint?.((hint) => {
  hintActive = !!hint?.active;
  positionHint();
});
window.addEventListener('pagehide', () => {
  idle.cancel();
  presentation.cancel();
  release(true);
});
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible') {
    presentation.cancel();
    release(true);
  }
  idle.setActive(idleEligible());
  api.call('visibility', document.visibilityState === 'visible');
});
function hitMember(e) {
  const r = canvas.getBoundingClientRect(),
    displayX = Math.floor(((e.clientX - r.left) * canvas.width) / r.width),
    x = !state?.cluster && state?.mirrored === true ? canvas.width - 1 - displayX : displayX,
    y = Math.floor(((e.clientY - r.top) * canvas.height) / r.height);
  const hit =
    x >= 0 &&
    y >= 0 &&
    x < canvas.width &&
    y < canvas.height &&
    canvas.getContext('2d').getImageData(x, y, 1, 1).data[3] > 100;
  if (!hit) return null;
  return state?.cluster
    ? clusterHit(clusterScene, x, y) || shownMembers()[0]?.id || null
    : state?.recordId || 'single';
}
function plantHit(e) {
  return !!hitMember(e);
}
document.addEventListener('mousemove', (e) => {
  if (pointer) return;
  api.call('hover', plantHit(e));
});
document.addEventListener('mouseleave', () => {
  if (!pointer) api.call('hover', false);
});
canvas.addEventListener('pointerdown', (e) => {
  if (
    e.button !== 0 ||
    !state?.flower ||
    state.settings.pass ||
    state.settings.transparency === 100 ||
    !plantHit(e)
  )
    return;
  presentation.cancel();
  interactingId = hitMember(e);
  pointer = { id: e.pointerId, x: e.clientX, y: e.clientY };
  canvas.setPointerCapture(e.pointerId);
});
canvas.addEventListener('pointermove', (e) => {
  if (
    !pointer ||
    pointer.id !== e.pointerId ||
    drag ||
    Math.hypot(e.clientX - pointer.x, e.clientY - pointer.y) < 4
  )
    return;
  drag = true;
  canvas.classList.add('dragging');
  api.call('drag-start');
  dragTimer = setInterval(() => api.call('drag'), 20);
});
function release(cancelled = false) {
  const held = pointer;
  pointer = null;
  if (drag) {
    drag = false;
    lastDragAt = performance.now();
    clearInterval(dragTimer);
    canvas.classList.remove('dragging');
    api.call(cancelled ? 'drag-cancel' : 'drag-end');
  }
  if (held && canvas.hasPointerCapture(held.id)) canvas.releasePointerCapture(held.id);
}
canvas.addEventListener('pointerup', () => release());
canvas.addEventListener('pointercancel', () => {
  presentation.cancel();
  release(true);
});
canvas.addEventListener('lostpointercapture', () => {
  if (pointer) {
    presentation.cancel();
    release(true);
  }
});
document.addEventListener('contextmenu', (e) => {
  e.preventDefault();
  const flowerId = hitMember(e);
  api.call('menu', state?.cluster && flowerId ? { flowerId } : undefined);
});
canvas.addEventListener('dblclick', (e) => {
  if (
    e.button !== 0 ||
    !state?.flower ||
    state.settings.pass ||
    state.settings.transparency === 100 ||
    drag ||
    performance.now() - lastDragAt < 450 ||
    !plantHit(e)
  )
    return;
  e.preventDefault();
  interactingId = hitMember(e);
  idle.cancel();
  idle.setActive(idleEligible());
  presentation.greet(plantGreeting(currentFlower(), greetingTurn++));
});
