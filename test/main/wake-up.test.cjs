const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'),
  path = require('node:path'),
  vm = require('node:vm');
const { DAY, create } = require('../../src/domain/lifecycle.cjs');
const { normalizeGarden } = require('../../src/domain/garden.cjs');
const { DEFAULT_SETTINGS } = require('../../src/domain/preferences.cjs');
const { absenceTime } = require('../../src/domain/absence.cjs');
const { advanceFlowerRecord } = require('../../src/domain/flower-book.cjs');
const {
  displayClockPolicy,
  resetDisplayClock,
  setPlantDisplay,
} = require('../../src/domain/plant-display.cjs');
const source = fs.readFileSync(path.join(__dirname, '../../src/main/app.cjs'), 'utf8');
const catchUp = source.slice(
  source.indexOf('function catchUp('),
  source.indexOf('function payload('),
);

test('startup and wake-up skip ended plants and only question living plants after a long absence', () => {
  const dead = { flower: { dead: true }, clockQuestion: true, settings: {} };
  const alive = { flower: { dead: false, checked: 1 }, clockQuestion: false, settings: {} };
  const normal = { flower: { dead: false, checked: 99 }, clockQuestion: false, settings: {} };
  const calls = [];
  const context = vm.createContext({
    DAY: 1,
    state: { flowers: [dead, alive, normal] },
    displayRequests: new Map(),
    absenceTime: (checked, now) => now - checked,
    displayClockPolicy: (record) => record.settings,
    advanceFlowerRecord: (_garden, record, now, visible) => calls.push({ record, now, visible }),
  });
  vm.runInContext(catchUp + '\ncatchUp(100);', context);
  assert.equal(dead.clockQuestion, false);
  assert.equal(alive.clockQuestion, true);
  assert.equal(normal.clockQuestion, false);
  assert.deepEqual(calls, [{ record: normal, now: 100, visible: false }]);
});

function clockHarness(hidden) {
  let now = new Date('2026-02-02T12:00:00').getTime();
  const garden = normalizeGarden(
    {
      flowers: [
        {
          id: 'corn',
          flower: {
            ...create('corn', '', now - 5 * DAY),
            checked: now,
            lastSeen: now,
            growth: 2 * DAY,
            wilt: 0.3,
          },
          settings: { ...DEFAULT_SETTINGS, hidden },
        },
      ],
    },
    DEFAULT_SETTINGS,
  );
  const context = vm.createContext({
    DAY,
    state: garden,
    displayRequests: new Map(),
    lastTick: now,
    Date: class extends Date {
      static now() {
        return now;
      }
    },
    absenceTime,
    displayClockPolicy,
    resetDisplayClock,
    advanceFlowerRecord,
    visible: () => context.state.flowers[0].settings.hidden !== true,
    save() {},
    send() {},
    payload() {},
  });
  const tick = source.slice(source.indexOf('function tick('), source.indexOf('function catchUp(')),
    clockAction = source.slice(
      source.indexOf("  if (action === 'clock')"),
      source.indexOf("  if (action === 'export')"),
    );
  vm.runInContext(
    `${tick}\n${catchUp}\nfunction answerClock(data) {
      const action='clock', r=state.flowers[0];
      ${clockAction}
    }`,
    context,
  );
  return {
    context,
    run: (code) => vm.runInContext(code, context),
    setNow: (time) => (now = time),
    now: () => now,
    record: () => context.state.flowers[0],
  };
}

const lifeCounters = (record) =>
  Object.fromEntries(
    ['growth', 'together', 'wilt', 'dead'].map((key) => [key, record.flower[key]]),
  );

test('startup, wake-up and live ticks flag clock rollback without advancing displayed or hidden plants', () => {
  for (const hidden of [false, true])
    for (const action of ['catchUp(Date.now())', 'tick()']) {
      const h = clockHarness(hidden),
        before = structuredClone(h.record().flower);
      h.setNow(h.now() - DAY);
      h.run(action);
      assert.equal(h.record().clockQuestion, true);
      assert.deepEqual(h.record().flower, before);
      assert.throws(() => h.run("answerClock('elapsed')"), /电脑时间早于上次记录/);
      assert.equal(h.record().clockQuestion, true);
      assert.deepEqual(h.record().flower, before);
    }
});

test('a pending first painting does not advance life or create history events', () => {
  const h = clockHarness(false),
    before = structuredClone(h.context.state);
  h.context.displayRequests.set('corn', Symbol('display'));
  h.setNow(h.now() + 3 * DAY);
  h.run('tick();catchUp(Date.now())');
  assert.deepEqual(h.context.state, before);
});

test('correcting a hidden plant clock preserves its appearance and normal timing resumes after showing it', () => {
  const h = clockHarness(true),
    original = lifeCounters(h.record()),
    originalTime = h.now();
  h.setNow(originalTime + 60 * DAY);
  h.run('catchUp(Date.now())');
  assert.equal(h.record().clockQuestion, false);
  assert.deepEqual(lifeCounters(h.record()), original);

  h.setNow(originalTime - DAY);
  h.run('catchUp(Date.now())');
  assert.equal(h.record().clockQuestion, true);
  h.run("answerClock('protect')");
  assert.equal(h.record().clockQuestion, false);
  assert.equal(h.record().flower.checked, h.now());
  assert.equal(h.record().flower.lastSeen, h.now());
  assert.deepEqual(lifeCounters(h.record()), original);

  h.setNow(originalTime + 30 * DAY);
  h.run('catchUp(Date.now())');
  assert.equal(h.record().clockQuestion, false);
  assert.deepEqual(lifeCounters(h.record()), original);
  h.context.state = setPlantDisplay(
    h.context.state,
    { flowerId: 'corn', clusterId: null, shown: true },
    h.now(),
  );
  h.run('lastTick=Date.now();tick()');
  h.setNow(h.now() + 60000);
  h.run('tick()');
  assert.equal(h.record().clockQuestion, false);
  assert.equal(h.record().flower.together, original.together + 60000);
  assert.ok(h.record().flower.wilt < original.wilt);

  // A second correction while shown must not leave a formerly hidden future
  // interval that freezes growth when the corrected clock reaches it again.
  h.setNow(originalTime);
  h.run('tick()');
  assert.equal(h.record().clockQuestion, true);
  const visible = lifeCounters(h.record());
  h.run("answerClock('protect')");
  assert.deepEqual(lifeCounters(h.record()), visible);
  h.setNow(originalTime + 60000);
  h.run('tick()');
  assert.equal(h.record().clockQuestion, false);
  assert.equal(h.record().flower.together, visible.together + 60000);
  assert.ok(h.record().flower.wilt < visible.wilt);
});
