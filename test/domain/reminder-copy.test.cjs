const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'),
  path = require('node:path');
const catalog = require('../../src/data/bubble-copy.json');
const species = require('../../src/data/species.json');
const { reminderText } = require('../../src/domain/reminder-copy.cjs');

test('all species have 18 distinct lines without power copy or shared replies', () => {
  assert.deepEqual(
    Object.keys(catalog),
    species.map((kind) => kind.id),
  );
  const all = [];
  for (const [kind, copy] of Object.entries(catalog)) {
    assert.equal(copy.daily.length, 2, kind);
    assert.equal(copy.power, undefined);
    for (const action of ['wave', 'nod', 'peek'])
      assert.equal(copy.greeting[action].length, 3, kind + '/' + action);
    const lines = [
      ...copy.daily,
      ...Object.values(copy.greeting).flat(),
      ...Object.values(copy.recovering),
      copy.ended,
      ...Object.values(copy.preview),
    ];
    assert.equal(lines.length, 18, kind);
    for (const line of lines) {
      assert.equal(typeof line, 'string');
      assert.ok(line.trim());
      assert.doesNotMatch(line, /陪伴|相伴|陪你|电量|电池|电源|太阳能|充电/);
    }
    all.push(...lines);
  }
  assert.equal(all.length, species.length * 18);
  assert.equal(new Set(all).size, all.length);
});

test('the seven reviewed non-power edits are preserved verbatim', () => {
  assert.equal(catalog.sunflower.daily[1], '看，那边是不是有一只蝴蝶？');
  assert.equal(catalog.tulip.daily[0], '生活不用总是紧绷，放松一下吧。');
  assert.equal(catalog.daisy.daily[0], '采菊东篱下，不是采我吧？');
  assert.equal(catalog.daisy.daily[1], '看点远处的东西，到达不了，就先看看。');
  assert.equal(catalog.rose.daily[0], '放松一下全身，站起来走一走吧。');
  assert.equal(catalog.lavender.daily[0], '先让眼睛休息一会儿。');
  assert.equal(catalog.cosmos.daily[0], '闭目养神也是好的。');
});

test('each plant selects only its own two daily reminders', () => {
  for (const kind of Object.keys(catalog))
    for (const [sample, index] of [
      [0, 0],
      [0.499, 0],
      [0.5, 1],
      [0.999, 1],
    ]) {
      assert.equal(reminderText(kind, { random: () => sample }), catalog[kind].daily[index]);
    }
});

test('production sources no longer read battery state or offer its setting', () => {
  const root = path.join(__dirname, '../../src'),
    files = fs.readdirSync(root, { recursive: true });
  assert.equal(
    files.some((file) => path.basename(file) === 'power-context.cjs'),
    false,
  );
  for (const file of files.filter((name) => /\.(?:c?js|html|json)$/.test(name))) {
    const source = fs.readFileSync(path.join(root, file), 'utf8');
    assert.doesNotMatch(
      source,
      /isOnBatteryPower|readBatteryPercent|Win32_Battery|pmset|systemContext/,
      'battery integration remains in ' + file,
    );
  }
});
