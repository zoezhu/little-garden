const { test } = require('node:test');
const assert = require('node:assert/strict');
const moduleReady = import('../../src/renderer/garden/species-selection.js');

const catalog = [
  { id: 'sunflower', name: '向日葵', days: 9 },
  { id: 'tulip', name: '郁金香', days: 18, category: 'flower' },
  { id: 'tomato', name: '番茄', days: 30, category: 'crop' },
  { id: 'corn', name: '玉米', days: 40, category: 'crop' },
];

test('a new selection defaults to flowers without changing catalogue data', async () => {
  const { createSpeciesSelection, speciesCategory } = await moduleReady;
  const before = structuredClone(catalog),
    selection = createSpeciesSelection(catalog);
  assert.equal(selection.category, 'flower');
  assert.equal(selection.selected, 'sunflower');
  assert.equal(speciesCategory(catalog[0]), 'flower', 'legacy flowers need no migration');
  assert.deepEqual(catalog, before);
});

test('switching categories always selects a visible kind and remembers each current choice', async () => {
  const { createSpeciesSelection } = await moduleReady;
  const selection = createSpeciesSelection(catalog);
  selection.select('tulip');
  selection.selectCategory('crop');
  assert.equal(selection.selected, 'tomato', 'first crop replaces the hidden flower selection');
  selection.select('corn');
  selection.selectCategory('flower');
  assert.equal(selection.selected, 'tulip');
  selection.selectCategory('crop');
  assert.equal(selection.selected, 'corn');
  selection.reset();
  assert.equal(selection.category, 'flower');
  assert.equal(selection.selected, 'sunflower', 'a fresh planting starts in the flower tab');
});

test('selecting a kind also synchronizes its category and invalid input preserves the selection', async () => {
  const { createSpeciesSelection } = await moduleReady;
  const selection = createSpeciesSelection(catalog);
  assert.equal(selection.select('corn'), true);
  assert.equal(selection.category, 'crop');
  assert.equal(selection.select('unknown'), false);
  assert.equal(selection.selectCategory('unknown'), false);
  assert.equal(selection.category, 'crop');
  assert.equal(selection.selected, 'corn');
});

test('an empty category yields no hidden fallback selection and can be left normally', async () => {
  const { createSpeciesSelection } = await moduleReady;
  const selection = createSpeciesSelection(catalog.slice(0, 2));
  selection.selectCategory('crop');
  assert.equal(selection.selected, null);
  selection.selectCategory('flower');
  assert.equal(selection.selected, 'sunflower');
  assert.equal(createSpeciesSelection([]).selected, null);
});

test('selection timing distinguishes the final appearance without changing growing days', async () => {
  const { plantingTime } = await moduleReady;
  assert.equal(plantingTime(catalog[0]), '约 9 天盛开');
  assert.equal(plantingTime(catalog[2]), '约 30 天成熟');
  assert.equal(plantingTime(catalog[3]), '约 40 天成熟');
});
