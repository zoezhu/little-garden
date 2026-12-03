const { test } = require('node:test');
const assert = require('node:assert/strict');
const { species } = require('../../src/data/species.cjs');
const { create, stage, stagePlan, advance, DAY } = require('../../src/domain/lifecycle.cjs');
const { normalizeGarden } = require('../../src/domain/garden.cjs');
const { DEFAULT_SETTINGS } = require('../../src/domain/preferences.cjs');
const { growthProfile } = require('../../src/rendering/growth-profile.js');
const { growthDefinition, validGrowthDefinition } = require('../../src/shared/plant-growth.js');

test('malformed saved growth plans recover without discarding the plant or its progress', () => {
  const original = create('corn', '仍在成长', Date.UTC(2026, 11, 2));
  original.growth = 8 * DAY;
  for (const damage of [
    (plan) => {
      plan.growthStages[0] = null;
    },
    (plan) => {
      plan.growthStages[1].key = plan.growthStages[0].key;
    },
    (plan) => {
      plan.growthStages[0].label = '';
    },
  ]) {
    const flower = structuredClone(original);
    damage(flower.growthDefinition);
    assert.equal(validGrowthDefinition(flower.growthDefinition), false);
    const input = { flowers: [{ id: 'kept', flower, settings: DEFAULT_SETTINGS }] };
    const before = structuredClone(input);
    const restored = normalizeGarden(input, DEFAULT_SETTINGS).flowers[0];
    assert.equal(restored.id, 'kept');
    assert.equal(restored.flower.name, original.name);
    assert.equal(restored.flower.growth, original.growth);
    assert.deepEqual(restored.flower.growthDefinition, growthDefinition(species.corn));
    assert.equal(stage(restored.flower), stage(original));
    assert.deepEqual(growthProfile(restored.flower), growthProfile(original));
    assert.deepEqual(input, before, 'normalization leaves the saved input intact');
  }
});

test('content schedule updates affect new plantings without jumping an existing plant or its saved stages', () => {
  const now = Date.UTC(2026, 11, 2);
  const prior = structuredClone(species.corn);
  const existing = create('corn', '旧玉米', now);
  existing.growth = 8 * DAY;
  const label = stage(existing),
    plan = stagePlan(existing),
    appearance = growthProfile(existing);
  try {
    Object.assign(species.corn, {
      days: prior.days * 2,
      stages: prior.stages.map((day) => day * 2),
      growthStages: prior.growthStages.map((step) => ({ ...step, day: step.day * 2 })),
    });
    assert.equal(stage(existing), label);
    assert.deepEqual(stagePlan(existing), plan);
    assert.deepEqual(growthProfile(existing), appearance);
    const newcomer = create('corn', '新玉米', now);
    assert.equal(newcomer.growthDefinition.days, prior.days * 2);
    assert.equal(existing.growthDefinition.days, prior.days);
    const restored = normalizeGarden(
      { flowers: [{ id: 'old', flower: existing, settings: DEFAULT_SETTINGS }] },
      DEFAULT_SETTINGS,
    );
    assert.equal(stage(restored.flowers[0].flower), label);
    advance(existing, now + DAY, true);
    assert.equal(existing.growth, 9 * DAY);
    assert.equal(existing.growthDefinition.days, prior.days);
  } finally {
    Object.assign(species.corn, prior);
  }
});

test('legacy plants pin their bundled growth schedule before a new content catalog is used', () => {
  const now = Date.UTC(2026, 11, 2),
    prior = structuredClone(species.corn);
  const flower = create('corn', '原存档', now);
  delete flower.growthDefinition;
  flower.growth = 4 * DAY;
  try {
    species.corn.days *= 2;
    species.corn.growthStages = prior.growthStages.map((step) => ({ ...step, day: step.day * 2 }));
    const restored = normalizeGarden({ flower, settings: DEFAULT_SETTINGS }, DEFAULT_SETTINGS);
    assert.equal(restored.flowers[0].flower.growthDefinition.days, prior.days);
    assert.deepEqual(restored.flowers[0].flower.growthDefinition.growthStages, prior.growthStages);
    assert.equal(flower.growthDefinition, undefined, 'input save data is untouched');
  } finally {
    Object.assign(species.corn, prior);
  }
});
