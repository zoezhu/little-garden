const { test } = require('node:test');
const assert = require('node:assert/strict');
const moduleReady = import('../../src/renderer/garden/plant-library-view.js');

function node(tag) {
  return {
    tag,
    hidden: false,
    disabled: false,
    textContent: '',
    children: [],
    attributes: {},
    append(...children) {
      this.children.push(...children);
    },
    replaceChildren(...children) {
      this.children = children;
    },
    setAttribute(key, value) {
      this.attributes[key] = value;
    },
    removeAttribute(key) {
      delete this.attributes[key];
      if (key === 'value') delete this.value;
    },
  };
}

function snapshot(overrides = {}) {
  return {
    autoCheck: true,
    status: 'available',
    currentVersion: 'built-in',
    lastChecked: 1234,
    pendingVersion: null,
    progress: null,
    error: '',
    notification: true,
    available: {
      version: 'plants-2',
      notes: '增加一种作物，修正郁金香画稿。',
      bytes: 2 * 1024 * 1024,
      added: [{ id: 'cucumber', name: '黄瓜', notes: '十二个成长阶段。' }],
      updated: [{ id: 'tulip', name: '郁金香', notes: '花瓣边缘更自然。' }],
      affected: [{ id: 'mine', kind: 'tulip', name: '<小香>' }],
    },
    ...overrides,
  };
}

async function harness(initial = snapshot()) {
  const { createPlantLibraryView } = await moduleReady;
  const nodes = {},
    badge = node('span'),
    calls = [],
    replies = [];
  const document = {
    createElement: node,
    querySelector: () => badge,
  };
  const root = node('section');
  root.ownerDocument = document;
  root.querySelector = (selector) => {
    const id = selector.replace('#plant-library-', '');
    return (nodes[id] ||= node('div'));
  };
  let changes = 0;
  const view = createPlantLibraryView(root, {
    call(action, data) {
      calls.push({ action, data });
      return new Promise((resolve, reject) => replies.push({ resolve, reject }));
    },
    onChange() {
      changes++;
    },
  });
  view.render(initial);
  return {
    view,
    nodes,
    badge,
    calls,
    replies,
    root,
    get changes() {
      return changes;
    },
  };
}

test('updates stay collapsed and require an explicit reviewed download click', async () => {
  const h = await harness();
  assert.equal(h.badge.hidden, false);
  assert.equal(h.nodes.details.hidden, true);
  assert.equal(h.nodes['auto-check'].checked, true);
  assert.equal(h.calls.length, 0, 'rendering a discovered update never fetches content');
  assert.equal(h.nodes.download.onclick(), null, 'a programmatic click cannot bypass review');
  h.nodes.review.onclick();
  assert.equal(h.nodes.details.hidden, false);
  assert.equal(h.nodes.review.attributes['aria-expanded'], 'true');
  assert.equal(h.calls.length, 0, 'reading the notes still does not download');
  assert.equal(h.nodes.changes.children.length, 2);
  assert.equal(h.nodes.changes.children[0].children[0].textContent, '新增 · 黄瓜');
  assert.equal(h.nodes.changes.children[1].children[0].textContent, '更新 · 郁金香');
  assert.equal(h.nodes.affected.textContent, '涉及已种植物：「<小香>」。');
  assert.equal(h.nodes['download-size'].textContent, '下载约 2.0 MB');
  const downloading = h.nodes.download.onclick();
  assert.deepEqual(h.calls, [{ action: 'library-download', data: { version: 'plants-2' } }]);
  assert.equal(h.nodes.download.disabled, true);
  assert.equal(h.nodes.download.onclick(), null, 'double clicks never start another transfer');
  h.view.render(snapshot({ status: 'downloading', progress: { received: 500, total: 1000 } }));
  assert.equal(h.nodes['progress-bar'].value, 500);
  assert.match(h.nodes['progress-text'].textContent, /50%/);
  h.replies[0].resolve(snapshot({ status: 'ready', pendingVersion: 'plants-2' }));
  await downloading;
  assert.match(h.nodes.status.textContent, /下次启动/);
  assert.equal(h.nodes.details.hidden, true);
  assert.equal(h.nodes.progress.hidden, true);
  assert.equal(h.badge.hidden, true);
  assert.equal(h.calls.length, 1, 'finishing never restarts the app or requests another update');
});

test('deferring and checking only issue their named actions, without accepting an update', async () => {
  const h = await harness();
  h.nodes.review.onclick();
  const deferred = h.nodes.defer.onclick();
  assert.equal(h.nodes.details.hidden, true);
  assert.deepEqual(h.calls, [{ action: 'library-defer', data: undefined }]);
  h.replies[0].resolve(snapshot({ notification: false }));
  await deferred;
  assert.equal(h.badge.hidden, true);
  assert.equal(h.nodes.review.hidden, false, 'the deferred update remains available to review');
  const checking = h.nodes.check.onclick();
  assert.equal(h.nodes.check.disabled, true);
  assert.match(h.nodes.check.textContent, /检查中/);
  h.replies[1].resolve(snapshot());
  await checking;
  assert.deepEqual(
    h.calls.map((call) => call.action),
    ['library-defer', 'library-check'],
  );
  assert.equal(h.nodes.details.hidden, true);
});

test('a new announced version invalidates the previous review and download consent', async () => {
  const h = await harness();
  h.nodes.review.onclick();
  const newer = snapshot();
  newer.available.version = 'plants-3';
  h.view.render(newer);
  assert.equal(h.nodes.details.hidden, true);
  assert.equal(h.nodes.download.onclick(), null);
  assert.equal(h.calls.length, 0);
  h.nodes.review.onclick();
  const updating = h.nodes.download.onclick();
  assert.deepEqual(h.calls[0].data, { version: 'plants-3' });
  h.replies[0].resolve({ ...newer, pendingVersion: 'plants-3', status: 'ready' });
  await updating;
});

test('automatic-check preference waits for persistence and restores itself after failure', async () => {
  const h = await harness(snapshot({ status: 'idle', available: null, notification: false }));
  const changing = h.nodes['auto-check'].onchange({ target: { checked: false } });
  assert.equal(h.nodes['auto-check'].checked, false);
  assert.equal(h.nodes['auto-check'].disabled, true);
  h.view.render(snapshot({ status: 'idle', available: null, notification: false }));
  assert.equal(h.nodes['auto-check'].checked, false, 'early broadcasts cannot undo pending intent');
  h.replies[0].reject(Error('设置没有保存成功。'));
  await changing;
  assert.equal(h.nodes['auto-check'].checked, true);
  assert.equal(h.nodes['auto-check'].disabled, false);
  assert.match(h.nodes.error.textContent, /设置没有保存成功/);
  const retry = h.nodes['auto-check'].onchange({ target: { checked: false } });
  h.replies[1].resolve(snapshot({ autoCheck: false, status: 'idle', available: null }));
  await retry;
  assert.equal(h.nodes['auto-check'].checked, false);
  assert.deepEqual(h.calls, [
    { action: 'library-auto-check', data: { enabled: false } },
    { action: 'library-auto-check', data: { enabled: false } },
  ]);
});

test('download failures keep the review available and permit an explicit retry', async () => {
  const h = await harness();
  h.nodes.review.onclick();
  const downloading = h.nodes.download.onclick();
  h.replies[0].reject(Error('网络连接中断。'));
  await downloading;
  assert.equal(h.nodes.details.hidden, false);
  assert.equal(h.nodes.download.disabled, false);
  assert.equal(h.nodes.download.textContent, '重试下载');
  h.view.render(snapshot());
  assert.match(h.nodes.error.textContent, /网络连接中断/);
  assert.match(h.nodes.error.textContent, /本机植物不受影响/);
  const retry = h.nodes.download.onclick();
  h.replies[1].resolve(snapshot({ status: 'ready', pendingVersion: 'plants-2' }));
  await retry;
  assert.equal(h.nodes.error.hidden, true);
  assert.equal(h.calls.length, 2);
});

test('an error snapshot from the updater reports a failed download and offers a retry', async () => {
  const h = await harness();
  h.nodes.review.onclick();
  const downloading = h.nodes.download.onclick();
  const failed = snapshot({ status: 'error', error: '植物库图片校验失败，未启用下载内容。' });
  h.view.render(failed);
  h.replies[0].resolve(failed);
  await downloading;
  assert.match(h.nodes.status.textContent, /更新未完成/);
  assert.equal(h.nodes.details.hidden, false);
  assert.equal(h.nodes.download.disabled, false);
  assert.equal(h.nodes.download.textContent, '重试下载');
  assert.match(h.nodes.error.textContent, /图片校验失败/);
  assert.equal(h.calls.length, 1, 'an unsuccessful download never retries automatically');

  const retry = h.nodes.download.onclick();
  h.replies[1].resolve(snapshot({ status: 'ready', pendingVersion: 'plants-2' }));
  await retry;
  assert.equal(h.nodes.error.hidden, true);
  assert.equal(h.nodes.details.hidden, true);
  assert.match(h.nodes.status.textContent, /下次启动/);
  assert.equal(h.calls.length, 2);
});

test('incompatible updates explain the required app version and cannot be downloaded', async () => {
  const unsupported = snapshot({ status: 'incompatible' });
  unsupported.available.minAppVersion = '2.0.0';
  const h = await harness(unsupported);
  h.nodes.review.onclick();
  assert.equal(h.nodes.compatibility.hidden, false);
  assert.match(h.nodes.compatibility.textContent, /2\.0\.0/);
  assert.equal(h.nodes.download.disabled, true);
  assert.equal(h.nodes.download.onclick(), null);
  assert.equal(h.calls.length, 0);
  h.view.render(null);
  assert.equal(h.nodes.check.disabled, true);
  assert.equal(h.nodes.check.onclick(), null);
});
