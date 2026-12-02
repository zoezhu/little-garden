const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function videoController(artworkURL) {
  const source = fs.readFileSync(
    path.join(__dirname, '../../src/renderer/previews/plant-motion.js'),
    'utf8',
  );
  const start = source.indexOf('async function enableOverviewVideo(');
  const end = source.indexOf('\nfunction play(', start);
  assert.ok(start >= 0 && end > start);
  const video = {
    src: '',
    removeAttribute(name) {
      delete this[name];
    },
    load() {},
  };
  const warnings = [];
  const controller = vm.runInNewContext(
    `let overviewVideoAvailable = false; let videoRequest = 0;
     ${source.slice(start, end)}
     ({ enable: enableOverviewVideo, get available() { return overviewVideoAvailable; } });`,
    {
      artwork: { overviewVideo: 'assets/previews/plant-overview.mp4' },
      artworkURL,
      document: { querySelector: () => null },
      overviewVideo: video,
      stopOverviewVideo() {},
      console: { warn: (...args) => warnings.push(args) },
    },
  );
  return { controller, video, warnings };
}

test('disabling an overview video during decryption prevents stale playback from reappearing', async () => {
  let complete;
  const { controller, video } = videoController(
    () =>
      new Promise((resolve) => {
        complete = resolve;
      }),
  );
  const pending = controller.enable(true);
  assert.equal(controller.available, false);
  assert.equal(await controller.enable(false), false);
  complete('blob:late-video');
  assert.equal(await pending, false);
  assert.equal(controller.available, false);
  assert.equal(video.src, undefined);
});

test('video decryption failure remains optional and can be retried', async () => {
  let attempts = 0;
  const { controller, video, warnings } = videoController(async () => {
    if (++attempts === 1) throw Error('Artwork authentication failed');
    return 'blob:ready-video';
  });
  assert.equal(await controller.enable(true), false);
  assert.equal(controller.available, false);
  assert.equal(warnings.length, 1);
  assert.equal(await controller.enable(true), true);
  assert.equal(controller.available, true);
  assert.equal(video.src, 'blob:ready-video');
});
