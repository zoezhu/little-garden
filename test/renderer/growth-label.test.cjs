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

test('daily preview drawings follow the current library schedule rather than the old-plant fallback', async () => {
  const fs = require('node:fs'),
    path = require('node:path'),
    vm = require('node:vm');
  const { growthDefinition } = require('../../src/shared/plant-growth.js');
  const { growthProfile, DAY } = await import('../../src/rendering/growth-profile.js');
  const { growthLabel } = await moduleReady;
  const source = fs.readFileSync(
    path.join(__dirname, '../../src/renderer/previews/daily-growth.js'),
    'utf8',
  );
  const start = source.indexOf('function flowerAt('),
    end = source.indexOf('\nfunction canvasOf(', start);
  assert.ok(start >= 0 && end > start);
  const flowerAt = vm.runInNewContext(source.slice(start, end) + '\nflowerAt;', {
    growthDefinition,
    DAY,
    origin: Date.UTC(2026, 0, 1),
  });
  const original = catalog.find((kind) => kind.id === 'corn');
  const updated = {
    ...original,
    days: original.days * 2,
    stages: original.stages.map((day) => day * 2),
    growthStages: original.growthStages.map((step) => ({ ...step, day: step.day * 2 })),
  };
  const before = structuredClone(updated);
  for (const age of [2, 4, 6, 8, 14, 40, 80]) {
    const flower = flowerAt(updated, age),
      profile = growthProfile(flower);
    const renderedLabel = updated.growthStages.find((step) => step.key === profile.stage).label;
    assert.equal(renderedLabel, growthLabel(updated, age), 'day ' + age);
    assert.equal(flower.growthDefinition.days, updated.days);
  }
  assert.deepEqual(updated, before);
});
