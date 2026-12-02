const { test } = require('node:test');
const assert = require('node:assert/strict');
const catalog = require('../../src/data/species.json');

test('motion previews use each crop’s complete authored stage plan and readable labels', async () => {
  const { previewStages, previewStageLabel, previewStageNote } =
    await import('../../src/renderer/previews/plant-preview-stages.js');
  for (const kind of catalog) {
    const plan = previewStages(kind.id);
    assert.equal(plan.length, kind.growthStages ? 12 : 3);
    for (const stage of plan) {
      assert.equal(previewStageLabel(kind.id, stage.key), stage.label);
      assert.equal(typeof previewStageNote(kind.id, stage.key), 'string');
      assert.ok(previewStageNote(kind.id, stage.key).length > 0);
    }
    if (kind.growthStages) assert.deepEqual(plan, kind.growthStages);
    else
      assert.deepEqual(
        plan.map((stage) => stage.key),
        ['seedling', 'bud', 'bloom'],
      );
  }
});
