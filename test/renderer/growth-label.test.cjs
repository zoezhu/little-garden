const { test } = require('node:test');
const assert = require('node:assert/strict');
const catalog = require('../../src/data/species.json');
const moduleReady = import('../../src/renderer/previews/growth-label.js');

test('daily preview labels match every crop drawing across all twelve stage boundaries', async () => {
  const { growthLabel } = await moduleReady;
  const { growthProfile, DAY } = await import('../../src/rendering/growth-profile.js');
  for (const kind of catalog.filter((entry) => entry.growthStages)) {
    const plan = kind.growthStages;
    for (const step of plan) {
      for (const age of [Math.max(0, step.day - 1 / 24), step.day, step.day + 1 / 24]) {
        const rendered = growthProfile({ kind: kind.id, growth: age * DAY });
        const expected = plan.find(({ key }) => key === rendered.stage).label;
        assert.equal(growthLabel(kind, age), expected, `${kind.id} at day ${age}`);
      }
    }
    assert.equal(growthLabel(kind, kind.days + 365), plan.at(-1).label);
  }
});

test('flower daily previews keep their original emergence, bud and opening descriptions', async () => {
  const { growthLabel } = await moduleReady;
  for (const kind of catalog.filter((entry) => !entry.growthStages)) {
    assert.equal(growthLabel(kind, 0), kind.rootDays ? '扎根' : '破土', kind.id);
    if (!kind.rootDays) assert.equal(growthLabel(kind, 0.4), '萌芽', kind.id);
    assert.equal(growthLabel(kind, kind.stages[0]), '幼苗', kind.id);
    assert.equal(growthLabel(kind, kind.stages[1]), '花苞', kind.id);
    assert.equal(growthLabel(kind, kind.days), '初开', kind.id);
    assert.equal(growthLabel(kind, kind.days + 6), '盛开 · 第 6 天', kind.id);
  }
});
