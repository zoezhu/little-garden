const { test } = require('node:test');
const assert = require('node:assert/strict');
const approved = require('../../src/data/bubble-copy.json');

const modules = Promise.all([
  import('../../src/renderer/desktop/plant-greeting.js'),
  import('../../src/renderer/desktop/note-motion.js'),
  import('../../src/data/species.js'),
]);

// Run nested timers at their scheduled time, even when advancing in one jump.
function fakeClock() {
  let now = 0,
    nextId = 0;
  const pending = new Map();
  return {
    get now() {
      return now;
    },
    get pending() {
      return pending.size;
    },
    setTimeout(fn, delay) {
      const id = ++nextId;
      pending.set(id, { at: now + delay, fn });
      return id;
    },
    clearTimeout(id) {
      pending.delete(id);
    },
    advance(target) {
      assert.ok(target >= now, 'test clock must move forward');
      let steps = 0;
      for (;;) {
        const job = [...pending]
          .filter(([, job]) => job.at <= target)
          .sort((a, b) => a[1].at - b[1].at || a[0] - b[0])[0];
        if (!job) break;
        assert.ok(++steps < 10000, 'unexpected unbounded timer loop');
        pending.delete(job[0]);
        now = job[1].at;
        job[1].fn();
      }
      now = target;
    },
  };
}

async function harness(clock = fakeClock()) {
  const [{ notePresentation }, { noteMotion }] = await modules;
  const events = [];
  const record = (type, ...value) => events.push({ at: clock.now, type, value });
  const motion = noteMotion(() => record('sway'), clock);
  const presentation = notePresentation(
    {
      showName: (name) => record('name', name),
      showMessage: (text, name) => record('message', text, name),
      hide: () => record('hide'),
      startMotion(action) {
        record('start-motion', action);
        if (action) record('interaction', action);
        else motion.start();
      },
      stopMotion() {
        record('stop-motion');
        motion.cancel();
      },
    },
    clock,
  );
  return {
    clock,
    events,
    presentation,
    of: (type) => events.filter((event) => event.type === type),
  };
}

test('active responses are distinct from every reminder and pair nine short lines with three gestures', async () => {
  const [{ plantGreeting }, , { speciesList }] = await modules;
  const reminders = new Set(speciesList.flatMap((kind) => approved[kind.id].daily));
  for (const kind of speciesList) {
    const flower = Object.freeze({
      kind: kind.id,
      name: '  小花「' + kind.name + '」  ',
      growth: 12345,
      checked: 67890,
      wilt: 0,
      dead: false,
    });
    const before = structuredClone(flower),
      responses = [];
    for (let turn = 0; turn < 18; turn++) {
      const greeting = plantGreeting(flower, turn);
      assert.equal(greeting.name, flower.name.trim());
      assert.equal(greeting.action, ['wave', 'nod', 'peek'][turn % 3]);
      assert.ok(!reminders.has(greeting.text));
      assert.ok(!/陪伴|相伴|陪你/.test(greeting.text));
      assert.ok(greeting.text.length <= 22);
      assert.equal(
        greeting.text,
        approved[kind.id].greeting[greeting.action][Math.floor((turn % 9) / 3)],
      );
      if (turn < 9) responses.push(greeting.text);
      else assert.equal(greeting.text, responses[turn - 9]);
    }
    assert.equal(new Set(responses).size, 9);
    assert.deepEqual(flower, before);
  }
});

test('names retain safe species fallbacks and unknown plants still get an active response', async () => {
  const [{ plantGreeting }, , { speciesList }] = await modules;
  assert.equal(plantGreeting(null), null);
  assert.equal(plantGreeting(undefined), null);
  for (const kind of speciesList) {
    for (const name of ['', undefined, '  '])
      assert.equal(plantGreeting({ kind: kind.id, name, wilt: 0 }).name, kind.name);
  }
  assert.deepEqual(plantGreeting({ kind: 'unknown', name: '', wilt: 0 }), {
    name: '小花',
    text: '嗨，看到你了。',
    action: 'wave',
  });
  assert.equal(plantGreeting({ kind: 'sunflower', name: '<b>小花</b>' }).name, '<b>小花</b>');
});

test('wilted plants acknowledge gently, dead plants remain still and make no living response', async () => {
  const [{ plantGreeting }, , { speciesList }] = await modules;
  for (const kind of speciesList) {
    const f = { kind: kind.id, name: '小小', wilt: 0, dead: false };
    for (const wilt of [0.0001, 0.5, 1])
      for (let turn = 0; turn < 3; turn++) {
        const response = plantGreeting({ ...f, wilt }, turn);
        assert.notEqual(response.text, plantGreeting(f, turn).text);
        assert.equal(response.text, approved[kind.id].recovering[response.action]);
        assert.equal(response.action, ['wave', 'nod', 'peek'][turn]);
      }
    for (const wilt of [0, 1])
      assert.deepEqual(plantGreeting({ ...f, wilt, dead: true }), {
        name: '小小',
        text: approved[kind.id].ended,
        action: null,
      });
  }
});

test('response selection is bounded, deterministic and independent of the wall clock', async () => {
  const [{ plantGreeting }] = await modules;
  const f = Object.freeze({ kind: 'sunflower', name: '小黄', wilt: 0 });
  for (const turn of [NaN, Infinity, -Infinity, '1', null, undefined])
    assert.deepEqual(plantGreeting(f, turn), plantGreeting(f, 0));
  for (const turn of [-3.9, -1, 0, 1.9, 1000001])
    assert.deepEqual(plantGreeting(f, turn), plantGreeting(f, Math.abs(Math.trunc(turn)) % 9));
});

test('name appears for 600ms, then the new gesture responds immediately once and the message lasts 13s', async () => {
  const [{ GREETING_NAME_MS, NOTE_VISIBLE_MS }] = await modules;
  assert.equal(GREETING_NAME_MS, 600);
  assert.equal(NOTE_VISIBLE_MS, 13000);
  const h = await harness();
  h.presentation.greet({ name: '小黄', text: '嗨，看到你了。', action: 'wave' });
  assert.deepEqual(h.of('name'), [{ at: 0, type: 'name', value: ['小黄'] }]);
  h.clock.advance(599);
  assert.equal(h.of('message').length, 0);
  assert.equal(h.of('interaction').length, 0);
  h.clock.advance(600);
  assert.deepEqual(h.of('message'), [
    { at: 600, type: 'message', value: ['嗨，看到你了。', '小黄'] },
  ]);
  assert.deepEqual(h.of('interaction'), [{ at: 600, type: 'interaction', value: ['wave'] }]);
  h.clock.advance(13599);
  assert.deepEqual(
    h.of('hide').map((e) => e.at),
    [0],
  );
  assert.equal(h.of('sway').length, 0);
  h.clock.advance(13600);
  assert.deepEqual(
    h.of('hide').map((e) => e.at),
    [0, 13600],
  );
  assert.equal(h.clock.pending, 0);
  h.clock.advance(100000);
  assert.equal(h.of('interaction').length, 1);
});

test('a dead greeting shows its text without invoking either motion channel', async () => {
  const h = await harness();
  h.presentation.greet({ name: '小黄', text: '已结束', action: null });
  h.clock.advance(13600);
  assert.equal(h.of('message').length, 1);
  assert.equal(h.of('interaction').length, 0);
  assert.equal(h.of('sway').length, 0);
  assert.equal(h.of('start-motion').length, 0);
  assert.equal(h.clock.pending, 0);
});

test('repeated greetings replace their old message, action and expiry instead of stacking', async () => {
  const h = await harness();
  h.presentation.greet({ name: '旧名', text: '旧话', action: 'wave' });
  h.clock.advance(400);
  h.presentation.greet({ name: '新名', text: '新话', action: 'nod' });
  h.clock.advance(999);
  assert.equal(h.of('message').length, 0);
  h.clock.advance(1000);
  assert.deepEqual(
    h.of('message').map((e) => [e.at, ...e.value]),
    [[1000, '新话', '新名']],
  );
  h.clock.advance(1500);
  h.presentation.greet({ name: '新名', text: '再说一句', action: 'peek' });
  h.clock.advance(15100);
  assert.deepEqual(
    h.of('interaction').map((e) => [e.at, ...e.value]),
    [
      [1000, 'nod'],
      [2100, 'peek'],
    ],
  );
  assert.deepEqual(
    h.of('hide').map((e) => e.at),
    [0, 400, 1500, 15100],
  );
  assert.equal(h.of('sway').length, 0);
  assert.equal(h.clock.pending, 0);
});

test('cancel is safe before, during and after interaction and prevents all remaining callbacks', async () => {
  for (const at of [0, 599, 600, 1599, 1600, 7599, 7600, 13599]) {
    const h = await harness();
    h.presentation.greet({ name: '小黄', text: '你好。', action: 'wave' });
    h.clock.advance(at);
    h.presentation.cancel();
    h.presentation.cancel();
    const before = h.events.length;
    assert.equal(h.clock.pending, 0);
    h.clock.advance(50000);
    assert.equal(h.events.length, before);
  }
});

test('a null greeting cancels the previous sequence without a blank message', async () => {
  const h = await harness();
  h.presentation.greet({ name: '小黄', text: '你好。', action: 'wave' });
  h.clock.advance(200);
  h.presentation.greet(null);
  h.clock.advance(20000);
  assert.equal(h.of('name').length, 1);
  assert.equal(h.of('message').length, 0);
  assert.equal(h.of('interaction').length, 0);
  assert.equal(h.clock.pending, 0);
});

test('active greetings take priority over reminders, with no deferred reminder queue', async () => {
  const h = await harness();
  h.presentation.greet({ name: '小黄', text: '双击问候', action: 'wave' });
  h.clock.advance(300);
  h.presentation.show('不应打断名字');
  h.clock.advance(1000);
  h.presentation.show('不应打断回应');
  h.clock.advance(13600);
  assert.deepEqual(
    h.of('message').map((e) => [e.at, ...e.value]),
    [[600, '双击问候', '小黄']],
  );
  assert.equal(h.of('sway').length, 0);
  assert.equal(h.of('interaction').length, 1);
  assert.equal(h.clock.pending, 0);
  h.clock.advance(20000);
  assert.equal(h.of('message').length, 1);
  h.presentation.show('新的自动提醒');
  h.clock.advance(33000);
  assert.deepEqual(
    h.of('sway').map((e) => e.at),
    [21000, 27000],
  );
  assert.deepEqual(h.of('message').at(-1).value, ['新的自动提醒', '']);
  assert.equal(h.clock.pending, 0);
});

test('greetings cancel automatic repeat timers and start their own action with the message', async () => {
  const h = await harness();
  h.presentation.show('自动提醒');
  h.clock.advance(1500);
  h.presentation.greet({ name: '小黄', text: '嗨，看到你了。', action: 'wave' });
  h.clock.advance(15100);
  assert.deepEqual(
    h.of('message').map((e) => [e.at, ...e.value]),
    [
      [0, '自动提醒', ''],
      [2100, '嗨，看到你了。', '小黄'],
    ],
  );
  assert.deepEqual(
    h.of('sway').map((e) => e.at),
    [1000],
  );
  assert.deepEqual(
    h.of('interaction').map((e) => e.at),
    [2100],
  );
  assert.deepEqual(
    h.of('hide').map((e) => e.at),
    [0, 1500, 15100],
  );
  assert.equal(h.clock.pending, 0);
});

test('independent flowers cannot cancel or change each other’s active response', async () => {
  const clock = fakeClock(),
    a = await harness(clock),
    b = await harness(clock);
  a.presentation.greet({ name: '小黄', text: '一号', action: 'wave' });
  clock.advance(100);
  b.presentation.greet({ name: '小白', text: '二号', action: 'nod' });
  clock.advance(500);
  a.presentation.cancel();
  clock.advance(20000);
  assert.equal(a.of('message').length, 0);
  assert.equal(a.of('interaction').length, 0);
  assert.deepEqual(
    b.of('message').map((e) => [e.at, ...e.value]),
    [[700, '二号', '小白']],
  );
  assert.deepEqual(
    b.of('interaction').map((e) => [e.at, ...e.value]),
    [[700, 'nod']],
  );
  assert.equal(clock.pending, 0);
});
