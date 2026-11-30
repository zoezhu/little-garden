import { assets } from './plant-sources.js';
import { potPlantAnchors } from './pot-root-anchors.js';

const cache = new Map();

// The cushion's low leaves originally cover this small part of its mound.
// When they shrink, reveal matching soil sampled 80 px lower in the same art.
// The patch stays behind existing pixels and never samples leaves or flowers.
const exposedSoil = {
  'androsace-tapete/seedling': {
    offsetY: 80,
    polygon: [
      [210, 835],
      [280, 816],
      [400, 800],
      [500, 794],
      [610, 800],
      [720, 816],
      [790, 835],
      [790, 865],
      [210, 865],
    ],
  },
};

function plantMask(ctx, anchor) {
  ctx.beginPath();
  ctx.rect(0, 0, 1000, anchor.soilCutY);
  for (const polygon of anchor.rootPolygons) {
    polygon.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
    ctx.closePath();
  }
}

// Remove only the original mound, before deformation. The original leaf/stem
// pixels then travel through the same continuous mesh as the rest of the plant.
function maskedSource(kind, stage, source, soilOnly) {
  const width = source?.naturalWidth || source?.width || 1000,
    height = source?.naturalHeight || source?.height || 1000;
  const key = `${kind}/${stage}/${width}/${height}/${soilOnly}`;
  if (cache.has(key)) return cache.get(key);
  const anchor = potPlantAnchors[kind]?.[stage];
  if (!anchor || !source) return source;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (soilOnly) {
    ctx.drawImage(source, 0, 0, width, height);
    ctx.scale(width / 1000, height / 1000);
    plantMask(ctx, anchor);
    // Erase with an opaque geometry mask. Erasing with the translucent plant
    // pixels themselves would leave a ghost of every antialiased leaf behind.
    ctx.globalCompositeOperation = 'destination-out';
    ctx.fillStyle = '#000';
    ctx.fill();
    const repair = exposedSoil[`${kind}/${stage}`];
    if (repair) {
      ctx.save();
      ctx.beginPath();
      repair.polygon.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
      ctx.closePath();
      ctx.clip();
      ctx.globalCompositeOperation = 'destination-over';
      ctx.drawImage(source, 0, -repair.offsetY, 1000, 1000);
      ctx.restore();
    }
  } else {
    ctx.scale(width / 1000, height / 1000);
    plantMask(ctx, anchor);
    // Cosmos's approved renderer keeps its native 1254px source texture.
    ctx.clip();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.drawImage(source, 0, 0, width, height);
  }
  cache.set(key, canvas);
  return canvas;
}

export function plantSource(kind, stage, source = assets[kind]?.[stage]?.source) {
  return maskedSource(kind, stage, source, false);
}

export function soilSource(kind, stage, source = assets[kind]?.[stage]?.source) {
  return maskedSource(kind, stage, source, true);
}
