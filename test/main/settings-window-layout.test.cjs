const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createSettingsWindowLayout } = require('../../src/main/settings-window-layout.cjs');

function windowAt(bounds, chrome = 28) {
  let current = { ...bounds };
  const writes = [];
  return {
    writes,
    moveTo(y) {
      current.y = y;
    },
    getBounds: () => ({ ...current }),
    getContentBounds: () => ({ ...current, height: current.height - chrome }),
    setBounds(next) {
      writes.push(next);
      current = { ...next };
    },
  };
}
const area = { x: 0, y: 0, width: 1200, height: 900 };

test('long pages grow within the screen and returning home restores its size and position', () => {
  const win = windowAt({ x: 100, y: 400, width: 600, height: 320 }),
    layout = createSettingsWindowLayout(() => area);
  assert.deepEqual(layout.fit(win, { page: 'settings', height: 1200 }), {
    x: 100,
    y: 90,
    width: 600,
    height: 810,
  });
  assert.deepEqual(layout.fit(win, { page: 'status', height: 0 }), {
    x: 100,
    y: 400,
    width: 600,
    height: 320,
  });
  const writes = win.writes.length;
  layout.fit(win, { page: 'status', height: 0 });
  assert.equal(win.writes.length, writes, 'Stable geometry avoids redundant native resizing');
});

test('manual moves on an expanded page carry through later page changes', () => {
  const win = windowAt({ x: 100, y: 400, width: 600, height: 320 }),
    layout = createSettingsWindowLayout(() => area);
  assert.equal(layout.fit(win, { page: 'settings', height: 700 }).y, 172);
  win.moveTo(225);
  assert.equal(layout.fit(win, { page: 'ending', height: 500 }).y, 372);
  assert.equal(layout.fit(win, { page: 'status', height: 0 }).y, 453);
});

test('new windows reset their anchor instead of inheriting the previous window position', () => {
  const layout = createSettingsWindowLayout(() => area),
    first = windowAt({ x: 100, y: 500, width: 600, height: 320 });
  layout.fit(first, { page: 'book', height: 1200 });
  layout.reset();
  const second = windowAt({ x: 100, y: 80, width: 600, height: 320 });
  layout.fit(second, { page: 'planting', height: 500 });
  assert.equal(layout.fit(second, { page: 'status', height: 0 }).y, 80);
});

test('content height includes window chrome and clamps to the matching display work area', () => {
  const workArea = { x: -1000, y: 24, width: 1000, height: 800 },
    win = windowAt({ x: -500, y: 100, width: 600, height: 320 });
  const layout = createSettingsWindowLayout((bounds) => {
    assert.equal(bounds.x, -500);
    return workArea;
  });
  assert.deepEqual(layout.fit(win, { page: 'settings', height: 400.1 }), {
    x: -600,
    y: 100,
    width: 600,
    height: 429,
  });
});

test('invalid renderer layout requests never inspect or resize a native window', () => {
  const layout = createSettingsWindowLayout(() => assert.fail('No display query expected'));
  for (const data of [
    undefined,
    null,
    {},
    { page: 'unknown', height: 100 },
    { page: 'settings', height: NaN },
    { page: 'settings', height: Infinity },
    { page: 'settings', height: -1 },
    { page: 'settings', height: 10001 },
    { page: 'status', height: '320' },
  ])
    assert.equal(layout.fit(null, data), undefined);
});
