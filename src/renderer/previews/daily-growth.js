import { ready as artReady, paint, gestureDurationMs } from '../../rendering/plant-renderer.js';
import { speciesList } from '../../data/species.js';

const DAY = 86400000,
  origin = Date.UTC(2026, 0, 1);
const species = speciesList.map((kind) => ({
  ...kind,
  bud: kind.stages[1],
  sprout: kind.stages[0],
}));
const gallery = document.querySelector('#gallery'),
  select = document.querySelector('#species'),
  daySlider = document.querySelector('#day'),
  hourSlider = document.querySelector('#hour'),
  status = document.querySelector('#status');
const today = document.querySelector('#today'),
  tomorrow = document.querySelector('#tomorrow'),
  playButton = document.querySelector('#play');
const requestedKind = new URLSearchParams(location.search).get('kind');
let selected = species.some((kind) => kind.id === requestedKind) ? requestedKind : species[0].id,
  day = 0,
  hour = 0,
  tiles = [],
  raf = 0,
  activeTile = null,
  started = 0,
  playing = false;

function kindOf(id = selected) {
  const kind = species.find((item) => item.id === id);
  if (!kind) throw Error('Unknown flower: ' + id);
  return kind;
}
function flowerAt(kind, age) {
  return {
    kind: kind.id,
    growth: Math.min(age, kind.days) * DAY,
    bloomed: age >= kind.days ? origin + kind.days * DAY : null,
    checked: origin + age * DAY,
    planted: origin,
    wilt: 0,
    dead: false,
  };
}
function phase(kind, age) {
  return kind.rootDays && age < kind.rootDays
    ? '扎根'
    : age < 0.4
      ? '破土'
      : age < kind.sprout
        ? '萌芽'
        : age < kind.bud
          ? '幼苗'
          : age < kind.days
            ? '花苞'
            : age < kind.days + 1
              ? '初开'
              : '盛开 · 第 ' + Math.floor(age - kind.days) + ' 天';
}
function canvasOf(width = 560, height = 720) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  return canvas;
}
function png(canvas) {
  return canvas.toDataURL('image/png').split(',')[1];
}
function draw(canvas, kind, age, progress = 0) {
  paint(canvas, flowerAt(kind, age), 'soil', 1, progress);
}
function currentAge() {
  return day + hour / 24;
}
function stop() {
  cancelAnimationFrame(raf);
  raf = 0;
  playing = false;
  if (activeTile) {
    draw(activeTile.canvas, kindOf(), activeTile.day);
    activeTile = null;
  }
  draw(today, kindOf(), currentAge());
  playButton.textContent = '让这一天的小花动一下';
}
function updateDetails() {
  const kind = kindOf(),
    age = currentAge();
  daySlider.max = String(kind.days + 6);
  daySlider.value = String(day);
  hourSlider.value = String(hour);
  document.querySelector('#age-label').textContent = '第 ' + day + ' 天 · ' + hour + ' 小时';
  document.querySelector('#hour-label').textContent = hour + ' 小时';
  document.querySelector('#detail-label').textContent = kind.name + ' · ' + phase(kind, age);
  document.querySelector('#today-label').textContent =
    '第 ' + day + ' 天' + (hour ? ' · ' + hour + ' 小时' : '');
  document.querySelector('#tomorrow-label').textContent =
    '24 小时后 · 第 ' + (day + 1) + ' 天' + (hour ? ' · ' + hour + ' 小时' : '');
  draw(today, kind, age);
  draw(tomorrow, kind, age + 1);
  for (const tile of tiles) tile.card.setAttribute('aria-pressed', String(tile.day === day));
}
function play(tile = null) {
  stop();
  activeTile = tile;
  playing = true;
  started = performance.now();
  playButton.textContent = '正在慢慢舒展……';
  status.textContent = '只动这一次，然后安静停下';
  const animate = (now) => {
    const progress = Math.min(1, (now - started) / gestureDurationMs),
      kind = kindOf();
    draw(today, kind, currentAge(), progress);
    if (activeTile) draw(activeTile.canvas, kind, activeTile.day, progress);
    if (progress < 1) {
      raf = requestAnimationFrame(animate);
      return;
    }
    stop();
    status.textContent = '动作结束了，可以继续慢慢看';
  };
  raf = requestAnimationFrame(animate);
}
function setAge(nextDay, nextHour = 0) {
  stop();
  day = Math.max(0, Math.min(kindOf().days + 6, Math.floor(Number(nextDay) || 0)));
  hour = Math.max(0, Math.min(23, Math.floor(Number(nextHour) || 0)));
  updateDetails();
  status.textContent = '同一绘图比例 · 茎叶局部生长，不放大整株';
}
function build() {
  gallery.replaceChildren();
  tiles = [];
  const kind = kindOf();
  for (let value = 0; value <= kind.days + 6; value++) {
    const card = document.createElement('button');
    card.type = 'button';
    card.className = 'day-card';
    card.setAttribute('aria-label', kind.name + '第 ' + value + ' 天，点击查看动作');
    const canvas = canvasOf();
    canvas.setAttribute('aria-hidden', 'true');
    draw(canvas, kind, value);
    const title = document.createElement('span');
    title.className = 'day-name';
    title.textContent = '第 ' + value + ' 天';
    const subtitle = document.createElement('span');
    subtitle.className = 'day-stage';
    subtitle.textContent = phase(kind, value);
    const tile = { card, canvas, day: value };
    card.append(canvas, title, subtitle);
    card.onclick = () => {
      setAge(value);
      play(tile);
    };
    gallery.append(card);
    tiles.push(tile);
  }
  updateDetails();
}
function setSpecies(id) {
  stop();
  kindOf(id);
  selected = id;
  day = 0;
  hour = 0;
  select.value = id;
  build();
  status.textContent = '一天一天对照；点击小花，才会播放动作';
  return true;
}
function text(ctx, value, x, y, size = 15, color = '#7d8c6d', align = 'center') {
  ctx.fillStyle = color;
  ctx.textAlign = align;
  ctx.font = size + 'px "PingFang SC",sans-serif';
  ctx.fillText(value, x, y);
}
function exportContact(id = selected) {
  const kind = kindOf(id),
    count = kind.days + 7,
    columns = 5,
    rows = Math.ceil(count / columns),
    cellW = 224,
    cellH = 306,
    width = columns * cellW + 64,
    height = rows * cellH + 152;
  const canvas = canvasOf(width, height),
    ctx = canvas.getContext('2d'),
    plant = canvasOf();
  ctx.fillStyle = '#f7f5ee';
  ctx.fillRect(0, 0, width, height);
  text(ctx, kind.english + '  /  每天长一点点', 32, 37, 12, '#94a180', 'left');
  text(ctx, kind.name + ' · 逐日生长对照', 32, 77, 26, '#424f40', 'left');
  text(
    ctx,
    '固定 560 × 720 画布与绘图比例 · 只长茎叶，不缩放整株 · 不改变真实存档',
    32,
    105,
    12,
    '#909981',
    'left',
  );
  for (let value = 0; value < count; value++) {
    const x = 32 + (value % columns) * cellW,
      y = 128 + Math.floor(value / columns) * cellH;
    ctx.fillStyle = '#fffdf8';
    ctx.beginPath();
    ctx.roundRect(x + 4, y, cellW - 8, cellH - 12, 12);
    ctx.fill();
    draw(plant, kind, value);
    ctx.drawImage(plant, x + (cellW - 168) / 2, y + 7, 168, 216);
    text(ctx, '第 ' + value + ' 天', x + cellW / 2, y + 246, 15, '#647857');
    text(ctx, phase(kind, value), x + cellW / 2, y + 269, 11, '#9aa48a');
  }
  return png(canvas);
}
function measure(data, width, height) {
  let left = width,
    top = height,
    right = -1,
    bottom = -1,
    visible = 0;
  for (let offset = 0; offset < data.length; offset += 4)
    if (data[offset + 3] > 16) {
      const pixel = offset / 4,
        x = pixel % width,
        y = Math.floor(pixel / width);
      left = Math.min(left, x);
      right = Math.max(right, x);
      top = Math.min(top, y);
      bottom = Math.max(bottom, y);
      visible++;
    }
  return {
    visible,
    bounds: visible
      ? { left, top, right, bottom, width: right - left + 1, height: bottom - top + 1 }
      : null,
  };
}
function compare(first, second) {
  let changedPixels = 0,
    visibleChangedPixels = 0,
    maxChannelDelta = 0,
    totalDelta = 0;
  for (let offset = 0; offset < first.length; offset += 4) {
    let delta = 0;
    for (let channel = 0; channel < 4; channel++) {
      const value = Math.abs(first[offset + channel] - second[offset + channel]);
      delta = Math.max(delta, value);
      totalDelta += value;
    }
    if (delta) {
      changedPixels++;
      if (Math.max(first[offset + 3], second[offset + 3]) > 16 && delta > 2) visibleChangedPixels++;
      maxChannelDelta = Math.max(maxChannelDelta, delta);
    }
  }
  return { changedPixels, visibleChangedPixels, maxChannelDelta, totalDelta };
}
function qaSpecies(id = selected) {
  const kind = kindOf(id),
    canvas = canvasOf(),
    ctx = canvas.getContext('2d', { willReadFrequently: true }),
    small = canvasOf(160, 206),
    sc = small.getContext('2d', { willReadFrequently: true }),
    days = [];
  let previous = null,
    previousSmall = null;
  for (let value = 0; value <= kind.days + 6; value++) {
    draw(canvas, kind, value);
    sc.clearRect(0, 0, 160, 206);
    sc.drawImage(canvas, 0, 0, 160, 206);
    const data = ctx.getImageData(0, 0, 560, 720).data,
      desktop = sc.getImageData(0, 0, 160, 206).data;
    days.push({
      day: value,
      phase: phase(kind, value),
      full: measure(data, 560, 720),
      desktop: measure(desktop, 160, 206),
      differenceFromYesterday: previous
        ? { full: compare(previous, data), desktop: compare(previousSmall, desktop) }
        : null,
    });
    previous = data;
    previousSmall = desktop;
  }
  return {
    kind: id,
    name: kind.name,
    budDay: kind.bud,
    bloomDay: kind.days,
    canvas: { width: 560, height: 720 },
    desktop: { width: 160, height: 206 },
    days,
  };
}
const ready = artReady
  .then(() => {
    for (const kind of species) {
      const option = document.createElement('option');
      option.value = kind.id;
      option.textContent = kind.name;
      select.append(option);
    }
    select.value = selected;
    select.disabled = false;
    daySlider.disabled = false;
    hourSlider.disabled = false;
    playButton.disabled = false;
    select.onchange = () => setSpecies(select.value);
    daySlider.oninput = () => setAge(daySlider.value, hour);
    hourSlider.oninput = () => setAge(day, hourSlider.value);
    playButton.onclick = () => play();
    build();
    status.textContent = '一天一天对照；点击小花，才会播放动作';
    return true;
  })
  .catch((error) => {
    status.textContent = '小花暂时未准备好';
    const warning = document.createElement('p');
    warning.className = 'load-error';
    warning.textContent = error.message;
    gallery.replaceChildren(warning);
    throw error;
  });
window.addEventListener('pagehide', () => {
  cancelAnimationFrame(raf);
});
window.growthPreview = {
  ready,
  species,
  setSpecies,
  setAge,
  play,
  exportContact,
  qaSpecies,
  get state() {
    return { selected, day, hour, playing, gestureDurationMs, cardCount: tiles.length };
  },
};
