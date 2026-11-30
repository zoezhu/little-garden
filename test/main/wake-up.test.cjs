const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'),
  path = require('node:path'),
  vm = require('node:vm');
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
    absenceTime: (checked, now) => now - checked,
    advanceFlowerRecord: (_garden, record, now, visible) => calls.push({ record, now, visible }),
  });
  vm.runInContext(catchUp + '\ncatchUp(100);', context);
  assert.equal(dead.clockQuestion, false);
  assert.equal(alive.clockQuestion, true);
  assert.equal(normal.clockQuestion, false);
  assert.deepEqual(calls, [{ record: normal, now: 100, visible: false }]);
});
