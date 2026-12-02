const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const spacingConfig = require('../../src/data/co-planting-spacing.json');

function element(tag, document) {
  let disabled = false;
  return {
    tag,
    children: [],
    dataset: {},
    attributes: {},
    style: {},
    hidden: false,
    scrollLeft: 0,
    get disabled() {
      return disabled;
    },
    set disabled(value) {
      disabled = value;
      if (value && document.activeElement === this) document.activeElement = document.body;
    },
    textContent: '',
    append(...items) {
      for (const item of items) this.insertBefore(item, null);
    },
    insertBefore(item, before) {
      item.remove();
      const index = before ? this.children.indexOf(before) : this.children.length;
      this.children.splice(index, 0, item);
      item.parentNode = this;
    },
    remove() {
      if (this.contains(document.activeElement)) document.activeElement = document.body;
      if (this.parentNode)
        this.parentNode.children.splice(this.parentNode.children.indexOf(this), 1);
      this.parentNode = null;
    },
    replaceChildren(...items) {
      for (const child of [...this.children]) child.remove();
      this.append(...items);
    },
    contains(item) {
      return item === this || this.children.some((child) => child.contains(item));
    },
    focus(options) {
      if (this.disabled || this.hidden) return;
      document.activeElement = this;
      this.focusOptions = options;
      for (const listener of document.focusListeners) listener({ target: this });
    },
    setAttribute(name, value) {
      this.attributes[name] = value;
    },
  };
}
const descendants = (root) => root.children.flatMap((child) => [child, ...descendants(child)]);

function harness({ swap = async () => null } = {}) {
  const document = {
    focusListeners: new Set(),
    hidden: false,
    focused: true,
    hasFocus: () => document.focused,
    createElement: (tag) => element(tag, document),
    addEventListener: (_, listener) => document.focusListeners.add(listener),
    removeEventListener: (_, listener) => document.focusListeners.delete(listener),
  };
  document.body = document.activeElement = document.createElement('body');
  const ids = [
    'guide',
    'group',
    'preview',
    'caption',
    'members',
    'capacity',
    'spacing',
    'spacing-value',
    'split-all',
    'message',
    'reorder-toggle',
    'reorder',
    'reorder-cards',
    'reorder-hint',
    'swap-pair',
    'swap-undo',
    'reorder-status',
  ];
  const nodes = Object.fromEntries(
    ids.map((id) => [
      id,
      document.createElement(
        ['split-all', 'reorder-toggle', 'swap-pair', 'swap-undo'].includes(id) ? 'button' : 'div',
      ),
    ]),
  );
  const root = document.createElement('section'),
    actions = [],
    spacingChanges = [],
    painted = [],
    memberPainted = [],
    swaps = [];
  root.append(...Object.values(nodes));
  document.body.append(root);
  root.querySelector = (selector) => nodes[selector.replace('#co-planting-', '')];
  root.querySelectorAll = (tag) => descendants(root).filter((node) => node.tag === tag);
  const context = { document };
  vm.createContext(context);
  const source = fs.readFileSync(
    path.join(__dirname, '../../src/renderer/garden/co-planting-view.js'),
    'utf8',
  );
  vm.runInContext(
    source.replace('export function ', 'function ') +
      '\nglobalThis.createView=createCoPlantingView;',
    context,
  );
  const view = context.createView(root, {
    spacingConfig,
    speciesById: new Map([
      ['sunflower', { name: '向日葵' }],
      ['tulip', { name: '郁金香' }],
    ]),
    paint: (canvas, cluster, options) => painted.push({ canvas, cluster, options }),
    paintMember: (canvas, member, cluster) => memberPainted.push({ canvas, member, cluster }),
    swap: (target) => {
      swaps.push(structuredClone(target));
      return swap(target);
    },
    split: (target) => actions.push(structuredClone(target)),
    updateSpacing: (value, immediate) => spacingChanges.push({ value, immediate }),
  });
  return { view, root, document, nodes, actions, painted, memberPainted, swaps, spacingChanges };
}

const group = (id = 'together') => ({
  id,
  memberIds: ['a', 'b'],
  members: [
    { id: 'a', flower: { kind: 'sunflower', name: '小太阳' } },
    { id: 'b', flower: { kind: 'sunflower', name: '小太阳' } },
  ],
});

test('the spacing controls initialize from the shared configuration before the first state', () => {
  const h = harness();
  assert.equal(h.nodes.spacing.min, spacingConfig.min);
  assert.equal(h.nodes.spacing.max, spacingConfig.max);
  assert.equal(h.nodes.spacing.step, spacingConfig.step);
  assert.equal(h.nodes.spacing.value, spacingConfig.default);
  assert.equal(h.nodes['spacing-value'].value, `${spacingConfig.default}% · 默认`);
  assert.equal(h.painted.length, 0);
});

test('same-name members keep distinct labels and split their own ID without changing selection', () => {
  const h = harness(),
    cluster = group();
  h.view.render({ cluster, activeFlowerId: 'b', recordId: 'b' });
  assert.equal(h.nodes.caption.textContent, '一起种着 · 2 株');
  const rows = h.nodes.members.children;
  assert.deepEqual(
    rows.map((row) => row.dataset.flowerId),
    ['a', 'b'],
  );
  assert.deepEqual(
    rows.map((row) => row.children[0].children[0].textContent),
    ['小太阳 · 第 1 株', '小太阳 · 第 2 株'],
  );
  rows[0].children[1].onclick();
  h.nodes['split-all'].onclick();
  assert.deepEqual(h.actions, [
    { flowerId: 'a', clusterId: 'together', all: false },
    { flowerId: 'b', clusterId: 'together', all: true },
  ]);
  assert.equal(h.painted[0].cluster, cluster, 'preview receives the saved group layout');
});

test('ordinary broadcasts keep focused controls and busy state blocks duplicate split requests', () => {
  const h = harness(),
    state = { cluster: group(), activeFlowerId: 'a' };
  h.view.render(state);
  const button = h.nodes.members.children[0].children[1];
  h.view.setBusy(true);
  h.view.render(structuredClone(state));
  assert.equal(
    h.nodes.members.children[0].children[1],
    button,
    'state ticks do not replace the focused row',
  );
  assert.equal(button.disabled, true);
  button.onclick();
  h.nodes['split-all'].onclick();
  assert.equal(h.actions.length, 0);
  h.view.setBusy(false);
  button.onclick();
  assert.equal(h.actions.length, 1);
});

test('individual visibility broadcasts keep hidden members identifiable in arrangement controls', () => {
  const h = harness(),
    state = { cluster: group(), activeFlowerId: 'a' };
  h.view.render(state);
  state.cluster.members[0].shown = false;
  h.view.render(state);
  assert.equal(h.nodes.caption.textContent, '一起种着 · 2 株 · 1 株未显示');
  assert.deepEqual(
    h.nodes.members.children.map((row) => row.children[0].children[0].textContent),
    ['小太阳 · 第 1 株 · 未显示', '小太阳 · 第 2 株'],
  );
  assert.equal(h.painted.at(-1).cluster.members.length, 2);
  assert.equal(
    h.painted.at(-1).cluster.members[0].shown,
    false,
    'the renderer receives the visibility mask',
  );
  state.cluster.members[0].shown = true;
  h.view.render(state);
  assert.equal(h.nodes.caption.textContent, '一起种着 · 2 株');
  assert.equal(h.nodes.members.children[0].children[0].children[0].textContent, '小太阳 · 第 1 株');
});

test('old row callbacks retain the original group and a detached plant shows the drag guidance', () => {
  const h = harness();
  h.view.render({ cluster: group('before'), activeFlowerId: 'a' });
  const oldButton = h.nodes.members.children[0].children[1];
  h.view.render({ cluster: group('after'), activeFlowerId: 'a' });
  oldButton.onclick();
  assert.equal(
    h.actions[0].clusterId,
    'before',
    'main can reject a stale row using its original scope',
  );
  h.view.message('已分开');
  h.view.render({ cluster: null, activeFlowerId: 'a', coPlantReady: true });
  assert.equal(h.nodes.group.hidden, true);
  assert.equal(h.nodes.guide.hidden, false);
  assert.match(h.nodes.guide.textContent, /已经完全长成/);
  assert.equal(h.nodes.members.children.length, 0);
  assert.equal(h.nodes.message.textContent, '');
});

test('capacity can permit splitting one member while blocking the whole group', () => {
  const h = harness(),
    cluster = group();
  cluster.members.push(
    ...['c', 'd', 'e'].map((id) => ({
      id,
      flower: { kind: 'sunflower', name: id },
    })),
  );
  cluster.memberIds = cluster.members.map((member) => member.id);
  cluster.splitOne = { allowed: true, resultingCount: 3, max: 5, reason: '' };
  cluster.splitAll = {
    allowed: false,
    resultingCount: 6,
    max: 5,
    reason: '全部分开后超过 5 个名额。',
  };
  h.view.render({ cluster, activeFlowerId: 'a' });
  const one = h.nodes.members.children[0].children[1],
    all = h.nodes['split-all'];
  assert.equal(one.disabled, false);
  assert.equal(all.disabled, true);
  assert.equal(all.title, cluster.splitAll.reason);
  assert.equal(h.nodes.capacity.hidden, false);
  assert.match(h.nodes.capacity.textContent, /全部分开后将占 6 个名额，最多 5 个/);
  all.onclick();
  one.onclick();
  assert.deepEqual(h.actions, [{ flowerId: 'a', clusterId: 'together', all: false }]);
  h.view.setBusy(true);
  h.view.setBusy(false);
  assert.equal(one.disabled, false);
  assert.equal(all.disabled, true, 'finishing an operation cannot lift the capacity restriction');
});

test('a capacity-only broadcast refreshes existing buttons without replacing membership controls', () => {
  const h = harness(),
    cluster = group();
  h.view.render({ cluster, activeFlowerId: 'a' });
  const one = h.nodes.members.children[0].children[1],
    all = h.nodes['split-all'];
  const full = {
    ...cluster,
    splitOne: {
      allowed: false,
      resultingCount: 6,
      max: 5,
      reason: '拆开后将占 6 个名额，最多 5 个。',
    },
    splitAll: {
      allowed: false,
      resultingCount: 6,
      max: 5,
      reason: '拆开后将占 6 个名额，最多 5 个。',
    },
  };
  h.view.setBusy(true);
  h.view.render({ cluster: full, activeFlowerId: 'a' });
  h.view.setBusy(false);
  assert.equal(h.nodes.members.children[0].children[1], one);
  assert.equal(one.disabled, true);
  assert.equal(all.disabled, true);
  assert.equal(one.title, full.splitOne.reason);
  assert.match(h.nodes.capacity.textContent, /^拆开后将占 6 个名额/);
  one.onclick();
  all.onclick();
  assert.equal(h.actions.length, 0);
  h.view.render({
    cluster: {
      ...cluster,
      splitOne: { allowed: true, resultingCount: 5, max: 5 },
      splitAll: { allowed: true, resultingCount: 5, max: 5 },
    },
    activeFlowerId: 'a',
  });
  assert.equal(one.disabled, false, 'freeing another planting unit re-enables the existing row');
  assert.equal(all.disabled, false);
  assert.equal(one.title, '');
  assert.equal(h.nodes.capacity.hidden, true);
  all.onclick();
  assert.equal(h.actions.length, 1);
});

test('spacing previews a local draft without mutating saved layout or adopting split restrictions', () => {
  const h = harness(),
    cluster = {
      ...group(),
      spacing: 100,
      splitOne: { allowed: false, resultingCount: 6, max: 5, reason: '名额已满' },
      splitAll: { allowed: false, resultingCount: 6, max: 5, reason: '名额已满' },
    };
  h.view.render({ cluster, activeFlowerId: 'a' }, 135);
  assert.equal(h.nodes.spacing.value, 135);
  assert.equal(h.nodes['spacing-value'].value, '135%');
  assert.equal(cluster.spacing, 100);
  assert.equal(h.painted.at(-1).cluster.spacing, 135);
  assert.equal(h.nodes.spacing.disabled, false, 'a full garden can still adjust spacing');
  h.nodes.spacing.value = '150';
  h.nodes.spacing.oninput();
  h.nodes.spacing.onchange();
  assert.deepEqual(h.spacingChanges, [
    { value: '150', immediate: false },
    { value: '150', immediate: true },
  ]);
  h.view.setBusy(true);
  h.nodes.spacing.oninput();
  assert.equal(h.spacingChanges.length, 2);
  assert.equal(h.nodes.spacing.disabled, true);
  h.view.setBusy(false);
  assert.equal(h.nodes.spacing.disabled, false);
  assert.equal(h.nodes['split-all'].disabled, true);
  h.view.renderSpacing(cluster, 100);
  assert.equal(h.nodes['spacing-value'].value, '100%');
  h.view.renderSpacing(cluster, 55);
  assert.equal(h.nodes['spacing-value'].value, '55% · 默认');
});

test('the spacing view preserves legacy 100% while marking only the new 55% as default', () => {
  const h = harness(),
    legacy = group();
  h.view.render({ cluster: legacy, activeFlowerId: 'a' });
  assert.equal(h.nodes.spacing.min, 25);
  assert.equal(h.nodes.spacing.max, 160);
  assert.equal(h.nodes.spacing.value, 100);
  assert.equal(h.nodes['spacing-value'].value, '100%');
  assert.equal(
    h.painted.at(-1).cluster,
    legacy,
    'legacy preview does not insert or replace saved spacing',
  );
  h.view.render({ cluster: { ...legacy, spacing: 125 }, activeFlowerId: 'a' });
  assert.equal(h.nodes.spacing.value, 125);
  assert.equal(h.nodes['spacing-value'].value, '125%');
  h.view.render({ cluster: { ...legacy, spacing: 55 }, activeFlowerId: 'a' });
  assert.equal(h.nodes.spacing.value, 55);
  assert.equal(h.nodes['spacing-value'].value, '55% · 默认');
  assert.equal(h.spacingChanges.length, 0, 'passive renders never request a spacing change');
});

function reorderState(count = 3) {
  const cluster = group();
  if (count === 3) {
    cluster.memberIds.push('c');
    cluster.members.push({ id: 'c', flower: { kind: 'sunflower', name: '小太阳' } });
  }
  cluster.layout = {
    a: { x: 0.9, variation: 1.1, stem: 1.03 },
    b: { x: 0.1, variation: 0.9, stem: 1.02 },
    ...(count === 3 ? { c: { x: 0.5, variation: 1.03, stem: 1.08 } } : {}),
  };
  cluster.spacing = 55;
  return { cluster, activeFlowerId: 'a', recordId: 'a' };
}

function exchangeState(state, target) {
  const next = structuredClone(state),
    first = next.cluster.layout[target.firstId],
    second = next.cluster.layout[target.secondId];
  [first.x, second.x] = [second.x, first.x];
  return next;
}

function card(h, id) {
  return h.nodes['reorder-cards'].children.find((node) => node.dataset.flowerId === id);
}

const cardOrder = (h) => h.nodes['reorder-cards'].children.map((node) => node.dataset.flowerId);

test('reorder cards follow root positions and swap only the two chosen plants', async () => {
  let state = reorderState();
  const h = harness({
    swap: async (target) => (state = exchangeState(state, target)),
  });
  h.view.render(state);
  assert.equal(h.view.openReorder(), true);
  assert.deepEqual(cardOrder(h), ['b', 'c', 'a']);
  assert.equal(h.nodes['swap-pair'].hidden, true);
  assert.deepEqual(
    h.nodes['reorder-cards'].children.map((node) => node.children[1].textContent),
    ['小太阳 · 第 2 株', '小太阳 · 第 3 株', '小太阳 · 第 1 株'],
  );
  card(h, 'b').onclick();
  assert.equal(card(h, 'b').attributes['aria-pressed'], 'true');
  assert.equal(h.painted.at(-1).options.selectedId, 'b');
  assert.match(h.nodes['reorder-hint'].textContent, /再选一株.*第 2 株/);
  await card(h, 'a').onclick();
  assert.deepEqual(h.swaps, [
    {
      flowerId: 'a',
      clusterId: 'together',
      firstId: 'b',
      secondId: 'a',
      expectedOrder: ['b', 'c', 'a'],
    },
  ]);
  assert.deepEqual(cardOrder(h), ['a', 'c', 'b']);
  assert.equal(card(h, 'b').children[1].textContent, '小太阳 · 第 2 株');
  assert.equal(h.nodes['reorder-status'].textContent, '已交换');
  assert.equal(h.nodes['swap-undo'].hidden, false);
  assert.equal(h.painted.at(-1).options.selectedId, null);
  await h.nodes['swap-undo'].onclick();
  assert.deepEqual(cardOrder(h), ['b', 'c', 'a']);
  assert.deepEqual(h.swaps[1].expectedOrder, ['a', 'c', 'b']);
  assert.equal(h.nodes['reorder-status'].textContent, '已撤销交换');
  assert.equal(h.nodes['swap-undo'].hidden, true);
});

test('two plants exchange with one click even when the garden cannot split', async () => {
  let state = reorderState(2);
  state.cluster.splitOne = state.cluster.splitAll = { allowed: false, reason: '名额已满' };
  const h = harness({ swap: async (target) => (state = exchangeState(state, target)) });
  h.view.render(state);
  h.nodes['reorder-toggle'].onclick();
  assert.equal(h.nodes['swap-pair'].hidden, false);
  assert.equal(h.nodes['swap-pair'].disabled, false);
  assert.equal(h.nodes['split-all'].disabled, true);
  await h.nodes['swap-pair'].onclick();
  assert.deepEqual(cardOrder(h), ['a', 'b']);
  assert.equal(h.nodes['swap-undo'].disabled, false);
  h.nodes['reorder-toggle'].onclick();
  assert.equal(h.nodes.reorder.hidden, true);
  assert.equal(h.nodes['reorder-toggle'].textContent, '调整排列');
});

test('reselecting the first card and Escape cancel selection without swapping', () => {
  const h = harness();
  h.view.render(reorderState());
  h.view.openReorder();
  card(h, 'a').onclick();
  card(h, 'a').onclick();
  assert.equal(card(h, 'a').attributes['aria-pressed'], 'false');
  card(h, 'c').onclick();
  let prevented = false;
  assert.equal(
    h.view.handleKeydown({ key: 'Escape', preventDefault: () => (prevented = true) }),
    true,
  );
  assert.equal(prevented, true);
  assert.equal(h.painted.at(-1).options.selectedId, null);
  assert.equal(h.view.handleKeydown({ key: 'Escape' }), false);
  assert.equal(h.swaps.length, 0);
});

test('a pending exchange locks repeated clicks while accepting its early state broadcast', async () => {
  let resolve;
  const h = harness({ swap: () => new Promise((done) => (resolve = done)) }),
    state = reorderState(2);
  h.view.render(state);
  h.view.openReorder();
  const request = h.nodes['swap-pair'].onclick();
  h.nodes['swap-pair'].onclick();
  h.nodes['reorder-toggle'].onclick();
  h.view.setBusy(true);
  h.view.setBusy(false);
  assert.equal(h.nodes['swap-pair'].disabled, true);
  assert.equal(h.nodes['reorder-toggle'].textContent, '完成');
  assert.equal(h.swaps.length, 1);
  const saved = exchangeState(state, h.swaps[0]);
  h.view.render(saved);
  h.view.render(structuredClone(saved));
  resolve(saved);
  await request;
  assert.equal(h.nodes['swap-pair'].disabled, false);
  assert.equal(h.nodes['swap-undo'].hidden, false);
  assert.deepEqual(cardOrder(h), ['a', 'b']);
});

test('undo survives spacing and normal broadcasts but expires after another layout change', async () => {
  let state = reorderState();
  const h = harness({ swap: async (target) => (state = exchangeState(state, target)) });
  h.view.render(state);
  h.view.openReorder();
  card(h, 'a').onclick();
  await card(h, 'b').onclick();
  const focused = card(h, 'a');
  state.cluster.spacing = 90;
  h.view.render(structuredClone(state));
  assert.equal(card(h, 'a'), focused);
  assert.equal(h.nodes['swap-undo'].hidden, false);
  state = exchangeState(state, { firstId: 'a', secondId: 'c' });
  h.view.render(state);
  assert.equal(h.nodes['swap-undo'].hidden, true);
  h.nodes['swap-undo'].onclick();
  assert.equal(h.swaps.length, 1);
});

test('membership changes clear a pending selection and its previous undo', async () => {
  let state = reorderState();
  const h = harness({ swap: async (target) => (state = exchangeState(state, target)) });
  h.view.render(state);
  h.view.openReorder();
  card(h, 'a').onclick();
  await card(h, 'b').onclick();
  card(h, 'c').onclick();
  state.cluster.memberIds = state.cluster.memberIds.filter((id) => id !== 'b');
  state.cluster.members = state.cluster.members.filter(({ id }) => id !== 'b');
  h.view.render(state);
  assert.equal(h.nodes['swap-undo'].hidden, true);
  assert.equal(h.painted.at(-1).options.selectedId, null);
  assert.equal(h.nodes['swap-pair'].hidden, false);
});

test('a late result for a replaced group cannot replace the current cards or create undo', async () => {
  let resolve;
  const h = harness({ swap: () => new Promise((done) => (resolve = done)) }),
    state = reorderState(2);
  h.view.render(state);
  h.view.openReorder();
  const stale = card(h, 'a'),
    request = h.nodes['swap-pair'].onclick();
  const different = reorderState();
  different.cluster.id = 'new-group';
  h.view.render(different);
  resolve(exchangeState(state, h.swaps[0]));
  await request;
  assert.deepEqual(cardOrder(h), [], 'the replacement group waits until its editor is opened');
  assert.equal(h.nodes['swap-undo'].hidden, true);
  assert.equal(h.nodes.reorder.hidden, true);
  h.view.openReorder();
  assert.deepEqual(cardOrder(h), ['b', 'c', 'a']);
  stale.onclick();
  assert.equal(h.painted.at(-1).options.selectedId, null);
});

test('failed saves report the error and leave the original order available for retry', async () => {
  const h = harness({
    swap: async () => {
      throw Error('合栽已经变化，请重新选择。');
    },
  });
  h.view.render(reorderState(2));
  h.view.openReorder();
  await h.nodes['swap-pair'].onclick();
  assert.deepEqual(cardOrder(h), ['b', 'a']);
  assert.match(h.nodes['reorder-status'].textContent, /合栽已经变化/);
  assert.equal(h.nodes['swap-undo'].hidden, true);
  assert.equal(h.nodes['swap-pair'].disabled, false);
});

test('the closed editor defers thumbnail work and reuses its cards when opened again', () => {
  const h = harness(),
    state = reorderState();
  h.view.render(state);
  h.view.render(structuredClone(state));
  assert.deepEqual(cardOrder(h), []);
  assert.equal(h.memberPainted.length, 0);
  h.view.openReorder();
  assert.equal(h.memberPainted.length, 3);
  const originalCard = card(h, 'a');
  h.nodes['reorder-toggle'].onclick();
  state.cluster.members[0].mirrored = true;
  h.view.render(state);
  assert.equal(h.memberPainted.length, 3, 'hidden thumbnails wait until the editor is reopened');
  h.view.openReorder();
  assert.equal(h.memberPainted.length, 6, 'reopening refreshes the latest plant poses');
  assert.equal(card(h, 'a'), originalCard);
  assert.equal(h.memberPainted.at(-1).member.id, 'a');
});

test('appearance changes repaint only the affected card without replacing its focused button', () => {
  const h = harness(),
    state = reorderState();
  h.view.render(state);
  h.view.openReorder();
  const before = h.memberPainted.length,
    originalCard = card(h, 'a');
  originalCard.focus();
  state.cluster.members[0].flower.checked = Date.now();
  h.view.render(state);
  assert.equal(h.memberPainted.length, before);
  assert.equal(card(h, 'a'), originalCard);
  state.cluster.members[0].mirrored = true;
  h.view.render(state);
  assert.equal(h.memberPainted.length, before + 1);
  assert.equal(h.memberPainted.at(-1).canvas, originalCard.children[0]);
  assert.equal(h.memberPainted.at(-1).member.mirrored, true);
  state.cluster.layout.a.stem = 1.2;
  h.view.render(state);
  assert.equal(h.memberPainted.length, before + 2);
  assert.equal(h.memberPainted.at(-1).cluster.layout.a.stem, 1.2);
  state.cluster.layout.a.depth = 0.8;
  h.view.render(state);
  assert.equal(h.memberPainted.length, before + 3);
  state.cluster.members[0].flower.name = '我的太阳';
  h.view.render(state);
  assert.equal(h.memberPainted.length, before + 3, 'renaming changes labels without repainting');
  assert.equal(card(h, 'a'), originalCard);
  assert.equal(h.document.activeElement, originalCard);
  assert.equal(originalCard.children[1].textContent, '我的太阳');
  assert.equal(originalCard.attributes['aria-label'], '选择「我的太阳」交换位置');
});

test('keyboard exchanges retain card identity, focus and scroll without repainting thumbnails', async () => {
  let resolve;
  const h = harness({ swap: () => new Promise((done) => (resolve = done)) }),
    state = reorderState();
  h.view.render(state);
  h.view.openReorder();
  const originalCards = [...h.nodes['reorder-cards'].children],
    focused = card(h, 'a');
  h.nodes['reorder-cards'].scrollLeft = 80;
  card(h, 'b').onclick();
  focused.focus();
  const request = focused.onclick({ detail: 0 });
  assert.equal(h.document.activeElement, h.document.body, 'disabling the button blurs it');
  const saved = exchangeState(state, h.swaps[0]);
  h.view.render(saved);
  resolve(saved);
  await request;
  assert.deepEqual(cardOrder(h), ['a', 'c', 'b']);
  for (const button of originalCards) assert.equal(card(h, button.dataset.flowerId), button);
  assert.equal(h.document.activeElement, focused);
  assert.equal(focused.focusOptions.preventScroll, true);
  assert.equal(h.nodes['reorder-cards'].scrollLeft, 80);
  assert.equal(h.memberPainted.length, 3);
  assert.equal(h.document.focusListeners.size, 0);

  h.view.render(state);
  assert.equal(h.document.activeElement, focused, 'external reordering also preserves focus');
  assert.equal(h.nodes['reorder-cards'].scrollLeft, 80);
  assert.equal(h.memberPainted.length, 3);
});

test('a late exchange does not reclaim focus after navigation or another focus choice', async () => {
  for (const leave of [
    (h) => (h.root.hidden = true),
    (h) => (h.document.focused = false),
    (h) => {
      const other = h.document.createElement('button');
      h.document.body.append(other);
      other.focus();
      other.remove();
    },
  ]) {
    let resolve;
    const h = harness({ swap: () => new Promise((done) => (resolve = done)) }),
      state = reorderState(2);
    h.view.render(state);
    h.view.openReorder();
    h.nodes['swap-pair'].focus();
    const request = h.nodes['swap-pair'].onclick();
    leave(h);
    resolve(exchangeState(state, h.swaps[0]));
    await request;
    assert.equal(h.document.activeElement, h.document.body);
    assert.equal(h.document.focusListeners.size, 0);
  }
});
