const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const speciesList = require('../../src/data/species.json');
const { DAY, create } = require('../../src/domain/lifecycle.cjs');
const { growthFor } = require('../../src/shared/plant-growth.js');
const growthReady = import('../../src/rendering/growth-profile.js');

const source = fs
  .readFileSync(path.join(__dirname, '../../src/renderer/garden/flower-book-view.js'), 'utf8')
  .replace(/^import\s+[\s\S]*?;\s*$/gm, '')
  .replace('export function createFlowerBook', 'function createFlowerBook');

function node(tag) {
  return {
    tag,
    children: [],
    dataset: {},
    textContent: '',
    rebuilds: 0,
    append(...children) {
      this.children.push(...children);
    },
    replaceChildren(...children) {
      this.children = children;
      this.rebuilds++;
    },
    setAttribute() {},
    focus() {},
    closest() {
      return null;
    },
    querySelector(selector) {
      return descendants(this).find((child) => child.tag === selector);
    },
    getContext() {
      return {
        getImageData: () => ({ data: new Uint8ClampedArray(this.width * this.height * 4) }),
        drawImage() {},
      };
    },
  };
}
function descendants(root) {
  return root.children.flatMap((child) => [child, ...descendants(child)]);
}
const withClass = (root, className) =>
  descendants(root).filter((child) => child.className === className);
const text = (root) => [root.textContent, ...root.children.map(text)].join('');
function harness(growthProfile, catalog = speciesList) {
  const root = node('section');
  const painted = [];
  let navigations = 0;
  const context = {
    document: { createElement: node },
    speciesList: catalog,
    speciesById: Object.fromEntries(catalog.map((kind) => [kind.id, kind])),
    originalSpecies: Object.fromEntries(speciesList.map((kind) => [kind.id, kind])),
    growthFor,
    DAY,
    growthProfile,
    paintPixelFlower() {},
    paint(_canvas, flower) {
      painted.push(flower);
    },
  };
  vm.createContext(context);
  vm.runInContext(source + '\nglobalThis.createBook=createFlowerBook;', context);
  return {
    root,
    painted,
    book: context.createBook(root, () => {
      navigations++;
    }),
    get navigations() {
      return navigations;
    },
  };
}
function entry(id, planted, kind = 'sunflower') {
  return {
    id,
    planted,
    kind,
    name: id,
    active: true,
    currentStage: '幼苗',
    flower: { dead: false },
    events: [{ id: id + '-stage', stage: 'seedling', label: '幼苗', at: planted }],
  };
}

test('book numbers each planting consistently within its species, including tied dates', () => {
  const h = harness(),
    entries = [entry('b', 100), entry('t', 50, 'tulip'), entry('d', 300), entry('a', 100)];
  const before = structuredClone(entries);
  h.book.render({ entries });
  assert.deepEqual(
    withClass(h.root, 'book-species-card').map((card) => card.dataset.bookKind),
    ['sunflower', 'tulip'],
  );
  withClass(h.root, 'book-species-card')[0].onclick();
  assert.deepEqual(
    withClass(h.root, 'book-record').map((row) => row.dataset.bookRecord),
    ['d', 'b', 'a'],
  );
  assert.deepEqual(
    withClass(h.root, 'book-record-index').map((label) => label.textContent),
    ['第 3 株', '第 2 株', '第 1 株'],
  );
  withClass(h.root, 'book-record')[1].onclick();
  assert.match(text(withClass(h.root, 'book-kicker')[0]), /第 2 株/);
  assert.deepEqual(
    withClass(h.root, 'book-event').map((row) => row.dataset.bookStage),
    ['seedling'],
  );
  assert.deepEqual(entries, before, 'viewing and sorting never mutate persisted records');
});

const oldAlpineTimings = [
  ['saussurea-laniceps', 14, 18],
  ['rheum-nobile', 24, 30],
  ['meconopsis-grandis', 12, 16],
  ['androsace-tapete', 10, 14],
  ['gentiana-sino-ornata', 14, 18],
];
const planted = Date.UTC(2026, 0, 5);
function showEvents(h, kind, events) {
  h.book.render({ entries: [{ ...entry(kind, planted, kind), events }] });
  withClass(h.root, 'book-species-card')[0].onclick();
  withClass(h.root, 'book-record')[0].onclick();
}

test('historical alpine bud thumbnails keep their recorded stage after schedules lengthen', async () => {
  const { growthProfile } = await growthReady;
  for (const [kind, oldBud] of oldAlpineTimings) {
    const h = harness(growthProfile),
      snapshot = { ...create(kind, '', planted), growth: oldBud * DAY },
      event = {
        id: kind + '-bud',
        stage: 'bud',
        label: '花苞',
        at: planted + oldBud * DAY,
        snapshot,
      },
      before = structuredClone(event);
    assert.equal(growthProfile(snapshot).stage, 'seedling', 'the fixture predates the new bud day');
    showEvents(h, kind, [event]);
    assert.equal(h.painted.length, 1);
    assert.equal(growthProfile(h.painted[0]).stage, 'bud');
    assert.deepEqual(event, before, 'viewing must not rewrite historical growth or dates');
  }
});

test('historical blooms retain their art and known opening age, even with an old growth cap', async () => {
  const { growthProfile } = await growthReady;
  for (const [kind, , oldBloom] of oldAlpineTimings) {
    const h = harness(growthProfile),
      at = planted + oldBloom * DAY,
      snapshot = { ...create(kind, '', planted), growth: oldBloom * DAY, checked: at + DAY },
      known = { ...snapshot, bloomed: at },
      events = [
        { id: kind + '-known', stage: 'bloom', label: '盛开', at, snapshot: known },
        { id: kind + '-legacy', stage: 'bloom', label: '盛开', at, snapshot },
      ],
      before = structuredClone(events);
    showEvents(h, kind, events);
    assert.equal(h.painted[0], known, 'a correct bloom snapshot passes through unchanged');
    assert.equal(growthProfile(h.painted[0]).progress, 1 / 3);
    assert.equal(growthProfile(h.painted[1]).stage, 'bloom', 'the recorded bloom remains visible');
    assert.deepEqual(events, before);
  }
});

test('correct milestones and health snapshots pass through while stage edits invalidate thumbnails', async () => {
  const { growthProfile } = await growthReady,
    h = harness(growthProfile),
    kind = 'saussurea-laniceps',
    snapshot = { ...create(kind, '', planted), growth: 14 * DAY },
    resting = { ...snapshot, wilt: 0.6 },
    events = [
      { id: 'stage', stage: 'seedling', label: '幼苗', at: planted, snapshot },
      { id: 'health', stage: 'resting', label: '休养', at: planted, snapshot: resting },
    ],
    before = structuredClone(events);
  showEvents(h, kind, events);
  assert.equal(h.painted[0], snapshot);
  assert.equal(h.painted[1], resting);
  assert.deepEqual(events, before);
  const changed = [{ ...events[0], stage: 'bud', label: '花苞' }, events[1]];
  h.book.render({ entries: [{ ...entry(kind, planted, kind), events: changed }] });
  assert.equal(h.painted.length, 3, 'only the milestone with a changed stage is painted again');
  assert.equal(growthProfile(h.painted[2]).stage, 'bud');
});

test('every explicit growth milestone keeps its own thumbnail when a recorded schedule changes', async () => {
  const { growthProfile } = await growthReady;
  const kinds = speciesList.filter((kind) => kind.growthStages?.length);
  assert.ok(kinds.length, 'the production catalogue includes multi-stage plants');
  for (const kind of kinds) {
    const h = harness(growthProfile);
    const events = kind.growthStages.map((milestone) => ({
      id: `${kind.id}-${milestone.key}`,
      stage: milestone.key,
      label: milestone.label,
      at: planted + milestone.day * DAY,
      snapshot: { ...create(kind.id, '', planted), growth: 0 },
    }));
    const before = structuredClone(events);
    showEvents(h, kind.id, events);
    assert.deepEqual(
      h.painted.map((snapshot) => growthProfile(snapshot).stage),
      kind.growthStages.map((milestone) => milestone.key),
      `${kind.id}: all milestones retain their distinct appearance`,
    );
    assert.deepEqual(events, before, 'viewing a history never mutates stored records');
  }
});

test('book navigation returns one level and reset returns to the root from a detail', () => {
  const h = harness(),
    entries = [entry('a', 100)];
  h.book.render({ entries });
  withClass(h.root, 'book-species-card')[0].onclick();
  withClass(h.root, 'book-record')[0].onclick();
  const back = withClass(h.root, 'book-back')[0];
  assert.equal(back.textContent, '返回');
  back.onclick();
  assert.equal(withClass(h.root, 'book-record').length, 1);
  withClass(h.root, 'book-record')[0].onclick();
  h.book.reset();
  h.book.render({ entries });
  assert.equal(withClass(h.root, 'book-back').length, 0);
  assert.equal(withClass(h.root, 'book-species-card').length, 1);
  assert.equal(h.navigations, 4);
});

test('ordinary growth ticks keep the current detail DOM while durable updates refresh it', () => {
  const h = harness(),
    entries = [entry('a', 100)];
  h.book.render({ entries });
  withClass(h.root, 'book-species-card')[0].onclick();
  withClass(h.root, 'book-record')[0].onclick();
  const rebuilds = h.root.rebuilds;
  h.book.render({ entries: [{ ...entries[0], flower: { ...entries[0].flower, growth: 1000 } }] });
  assert.equal(h.root.rebuilds, rebuilds);
  h.book.render({ entries: [{ ...entries[0], name: '新名字' }] });
  assert.equal(h.root.rebuilds, rebuilds + 1);
  assert.match(text(h.root), /新名字/);
  h.book.render({ entries: [] });
  assert.equal(withClass(h.root, 'book-back').length, 0);
  assert.match(text(h.root), /还没有种植记录/);
});

test('updated plant-library timings cannot move historical thumbnails onto a different recorded stage', async () => {
  const { growthProfile } = await growthReady;
  const original = speciesList.find((kind) => kind.id === 'corn');
  const changed = {
    ...original,
    days: original.days * 2,
    stages: original.stages.map((day) => day * 2),
    growthStages: original.growthStages.map((step) => ({ ...step, day: step.day * 2 })),
  };
  const h = harness(
    growthProfile,
    speciesList.map((kind) => (kind.id === changed.id ? changed : kind)),
  );
  const snapshot = { ...create('corn', '', planted), growth: 0 };
  const event = {
    id: 'old-first-leaf',
    stage: 'first_leaf',
    label: '初叶',
    at: planted + 2 * DAY,
    snapshot,
  };
  const before = structuredClone(event);
  showEvents(h, 'corn', [event]);
  assert.equal(h.painted[0].growth, 2 * DAY);
  assert.equal(growthProfile(h.painted[0]).stage, 'first_leaf');
  assert.equal(h.painted[0].growthDefinition.days, original.days);
  assert.deepEqual(event, before);
});
