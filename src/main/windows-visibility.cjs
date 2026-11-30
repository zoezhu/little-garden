const fs = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');

// Own the native query and its per-window in-flight state. Garden records and
// desktop window runtimes stay separate; callbacks always re-check both by ID.
function createWindowsVisibilityPoller({
  desktopWindows,
  getRecord,
  advanceClock,
  applyGeometry,
  broadcast,
  platform = process.platform,
  pid = process.pid,
  runHelper = execFile,
  helperExists = fs.existsSync,
  helperPath = path.join(__dirname, 'native', 'visibility.ps1'),
}) {
  const helper = helperPath.replace(/app\.asar([\\/])/, 'app.asar.unpacked$1');
  return function pollWindowsVisibility() {
    if (platform === 'darwin' || !helperExists(helper)) return;
    for (const [id, runtime] of desktopWindows) {
      const record = getRecord(id);
      if (!record || runtime.helperBusy || record.settings.hidden || runtime.win.isDestroyed())
        continue;
      runtime.helperBusy = true;
      const bounds = runtime.win.getBounds(),
        handle = runtime.win.getNativeWindowHandle(),
        targetWindow =
          handle.length === 8
            ? handle.readBigInt64LE(0).toString()
            : handle.readInt32LE(0).toString();
      runHelper(
        'powershell.exe',
        [
          '-NoProfile',
          '-ExecutionPolicy',
          'Bypass',
          '-File',
          helper,
          String(pid),
          String(bounds.x),
          String(bounds.y),
          String(bounds.width),
          String(bounds.height),
          targetWindow,
        ],
        { timeout: 6000, windowsHide: true },
        (error, output) => {
          runtime.helperBusy = false;
          if (
            error ||
            runtime.win.isDestroyed() ||
            desktopWindows.get(id) !== runtime ||
            !getRecord(id)
          )
            return;
          try {
            const result = JSON.parse(output);
            // Account for elapsed time under the previous visibility first.
            advanceClock();
            const current = getRecord(id);
            if (!current || desktopWindows.get(id) !== runtime || runtime.win.isDestroyed()) return;
            runtime.occluded = !current.settings.top && result.covered;
            const fullscreenChanged = runtime.full !== !!result.fullscreen;
            runtime.full = !!result.fullscreen;
            if (fullscreenChanged) applyGeometry(id);
            broadcast();
          } catch {}
        },
      );
    }
  };
}

module.exports = { createWindowsVisibilityPoller };
