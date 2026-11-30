const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { createWindowsVisibilityPoller } = require('../../src/main/windows-visibility.cjs');

// Run the actual main-process polling function with native-window and process
// effects mocked. PowerShell/User32 and real multi-monitor behavior require
// Windows validation; this test does not claim to emulate those APIs.
function harness({
  platform = 'win32',
  directory = 'C:\\Bloom\\resources\\app.asar\\src\\main',
  helperPresent = true,
} = {}) {
  const records = new Map(),
    flowers = new Map(),
    calls = [],
    checkedPaths = [],
    geometry = [];
  let ticks = 0,
    sends = 0;
  const history = [];
  const check = createWindowsVisibilityPoller({
    platform,
    pid: 450,
    helperPath: path.win32.join(directory, 'native', 'visibility.ps1'),
    helperExists(file) {
      checkedPaths.push(file);
      return helperPresent;
    },
    desktopWindows: flowers,
    getRecord: (id) => records.get(id),
    runHelper(command, args, options, callback) {
      calls.push({ command, args: Array.from(args), options, callback });
    },
    advanceClock() {
      ticks++;
      history.push({
        event: 'tick',
        occluded: [...flowers.values()].map((runtime) => runtime.occluded),
      });
    },
    applyGeometry: (id) => geometry.push(id),
    broadcast() {
      sends++;
      history.push({
        event: 'broadcast',
        occluded: [...flowers.values()].map((runtime) => runtime.occluded),
      });
    },
  });
  function add(id, number, { bytes = 8, hidden = false, top = false, x = 0, y = 0 } = {}) {
    const handle = Buffer.alloc(bytes);
    if (bytes === 8) handle.writeBigInt64LE(BigInt(number));
    else handle.writeInt32LE(Number(number));
    const record = { settings: { hidden, top } },
      runtime = {
        helperBusy: false,
        full: false,
        occluded: false,
        win: {
          getBounds: () => ({ x, y, width: 220, height: 341 }),
          getNativeWindowHandle: () => handle,
          isDestroyed: () => false,
        },
      };
    records.set(id, record);
    flowers.set(id, runtime);
    return runtime;
  }
  return {
    check,
    add,
    calls,
    checkedPaths,
    records,
    flowers,
    geometry,
    history,
    get ticks() {
      return ticks;
    },
    get sends() {
      return sends;
    },
  };
}

test('same-sized plants send distinct exact signed HWNDs and their own positions to PowerShell', () => {
  const h = harness();
  h.add('front', 9007199254740993n, { x: 100, y: 200 });
  h.add('back', -9007199254740993n, { x: 2200, y: 300 });
  h.check();
  assert.equal(h.calls.length, 2);
  for (const call of h.calls) {
    assert.equal(call.command, 'powershell.exe');
    assert.equal(call.options.windowsHide, true);
    assert.equal(call.options.timeout, 6000);
    assert.equal(
      call.args[4],
      'C:\\Bloom\\resources\\app.asar.unpacked\\src\\main\\native\\visibility.ps1',
    );
  }
  assert.deepEqual(h.calls[0].args.slice(5), [
    '450',
    '100',
    '200',
    '220',
    '341',
    '9007199254740993',
  ]);
  assert.deepEqual(h.calls[1].args.slice(5), [
    '450',
    '2200',
    '300',
    '220',
    '341',
    '-9007199254740993',
  ]);
  assert.ok(h.checkedPaths.every((file) => file.includes('app.asar.unpacked')));
});

test('32-bit native handles are sign-extended consistently with IntPtr.ToInt64', () => {
  const h = harness();
  h.add('signed32', -2147483648, { bytes: 4 });
  h.check();
  assert.equal(h.calls[0].args.at(-1), '-2147483648');
});

test('out-of-order helper results affect only their corresponding plant', () => {
  const h = harness(),
    first = h.add('front', 101),
    second = h.add('back', 202, { x: 2200 });
  h.check();
  h.check();
  assert.equal(h.calls.length, 2, 'in-flight helper calls are not duplicated');
  h.calls[1].callback(null, JSON.stringify({ covered: true, fullscreen: false }));
  assert.equal(second.occluded, true);
  assert.equal(second.full, false);
  assert.equal(first.occluded, false);
  assert.equal(first.helperBusy, true);
  h.calls[0].callback(null, JSON.stringify({ covered: false, fullscreen: true }));
  assert.equal(first.full, true);
  assert.equal(second.full, false);
  assert.deepEqual(h.geometry, ['front']);
  assert.equal(first.helperBusy, false);
  assert.equal(second.helperBusy, false);
  assert.equal(h.ticks, 2);
  assert.equal(h.sends, 2);
});

test('hidden plants and macOS do not invoke the Windows helper', () => {
  const h = harness();
  h.add('hidden', 101, { hidden: true });
  h.check();
  assert.equal(h.calls.length, 0);
  const mac = harness({ platform: 'darwin' });
  mac.add('visible', 101);
  mac.check();
  assert.equal(mac.calls.length, 0);
  assert.equal(mac.checkedPaths.length, 0);
});

test('elapsed time uses previous visibility and delayed results read the current plant settings', () => {
  const h = harness(),
    runtime = h.add('plant', 101);
  h.check();
  h.calls[0].callback(null, JSON.stringify({ covered: true, fullscreen: false }));
  assert.deepEqual(h.history, [
    { event: 'tick', occluded: [false] },
    { event: 'broadcast', occluded: [true] },
  ]);
  h.check();
  h.records.set('plant', { settings: { hidden: false, top: true } });
  h.calls[1].callback(null, JSON.stringify({ covered: true, fullscreen: false }));
  assert.equal(runtime.occluded, false, 'a newly enabled top setting ignores stale covered status');
  assert.deepEqual(h.history.slice(2), [
    { event: 'tick', occluded: [true] },
    { event: 'broadcast', occluded: [false] },
  ]);
});

test('late results for removed, destroyed or replaced desktop windows cannot affect live plants', () => {
  for (const retire of [
    (h) => h.records.delete('plant'),
    (h) => h.flowers.delete('plant'),
    (_h, runtime) => {
      runtime.win.isDestroyed = () => true;
    },
    (h) => h.add('plant', 202),
  ]) {
    const h = harness(),
      previous = h.add('plant', 101);
    h.check();
    retire(h, previous);
    h.calls[0].callback(null, JSON.stringify({ covered: true, fullscreen: true }));
    assert.equal(previous.helperBusy, false);
    assert.equal(previous.occluded, false);
    assert.equal(previous.full, false);
    assert.equal(h.ticks, 0);
    assert.equal(h.sends, 0);
    assert.deepEqual(h.geometry, []);
    if (h.flowers.has('plant')) {
      assert.equal(h.flowers.get('plant').occluded, false);
      assert.equal(h.flowers.get('plant').full, false);
    }
  }
});

test('helper failures release the busy flag and missing helpers or destroyed windows stay idle', () => {
  const h = harness(),
    runtime = h.add('plant', 101);
  h.check();
  h.calls[0].callback(Error('helper timed out'));
  assert.equal(runtime.helperBusy, false);
  h.check();
  h.calls[1].callback(null, '{invalid JSON');
  assert.equal(runtime.helperBusy, false);
  assert.equal(h.ticks, 0);
  assert.equal(h.sends, 0);
  h.check();
  assert.equal(h.calls.length, 3, 'a failed query does not block the next poll');
  const missing = harness({ helperPresent: false });
  missing.add('plant', 101);
  missing.check();
  assert.equal(missing.calls.length, 0);
  const destroyed = harness();
  destroyed.add('plant', 101).win.isDestroyed = () => true;
  destroyed.check();
  assert.equal(destroyed.calls.length, 0);
});
