import { soilSource } from './plant-cutout.js';
import { potPlantAnchors } from './pot-root-anchors.js';

let surface;

// Consume this shared frame immediately, before asking for another plant.
// A corrected input contains foliage only; its authored root stays in place
// while the original mound and the outer drawing camera retain their size.
export function proportionedFrame(frame, kind, stage, scale = 1, plantOnly = false) {
  if (scale === 1) return frame;
  const anchor = potPlantAnchors[kind]?.[stage];
  if (!anchor || !Number.isFinite(scale) || scale <= 0) return frame;
  surface ||= document.createElement('canvas');
  const width = frame.width,
    height = frame.height;
  if (surface.width !== width) surface.width = width;
  if (surface.height !== height) surface.height = height;
  const ctx = surface.getContext('2d'),
    rootX = (anchor.rootX * width) / 1000,
    rootY = (anchor.rootY * height) / 1000;
  ctx.clearRect(0, 0, width, height);
  if (!plantOnly) ctx.drawImage(soilSource(kind, stage), 0, 0, width, height);
  ctx.save();
  ctx.translate(rootX, rootY);
  ctx.scale(scale, scale);
  ctx.translate(-rootX, -rootY);
  ctx.drawImage(frame, 0, 0, width, height);
  ctx.restore();
  return surface;
}
