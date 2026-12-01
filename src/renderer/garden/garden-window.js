import { ready, paint } from '../../rendering/plant-renderer.js';
import { clusterAspect } from '../../rendering/co-planting-renderer.js';
import { speciesList } from '../../data/species.js';
import { paintPixelFlower } from './pixel-flowers.js';
import { createFlowerBook } from './flower-book-view.js';
import { dailyIntroduction } from './species-details.js';
import { createTransparencyControl, transparencyLabel } from './transparency-control.js';
import { createCoPlantingView } from './co-planting-view.js';
import { paintCoPlantingPreview, paintCoPlantingMember } from './co-planting-art.js';
import { createCoPlantingSpacingControl, spacingConfig } from './co-planting-spacing-control.js';
const speciesById = new Map(speciesList.map((kind) => [kind.id, kind])),
  DAY = 86400000;
const $ = (s) => document.querySelector(s),
  api = window.bloom,
  preview = $('#preview');
let state,
  selected = speciesList[0].id,
  selectedPot = 'soil';
let page = 'status',
  adding = false,
  planting = false,
  switchingFlower = false,
  namingSaving = false,
  changingCluster = false;
let endingBusy = false,
  farewellTarget = null;
let shownView,
  layoutFrame,
  lastLayoutRequest = '';
const vacationDrafts = new Map();
const nameDrafts = new Map();
const transparencyControl = createTransparencyControl({
  getState: () => state,
  isSwitching: () => switchingFlower || changingCluster,
  save: (values) => call('settings-save', values),
  onChange: renderTransparency,
});
let initialized = false,
  initialBroadcast,
  pendingOpen;
// Read the garden while the artwork decodes, retaining any newer broadcasts.
api.listen((next) => {
  if (initialized) render(next);
  else initialBroadcast = next;
});
const initialStateRequest = call('state');
const flowerBook = createFlowerBook($('#flower-book'), () => {
  $('main').scrollTop = 0;
  lastLayoutRequest = '';
  fitWindowToPage();
});
const spacingControl = createCoPlantingSpacingControl({
  getState: () => state,
  isBusy: () => switchingFlower || namingSaving || endingBusy || changingCluster,
  save: (values) => call('cluster-spacing', values),
  onChange: () => coPlanting.renderSpacing(state?.cluster, spacingControl.value),
});
const coPlanting = createCoPlantingView($('#co-planting'), {
  speciesById,
  paint: paintCoPlantingPreview,
  paintMember: paintCoPlantingMember,
  aspect: clusterAspect,
  split: splitCoPlanting,
  swap: swapCoPlanting,
  spacingConfig,
  updateSpacing: (value, immediate) => spacingControl.update(value, immediate),
});
const flowers = () => state?.flowers || (state?.flower ? [state.flower] : []);
const canPlant = () =>
  state?.canPlant ?? (state?.plantingUnitCount ?? flowers().length) < (state?.maxFlowers || 3);
function fitWindowToPage() {
  if (layoutFrame) return;
  layoutFrame = requestAnimationFrame(() => {
    layoutFrame = 0;
    if (!state) return;
    const view = page === 'book' ? 'book' : adding || !state.flower ? 'planting' : page,
      main = $('main');
    let height = 0;
    if (view !== 'status') {
      // scrollHeight never shrinks below the current viewport. Measure the actual
      // visible sections so a short tab can shrink after visiting a long one.
      const top = main.getBoundingClientRect().top;
      for (const child of main.children) {
        const style = getComputedStyle(child);
        if (style.display === 'none') continue;
        height = Math.max(
          height,
          child.getBoundingClientRect().bottom -
            top +
            main.scrollTop +
            (parseFloat(style.marginBottom) || 0),
        );
      }
      height = Math.ceil(
        $('header').getBoundingClientRect().height +
          height +
          (parseFloat(getComputedStyle(main).paddingBottom) || 0),
      );
    }
    const key = view + ':' + height;
    if (key === lastLayoutRequest) return;
    lastLayoutRequest = key;
    api.call('settings-layout', { page: view, height }).catch((error) => {
      lastLayoutRequest = '';
      console.warn('Could not fit the settings window', error);
    });
  });
}
const contentSizeObserver = new ResizeObserver(fitWindowToPage);
contentSizeObserver.observe($('main'));
for (const section of $('main').children) contentSizeObserver.observe(section);
document.fonts.ready.then(fitWindowToPage);
function showPage(next = page) {
  page = state?.flower || next === 'book' ? next : 'status';
  const hasFlower = !!state?.flower,
    choosingPlant = page !== 'book' && (adding || !hasFlower);
  $('#flower-book').hidden = page !== 'book';
  $('.hero').hidden = choosingPlant || page !== 'status';
  $('#planting').hidden = !choosingPlant;
  $('#plant-action').hidden = !choosingPlant;
  $('#pot-section').hidden = !choosingPlant && page !== 'settings';
  $('#living').hidden = choosingPlant || page !== 'settings';
  $('#settings-flower-section').hidden = choosingPlant || page !== 'settings';
  $('#co-planting').hidden = choosingPlant || page !== 'settings';
  $('#app-settings').hidden = choosingPlant || page !== 'settings';
  $('#ending').hidden = choosingPlant || page !== 'ending';
  $('#clock').hidden = adding || !state?.clockQuestion || page !== 'status';
  $('#cancel-plant').hidden = !adding;
  $('#add-flower').hidden = !hasFlower || adding || page !== 'status';
  $('#add-flower').disabled = !canPlant();
  const capacityNote = `最多养 ${state?.maxFlowers || 3} 株，合栽花丛算 1 株`;
  $('#add-flower').title = canPlant() ? '再种一棵 · ' + capacityNote : capacityNote;
  $('#planting-capacity-note').textContent =
    `${capacityNote}。当前占 ${state?.plantingUnitCount ?? flowers().length} 个名额。`;
  $('#flower-switcher').hidden = adding || page !== 'status' || flowers().length < 2;
  document.querySelectorAll('[data-page]').forEach((b) => {
    b.hidden = !['status', 'book'].includes(b.dataset.page) && (choosingPlant || !hasFlower);
    b.setAttribute('aria-pressed', String(b.dataset.page === page));
  });
  const view = choosingPlant ? 'planting' : page;
  if (view !== shownView) {
    $('main').scrollTop = 0;
    shownView = view;
    lastLayoutRequest = '';
  }
  fitWindowToPage();
}
document.querySelectorAll('[data-page]').forEach(
  (b) =>
    (b.onclick = () => {
      adding = false;
      $('#message').textContent = '';
      page = b.dataset.page;
      if (page === 'book') flowerBook.reset();
      $('main').scrollTop = 0;
      lastLayoutRequest = '';
      render(state);
    }),
);
function handleSettingsOpened(intent) {
  if (!initialized) {
    pendingOpen = intent ?? {};
    return;
  }
  if (intent?.section === 'co-planting' && intent.action === 'reorder' && state?.cluster) {
    adding = false;
    showPage('settings');
    coPlanting.openReorder();
    requestAnimationFrame(() => $('#co-planting').scrollIntoView({ block: 'start' }));
    return;
  }
  if (state && !adding) {
    renderSpeciesDetails();
    showPage('status');
  }
}
api.opened(handleSettingsOpened);
document.addEventListener('keydown', (event) => {
  if (page === 'settings' && !adding) coPlanting.handleKeydown(event);
});
// Reopening or waking a window refreshes the local day's text immediately.
window.addEventListener('focus', renderSpeciesDetails);
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) renderSpeciesDetails();
});
const pots = {
  soil: '一小块土',
  clay: '素烧陶盆',
  cream: '白色陶盆',
  black: '磨砂黑盆',
  enamel: '搪瓷杯',
  pixel: '像素花盆',
};
const previewSource = document.createElement('canvas');
previewSource.width = 420;
previewSource.height = 520;
const previewScales = new Map();
$('#pots').innerHTML = Object.entries(pots)
  .map(([k, v]) => '<button data-pot="' + k + '">' + v + '</button>')
  .join('');
for (const id of ['quietStart', 'quietEnd'])
  for (let hour = 0; hour < 24; hour++)
    $('#' + id).add(new Option(String(hour).padStart(2, '0') + ':00', String(hour)));
await ready;
function maturePreview(kind) {
  const now = Date.now();
  return {
    kind: kind.id,
    growth: kind.days * DAY,
    planted: now - (kind.days + 6) * DAY,
    bloomed: now - 6 * DAY,
    checked: now,
    wilt: 0,
    dead: false,
  };
}
function paintedBounds(canvas) {
  const { width, height } = canvas,
    pixels = canvas.getContext('2d').getImageData(0, 0, width, height).data;
  let left = width,
    top = height,
    right = -1,
    bottom = -1;
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++)
      if (pixels[(y * width + x) * 4 + 3] > 12) {
        left = Math.min(left, x);
        right = Math.max(right, x);
        top = Math.min(top, y);
        bottom = Math.max(bottom, y);
      }
  return right < left ? null : { left, top, width: right - left + 1, height: bottom - top + 1 };
}
function buildSpeciesPicker() {
  const picker = $('.species');
  picker.replaceChildren();
  for (const kind of speciesList) {
    const button = document.createElement('button');
    button.type = 'button';
    button.dataset.kind = kind.id;
    button.setAttribute(
      'aria-label',
      [
        kind.name,
        kind.botany.genus,
        kind.botany.taxon,
        kind.botany.habitat,
        kind.origin,
        '约 ' + kind.days + ' 天开花',
      ].join('，'),
    );
    const canvas = document.createElement('canvas');
    canvas.className = 'species-art';
    canvas.width = 144;
    canvas.height = 160;
    canvas.setAttribute('aria-hidden', 'true');
    paintPixelFlower(canvas, kind.id);
    const name = document.createElement('b');
    name.textContent = kind.name;
    const personality = document.createElement('small');
    personality.textContent = kind.personality;
    const timing = document.createElement('small');
    timing.className = 'species-timing';
    timing.textContent = '约 ' + kind.days + ' 天开花';
    const origin = document.createElement('small');
    origin.className = 'species-origin';
    origin.textContent = kind.origin;
    const details = document.createElement('span');
    details.className = 'species-details';
    for (const [field, label] of [
      ['genus', '属'],
      ['taxon', '种或园艺类群'],
      ['habitat', '生长地区'],
    ]) {
      const value = document.createElement('small');
      value.className = 'species-' + field;
      value.textContent = kind.botany[field];
      value.title = label + '：' + kind.botany[field];
      details.append(value);
    }
    button.append(canvas, name, personality, details, origin, timing);
    picker.append(button);
  }
}
buildSpeciesPicker();
function renderSpeciesDetails() {
  const kind = speciesById.get(state?.flower?.kind);
  $('#hero-botany').hidden = !kind;
  if (!kind) return;
  $('#hero-genus').textContent = kind.botany.genus;
  $('#hero-taxon').textContent = kind.botany.taxon;
  $('#hero-habitat').textContent = kind.botany.habitat;
  $('#hero-origin').textContent = kind.origin;
  $('#description').textContent = dailyIntroduction(kind);
}
function render(s) {
  if (!s) return;
  const previousId = state?.activeFlowerId;
  state = s;
  const f = s.flower;
  showPage();
  if (adding) {
    $('#heading').textContent = '再种下一株。';
    $('#description').textContent = '给桌面，再添一点生长。';
    $('#status').textContent = '';
  } else if (f) {
    selected = f.kind;
    selectedPot = s.settings.pot;
    $('#heading').textContent = f.name;
    $('#heading').classList.toggle('long-name', Array.from(f.name).length > 8);
    renderSpeciesDetails();
    $('#status').textContent =
      s.stage + ' · 已种下 ' + Math.max(0, Math.floor((Date.now() - f.planted) / 86400000)) + ' 天';
  } else {
    $('#hero-botany').hidden = true;
    $('#heading').textContent = '给桌面，留一点生长的空间。';
    $('#description').textContent = '选一株种下，看看它会长成什么样。';
    $('#status').textContent = '';
  }
  renderFlowerSwitcher();
  coPlanting.render(s, spacingControl.value);
  $('.settings-scope-note').textContent = s.cluster
    ? '名字、朝向、提醒和假期只对这株花生效；栽种方式、尺寸、透明度、置顶、隐藏和穿透对整组生效。'
    : '以下设置只对这株花生效。';
  $('#pot-section h2 small').textContent =
    s.cluster && !adding ? '整组合栽 · 只改变外观' : '只改变外观';
  $('#desktop-preferences-title').textContent = s.cluster
    ? '桌面显示 · 除朝向外作用于整组'
    : '桌面显示';
  $('#reminder-preferences-title').textContent = s.cluster ? '提醒 · 只对这株花生效' : '提醒';
  $('#transparency-help').textContent = s.cluster
    ? '整组花朵、名字和气泡一起变淡'
    : '花朵、名字和气泡一起变淡';
  if (previousId !== s.activeFlowerId) $('#flower-name-message').textContent = '';
  renderNameEditor();
  for (const k of ['size', 'reminders', 'quietStart', 'quietEnd'])
    if (previousId !== s.activeFlowerId || document.activeElement !== $('#' + k))
      $('#' + k).value = s.settings[k];
  renderFacing(s, previousId);
  for (const k of ['top', 'hidden', 'pass']) $('#' + k).checked = s.settings[k];
  renderTransparency();
  $('#login').checked = s.login;
  if (page === 'book') flowerBook.render(s.book);
  else draw();
  const vacation = (s.settings.vacations || []).find(
    (v) => v.start <= Date.now() && v.end > Date.now(),
  );
  $('#vacation-return').value =
    vacationDrafts.get(s.activeFlowerId) ?? (vacation ? localDate(vacation.end) : '');
  $('#vacation-end').hidden = !vacation;
  $('#vacation-start').textContent = vacation ? '调整假期' : '我要放假';
  $('#vacation-status').textContent = vacation
    ? '正在放假 · ' + new Date(vacation.end).toLocaleDateString() + ' 回来。小花在这里等你。'
    : '有自己的假期？告诉小花什么时候回来就好。';
  $('#calendar-note').textContent = s.calendarKnown
    ? '离线假期表：2026 年 · 中国大陆'
    : '当前年份假期表尚未更新，已暂停缺席惩罚；生长照常。';
  updateSettingsBusy();
}
function localDate(value) {
  const d = new Date(value);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
function renderFacing(s, previousId) {
  const select = $('#facing'),
    nativeFacing = s.nativeFacing ?? 'front',
    mode = s.settings.facing ?? 'auto',
    value =
      mode === 'left' || mode === 'right' ? (s.mirrored === true ? 'mirrored' : 'original') : mode;
  select.querySelector('[value="auto"]').textContent =
    nativeFacing === 'front' ? '自动 · 保持原画' : '自动 · 朝向屏幕内侧';
  select.querySelector('[value="original"]').textContent =
    nativeFacing === 'front'
      ? '原画 · 正面'
      : nativeFacing === 'left'
        ? '原画 · 向左'
        : '原画 · 向右';
  if (previousId !== s.activeFlowerId || document.activeElement !== select)
    select.value = ['auto', 'original', 'mirrored'].includes(value) ? value : 'auto';
}
function renderTransparency() {
  const value = transparencyControl.value;
  $('#transparency').value = value;
  $('#transparency-value').value = `${value}%`;
  $('#transparency').setAttribute('aria-valuetext', transparencyLabel(value));
}
function updateTransparency(event) {
  transparencyControl.update(event.target.value, event.type === 'change');
}
function updateSettingsBusy() {
  for (const el of document.querySelectorAll(
    '#living input,#living select,#living button,#pots button',
  ))
    el.disabled = switchingFlower || changingCluster;
  for (const el of document.querySelectorAll(
    '#flower-switcher button,#settings-flower-switcher button,#ending-flower-switcher button',
  ))
    el.disabled = switchingFlower || namingSaving || endingBusy || changingCluster;
  for (const el of document.querySelectorAll('#ending .footer-actions button'))
    el.disabled =
      switchingFlower || namingSaving || endingBusy || changingCluster || !state?.flower;
  for (const el of document.querySelectorAll('#goodbye button')) el.disabled = endingBusy;
  $('#ending').setAttribute('aria-busy', String(switchingFlower || endingBusy));
  updateNameControls();
  $('#settings-flower-section').setAttribute('aria-busy', String(switchingFlower));
  coPlanting.setBusy(switchingFlower || namingSaving || endingBusy || changingCluster);
}
async function selectSettingsFlower(id) {
  if (
    switchingFlower ||
    namingSaving ||
    endingBusy ||
    changingCluster ||
    id === state.activeFlowerId
  )
    return;
  switchingFlower = true;
  updateSettingsBusy();
  try {
    const s = await call('select-flower', id);
    if (s) {
      $('#message').textContent = '';
      render(s);
    }
  } finally {
    switchingFlower = false;
    updateSettingsBusy();
  }
}
async function splitCoPlanting(target) {
  if (switchingFlower || namingSaving || endingBusy || changingCluster) return;
  // The rendered row carries both IDs, so a late click cannot split a new group.
  if (state?.cluster?.id !== target.clusterId || !state.cluster.memberIds.includes(target.flowerId))
    return;
  changingCluster = true;
  coPlanting.message('');
  updateSettingsBusy();
  try {
    const next = await api.call('split-cluster', target);
    if (next) {
      render(next);
      coPlanting.message(target.all ? '已经各自种好了。' : '这株花已经单独种好了。');
    }
  } catch (error) {
    coPlanting.message(error.message);
  } finally {
    changingCluster = false;
    updateSettingsBusy();
  }
}
async function swapCoPlanting(target) {
  if (switchingFlower || namingSaving || endingBusy || changingCluster) return null;
  if (state?.cluster?.id !== target.clusterId || !state.cluster.memberIds.includes(target.flowerId))
    throw Error('合栽已经变化，请重新选择。');
  changingCluster = true;
  updateSettingsBusy();
  try {
    // The main process broadcasts the saved state. Let the view validate the
    // reply against its current group before offering an undo operation.
    return await api.call('cluster-swap', target);
  } finally {
    changingCluster = false;
    updateSettingsBusy();
  }
}
function renderFlowerSwitcher() {
  const list = flowers();
  for (const selector of [
    '#flower-switcher',
    '#settings-flower-switcher',
    '#ending-flower-switcher',
  ]) {
    const switcher = $(selector),
      signature = JSON.stringify([state.activeFlowerId, list.map((f) => [f.id, f.name])]);
    switcher.dataset.many = String(list.length > 5);
    if (switcher.dataset.signature === signature) continue;
    switcher.dataset.signature = signature;
    switcher.replaceChildren();
    list.forEach((f, index) => {
      const duplicate = list.filter((item) => item.name === f.name).length > 1,
        suffix = duplicate ? ` · 第 ${index + 1} 株` : '',
        label = f.name + suffix;
      const b = document.createElement('button');
      b.type = 'button';
      const name = document.createElement('span');
      name.className = 'flower-switch-name';
      name.textContent = f.name;
      b.append(name);
      if (suffix) {
        // Keep the ordinal visible when long, equal names need to ellipsize.
        const ordinal = document.createElement('span');
        ordinal.className = 'flower-switch-index';
        ordinal.textContent = suffix;
        b.append(ordinal);
      }
      b.title = label;
      b.dataset.flowerId = f.id;
      b.setAttribute('aria-label', label);
      b.setAttribute('aria-pressed', String(f.id === state.activeFlowerId));
      b.onclick = () => selectSettingsFlower(f.id);
      switcher.append(b);
    });
  }
  const footer = $('#flower-switcher'),
    selection = JSON.stringify([state.activeFlowerId, list.map((f) => f.id)]);
  if (list.length <= 5) {
    footer.scrollLeft = 0;
    delete footer.dataset.revealedSelection;
  } else if (!footer.hidden && footer.dataset.revealedSelection !== selection) {
    requestAnimationFrame(() => {
      if (footer.hidden || footer.dataset.many !== 'true') return;
      const selected = footer.querySelector('button[aria-pressed="true"]');
      if (!selected) return;
      const viewport = footer.getBoundingClientRect(),
        button = selected.getBoundingClientRect();
      // Adjust only this horizontal strip; scrollIntoView can move the main
      // settings page or the outer window while changing the selected flower.
      if (button.left < viewport.left) footer.scrollLeft -= viewport.left - button.left;
      else if (button.right > viewport.right) footer.scrollLeft += button.right - viewport.right;
      footer.dataset.revealedSelection = selection;
    });
  }
  $('#settings-flower-name').textContent = state.flower?.name || '';
  $('#settings-flower-section').dataset.flowerId = state.activeFlowerId || '';
  $('#ending-flower-switcher').hidden = list.length < 2;
  $('#ending-flower-name').textContent = state.flower?.name || '';
  $('#ending-flower-species').textContent = speciesById.get(state.flower?.kind)?.name || '';
  $('#ending').dataset.flowerId = state.activeFlowerId || '';
}
function namingState() {
  return state?.flower?.naming || { assigned: false, changes: 0 };
}
function updateNameControls() {
  const f = state?.flower,
    naming = namingState(),
    locked = naming.assigned && naming.changes >= 1;
  const input = $('#flower-name-input'),
    save = $('#flower-name-save');
  input.readOnly = locked;
  input.disabled = !f || switchingFlower || namingSaving || changingCluster;
  save.hidden = locked;
  save.disabled =
    !f ||
    locked ||
    switchingFlower ||
    namingSaving ||
    changingCluster ||
    !input.value.trim() ||
    (naming.assigned && input.value.trim() === f.name);
  save.textContent = namingSaving ? '保存中…' : naming.assigned ? '确认改名' : '起名';
  $('#flower-naming').setAttribute('aria-busy', String(namingSaving));
}
function renderNameEditor() {
  const f = state.flower,
    naming = namingState(),
    locked = naming.assigned && naming.changes >= 1;
  for (const id of nameDrafts.keys())
    if (!flowers().some((item) => item.id === id)) nameDrafts.delete(id);
  if (locked) nameDrafts.delete(state.activeFlowerId);
  $('#flower-name-input').value = locked
    ? f.name
    : (nameDrafts.get(state.activeFlowerId) ?? (naming.assigned ? f.name : ''));
  $('#flower-name-help').textContent = locked
    ? '已改名 1 次，名字不能再修改。'
    : naming.assigned
      ? '最多 12 个字符。还可以改名 1 次，保存后不能再修改。'
      : '最多 12 个字符。起名后，还可以改 1 次。';
  updateNameControls();
}
function draw() {
  document.querySelectorAll('[data-kind]').forEach((b) => {
    const active = b.dataset.kind === selected;
    b.classList.toggle('selected', active);
    b.setAttribute('aria-pressed', String(active));
  });
  document
    .querySelectorAll('[data-pot]')
    .forEach((b) => b.classList.toggle('selected', b.dataset.pot === selectedPot));
  const kind = speciesById.get(selected) || speciesList[0];
  $('#hero-species-name').textContent = kind.name;
  $('#hero-species-english').textContent = kind.english;
  // Before planting, show only a small pixel illustration, not the final art.
  if (adding || !state?.flower) {
    preview.style.transform = '';
    paintPixelFlower(preview, kind.id);
    return;
  }
  preview.style.transform = state.mirrored === true ? 'scaleX(-1)' : '';
  paint(previewSource, state.flower, selectedPot);
  // Center the visible plant, not the transparent canvas around it. Only this
  // status preview is reframed; desktop size and growth remain unchanged.
  const { width: w, height: h } = previewSource,
    bounds = paintedBounds(previewSource);
  const ctx = preview.getContext('2d');
  ctx.clearRect(0, 0, w, h);
  if (bounds) {
    // Centering is translation only. Do not zoom a younger/older plant to the
    // same height on every refresh; that also changes the apparent soil scale.
    if (!previewScales.has(kind.id)) {
      const reference = document.createElement('canvas');
      reference.width = w;
      reference.height = h;
      paint(reference, maturePreview(kind), 'soil');
      const referenceBounds = paintedBounds(reference);
      previewScales.set(
        kind.id,
        referenceBounds
          ? Math.min(
              350 / referenceBounds.width,
              420 / referenceBounds.height,
              Math.max(1, 245 / referenceBounds.height),
            )
          : 1,
      );
    }
    const { left, top, width: cw, height: ch } = bounds,
      scale = previewScales.get(kind.id),
      dw = cw * scale,
      dh = ch * scale;
    ctx.drawImage(previewSource, left, top, cw, ch, (w - dw) / 2, (h - dh) / 2, dw, dh);
  }
}
async function call(a, d) {
  try {
    return await api.call(a, d);
  } catch (e) {
    $('#message').textContent = e.message;
    return null;
  }
}
const initialState = await initialStateRequest;
if (!initialBroadcast && !initialState) throw Error('Cannot load the garden');
initialized = true;
render(initialBroadcast ?? initialState);
if (pendingOpen) {
  handleSettingsOpened(pendingOpen);
}
$('#flower-name-input').oninput = (e) => {
  if (!state.activeFlowerId || namingState().changes >= 1) return;
  nameDrafts.set(state.activeFlowerId, e.target.value);
  $('#flower-name-message').textContent = '';
  updateNameControls();
};
$('#flower-naming').onsubmit = async (e) => {
  e.preventDefault();
  if ($('#flower-name-save').disabled || namingSaving || switchingFlower) return;
  const flowerId = state.activeFlowerId,
    name = $('#flower-name-input').value.trim(),
    wasAssigned = namingState().assigned;
  namingSaving = true;
  $('#flower-name-message').textContent = '';
  updateSettingsBusy();
  try {
    const s = await api.call('rename-flower', { flowerId, name });
    nameDrafts.delete(flowerId);
    render(s);
    if (state.activeFlowerId === flowerId)
      $('#flower-name-message').textContent = wasAssigned ? '名字已更新。' : '名字已保存。';
  } catch (error) {
    if (state.activeFlowerId === flowerId) $('#flower-name-message').textContent = error.message;
  } finally {
    namingSaving = false;
    updateSettingsBusy();
  }
};
document.querySelectorAll('[data-kind]').forEach(
  (b) =>
    (b.onclick = () => {
      selected = b.dataset.kind;
      draw();
    }),
);
document.querySelectorAll('[data-pot]').forEach(
  (b) =>
    (b.onclick = async () => {
      if (switchingFlower || changingCluster) return;
      selectedPot = b.dataset.pot;
      draw();
      if (state.flower && !adding)
        await call('settings-save', {
          flowerId: state.activeFlowerId,
          clusterId: state.cluster?.id ?? null,
          pot: selectedPot,
        });
    }),
);
$('#add-flower').onclick = () => {
  if (!canPlant()) return;
  adding = true;
  page = 'status';
  selected = speciesList[0].id;
  selectedPot = 'soil';
  $('#name').value = '';
  $('#message').textContent = '';
  render(state);
  $('main').scrollTop = 0;
};
$('#cancel-plant').onclick = () => {
  if (planting) return;
  adding = false;
  page = 'status';
  $('#name').value = '';
  $('#message').textContent = '';
  render(state);
  $('main').scrollTop = 0;
};
$('#plant').onclick = async () => {
  if (planting) return;
  planting = true;
  $('#plant').disabled = true;
  $('#cancel-plant').disabled = true;
  try {
    const s = await call('plant', { kind: selected, name: $('#name').value, pot: selectedPot });
    if (s) {
      adding = false;
      page = 'status';
      $('#name').value = '';
      $('#message').textContent = '';
      render(s);
      $('main').scrollTop = 0;
    }
  } finally {
    planting = false;
    $('#plant').disabled = false;
    $('#cancel-plant').disabled = false;
  }
};
$('#vacation-return').oninput = (e) => {
  if (state.activeFlowerId) vacationDrafts.set(state.activeFlowerId, e.target.value);
};
async function updateVacation(date) {
  if (switchingFlower || !state.activeFlowerId) return;
  const flowerId = state.activeFlowerId;
  if (await call('vacation', { flowerId, date })) {
    vacationDrafts.delete(flowerId);
    render(state);
    if (state.activeFlowerId === flowerId)
      $('#message').textContent = date === null ? '这株花已结束假期。' : '这株花的假期已记下。';
  }
}
$('#vacation-start').onclick = () => updateVacation($('#vacation-return').value);
$('#vacation-end').onclick = () => updateVacation(null);
$('#transparency').oninput = updateTransparency;
$('#transparency').onchange = updateTransparency;
$('#facing').onchange = (event) => {
  if (!switchingFlower && state.activeFlowerId)
    call('settings-save', { flowerId: state.activeFlowerId, facing: event.target.value });
};
for (const k of ['size', 'reminders', 'quietStart', 'quietEnd', 'top', 'hidden', 'pass'])
  $('#' + k).onchange = (e) => {
    if (!switchingFlower && !changingCluster && state.activeFlowerId)
      call('settings-save', {
        flowerId: state.activeFlowerId,
        ...(['size', 'top', 'hidden', 'pass'].includes(k)
          ? { clusterId: state.cluster?.id ?? null }
          : {}),
        [k]: e.target.type === 'checkbox' ? e.target.checked : Number(e.target.value),
      });
  };
$('#login').onchange = (e) => call('app-settings-save', { login: e.target.checked });
$('#elapsed').onclick = () => call('clock', 'elapsed');
$('#protect').onclick = () => call('clock', 'protect');
function endingSnapshot() {
  if (!state.flower || switchingFlower || namingSaving || endingBusy || changingCluster)
    return null;
  return {
    flowerId: state.activeFlowerId,
    flower: structuredClone(state.flower),
    pot: state.settings.pot,
  };
}
$('#export').onclick = async () => {
  if (endingBusy || switchingFlower) return;
  endingBusy = true;
  updateSettingsBusy();
  try {
    if (await call('export')) $('#message').textContent = '全部存档已导出。';
  } finally {
    endingBusy = false;
    updateSettingsBusy();
  }
};
async function card(target) {
  const f = target?.flower;
  if (!f) return false;
  const c = document.createElement('canvas');
  c.width = 1000;
  c.height = 1400;
  const g = c.getContext('2d');
  g.fillStyle = '#f8f4e9';
  g.fillRect(0, 0, 1000, 1400);
  const p = document.createElement('canvas');
  p.width = 600;
  p.height = 780;
  paint(p, f, target.pot);
  g.drawImage(p, 200, 130);
  g.fillStyle = '#4f5b43';
  g.textAlign = 'center';
  g.font = '42px serif';
  g.fillText(f.name, 500, 1000, 850);
  const kind = speciesById.get(f.kind);
  if (kind) {
    g.fillStyle = '#879179';
    g.font = '19px sans-serif';
    g.fillText(kind.name + ' · ' + kind.botany.taxon, 500, 1040, 850);
  }
  g.fillStyle = '#4f5b43';
  g.font = '22px sans-serif';
  g.fillText(
    '种下 ' + Math.max(0, Math.floor((Date.now() - f.planted) / 86400000)) + ' 天',
    500,
    1090,
  );
  g.font = '19px sans-serif';
  g.fillText(
    new Date(f.planted).toLocaleDateString() + ' — ' + new Date().toLocaleDateString(),
    500,
    1135,
  );
  g.fillText(
    f.bloomed
      ? '开花于 ' + new Date(f.bloomed).toLocaleDateString()
      : f.dead
        ? '生长已结束'
        : '还在生长中',
    500,
    1180,
  );
  g.fillStyle = '#879179';
  g.fillText('一小株 · 生长记录', 500, 1290);
  return await call('card', { flowerId: target.flowerId, image: c.toDataURL('image/png') });
}
$('#memory').onclick = async () => {
  const target = endingSnapshot();
  if (!target) return;
  endingBusy = true;
  updateSettingsBusy();
  try {
    if (await card(target))
      $('#message').textContent = '「' + target.flower.name + '」的图片已保存。';
  } finally {
    endingBusy = false;
    updateSettingsBusy();
  }
};
$('#farewell').onclick = () => {
  const target = endingSnapshot();
  if (!target) return;
  farewellTarget = target;
  $('#goodbye h2').textContent = '移除「' + target.flower.name + '」吗？';
  const list = flowers(),
    duplicate = list.filter((f) => f.name === target.flower.name).length > 1;
  $('#goodbye-flower').textContent =
    (speciesById.get(target.flower.kind)?.name || '') +
    (duplicate ? ' · 第 ' + (list.findIndex((f) => f.id === target.flowerId) + 1) + ' 株' : '');
  $('#goodbye-message').textContent = '';
  $('#goodbye').showModal();
};
$('#stay').onclick = () => {
  if (!endingBusy) $('#goodbye').close();
};
$('#goodbye').oncancel = (e) => {
  if (endingBusy) e.preventDefault();
};
$('#goodbye').onclose = () => {
  farewellTarget = null;
};
async function farewell(saveImage = false) {
  const target = farewellTarget;
  if (!target || endingBusy) return;
  endingBusy = true;
  updateSettingsBusy();
  try {
    if (saveImage && !(await card(target))) return;
    const s = await call('farewell', { flowerId: target.flowerId });
    if (s) {
      adding = false;
      page = 'status';
      $('#name').value = '';
      $('#message').textContent = '';
      render(s);
      $('#goodbye').close();
      $('main').scrollTop = 0;
    } else $('#goodbye-message').textContent = $('#message').textContent;
  } finally {
    endingBusy = false;
    updateSettingsBusy();
  }
}
$('#leave').onclick = () => farewell();
$('#saveLeave').onclick = () => farewell(true);

// The first visible frame must contain the real garden and working controls.
// Electron's ready-to-show can fire earlier, while asynchronous artwork loads.
await document.fonts.ready;
document.body.removeAttribute('data-loading');
await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
await api.call('settings-ready');
