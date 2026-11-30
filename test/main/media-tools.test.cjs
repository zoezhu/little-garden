const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { resolveMediaTools } = require('../../scripts/lib/media-tools.cjs');

test('media exports honor explicit tools and otherwise use PATH or a sibling ffprobe', () => {
  const calls = [];
  const run = (file, args, options) => {
    calls.push({ file, args, options });
    return { status: 0 };
  };
  assert.deepEqual(resolveMediaTools({ env: {}, run }), { ffmpeg: 'ffmpeg' });
  assert.deepEqual(resolveMediaTools({ probe: true, env: {}, run }), {
    ffmpeg: 'ffmpeg',
    ffprobe: 'ffprobe',
  });
  const ffmpeg = path.resolve('tool directory', 'ffmpeg');
  assert.equal(
    resolveMediaTools({ probe: true, env: { BLOOM_FFMPEG: ffmpeg }, run }).ffprobe,
    path.join(path.dirname(ffmpeg), process.platform === 'win32' ? 'ffprobe.exe' : 'ffprobe'),
  );
  assert.equal(
    resolveMediaTools({
      probe: true,
      env: { BLOOM_FFMPEG: ffmpeg, BLOOM_FFPROBE: 'custom-probe' },
      run,
    }).ffprobe,
    'custom-probe',
  );
  assert.ok(calls.every(({ args }) => args.length === 1 && args[0] === '-version'));
});

test('missing or failing media tools stop exports with an actionable error', () => {
  for (const result of [{ error: Error('ENOENT') }, { status: 1 }, { signal: 'SIGTERM' }]) {
    assert.throws(
      () => resolveMediaTools({ env: {}, run: () => result }),
      /Install it on PATH or set BLOOM_FFMPEG/,
    );
  }
});
