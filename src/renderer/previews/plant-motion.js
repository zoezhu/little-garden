import {
  species,
  stages,
  assets,
  ready,
  frame,
  renderOverlay,
} from '../../rendering/plant-mesh-renderer.js';
import { GESTURE_DURATION } from '../../rendering/gesture-poses.js';
import { bubbleCopyFor } from '../../data/bubble-copy.js';
import artwork from '../../data/artwork.json' with { type: 'json' };
import { artworkURL } from '../../rendering/artwork-url.js';
import { gestureAt } from './preview-timing.js';
import { previewStages, previewStageLabel, previewStageNote } from './plant-preview-stages.js';

const labels = { seedling: '幼苗', bud: '花苞', bloom: '盛开' };
const duration = 13,
  gestureDuration = GESTURE_DURATION;
const gallery = document.querySelector('#gallery'),
  status = document.querySelector('#status'),
  pauseButton = document.querySelector('#pause'),
  speciesSelect = document.querySelector('#species');
const videoPanel = document.querySelector('#overview-player'),
  overviewVideo = document.querySelector('#overview-video');
let overviewVideoAvailable = false;
let videoRequest = 0;
let selected = species[0]?.id,
  overview = false,
  large = false,
  tiles = [],
  playing = false,
  elapsed = duration,
  startedAt = 0,
  raf = 0;

function drawPlant(canvas, kind, stage, seconds) {
  const ctx = canvas.getContext('2d');
  ctx.resetTransform();
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  // frame() owns a shared render surface. Consume it before asking for another.
  ctx.drawImage(frame(kind, stage, seconds), 0, 0, canvas.width, canvas.height);
}
function paint(seconds = -1, speaking = false) {
  gallery.classList.toggle('speaking', speaking);
  for (const tile of tiles)
    if (tile.lastSeconds !== seconds) {
      drawPlant(tile.canvas, tile.kind, tile.stage, seconds);
      tile.lastSeconds = seconds;
    }
}
function description(seconds) {
  if (seconds < 1) return '气泡先出现，等你看过来';
  if (seconds < 1 + gestureDuration) return '花与叶慢慢舒展，再缓缓落下';
  if (seconds < 7) return '保持展开';
  if (seconds < 7 + gestureDuration) return '再慢慢舒展一次';
  if (seconds < duration) return '慢慢回到安静';
  return '这一轮结束了，不会自动循环';
}
function positionNotes() {
  for (const tile of tiles) {
    const scene = tile.canvas.parentElement,
      size = tile.canvas.getBoundingClientRect().height,
      bottom = parseFloat(getComputedStyle(scene).paddingBottom) || 0;
    const visibleTop = ((assets[tile.kind][tile.stage].box?.t || 0) / 1000) * size;
    tile.note.style.top =
      Math.max(8, scene.clientHeight - bottom - size + visibleTop - tile.note.offsetHeight - 11) +
      'px';
  }
}
function build() {
  gallery.replaceChildren();
  tiles = [];
  for (const kind of overview ? species : species.filter((item) => item.id === selected))
    for (const { key: stage, label: stageLabel } of previewStages(kind.id)) {
      const card = document.createElement('article');
      card.className = 'plant-card';
      const heading = document.createElement('h2');
      heading.className = 'stage-label';
      heading.textContent = stageLabel;
      const scene = document.createElement('div');
      scene.className = 'scene';
      const note = document.createElement('p');
      note.className = 'note';
      note.textContent = previewStageNote(kind.id, stage);
      const canvas = document.createElement('canvas');
      canvas.width = 480;
      canvas.height = 480;
      canvas.setAttribute('aria-label', kind.name + ' · ' + stageLabel);
      scene.append(note, canvas);
      const name = document.createElement('h3');
      name.className = 'plant-name';
      name.textContent = kind.name;
      const size = document.createElement('p');
      size.className = 'plant-size';
      size.textContent = large ? '放大看' : '桌面大小 · 160 px';
      card.append(heading, scene, name, size);
      gallery.append(card);
      tiles.push({ canvas, note, kind: kind.id, stage });
    }
  document.body.classList.toggle('overview', overview);
  document.body.classList.toggle('large', large);
  document.querySelector('#overview').setAttribute('aria-pressed', String(overview));
  speciesSelect.value = selected;
  requestAnimationFrame(positionNotes);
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
function stopOverviewVideo() {
  overviewVideo.pause();
  videoPanel.hidden = true;
  gallery.hidden = false;
  document.querySelector('#size').disabled = false;
}
async function enableOverviewVideo(available) {
  const request = ++videoRequest;
  overviewVideoAvailable = false;
  document.querySelector('#flower-video')?.setAttribute('disabled', '');
  if (!available) {
    stopOverviewVideo();
    overviewVideo.removeAttribute('src');
    overviewVideo.load();
    return false;
  }
  try {
    const url = await artworkURL(artwork.overviewVideo);
    if (request !== videoRequest) return false;
    overviewVideo.src = url;
    overviewVideoAvailable = true;
    document.querySelector('#flower-video')?.removeAttribute('disabled');
    return true;
  } catch (error) {
    if (request === videoRequest) {
      stopOverviewVideo();
      console.warn(
        'Overview video unavailable; individual flower previews remain available.',
        error,
      );
    }
    return false;
  }
}
function play() {
  cancelAnimationFrame(raf);
  raf = 0;
  if (overview) {
    playing = false;
    elapsed = duration;
    pauseButton.disabled = true;
    pauseButton.textContent = '暂停';
    stopOverviewVideo();
    paint(-1, false);
    status.textContent = '全部植物的生长形态；选择一种可以仔细看看';
    return;
  }
  stopOverviewVideo();
  if (previewStages(selected).every(({ key }) => assets[selected][key].static)) {
    playing = false;
    elapsed = duration;
    pauseButton.disabled = true;
    pauseButton.textContent = '暂停';
    paint(-1, true);
    status.textContent = '从破土到成熟，看看每一步的变化';
    return;
  }
  elapsed = 0;
  startedAt = performance.now();
  playing = true;
  pauseButton.disabled = false;
  pauseButton.textContent = '暂停';
  tick(startedAt);
}
function playOverviewVideo() {
  if (!overviewVideoAvailable) return;
  cancelAnimationFrame(raf);
  raf = 0;
  playing = false;
  overview = true;
  document.querySelector('#overview').setAttribute('aria-pressed', 'true');
  gallery.hidden = true;
  videoPanel.hidden = false;
  document.querySelector('#size').disabled = true;
  overviewVideo.currentTime = 0;
  overviewVideo.play().catch(() => {
    status.textContent = '花卉动作视频暂时无法播放';
  });
}
function pause() {
  if (overview && !videoPanel.hidden) {
    if (overviewVideo.paused) overviewVideo.play();
    else overviewVideo.pause();
    return;
  }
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
function setGesture(seconds = -1, { speaking = false } = {}) {
  playing = false;
  cancelAnimationFrame(raf);
  raf = 0;
  elapsed = duration;
  pauseButton.disabled = true;
  pauseButton.textContent = '暂停';
  paint(seconds, speaking);
  status.textContent = seconds < 0 ? '静态形态' : '动作定格';
}
function setSpecies(id) {
  if (!species.some((item) => item.id === id)) throw Error('Unknown flower: ' + id);
  stopOverviewVideo();
  selected = id;
  overview = false;
  build();
  setGesture();
}
function setView(view) {
  stopOverviewVideo();
  overview = view === 'overview';
  build();
  setGesture();
}
function canvasOf(width, height = width) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  return canvas;
}
function png(canvas) {
  return canvas.toDataURL('image/png').split(',')[1];
}
function label(ctx, value, x, y, size = 15, color = '#7d8c6d', align = 'center') {
  ctx.fillStyle = color;
  ctx.textAlign = align;
  ctx.font = size + 'px "PingFang SC", sans-serif';
  ctx.fillText(value, x, y);
}
const exportCanvas = canvasOf(480);
function exportPlant(kind, stage, seconds, size = 480) {
  if (exportCanvas.width !== size) {
    exportCanvas.width = size;
    exportCanvas.height = size;
  }
  drawPlant(exportCanvas, kind, stage, seconds);
  return png(exportCanvas);
}
function exportOverlay(kind, stage) {
  const canvas = canvasOf(1000),
    ctx = canvas.getContext('2d');
  renderOverlay(ctx, kind, stage);
  ctx.globalCompositeOperation = 'destination-over';
  ctx.fillStyle = '#f7f5ed';
  ctx.fillRect(0, 0, 1000, 1000);
  return png(canvas);
}
function qaAsset(kind, stage, { size = 160, poseCount = 37 } = {}) {
  const canvas = canvasOf(size),
    ctx = canvas.getContext('2d', { willReadFrequently: true }),
    asset = assets[kind][stage];
  const snapshot = (seconds) => {
    drawPlant(canvas, kind, stage, seconds);
    return ctx.getImageData(0, 0, size, size).data;
  };
  const base = snapshot(-1),
    repeat = snapshot(-1),
    groundTop = Number.isFinite(asset.rootY)
      ? Math.ceil((asset.rootY / (asset.height || 1000)) * size)
      : null;
  const report = {
    kind,
    stage,
    size,
    posesTested: poseCount + 1,
    transparent: 0,
    opaque: 0,
    edgePixels: 0,
    edgeVisiblePixels: 0,
    edgeMaxAlpha: 0,
    movingPixels: 0,
    endpointChanges: 0,
    neutralRepeatChanges: 0,
    groundTop,
    groundChanges: 0,
    groundMax: [0, 0, 0, 0],
    groundSamples: [],
  };
  for (let i = 0; i < base.length; i++) {
    if (base[i] !== repeat[i]) report.neutralRepeatChanges++;
    if (i % 4 === 3) {
      if (!base[i]) report.transparent++;
      if (base[i] > 16) report.opaque++;
    }
  }
  const poses = [
    ...Array.from({ length: poseCount }, (_, index) => (index / (poseCount - 1)) * gestureDuration),
    gestureDuration + 0.5,
  ];
  for (const seconds of poses) {
    const data = snapshot(seconds);
    for (let i = 0; i < data.length; i += 4) {
      const pixel = i / 4,
        x = pixel % size,
        y = Math.floor(pixel / size),
        alpha = data[i + 3];
      if (alpha && (x === 0 || y === 0 || x === size - 1 || y === size - 1)) {
        report.edgePixels++;
        report.edgeMaxAlpha = Math.max(report.edgeMaxAlpha, alpha);
        if (alpha > 16) report.edgeVisiblePixels++;
      }
      if ([0, 1, 2, 3].some((channel) => data[i + channel] !== base[i + channel])) {
        if (seconds === 0 || seconds >= gestureDuration) report.endpointChanges++;
        else {
          report.movingPixels++;
          if (groundTop !== null && y >= groundTop) {
            report.groundChanges++;
            for (let c = 0; c < 4; c++)
              report.groundMax[c] = Math.max(
                report.groundMax[c],
                Math.abs(data[i + c] - base[i + c]),
              );
            if (report.groundSamples.length < 12)
              report.groundSamples.push({
                seconds,
                x,
                y,
                before: Array.from(base.slice(i, i + 4)),
                after: Array.from(data.slice(i, i + 4)),
              });
          }
        }
      }
    }
  }
  return report;
}
async function qaApprovedCosmos() {
  const approved = await import('../../rendering/cosmos-bloom-renderer.js');
  await approved.ready;
  const organic = canvasOf(1000),
    reference = canvasOf(1000),
    oc = organic.getContext('2d', { willReadFrequently: true }),
    rc = reference.getContext('2d', { willReadFrequently: true }),
    reports = [];
  for (const seconds of [0, 0.8, 1.6, 2.114685314685315, 3.5, gestureDuration]) {
    drawPlant(organic, 'cosmos', 'bloom', seconds);
    const actual = oc.getImageData(0, 0, 1000, 1000).data;
    approved.render(rc, seconds, { width: 1000, height: 1000 });
    const expected = rc.getImageData(0, 0, 1000, 1000).data;
    let changedPixels = 0,
      maxChannelDelta = 0;
    for (let offset = 0; offset < actual.length; offset += 4) {
      let changed = false;
      for (let channel = 0; channel < 4; channel++) {
        const delta = Math.abs(actual[offset + channel] - expected[offset + channel]);
        if (delta) changed = true;
        maxChannelDelta = Math.max(maxChannelDelta, delta);
      }
      if (changed) changedPixels++;
    }
    reports.push({ seconds, changedPixels, maxChannelDelta });
  }
  return {
    width: 1000,
    height: 1000,
    poses: reports.length,
    totalChangedPixels: reports.reduce((sum, report) => sum + report.changedPixels, 0),
    reports,
  };
}
function performanceReport({ samples = 20 } = {}) {
  const summarize = (values) => {
    const sorted = [...values].sort((a, b) => a - b);
    return {
      samples: values.length,
      averageMs: values.reduce((sum, value) => sum + value, 0) / values.length,
      p95Ms: sorted[Math.floor((sorted.length - 1) * 0.95)],
      maxMs: sorted.at(-1),
    };
  };
  const canvases = Array.from(
      { length: Math.max(...species.map((kind) => previewStages(kind.id).length)) },
      () => canvasOf(480),
    ),
    reports = [];
  for (const kind of species) {
    const values = [];
    for (let index = 0; index < samples; index++) {
      const seconds = 0.61 + (index / (samples - 1)) * 2.57,
        start = performance.now();
      for (const [index, stage] of previewStages(kind.id).entries())
        drawPlant(canvases[index], kind.id, stage.key, seconds);
      values.push(performance.now() - start);
    }
    reports.push({ kind: kind.id, ...summarize(values) });
  }
  const overviewTimes = [];
  for (let index = 0; index < 6; index++) {
    const start = performance.now();
    for (const kind of species)
      for (const stage of previewStages(kind.id))
        drawPlant(canvases[0], kind.id, stage.key, 0.73 + index * 0.43);
    overviewTimes.push(performance.now() - start);
  }
  return {
    method:
      'Synchronous shared GPU render plus immediate 480 px Canvas copy; different seconds each sample, all authored stages per species.',
    targetFrameMs: 1000 / 30,
    species: reports,
    overview: summarize(overviewTimes),
  };
}
function exportContact(kind) {
  const plan = previewStages(kind),
    canvas = canvasOf(1440, 130 + plan.length * 330),
    ctx = canvas.getContext('2d'),
    scratch = canvasOf(1000),
    name = species.find((item) => item.id === kind)?.name || kind;
  ctx.fillStyle = '#f7f5ed';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  label(ctx, name + ' · 生长形态与动作', 720, 44, 28, '#424f40');
  label(ctx, '每组左浅底、右深底；静止 / 2.1 秒 / 3.5 秒', 720, 78, 15);
  for (const [row, { key: stage, label: stageLabel }] of plan.entries())
    for (const [column, seconds] of [-1, 2.1, 3.5].entries()) {
      drawPlant(scratch, kind, stage, seconds);
      const x = column * 480,
        y = 110 + row * 330;
      for (let bg = 0; bg < 2; bg++) {
        const left = x + 12 + bg * 232;
        ctx.fillStyle = bg ? '#243127' : '#fffdf7';
        ctx.fillRect(left, y, 222, 265);
        ctx.drawImage(scratch, left + 1, y + 20, 220, 220);
      }
      label(
        ctx,
        stageLabel + ' · ' + (seconds < 0 ? '静止' : seconds.toFixed(1) + ' s'),
        x + 240,
        y + 295,
        15,
      );
    }
  return png(canvas);
}
function jointsFor(kind, stage) {
  const asset = assets[kind][stage],
    values = asset.joints || asset.rig?.branches || [];
  const joints = values
    .map((joint, index) => ({
      name: joint.name || joint.id || '连接 ' + (index + 1),
      x: joint.x ?? joint.root?.[0] ?? (Array.isArray(joint) ? joint[0] : undefined),
      y: joint.y ?? joint.root?.[1] ?? (Array.isArray(joint) ? joint[1] : undefined),
    }))
    .filter((joint) => Number.isFinite(joint.x) && Number.isFinite(joint.y));
  if (joints.length) return joints;
  const box = asset.box || {},
    left = box.l ?? box.x ?? 400,
    right = box.r ?? left + (box.width ?? box.w ?? 200);
  return [{ name: '根部附近', x: (left + right) / 2, y: (asset.rootY || 840) - 20 }];
}
function exportJoints(kind, stage) {
  const joints = jointsFor(kind, stage),
    canvas = canvasOf(1440, 110 + joints.length * 270),
    ctx = canvas.getContext('2d'),
    scratch = canvasOf(1000),
    name = species.find((item) => item.id === kind)?.name || kind;
  ctx.fillStyle = '#f7f5ed';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  label(
    ctx,
    name + ' · ' + previewStageLabel(kind, stage) + ' · 连接处局部',
    720,
    40,
    26,
    '#424f40',
  );
  label(ctx, '真实 1000 px 渲染，局部放大 3 倍；左浅底、右深底', 720, 76, 15);
  for (const [column, seconds] of [-1, 2.1, 3.5].entries()) {
    drawPlant(scratch, kind, stage, seconds);
    for (const [row, joint] of joints.entries()) {
      const x = column * 480,
        y = 100 + row * 270,
        left = Math.max(0, Math.min(926, joint.x - 37)),
        top = Math.max(0, Math.min(926, joint.y - 37));
      for (let bg = 0; bg < 2; bg++) {
        const dx = x + 12 + bg * 232;
        ctx.fillStyle = bg ? '#243127' : '#fffdf7';
        ctx.fillRect(dx, y, 222, 222);
        ctx.drawImage(scratch, left, top, 74, 74, dx, y, 222, 222);
      }
      label(
        ctx,
        joint.name + ' · ' + (seconds < 0 ? '静止' : seconds.toFixed(1) + ' s'),
        x + 240,
        y + 248,
        15,
      );
    }
  }
  return png(canvas);
}
function bubble(ctx, cx, cy, content) {
  ctx.font = '12px "PingFang SC",sans-serif';
  const lines = [];
  let remaining = content;
  while (ctx.measureText(remaining).width > 176) {
    let end = 1;
    while (end < remaining.length && ctx.measureText(remaining.slice(0, end + 1)).width <= 176)
      end++;
    const pause =
      [...remaining.slice(0, end)].findLastIndex((char) => /[，、；。！？]/u.test(char)) + 1;
    if (pause >= end * 0.35) end = pause;
    while (end > 1 && /[，、；。！？]/u.test(remaining[end])) end--;
    lines.push(remaining.slice(0, end));
    remaining = remaining.slice(end);
  }
  if (remaining) lines.push(remaining);
  const width = Math.min(198, Math.max(...lines.map((text) => ctx.measureText(text).width)) + 22),
    height = lines.length * 18 + 11;
  ctx.fillStyle = '#fffdf7';
  ctx.strokeStyle = '#dfe4d5';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.roundRect(cx - width / 2, cy - height, width, height, 10);
  ctx.fill();
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(cx - 4, cy);
  ctx.lineTo(cx, cy + 4);
  ctx.lineTo(cx + 4, cy);
  ctx.fill();
  ctx.stroke();
  lines.forEach((text, index) =>
    label(ctx, text, cx, cy - height + 19 + index * 18, 12, '#829173'),
  );
}
const motionSpecies = species.filter((kind) => previewStages(kind.id).length === stages.length);
const sceneCanvas = canvasOf(100 + 210 * motionSpecies.length, 1120),
  sceneScratch = canvasOf(1000);
// Export scripts supply their versioned frame directory; the interactive preview
// renders directly and does not depend on generated QA files.
const savedFramesRoot = new URLSearchParams(location.search).get('framesRoot');
let idleSavedImages = null;
async function savedImages(index) {
  if (!savedFramesRoot) throw Error('Saved overview frames require a framesRoot export URL');
  if (index === 0 && idleSavedImages) return idleSavedImages;
  const images = await Promise.all(
    stages.flatMap((stage) =>
      motionSpecies.map(async (kind) => {
        const image = new Image();
        await new Promise((resolve, reject) => {
          image.onload = resolve;
          image.onerror = () =>
            reject(Error('Missing saved overview frame: ' + kind.id + '/' + stage + '/' + index));
          image.src = new URL(
            kind.id + '-' + stage + '/' + String(index).padStart(3, '0') + '.png',
            savedFramesRoot,
          ).href;
        });
        return image;
      }),
    ),
  );
  if (index === 0) idleSavedImages = images;
  return images;
}
async function exportScene(time, { savedFrame = null } = {}) {
  const ctx = sceneCanvas.getContext('2d'),
    seconds = gestureAt(time),
    speaking = time >= 0 && time < duration,
    images = Number.isInteger(savedFrame) ? await savedImages(savedFrame) : null;
  ctx.fillStyle = '#f7f5ed';
  ctx.fillRect(0, 0, sceneCanvas.width, sceneCanvas.height);
  label(ctx, '花与叶，慢慢舒展', sceneCanvas.width / 2, 48, 31, '#424f40');
  label(
    ctx,
    `${motionSpecies.length} 种花 · 三个生长阶段 · ${description(time)}`,
    sceneCanvas.width / 2,
    86,
    16,
  );
  for (const [column, kind] of motionSpecies.entries())
    label(ctx, kind.name, 155 + column * 210, 133, 17, '#536248');
  for (const [row, stage] of stages.entries())
    for (const [column, kind] of motionSpecies.entries()) {
      const center = 155 + column * 210,
        y = 165 + row * 285;
      if (column === 0) label(ctx, labels[stage], 30, y + 150, 15, '#8c987d');
      if (images)
        ctx.drawImage(images[row * motionSpecies.length + column], center - 80, y + 65, 160, 160);
      else {
        drawPlant(sceneScratch, kind.id, stage, seconds);
        ctx.drawImage(sceneScratch, center - 80, y + 65, 160, 160);
      }
      if (speaking) {
        const visibleTop = ((assets[kind.id][stage].box?.t || 0) / 1000) * 160;
        bubble(ctx, center, y + 65 + visibleTop - 13, bubbleCopyFor(kind.id).preview[stage]);
      }
      if (column < motionSpecies.length - 1) {
        ctx.strokeStyle = '#e8e8de';
        ctx.beginPath();
        ctx.moveTo(center + 105, y + 65);
        ctx.lineTo(center + 105, y + 225);
        ctx.stroke();
      }
    }
  label(
    ctx,
    '气泡先出现，1 秒后动作；第 7 秒再动一次。根部与泥土保持安静。',
    sceneCanvas.width / 2,
    1080,
    15,
    '#939c84',
  );
  return png(sceneCanvas);
}

const previewReady = ready
  .then(async () => {
    await enableOverviewVideo(new URLSearchParams(location.search).get('overviewVideo') === '1');
    for (const kind of species) {
      const option = document.createElement('option');
      option.value = kind.id;
      option.textContent = kind.name;
      speciesSelect.append(option);
    }
    speciesSelect.disabled = false;
    speciesSelect.onchange = () => {
      setSpecies(speciesSelect.value);
      play();
    };
    document.querySelector('#replay').disabled = false;
    document.querySelector('#replay').onclick = () =>
      videoPanel.hidden ? play() : playOverviewVideo();
    document.querySelector('#flower-video').onclick = playOverviewVideo;
    pauseButton.onclick = pause;
    document.querySelector('#overview').onclick = () => {
      setView(overview ? 'species' : 'overview');
      play();
    };
    document.querySelector('#size').onclick = () => {
      large = !large;
      document.querySelector('#size').setAttribute('aria-pressed', String(large));
      document.querySelector('#size').textContent = large ? '实际大小' : '放大看';
      build();
      paint(gestureAt(elapsed), elapsed < duration);
    };
    build();
    paint(-1);
    status.textContent = '选一种植物，看看它的成长';
    return true;
  })
  .catch((error) => {
    status.textContent = '素材暂时未准备好';
    const warning = document.createElement('p');
    warning.className = 'load-error';
    warning.textContent = error.message;
    gallery.replaceChildren(warning);
    throw error;
  });
window.addEventListener('resize', positionNotes);
overviewVideo.addEventListener('play', () => {
  pauseButton.disabled = false;
  pauseButton.textContent = '暂停';
  status.textContent = '总览视频 · 花与叶慢慢舒展';
});
overviewVideo.addEventListener('pause', () => {
  pauseButton.textContent = '继续';
  if (overviewVideo.ended) {
    pauseButton.disabled = true;
    pauseButton.textContent = '暂停';
    status.textContent = '这一轮结束了，不会自动循环';
  } else if (!videoPanel.hidden) status.textContent = '已暂停，可以慢慢看';
});
overviewVideo.addEventListener('ended', () => {
  pauseButton.disabled = true;
  pauseButton.textContent = '暂停';
  status.textContent = '这一轮结束了，不会自动循环';
});
window.organicPreview = {
  ready: previewReady,
  species,
  stages,
  stagesFor: previewStages,
  gestureDuration,
  play,
  pause,
  setSpecies,
  setView,
  setGesture,
  enableOverviewVideo,
  exportPlant,
  exportOverlay,
  qaAsset,
  qaApprovedCosmos,
  performanceReport,
  exportContact,
  exportJoints,
  exportScene,
  get state() {
    return {
      selected,
      overview,
      large,
      playing,
      elapsed,
      overviewVideoAvailable,
      overviewVideoPlaying: !videoPanel.hidden && !overviewVideo.paused,
    };
  },
};
