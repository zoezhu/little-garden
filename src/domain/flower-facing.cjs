const { DAY, species } = require('./lifecycle.cjs');
const artwork = require('../data/artwork.cjs');
const { growthFor } = require('../shared/plant-growth.js');
const { originalSpecies } = require('../data/species.cjs');

const isSide = (value) => value === 'left' || value === 'right';
const opposite = (value) => (value === 'left' ? 'right' : 'left');

function flowerFacing(flower, mode = 'auto', target = 'right') {
  const kind = flower?.kind;
  const schedule = growthFor(flower, species, originalSpecies);
  const growth = Number.isFinite(flower?.growth) ? Math.max(0, flower.growth) : 0;
  // Match the renderer's visual stages, including blossoms kept by older saves.
  const visualStage = Number.isFinite(flower?.bloomed)
    ? 'bloom'
    : schedule && growth >= schedule.days * DAY
      ? 'bloom'
      : schedule?.growthStages
        ? schedule.growthStages.findLast((step) => growth >= step.day * DAY)?.key ||
          schedule.growthStages[0].key
        : schedule && growth >= schedule.stages[1] * DAY
          ? 'bud'
          : 'seedling';
  // These directions describe the approved drawing at each stage, not a
  // species' botanical habit. Missing or uncertain artwork stays front-facing.
  const configured = schedule ? artwork.facing?.[kind]?.[visualStage] : null;
  const nativeFacing = isSide(configured) ? configured : 'front';
  let mirrored;
  if (mode === 'original') mirrored = false;
  else if (mode === 'mirrored') mirrored = true;
  else if (isSide(mode)) {
    // Preserve legacy manual choices for drawings without a visible side.
    mirrored = nativeFacing === 'front' ? mode === 'left' : mode !== nativeFacing;
  } else {
    const inward = isSide(target) ? target : 'right';
    mirrored = nativeFacing !== 'front' && inward !== nativeFacing;
  }
  return {
    visualStage,
    nativeFacing,
    facing: nativeFacing === 'front' ? 'front' : mirrored ? opposite(nativeFacing) : nativeFacing,
    mirrored,
  };
}

module.exports = { flowerFacing };
