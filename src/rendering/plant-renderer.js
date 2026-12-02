import { ready as sourcesReady, assets } from './plant-sources.js';
import { GESTURE_DURATION } from './gesture-poses.js';
import { growthProfile } from './growth-profile.js';
import { plantCamera, sourceGround } from './plant-camera.js';
import { ready as potsReady, paintPotted, potAssets } from './pot-renderer.js';
import { plantSource } from './plant-cutout.js';
import { proportionedFrame } from './plant-proportions.js';

export const gestureDurationMs = GESTURE_DURATION * 1000;
let animatedFrame;
export const ready = Promise.all([sourcesReady, potsReady]).then(async () => {
  try {
    const animation = await import('./plant-mesh-renderer.js');
    await animation.ready;
    animatedFrame = animation.frame;
  } catch (error) {
    // A graphics-driver failure must not make the companion disappear.
    console.warn('Plant animation unavailable; keeping the original still painting.', error);
  }
});

function painting(kind, stage, progress, growth, interaction, strength, plantOnly = false) {
  const plantScale = growth?.plantScale ?? 1,
    isolatePlant = plantOnly || plantScale !== 1;
  let frame;
  if (animatedFrame && !assets[kind]?.[stage]?.static) {
    try {
      frame = animatedFrame(
        kind,
        stage,
        Number.isFinite(progress) ? progress * GESTURE_DURATION : 0,
        growth,
        interaction ? { action: interaction, progress, strength } : null,
        isolatePlant,
      );
    } catch (error) {
      animatedFrame = null;
      console.warn('Plant animation stopped; keeping the original still painting.', error);
    }
  }
  frame ||= isolatePlant ? plantSource(kind, stage) : assets[kind][stage].source;
  return proportionedFrame(frame, kind, stage, plantScale, plantOnly);
}

export function plantMeshAvailable(kind, stage = 'bloom') {
  return !!animatedFrame && (!kind || !!assets[kind]?.[stage]?.rig);
}

// The mesh owns a reusable surface: callers must copy/draw this result before
// asking for another plant. Shared gardens use exactly the original anatomy.
export function plantFrame(flower, { progress = 0, interaction = null, stem = 1 } = {}) {
  const profile = growthProfile(flower);
  if (!profile || !assets[flower.kind]?.[profile.stage]) return null;
  const growth = { ...profile, stemScale: profile.stemScale * stem };
  return painting(
    flower.kind,
    growth.stage,
    flower.dead ? 0 : progress,
    growth,
    flower.dead ? null : interaction,
    Math.max(0.45, 1 - Math.max(0, Math.min(1, flower.wilt || 0)) * 0.55),
    true,
  );
}

export function paint(canvas, flower, pot = 'soil', scale = 1, progress = 0, interaction = null) {
  const ctx = canvas.getContext('2d'),
    w = canvas.width,
    h = canvas.height;
  ctx.clearRect(0, 0, w, h);
  if (!flower || !assets[flower.kind]) return;
  const growth = growthProfile(flower);
  if (!growth) return;
  const stage = growth.stage,
    asset = assets[flower.kind][stage];
  if (!asset) return;
  const strength = Math.max(0.45, 1 - Math.max(0, Math.min(1, flower.wilt || 0)) * 0.55);
  if (pot !== 'soil' && potAssets[pot]) {
    const frame = painting(
      flower.kind,
      stage,
      flower.dead ? 0 : progress,
      growth,
      flower.dead ? null : interaction,
      strength,
      true,
    );
    if (paintPotted(ctx, flower, pot, scale, frame, stage, { width: w, height: h })) return;
  }
  const { factor, x, rootY } = plantCamera(flower.kind, assets[flower.kind], w, h, scale),
    y = rootY - sourceGround(flower.kind, stage) * factor;
  ctx.save();
  if (flower.dead) ctx.filter = 'grayscale(1) brightness(.65)';
  else if (flower.wilt > 0) ctx.filter = 'saturate(' + (1 - flower.wilt * 0.65) + ')';
  const lean = flower.dead ? 0.18 : (flower.wilt || 0) * 0.12;
  ctx.translate(w / 2, h * 0.92);
  ctx.rotate(lean);
  ctx.translate(-w / 2, -h * 0.92);
  // Soil and source texture scale stay identical from one day to the next.
  // Only the anatomical mesh grows; gestures use this same camera as well.
  ctx.drawImage(
    painting(
      flower.kind,
      stage,
      flower.dead ? 0 : progress,
      growth,
      flower.dead ? null : interaction,
      strength,
    ),
    x,
    y,
    asset.width * factor,
    asset.height * factor,
  );
  ctx.restore();
}
