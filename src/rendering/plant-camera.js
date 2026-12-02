import { rigs } from './plant-rig.js';
import { potPlantAnchors } from './pot-root-anchors.js';

// Authored ground lines use the same 1000 px world as every plant painting.
export function sourceGround(kind, stage) {
  // The approved cosmos bloom retains its original ground line.
  if (kind === 'cosmos' && stage === 'bloom') return 842;
  const rig = rigs[`${kind}/${stage}`];
  return rig ? rig.groundTop * 1000 : (potPlantAnchors[kind]?.[stage]?.rootY ?? 850);
}

export function plantCamera(kind, stageAssets, width, height, scale = 1) {
  const referenceStage = stageAssets.seedling ? 'seedling' : 'bloom',
    seed = stageAssets[referenceStage],
    box = seed.displayBox || seed.box;
  let above = 0,
    below = 0;
  for (const [stage, asset] of Object.entries(stageAssets)) {
    const root = sourceGround(kind, stage);
    above = Math.max(above, root - asset.box.t);
    below = Math.max(below, asset.box.b - root);
  }
  // Reserve room for the mature plant before it starts growing. Soil and pots
  // share this fixed scale; today's silhouette must never change the camera.
  const factor =
    Math.min(
      (height * 0.8 * (seed.cameraScale ?? 0.56)) / (box.b - box.t),
      (width - 16) / 1000,
      (height * 0.8) / (above + below + 40),
    ) * scale;
  const rootY = height * 0.92 - (seed.box.b - sourceGround(kind, referenceStage)) * factor;
  return { factor, x: width / 2 - 500 * factor, rootY };
}
