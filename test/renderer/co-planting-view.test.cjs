const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const spacingConfig = require('../../src/data/co-planting-spacing.json');

function element(tag) {
  return {
    tag,
    children: [],
    dataset: {},
    attributes: {},
    hidden: false,
    disabled: false,
    textContent: '',
    append(...items) {
      this.children.push(...items);
    },
    replaceChildren(...items) {
      this.children = items;
    },
    setAttribute(name, value) {
      this.attributes[name] = value;
    },
  };
}
const descendants = (root) => root.children.flatMap((child) => [child, ...descendants(child)]);

function harness() {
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
  ];
  const nodes = Object.fromEntries(
    ids.map((id) => [id, element(id === 'split-all' ? 'button' : 'div')]),
  );
  const root = element('section'),
    actions = [],
    spacingChanges = [],
    painted = [];
  root.append(...Object.values(nodes));
  root.querySelector = (selector) => nodes[selector.replace('#co-planting-', '')];
  root.querySelectorAll = (tag) => descendants(root).filter((node) => node.tag === tag);
  const context = { document: { createElement: element } };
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
    paint: (canvas, cluster) => painted.push({ canvas, cluster }),
    split: (target) => actions.push(structuredClone(target)),
    updateSpacing: (value, immediate) => spacingChanges.push({ value, immediate }),
  });
  return { view, root, nodes, actions, painted, spacingChanges };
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
  cluster.splitOne = { allowed: true, resultingCount: 3, max: 3, reason: '' };
  cluster.splitAll = {
    allowed: false,
    resultingCount: 6,
    max: 3,
    reason: '全部分开后超过 3 个名额。',
  };
  h.view.render({ cluster, activeFlowerId: 'a' });
  const one = h.nodes.members.children[0].children[1],
    all = h.nodes['split-all'];
  assert.equal(one.disabled, false);
  assert.equal(all.disabled, true);
  assert.equal(all.title, cluster.splitAll.reason);
  assert.equal(h.nodes.capacity.hidden, false);
  assert.match(h.nodes.capacity.textContent, /全部分开后将占 6 个名额，最多 3 个/);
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
      resultingCount: 4,
      max: 3,
      reason: '拆开后将占 4 个名额，最多 3 个。',
    },
    splitAll: {
      allowed: false,
      resultingCount: 4,
      max: 3,
      reason: '拆开后将占 4 个名额，最多 3 个。',
    },
  };
  h.view.setBusy(true);
  h.view.render({ cluster: full, activeFlowerId: 'a' });
  h.view.setBusy(false);
  assert.equal(h.nodes.members.children[0].children[1], one);
  assert.equal(one.disabled, true);
  assert.equal(all.disabled, true);
  assert.equal(one.title, full.splitOne.reason);
  assert.match(h.nodes.capacity.textContent, /^拆开后将占 4 个名额/);
  one.onclick();
  all.onclick();
  assert.equal(h.actions.length, 0);
  h.view.render({
    cluster: {
      ...cluster,
      splitOne: { allowed: true, resultingCount: 3, max: 3 },
      splitAll: { allowed: true, resultingCount: 3, max: 3 },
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
      splitOne: { allowed: false, resultingCount: 4, max: 3, reason: '名额已满' },
      splitAll: { allowed: false, resultingCount: 4, max: 3, reason: '名额已满' },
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
