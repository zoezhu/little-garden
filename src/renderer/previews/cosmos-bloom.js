import { ready, render, meta } from '../../rendering/cosmos-bloom-renderer.js';
import { GESTURE_DURATION } from '../../rendering/gesture-poses.js';
import { gestureAt } from './preview-timing.js';

const flowerVariant = new URLSearchParams(location.search).get('variant') === 'flower';
const previewLabel = flowerVariant ? '波斯菊 · 花朵协调版' : '波斯菊 · 整株原画动作样稿';
if (flowerVariant) {
  document.title = '一小株 · 花朵协调版';
  document.querySelector('.intro').textContent = previewLabel;
}

const large = document.querySelector('#large-plant'),
  small = document.querySelector('#small-plant');
const status = document.querySelector('#status'),
  replay = document.querySelector('#replay'),
  pauseButton = document.querySelector('#pause');
const duration = 13,
  gestureDuration = GESTURE_DURATION;
let elapsed = duration,
  playing = false,
  startedAt = 0,
  raf = 0,
  lastGesture = NaN;

function drawPlant(canvas, seconds) {
  const ctx = canvas.getContext('2d');
  ctx.resetTransform();
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  render(ctx, seconds, {
    width: canvas.width,
    height: canvas.height,
    ...(flowerVariant ? {} : { flowerGain: 1 }),
  });
}

function paint(seconds = -1, speaking = false) {
  document.body.classList.toggle('speaking', speaking);
  if (lastGesture !== seconds) {
    drawPlant(large, seconds);
    drawPlant(small, seconds);
    lastGesture = seconds;
  }
}

function description(time) {
  if (time < 1) return '气泡先出现，等你看过来';
  if (time < 1 + gestureDuration) return '像一株花那样，慢慢舒展';
  if (time < 7) return '保持展开';
  if (time < 7 + gestureDuration) return '再慢慢舒展一次';
  if (time < 13) return '慢慢回到安静';
  return '这一轮结束了，不会自动循环';
}

function tick(now) {
  if (!playing) return;
  elapsed = Math.min(duration, (now - startedAt) / 1000);
  paint(gestureAt(elapsed), elapsed < duration);
  status.textContent = description(elapsed);
  if (elapsed < duration) raf = requestAnimationFrame(tick);
  else {
    playing = false;
    raf = 0;
    pauseButton.disabled = true;
    pauseButton.textContent = '暂停';
  }
}

function play() {
  cancelAnimationFrame(raf);
  elapsed = 0;
  startedAt = performance.now();
  playing = true;
  pauseButton.disabled = false;
  pauseButton.textContent = '暂停';
  tick(startedAt);
}

function pause() {
  if (playing) {
    elapsed = Math.min(duration, (performance.now() - startedAt) / 1000);
    playing = false;
    cancelAnimationFrame(raf);
    raf = 0;
    paint(gestureAt(elapsed), elapsed < duration);
    pauseButton.textContent = '继续';
    status.textContent = '已暂停，可以慢慢看';
  } else if (elapsed < duration) {
    startedAt = performance.now() - elapsed * 1000;
    playing = true;
    pauseButton.textContent = '暂停';
    tick(performance.now());
  }
}

function setGesture(seconds, { bubble = false } = {}) {
  playing = false;
  cancelAnimationFrame(raf);
  raf = 0;
  elapsed = duration;
  pauseButton.disabled = true;
  pauseButton.textContent = '暂停';
  paint(seconds, bubble);
  status.textContent = seconds < 0 ? '静态形态' : '动作定格';
}

function canvasOf(size) {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  canvas.getContext('2d', { willReadFrequently: true });
  return canvas;
}
const exportPlantCanvas = canvasOf(640);
function exportPlant(seconds, size = 640) {
  if (exportPlantCanvas.width !== size) {
    exportPlantCanvas.width = size;
    exportPlantCanvas.height = size;
  }
  drawPlant(exportPlantCanvas, seconds);
  return exportPlantCanvas.toDataURL('image/png').split(',')[1];
}

function round(ctx, x, y, w, h, r, fill, stroke) {
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
  ctx.fillStyle = fill;
  ctx.fill();
  if (stroke) {
    ctx.strokeStyle = stroke;
    ctx.lineWidth = 1;
    ctx.stroke();
  }
}
function text(ctx, value, x, y, size, color, { serif = false, align = 'center' } = {}) {
  ctx.textAlign = align;
  ctx.fillStyle = color;
  ctx.font = `${size}px ${serif ? '"Songti SC", Georgia, serif' : '"PingFang SC", -apple-system, sans-serif'}`;
  ctx.fillText(value, x, y);
}
function bubble(ctx, cx, cy) {
  const content = '慢慢伸个懒腰，放松一下。';
  ctx.font = '14px "PingFang SC", sans-serif';
  const width = ctx.measureText(content).width + 32;
  round(ctx, cx - width / 2, cy - 37, width, 37, 14, '#fffdf7', '#dfe3d4');
  ctx.beginPath();
  ctx.moveTo(cx - 5, cy);
  ctx.lineTo(cx, cy + 5);
  ctx.lineTo(cx + 5, cy);
  ctx.fillStyle = '#fffdf7';
  ctx.fill();
  ctx.beginPath();
  ctx.moveTo(cx - 5, cy);
  ctx.lineTo(cx, cy + 5);
  ctx.lineTo(cx + 5, cy);
  ctx.strokeStyle = '#dfe3d4';
  ctx.stroke();
  text(ctx, content, cx, cy - 13, 14, '#7a886b');
}

const sceneCanvas = document.createElement('canvas');
sceneCanvas.width = 1200;
sceneCanvas.height = 800;
sceneCanvas.getContext('2d', { willReadFrequently: true });
const compositePlant = canvasOf(640);
function exportScene(time, { dark = false } = {}) {
  const ctx = sceneCanvas.getContext('2d'),
    seconds = gestureAt(time),
    speaking = time >= 0 && time < duration;
  ctx.fillStyle = dark ? '#243127' : '#f7f5ed';
  ctx.fillRect(0, 0, 1200, 800);
  text(ctx, 'C O S M O S', 600, 66, 13, dark ? '#b4bea7' : '#a1a78e');
  text(ctx, '像一株花那样，慢慢舒展', 600, 118, 36, dark ? '#e0e4d7' : '#424f40', { serif: true });
  text(ctx, previewLabel, 600, 157, 16, dark ? '#9eaf91' : '#a0a58f');
  drawPlant(compositePlant, seconds);
  ctx.drawImage(compositePlant, 220, 270, 360, 360);
  ctx.drawImage(compositePlant, 830, 470, 160, 160);
  if (speaking) {
    bubble(ctx, 400, 260);
    bubble(ctx, 910, 460);
  }
  text(ctx, '放大看动作', 400, 668, 14, dark ? '#9eaf91' : '#a2a78f');
  text(ctx, '桌面大小 · 160 px', 910, 668, 14, dark ? '#9eaf91' : '#a2a78f');
  ctx.strokeStyle = dark ? '#41503d' : '#e3e4d9';
  ctx.beginPath();
  ctx.moveTo(130, 711);
  ctx.lineTo(1070, 711);
  ctx.stroke();
  text(ctx, description(time), 600, 754, 15, dark ? '#aebba0' : '#9aa18a');
  return sceneCanvas.toDataURL('image/png').split(',')[1];
}

function exportContact() {
  const moments = [0, 0.12, 0.24, 0.36, 0.48, 0.6, 0.73, 0.86, 1].map(
      (fraction) => fraction * gestureDuration,
    ),
    canvas = document.createElement('canvas');
  canvas.width = 1200;
  canvas.height = 1380;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.fillStyle = '#f7f5ed';
  ctx.fillRect(0, 0, 1200, 1380);
  text(ctx, '波斯菊 · 整株原画逐帧检查', 600, 52, 28, '#424f40', { serif: true });
  text(ctx, '保留整株原画笔触；底部土堆固定', 600, 88, 14, '#9aa18a');
  for (let i = 0; i < moments.length; i++) {
    const x = (i % 3) * 400,
      y = 110 + Math.floor(i / 3) * 418;
    drawPlant(compositePlant, moments[i]);
    ctx.drawImage(compositePlant, x + 30, y + 10, 340, 340);
    text(ctx, `${moments[i].toFixed(2)} s`, x + 200, y + 379, 16, '#7f8c70');
  }
  return canvas.toDataURL('image/png').split(',')[1];
}

function qaReport() {
  const canvas = canvasOf(640),
    ctx = canvas.getContext('2d', { willReadFrequently: true });
  drawPlant(canvas, -1);
  const base = ctx.getImageData(0, 0, 640, 640).data;
  let transparent = 0,
    opaque = 0,
    edgePixels = 0,
    edgeVisiblePixels = 0,
    edgeMaxAlpha = 0,
    movingPixels = 0,
    endpointChanges = 0,
    groundChanges = 0,
    neutralRepeatChanges = 0;
  const edgeSamples = [];
  const groundSamples = [],
    channelMax = [0, 0, 0, 0],
    groundMax = [0, 0, 0, 0];
  drawPlant(canvas, -1);
  const repeated = ctx.getImageData(0, 0, 640, 640).data;
  for (let i = 0; i < base.length; i++) if (base[i] !== repeated[i]) neutralRepeatChanges++;
  // Optional normalized ground line belongs to the renderer, not to this preview.
  // The fractional row straddling the clipping plane still contains above-ground pixels.
  // Start at the first row wholly below the plane, not at the mixed boundary row.
  const groundTop = Number.isFinite(meta?.groundTop) ? Math.ceil(meta.groundTop * 640) : null;
  for (let i = 3; i < base.length; i += 4) {
    if (!base[i]) transparent++;
    else opaque++;
  }
  const frameCount = Math.round(gestureDuration * 30);
  const poses = [
    ...Array.from(
      { length: frameCount },
      (_, index) => (index / (frameCount - 1)) * gestureDuration,
    ),
    gestureDuration + 0.5,
  ];
  for (const pose of poses) {
    drawPlant(canvas, pose);
    const p = ctx.getImageData(0, 0, 640, 640).data;
    for (let i = 0; i < p.length; i += 4) {
      const pixel = i / 4,
        x = pixel % 640,
        y = Math.floor(pixel / 640),
        changed =
          p[i] !== base[i] ||
          p[i + 1] !== base[i + 1] ||
          p[i + 2] !== base[i + 2] ||
          p[i + 3] !== base[i + 3];
      if (p[i + 3] && (x === 0 || y === 0 || x === 639 || y === 639)) {
        edgePixels++;
        edgeMaxAlpha = Math.max(edgeMaxAlpha, p[i + 3]);
        if (p[i + 3] > 16) edgeVisiblePixels++;
        if (edgeSamples.length < 20) edgeSamples.push({ pose, x, y, alpha: p[i + 3] });
      }
      if (changed) {
        for (let c = 0; c < 4; c++)
          channelMax[c] = Math.max(channelMax[c], Math.abs(p[i + c] - base[i + c]));
        if (pose === 0 || pose >= gestureDuration) endpointChanges++;
        else {
          movingPixels++;
          if (groundTop !== null && y >= groundTop) {
            groundChanges++;
            for (let c = 0; c < 4; c++)
              groundMax[c] = Math.max(groundMax[c], Math.abs(p[i + c] - base[i + c]));
            if (groundSamples.length < 30)
              groundSamples.push({
                pose,
                x,
                y,
                before: Array.from(base.slice(i, i + 4)),
                after: Array.from(p.slice(i, i + 4)),
              });
          }
        }
      }
    }
  }
  return {
    size: 640,
    posesTested: poses.length,
    transparent,
    opaque,
    edgePixels,
    edgeVisiblePixels,
    edgeMaxAlpha,
    edgeSamples,
    movingPixels,
    endpointChanges,
    neutralRepeatChanges,
    channelMax,
    groundTop,
    groundChanges,
    groundMax,
    groundSamples,
    meta,
  };
}

const previewReady = ready
  .then(() => {
    replay.disabled = false;
    replay.onclick = play;
    pauseButton.onclick = pause;
    paint(-1);
    status.textContent = '点「再看一遍」，看看小花的新动作';
    return true;
  })
  .catch((error) => {
    document.body.classList.add('error');
    status.textContent = `素材暂时没准备好：${error.message}`;
    throw error;
  });
window.continuousPreview = {
  ready: previewReady,
  gestureDuration,
  play,
  pause,
  setGesture,
  exportPlant,
  exportScene,
  exportContact,
  qaReport,
  get state() {
    return { elapsed, playing };
  },
};
