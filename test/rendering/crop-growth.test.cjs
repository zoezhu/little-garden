const { test } = require('node:test');
const assert = require('node:assert/strict');
const { create, advance, DAY, stagePlan } = require('../../src/domain/lifecycle.cjs');

const expectedStarts = {
  tomato: [0, 2, 4, 6, 9, 12, 14, 17, 20, 24, 27, 30],
  strawberry: [0, 2, 4, 7, 11, 15, 18, 21, 24, 28, 31, 35],
  chili: [0, 2, 4, 7, 11, 15, 19, 23, 27, 33, 37, 42],
  wheat: [0, 2, 4, 6, 9, 12, 16, 19, 21, 23, 29, 33],
  rice: [0, 2, 4, 7, 11, 16, 21, 25, 27, 30, 38, 42],
  corn: [0, 2, 4, 7, 10, 14, 18, 21, 24, 28, 33, 40],
  pumpkin: [0, 2, 4, 7, 10, 14, 17, 20, 24, 30, 35, 40],
  eggplant: [0, 2, 4, 7, 11, 15, 18, 21, 25, 30, 35, 40],
  pea: [0, 2, 4, 6, 9, 12, 14, 17, 20, 23, 26, 30],
  cotton: [0, 2, 4, 7, 11, 15, 19, 22, 24, 30, 38, 45],
  pineapple: [0, 2, 4, 7, 11, 16, 21, 26, 31, 36, 42, 48],
  'cape-gooseberry': [0, 2, 4, 7, 11, 15, 18, 21, 25, 30, 35, 40],
  blueberry: [0, 2, 4, 7, 10, 13, 16, 20, 24, 28, 32, 36],
  'red-okra': [0, 2, 4, 6, 9, 12, 15, 18, 22, 26, 30, 34],
  coffee: [0, 2, 4, 7, 11, 15, 19, 24, 29, 34, 40, 46],
};

test('all crop drawings switch at the approved twelve milestones using the biological clock', async () => {
  const { growthProfile } = await import('../../src/rendering/growth-profile.js');
  for (const [kind, starts] of Object.entries(expectedStarts)) {
    const plan = stagePlan(kind),
      plant = create(kind, '', 0);
    assert.deepEqual(
      plan.map((step) => step.growth / DAY),
      starts,
    );
    for (const [index, day] of starts.entries()) {
      advance(plant, day * DAY, true);
      const profile = growthProfile(plant);
      assert.equal(profile.stage, plan[index].key, `${kind} day ${day}`);
      assert.equal(profile.progress, index === 11 ? 1 : 0);
      assert.equal(profile.plantScale, 1);
      assert.equal(profile.stemScale, 1, 'authored plants do not inherit a flower morph');
      if (index < 11) {
        const nextDay = starts[index + 1],
          before = growthProfile({ ...plant, growth: (nextDay - 1e-7) * DAY }),
          middle = growthProfile({ ...plant, growth: ((day + nextDay) / 2) * DAY });
        assert.equal(before.stage, plan[index].key);
        assert.equal(middle.stage, plan[index].key);
        assert.equal(middle.progress, 0.5);
      }
    }
    const terminal = growthProfile(plant);
    advance(plant, (starts.at(-1) + 365) * DAY, true);
    assert.deepEqual(growthProfile(plant), terminal, `${kind}: mature drawing remains permanent`);
  }
});

test('a mature marker preserves the final crop drawing when saved growth is older', async () => {
  const { growthProfile } = await import('../../src/rendering/growth-profile.js');
  for (const kind of Object.keys(expectedStarts)) {
    const plant = { ...create(kind, '', 0), growth: 2 * DAY, bloomed: 1, checked: 200 * DAY };
    assert.equal(growthProfile(plant).stage, 'bloom');
    assert.equal(growthProfile(plant).progress, 1);
  }
});
