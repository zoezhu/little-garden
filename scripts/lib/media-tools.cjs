const path = require('node:path');
const { spawnSync } = require('node:child_process');

// Resolve executables only for exports; opening a preview needs no media tools.
function resolveMediaTools({ probe = false, env = process.env, run = spawnSync } = {}) {
  const ffmpeg = env.BLOOM_FFMPEG || 'ffmpeg';
  const tools = { ffmpeg };
  if (probe) {
    const sibling = path.dirname(ffmpeg) !== '.';
    tools.ffprobe =
      env.BLOOM_FFPROBE ||
      (sibling
        ? path.join(path.dirname(ffmpeg), process.platform === 'win32' ? 'ffprobe.exe' : 'ffprobe')
        : 'ffprobe');
  }
  for (const [name, executable] of Object.entries(tools)) {
    const result = run(executable, ['-version'], { encoding: 'utf8', timeout: 10000, env });
    if (result.error || result.status !== 0)
      throw Error(
        `Cannot run ${name}: ${executable}. Install it on PATH or set BLOOM_${name.toUpperCase()}.`,
        { cause: result.error },
      );
  }
  return tools;
}

module.exports = { resolveMediaTools };
