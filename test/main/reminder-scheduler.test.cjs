const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'),
  path = require('node:path'),
  vm = require('node:vm');
const { reminderText } = require('../../src/domain/reminder-copy.cjs');
const bubbleCopy = require('../../src/data/bubble-copy.json');
const main = fs.readFileSync(path.join(__dirname, '../../src/main/app.cjs'), 'utf8');
const scheduler = main.slice(
  main.indexOf('function reminderEligible('),
  main.indexOf('function previewNote('),
);

// The production scheduler, isolated from real windows and saved plants.
function setup(kinds = ['sunflower'], grouped = false) {
  let now = new Date(2026, 9, 16, 12).getTime(),
    idle = 0,
    saves = 0;
  const sent = [];
  const state = {
    flowers: kinds.map((kind, i) => ({
      id: String(i),
      flower: { kind, dead: false },
      settings: { reminders: 1, quietStart: 22, quietEnd: 9 },
      lastNote: now - 7200000,
      clockQuestion: false,
      shown: true,
    })),
  };
  class Clock extends Date {
    constructor(...args) {
      super(...(args.length ? args : [now]));
    }
    static now() {
      return now;
    }
  }
  const context = vm.createContext({
    Date: Clock,
    state,
    reminderText: (kind) => reminderText(kind, { random: () => 0 }),
    powerMonitor: { getSystemIdleTime: () => idle },
    visible: (id) => !!state.flowers.find((r) => r.id === id)?.shown,
    onVacation: (_now, s) => s.vacation === true,
    flowers: new Map(
      state.flowers.map((r) => [
        r.id,
        {
          win: { webContents: { send: (channel, text) => sent.push({ id: r.id, channel, text }) } },
        },
      ]),
    ),
    save: () => {
      saves++;
    },
  });
  context.runtime = (id) => context.flowers.get(grouped ? '0' : id);
  context.cluster = () => (grouped ? { memberIds: state.flowers.map((r) => r.id) } : null);
  vm.runInContext(scheduler, context);
  return {
    state,
    sent,
    remind: () => context.remind(),
    eligible: (r) => context.reminderEligible(r),
    get saves() {
      return saves;
    },
    get now() {
      return now;
    },
    idle: (value) => {
      idle = value;
    },
    hour: (value) => {
      now = new Date(2026, 9, 16, value).getTime();
    },
  };
}

test('one due plant is reminded per poll using its own daily copy without battery APIs', () => {
  const h = setup(['sunflower', 'daisy']);
  h.remind();
  assert.equal(h.saves, 1);
  assert.deepEqual(h.sent, [{ id: '0', channel: 'note', text: bubbleCopy.sunflower.daily[0] }]);
  assert.equal(h.state.flowers[0].lastNote, h.now);
  h.remind();
  assert.equal(h.saves, 2);
  assert.equal(h.sent[1].id, '1');
  assert.equal(h.sent[1].text, bubbleCopy.daisy.daily[0]);
  h.remind();
  assert.equal(h.sent.length, 2);
});

test('grouped reminders route to the shared window while identifying the individual flower', () => {
  const h = setup(['sunflower', 'daisy'], true);
  h.remind();
  h.remind();
  assert.deepEqual(structuredClone(h.sent), [
    { id: '0', channel: 'note', text: { flowerId: '0', text: bubbleCopy.sunflower.daily[0] } },
    { id: '0', channel: 'note', text: { flowerId: '1', text: bubbleCopy.daisy.daily[0] } },
  ]);
  assert.equal(h.state.flowers[1].lastNote, h.now);
});

test('hidden, ended, paused, quiet and vacationing plants stay silent', () => {
  const changes = {
    hidden: (h, r) => {
      r.shown = false;
    },
    dead: (h, r) => {
      r.flower.dead = true;
    },
    removed: (h) => {
      h.state.flowers = [];
    },
    vacation: (h, r) => {
      r.settings.vacation = true;
    },
    disabled: (h, r) => {
      r.settings.reminders = 0;
    },
    quiet: (h, r) => {
      r.settings.quietStart = 11;
      r.settings.quietEnd = 14;
    },
    idle: (h) => h.idle(301),
    notDue: (h, r) => {
      r.settings.reminders = 4;
    },
    clockQuestion: (h, r) => {
      r.clockQuestion = true;
    },
  };
  for (const [label, change] of Object.entries(changes)) {
    const h = setup(),
      r = h.state.flowers[0],
      last = r.lastNote;
    change(h, r);
    h.remind();
    assert.equal(h.sent.length, 0, label);
    assert.equal(h.saves, 0, label);
    assert.equal(r.lastNote, last, label);
  }
});

test('quiet-hour boundaries remain correct across midnight and within a day', () => {
  const h = setup(),
    r = h.state.flowers[0];
  r.lastNote = 1;
  for (const [hour, expected] of [
    [0, false],
    [8, false],
    [9, true],
    [21, true],
    [22, false],
    [23, false],
  ]) {
    h.hour(hour);
    assert.equal(Boolean(h.eligible(r)), expected, 'overnight ' + hour);
  }
  r.settings.quietStart = 10;
  r.settings.quietEnd = 15;
  for (const [hour, expected] of [
    [9, true],
    [10, false],
    [14, false],
    [15, true],
  ]) {
    h.hour(hour);
    assert.equal(Boolean(h.eligible(r)), expected, 'daytime ' + hour);
  }
});
