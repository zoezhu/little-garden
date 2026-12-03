import { paint } from '../../rendering/plant-renderer.js';
import { DAY, growthProfile } from '../../rendering/growth-profile.js';
import { paintPixelFlower } from './pixel-flowers.js';
import { speciesList, speciesById, originalSpecies } from '../../data/species.js';
import { growthFor } from '../../shared/plant-growth.js';

const kinds = new Map(speciesList.map((kind) => [kind.id, kind]));
const dateFormat = new Intl.DateTimeFormat('zh-CN', {
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});
const date = (value) =>
  Number.isFinite(value) ? dateFormat.format(value).replaceAll('/', '.') : '日期未记录';
function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}
function button(className, text, action) {
  const node = element('button', className, text);
  node.type = 'button';
  node.onclick = action;
  return node;
}
function pixel(kind) {
  const canvas = element('canvas', 'book-pixel');
  canvas.width = 144;
  canvas.height = 160;
  canvas.setAttribute('aria-hidden', 'true');
  paintPixelFlower(canvas, kind);
  return canvas;
}
const growing = (entry) => entry.active && !entry.flower?.dead;
const status = (entry) => (!entry.active ? '已移除' : entry.flower?.dead ? '已枯萎' : '正在种');

function milestoneSnapshot(event) {
  const snapshot = event.snapshot,
    kind = kinds.get(snapshot?.kind),
    schedule = growthFor(snapshot, speciesById, originalSpecies);
  const milestone = schedule?.growthStages?.find((step) => step.key === event.stage);
  if (milestone) {
    if (growthProfile(snapshot)?.stage === milestone.key) return snapshot;
    return { ...snapshot, growth: milestone.day * DAY, bloomed: null };
  }
  const stage = ['rooting', 'emerging', 'sprouting', 'seedling'].includes(event.stage)
    ? 'seedling'
    : ['bud', 'bloom'].includes(event.stage)
      ? event.stage
      : null;
  if (!kind || !schedule || !stage || growthProfile(snapshot)?.stage === stage) return snapshot;
  // Catalog timing may change after a milestone was recorded. Correct only
  // the temporary painting input; saved growth, dates and health events stay intact.
  return {
    ...snapshot,
    growth: (stage === 'bloom' ? schedule.days : stage === 'bud' ? schedule.stages[1] : 0) * DAY,
    bloomed: null,
  };
}

export function createFlowerBook(root, onNavigate) {
  let entries = [],
    selectedKind = null,
    selectedId = null,
    lastSignature = '';
  const thumbnails = new Map(),
    ordinals = new Map();
  function navigate(kind = null, id = null) {
    selectedKind = kind;
    selectedId = id;
    lastSignature = '';
    render({ entries });
    onNavigate();
    root.querySelector('h2')?.focus({ preventScroll: true });
  }
  function heading(title, subtitle) {
    const group = element('div', 'book-heading'),
      h = element('h2', '', title);
    h.tabIndex = -1;
    group.append(h, element('p', 'book-caption', subtitle));
    return group;
  }
  function back(kind = null) {
    const b = button('book-back', '返回', () => navigate(kind));
    b.dataset.bookBack = kind || 'all';
    return b;
  }
  function ordinal(entry) {
    return ordinals.get(entry.id);
  }
  function thumbnail(event) {
    const canvas = element('canvas', 'book-stage-art');
    canvas.width = 180;
    canvas.height = 220;
    canvas.setAttribute('aria-hidden', 'true');
    const key = JSON.stringify([event.id, event.stage, event.snapshot, event.pot]);
    let cached = thumbnails.get(key);
    if (!cached) {
      const source = document.createElement('canvas');
      source.width = canvas.width;
      source.height = canvas.height;
      paint(source, milestoneSnapshot(event), event.pot || 'soil');
      const pixels = source.getContext('2d').getImageData(0, 0, source.width, source.height).data;
      let top = source.height,
        bottom = -1;
      for (let y = 0; y < source.height; y++)
        for (let x = 0; x < source.width; x++)
          if (pixels[(y * source.width + x) * 4 + 3] > 12) {
            top = Math.min(top, y);
            bottom = Math.max(bottom, y);
          }
      // Translate the fixed-scale picture into the middle of its timeline row;
      // do not make every growth stage the same apparent size.
      if (bottom >= top)
        canvas
          .getContext('2d')
          .drawImage(source, 0, Math.round((canvas.height - (bottom - top + 1)) / 2 - top));
      cached = canvas;
      thumbnails.set(key, cached);
      if (thumbnails.size > 80) thumbnails.delete(thumbnails.keys().next().value);
    }
    if (cached !== canvas) canvas.getContext('2d').drawImage(cached, 0, 0);
    return canvas;
  }
  function overview() {
    const count = new Set(entries.map((entry) => entry.kind)).size;
    root.append(
      heading(
        '花册',
        entries.length
          ? `种过 ${entries.length} 株 · ${count} 个品种 · 正在种 ${entries.filter(growing).length} 株`
          : '还没有种植记录，从一株植物开始。',
      ),
    );
    if (!entries.length) return;
    const grid = element('div', 'book-species');
    for (const kind of speciesList) {
      const records = entries.filter((entry) => entry.kind === kind.id),
        active = records.filter(growing).length;
      if (!records.length) continue;
      const card = button('book-species-card', undefined, () => navigate(kind.id));
      card.dataset.bookKind = kind.id;
      const copy = element('span', 'book-species-copy');
      copy.append(
        element('strong', '', kind.name),
        element('small', '', `${records.length} 株记录${active ? ` · 正在种 ${active} 株` : ''}`),
      );
      card.append(pixel(kind.id), copy);
      grid.append(card);
    }
    root.append(grid, element('p', 'book-footnote', '每株分别记下，未显示的植物也会保留。'));
  }
  function speciesPage() {
    const kind = kinds.get(selectedKind),
      records = entries
        .filter((entry) => entry.kind === selectedKind)
        .sort((a, b) => b.planted - a.planted || ordinal(b) - ordinal(a));
    root.append(
      back(),
      heading(
        kind?.name || '种植记录',
        `${records.length} 株记录 · 正在种 ${records.filter(growing).length} 株`,
      ),
    );
    if (!records.length) {
      const empty = element('div', 'book-empty');
      empty.append(
        pixel(selectedKind),
        element('p', '', '还没有种过这种花。'),
        element('p', 'book-caption', '种下后，这里会记下它的名字和每个生长阶段。'),
      );
      root.append(empty);
      return;
    }
    const list = element('div', 'book-records');
    for (const entry of records) {
      const row = button('book-record', undefined, () => navigate(selectedKind, entry.id));
      row.dataset.bookRecord = entry.id;
      const copy = element('span', 'book-record-copy');
      copy.append(
        element('small', 'book-record-index', `第 ${ordinal(entry)} 株`),
        element('strong', '', entry.name),
        element(
          'small',
          'book-record-date',
          `${date(entry.planted)} 种下${entry.endedAt != null ? ` · ${date(entry.endedAt)} 移除` : ''}`,
        ),
      );
      const state = element('span', 'book-record-state');
      state.append(element('span', '', status(entry)), element('small', '', entry.currentStage));
      row.append(copy, state);
      list.append(row);
    }
    root.append(list);
  }
  function detail(entry) {
    root.append(back(entry.kind));
    const section = element('div');
    section.id = 'book-detail';
    section.dataset.bookRecordId = entry.id;
    section.append(
      element(
        'p',
        'book-kicker',
        `${kinds.get(entry.kind)?.name || entry.kind} · 第 ${ordinal(entry)} 株 · ${status(entry)}`,
      ),
      heading(
        entry.name,
        `${date(entry.planted)} 种下${entry.endedAt != null ? ` · ${date(entry.endedAt)} 移除` : ''}`,
      ),
    );
    if (entry.events.some((event) => event.source === 'recovered'))
      section.append(
        element(
          'p',
          'book-history-note',
          '部分早期阶段已补录，图像为阶段示意；无法确定的日期标为未记录。',
        ),
      );
    const timeline = element('ol', 'book-timeline');
    timeline.setAttribute('aria-label', '生长阶段记录');
    for (const event of entry.events) {
      const row = element('li', 'book-event');
      row.dataset.bookStage = event.stage;
      row.dataset.reached = 'true';
      row.dataset.bookEvent = event.id;
      if (event.snapshot) row.append(thumbnail(event));
      const copy = element('div', 'book-event-copy');
      copy.append(element('h3', '', event.label), element('p', 'book-event-date', date(event.at)));
      if (event.source === 'recovered') copy.append(element('small', 'book-recovered', '补录'));
      row.append(copy);
      timeline.append(row);
    }
    section.append(timeline);
    root.append(section);
  }
  function render(book) {
    entries = book?.entries || [];
    if (selectedId && !entries.some((entry) => entry.id === selectedId)) selectedId = null;
    if (selectedKind && !entries.some((entry) => entry.kind === selectedKind)) selectedKind = null;
    // A clock tick updates live growth, but must not rebuild a record the user
    // is reading. Only durable events and visible metadata change this view.
    const signature = JSON.stringify([
      selectedKind,
      selectedId,
      entries.map((entry) => [
        entry.id,
        entry.kind,
        entry.name,
        entry.planted,
        entry.endedAt,
        entry.active,
        entry.currentStage,
        entry.flower?.dead,
        entry.stages,
        entry.events,
      ]),
    ]);
    if (signature === lastSignature) return;
    lastSignature = signature;
    // Number each planting once per refresh, keeping the same stable ordering
    // even when a species has many archived plants or equal planting times.
    ordinals.clear();
    const counts = new Map();
    for (const entry of [...entries].sort(
      (a, b) => a.planted - b.planted || a.id.localeCompare(b.id),
    )) {
      const number = (counts.get(entry.kind) || 0) + 1;
      counts.set(entry.kind, number);
      ordinals.set(entry.id, number);
    }
    const scroller = root.closest('main'),
      scroll = scroller?.scrollTop || 0;
    root.replaceChildren();
    if (selectedId) detail(entries.find((entry) => entry.id === selectedId));
    else if (selectedKind) speciesPage();
    else overview();
    if (scroller) scroller.scrollTop = scroll;
  }
  function reset() {
    selectedKind = null;
    selectedId = null;
    lastSignature = '';
  }
  return { render, reset };
}
