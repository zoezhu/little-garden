const { test } = require('node:test'),
  assert = require('node:assert/strict');
const fs = require('node:fs'),
  path = require('node:path'),
  vm = require('node:vm'),
  { createRequire } = require('node:module');
const { normalizeGarden, addFlower } = require('../../src/domain/garden.cjs');
const { DAY } = require('../../src/domain/lifecycle.cjs');
const { onVacation } = require('../../src/domain/absence.cjs');
const { DEFAULT_SETTINGS } = require('../../src/domain/preferences.cjs');
const mainPath = path.join(__dirname, '../../src/main/app.cjs'),
  source = fs.readFileSync(mainPath, 'utf8');
const defaults = { ...DEFAULT_SETTINGS };

// Exercise the actual IPC handler without opening desktop windows or touching
// any garden file. Startup remains pending; Electron effects are recorded.
function harness() {
  let invoke,
    login = false;
  const calls = { geometry: [], ignore: [], login: [], tick: 0 };
  const electron = {
    app: {
      requestSingleInstanceLock: () => true,
      on() {},
      whenReady: () => new Promise(() => {}),
      getLoginItemSettings: () => ({ openAtLogin: login }),
      setLoginItemSettings: (value) => {
        login = value.openAtLogin;
        calls.login.push(value);
      },
    },
    ipcMain: {
      handle: (_name, handler) => {
        invoke = handler;
      },
    },
  };
  const localRequire = createRequire(mainPath);
  let garden = normalizeGarden({}, defaults);
  for (const kind of ['sunflower', 'tulip', 'daisy'])
    garden = addFlower(garden, { kind }, Date.now());
  const sandbox = {
    require: (name) => (name === 'electron' ? electron : localRequire(name)),
    __dirname: path.dirname(mainPath),
    process: { argv: [], platform: 'darwin' },
    console,
    setTimeout,
    setInterval,
    fixture: garden,
    calls,
  };
  vm.createContext(sandbox);
  vm.runInContext(source, sandbox, { filename: mainPath });
  vm.runInContext(
    `state=fixture;settingsWin={webContents:{id:42},isDestroyed:()=>false};
    for(const r of state.flowers)flowers.set(r.id,{id:r.id,win:{webContents:{id:r.id},isDestroyed:()=>false,isVisible:()=>true}});
    tick=()=>{calls.tick++;};save=()=>{};send=()=>{};
    geometry=id=>calls.geometry.push(id);setIgnore=(rt,value)=>calls.ignore.push({id:rt.id,value});`,
    sandbox,
  );
  return {
    garden,
    calls,
    run: (code) => vm.runInContext(code, sandbox),
    request: (action, data, senderId = 42) => invoke({ sender: { id: senderId } }, action, data),
  };
}

test('a destroyed sibling window cannot break valid settings IPC', async () => {
  const h = harness(),
    target = h.garden.flowers.at(-1);
  h.run(
    `flowers.values().next().value.win={isDestroyed:()=>true,get webContents(){throw Error('destroyed window accessed');}};`,
  );
  await h.request('settings-save', { flowerId: target.id, size: 160 });
  assert.equal(target.settings.size, 160);
});

test('a destroyed settings window neither blocks a live desktop nor authorizes stale IPC', async () => {
  const h = harness(),
    target = h.garden.flowers.at(-1);
  h.run(
    `settingsWin={isDestroyed:()=>true,get webContents(){throw Error('destroyed settings accessed');}};`,
  );
  const reply = await h.request('state', undefined, target.id);
  assert.equal(reply.flower.name, target.flower.name);
  await assert.rejects(h.request('state'), /Invalid sender/);
});

test('only the current settings renderer can reveal its initialized window', async () => {
  const h = harness(),
    before = structuredClone(h.garden);
  h.run(`settingsWin.show=()=>calls.shown=true;settingsWin.focus=()=>calls.focused=true;`);
  await assert.rejects(
    h.request('settings-ready', undefined, h.garden.flowers[0].id),
    /requires the settings window/,
  );
  assert.equal(h.run('settingsReady'), false);
  assert.equal(h.calls.shown, undefined);
  assert.equal(await h.request('settings-ready'), true);
  assert.equal(h.run('settingsReady'), true);
  assert.equal(h.calls.shown, true);
  assert.equal(h.calls.focused, true);
  assert.equal(h.calls.tick, 0);
  assert.deepEqual(h.garden, before);
});

test('late renderer teardown messages are ignored once application shutdown begins', async () => {
  const h = harness();
  h.run(
    `app.quitting=true;for(const rt of flowers.values())rt.win={isDestroyed:()=>true,get webContents(){throw Error('destroyed window accessed');}};`,
  );
  for (const action of ['visibility', 'drag-end', 'hover'])
    assert.equal(await h.request(action, false), undefined);
  assert.equal(h.calls.tick, 0);
});

test('settings-save modifies only its explicit plant and preserves current selection', async () => {
  const h = harness(),
    [target, other, active] = h.garden.flowers,
    before = structuredClone(h.garden);
  const values = {
    pot: 'cream',
    size: 160,
    transparency: 35,
    facing: 'left',
    top: false,
    pass: true,
    hidden: false,
    reminders: 3,
    quietStart: 20,
    quietEnd: 8,
  };
  const { hidden: _hidden, ...settings } = values;
  const reply = await h.request('settings-save', { flowerId: target.id, ...settings, login: true });
  assert.deepEqual(target.settings, values);
  assert.deepEqual(other, before.flowers[1]);
  assert.deepEqual(active, before.flowers[2]);
  assert.equal(h.garden.activeFlowerId, active.id);
  assert.equal(reply.activeFlowerId, active.id);
  assert.deepEqual(reply.settings, active.settings);
  assert.equal(reply.login, false);
  assert.deepEqual(h.calls.login, []);
  assert.deepEqual(h.calls.geometry, [target.id]);
  assert.deepEqual(structuredClone(h.calls.ignore), [{ id: target.id, value: true }]);
});

test('invalid or deleted explicit targets cannot modify the active plant or application', async () => {
  const h = harness(),
    before = structuredClone(h.garden);
  for (const flowerId of ['missing', '', null, undefined, 17]) {
    await assert.rejects(
      h.request('settings-save', { flowerId, size: 280, login: true }),
      /找不到这棵小花/,
    );
    await assert.rejects(h.request('vacation', { flowerId, date: '2099-01-01' }), /找不到这棵小花/);
  }
  assert.deepEqual(h.garden, before);
  assert.equal(h.calls.tick, 0);
  assert.deepEqual(h.calls.geometry, []);
  assert.deepEqual(h.calls.login, []);
});

test('transparency persists per plant and fully transparent flowers neither count as visible nor intercept clicks', async () => {
  const h = harness(),
    [target, other] = h.garden.flowers;
  assert.equal(target.settings.transparency, 0);
  for (const transparency of [-1, 101, 1.5, '50', null, NaN, Infinity]) {
    await h.request('settings-save', { flowerId: target.id, transparency });
    assert.equal(target.settings.transparency, 0);
  }
  await h.request('settings-save', { flowerId: target.id, transparency: 50 });
  assert.equal(h.run(`visible(${JSON.stringify(target.id)})`), true);
  await h.request('settings-save', { flowerId: target.id, transparency: 100 });
  assert.equal(h.run(`visible(${JSON.stringify(target.id)})`), false);
  assert.equal(h.calls.ignore.at(-1).value, true);
  await h.request('hover', true, target.id);
  assert.equal(h.calls.ignore.at(-1).value, true, 'hover cannot recapture invisible pixels');
  await h.request('drag-start', undefined, target.id);
  const restored = normalizeGarden(JSON.parse(JSON.stringify(h.garden)), defaults);
  assert.equal(restored.flowers[0].settings.transparency, 100);
  assert.equal(other.settings.transparency, 0);
  await h.request('settings-save', { flowerId: target.id, transparency: 0 });
  assert.equal(h.run(`visible(${JSON.stringify(target.id)})`), true);
  assert.equal(h.calls.ignore.at(-1).value, false);
});

test('retired power-context fields cannot be enabled or changed through settings IPC', async () => {
  const h = harness(),
    [fresh, legacy] = h.garden.flowers;
  legacy.settings.systemContext = true;
  const before = structuredClone(h.garden);
  await h.request('settings-save', { flowerId: fresh.id, systemContext: true });
  await h.request('settings-save', { flowerId: legacy.id, systemContext: false });
  assert.equal(Object.hasOwn(fresh.settings, 'systemContext'), false);
  assert.deepEqual(
    h.garden,
    before,
    'old flags stay inert while names, progress and other settings remain unchanged',
  );
});

test('plant setting validation remains enforced and omitted ids support legacy requests', async () => {
  const h = harness(),
    active = h.garden.flowers.at(-1),
    before = structuredClone(active.settings);
  await h.request('settings-save', {
    top: 'false',
    pass: 1,
    hidden: null,
    systemContext: 0,
    size: 100,
    reminders: 1,
    quietStart: -1,
    quietEnd: 24,
    pot: 'unknown',
    facing: 'sideways',
  });
  assert.deepEqual(active.settings, before);
  await h.request('settings-save', { size: 280, reminders: 0, login: true });
  assert.equal(active.settings.size, 280);
  assert.equal(active.settings.reminders, 0);
  assert.equal(h.calls.login[0].openAtLogin, true);
  assert.deepEqual(h.garden.flowers[0].settings, before);
});

test('vacation dates and cancelation belong only to their explicitly selected plant', async () => {
  const h = harness(),
    [first, second, active] = h.garden.flowers,
    before = structuredClone(h.garden);
  await h.request('vacation', { flowerId: first.id, date: '2099-01-01' });
  assert.equal(onVacation(Date.now(), first.settings), true);
  assert.deepEqual(second, before.flowers[1]);
  assert.deepEqual(active, before.flowers[2]);
  assert.equal(h.garden.activeFlowerId, active.id);
  await h.request('vacation', { flowerId: second.id, date: '2099-02-01' });
  const secondVacation = structuredClone(second.settings.vacations);
  await h.request('vacation', { flowerId: first.id, date: null });
  assert.equal(onVacation(Date.now() + DAY, first.settings), false);
  assert.deepEqual(second.settings.vacations, secondVacation);
  assert.equal(onVacation(Date.now(), second.settings), true);
  await h.request('vacation', '2099-03-01');
  assert.equal(onVacation(Date.now(), active.settings), true);
  await h.request('vacation', null);
  assert.equal(onVacation(Date.now() + DAY, active.settings), false);
});

test('application login setting is independent and also works with an empty garden', async () => {
  const h = harness(),
    before = structuredClone(h.garden);
  const reply = await h.request('app-settings-save', { login: true });
  assert.equal(reply.login, true);
  assert.deepEqual(h.garden, before);
  assert.deepEqual(h.calls.geometry, []);
  assert.equal(h.calls.tick, 0);
  h.garden.flowers = [];
  h.garden.activeFlowerId = null;
  const emptyReply = await h.request('app-settings-save', { login: false });
  assert.equal(emptyReply.login, false);
  assert.equal(emptyReply.flower, null);
});
