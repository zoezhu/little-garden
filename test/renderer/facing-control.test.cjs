const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function control() {
  const source = fs.readFileSync(
    path.join(__dirname, '../../src/renderer/garden/garden-window.js'),
    'utf8',
  );
  const start = source.indexOf('function renderFacing(');
  const end = source.indexOf('\nfunction renderTransparency(', start);
  assert.ok(start >= 0 && end > start);
  const labels = { auto: {}, original: {} };
  const select = {
    value: 'auto',
    querySelector: (query) => labels[query.match(/value="([^"]+)"/)[1]],
  };
  const document = { activeElement: null };
  const render = vm.runInNewContext(source.slice(start, end) + '\nrenderFacing;', {
    $: () => select,
    document,
  });
  return { render, select, labels, document };
}
const state = (facing, nativeFacing, mirrored = false, activeFlowerId = 'first') => ({
  activeFlowerId,
  settings: facing === undefined ? {} : { facing },
  nativeFacing,
  mirrored,
});

test('facing controls describe front-facing and side-facing artwork without promising a head turn', () => {
  const h = control();
  h.render(state(undefined, 'front'));
  assert.equal(h.select.value, 'auto');
  assert.equal(h.labels.auto.textContent, '自动 · 保持原画');
  assert.equal(h.labels.original.textContent, '原画 · 正面');
  h.render(state('original', 'left'));
  assert.equal(h.select.value, 'original');
  assert.equal(h.labels.auto.textContent, '自动 · 朝向屏幕内侧');
  assert.equal(h.labels.original.textContent, '原画 · 向左');
  h.render(state('mirrored', 'right', true));
  assert.equal(h.select.value, 'mirrored');
  assert.equal(h.labels.original.textContent, '原画 · 向右');
});

test('legacy left/right preferences display their actual mirror effect without rewriting saved preferences', () => {
  const h = control();
  for (const mode of ['left', 'right']) {
    for (const mirrored of [false, true]) {
      const saved = state(mode, 'left', mirrored);
      h.render(saved);
      assert.equal(h.select.value, mirrored ? 'mirrored' : 'original');
      assert.equal(saved.settings.facing, mode);
    }
  }
});

test('focused facing selection survives older broadcasts but switching flowers loads the new selection', () => {
  const h = control();
  h.select.value = 'mirrored';
  h.document.activeElement = h.select;
  h.render(state('auto', 'front'), 'first');
  assert.equal(h.select.value, 'mirrored');
  h.render(state('original', 'right', false, 'second'), 'first');
  assert.equal(h.select.value, 'original');
});
