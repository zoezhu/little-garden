import { soilSource } from './plant-cutout.js';
import { canvasBounds } from './canvas-bounds.js';
import { potPlantAnchors } from './pot-root-anchors.js';

const paintings = new Map();
let mounds;
const clamp = (value, low, high) => Math.max(low, Math.min(high, value));

function random(seed, index) {
  let value = (seed ^ Math.imul(index, 374761393)) >>> 0;
  value = Math.imul(value ^ (value >>> 13), 1274126177);
  return ((value ^ (value >>> 16)) >>> 0) / 4294967296;
}

function originalMounds() {
  if (mounds) return mounds;
  // These whole-plant paintings have the fine soil grain used by the single
  // flowers. Keep their complete slopes, scattered edge grains and shading.
  // The low-resolution animation atlases are unsuitable as soil textures.
  mounds = ['bloom', 'seedling', 'bud'].map((stage) => {
    const source = soilSource('cosmos', stage),
      anchor = potPlantAnchors.cosmos[stage],
      repaired = document.createElement('canvas');
    repaired.width = source.width;
    repaired.height = source.height;
    const ctx = repaired.getContext('2d'),
      unit = source.width / 1000;
    ctx.drawImage(source, 0, 0);
    // Fill only the small opening left by the removed stem with the adjacent
    // shoulder of the same mound. Its painted outer silhouette stays intact.
    ctx.save();
    ctx.scale(unit, unit);
    ctx.beginPath();
    anchor.rootPolygon.forEach(([x, y], index) => (index ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
    ctx.closePath();
    ctx.clip();
    ctx.globalCompositeOperation = 'destination-over';
    ctx.drawImage(source, 50, 0, 1000, 1000);
    ctx.restore();
    const box = canvasBounds(repaired),
      crop = document.createElement('canvas');
    crop.width = box.r - box.l;
    crop.height = box.b - box.t;
    crop
      .getContext('2d')
      .drawImage(repaired, box.l, box.t, crop.width, crop.height, 0, 0, crop.width, crop.height);
    return {
      source: crop,
      unit,
      root: { x: anchor.rootX * unit - box.l, y: anchor.rootY * unit - box.t },
    };
  });
  return mounds;
}

export function clusterSoil(width, height, seed, unit, roots) {
  const w = Math.max(1, Math.round(width)),
    h = Math.max(1, Math.round(height)),
    key = JSON.stringify([w, h, seed, unit, roots]);
  if (paintings.has(key)) return paintings.get(key);
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d'),
    sources = originalMounds(),
    salt = Number(seed) >>> 0,
    // Match the grain size of an ordinary desktop flower. Wider spacing adds
    // overlapping original mounds; it never widens pixels or enlarges grains.
    scale = (unit / 1000) * 0.68,
    ordered = [...roots].sort((a, b) => a.x - b.x),
    bridges = [];
  for (let index = 1; index < ordered.length; index++) {
    const left = ordered[index - 1],
      right = ordered[index],
      sections = Math.ceil((right.x - left.x) / (unit * 0.16));
    for (let part = 1; part < sections; part++) {
      const indexKey = 101 + index * 31 + part,
        wide = sections > 2,
        progress = (part + (wide ? (random(salt + 3, indexKey) - 0.5) * 0.45 : 0)) / sections,
        y = left.y + (right.y - left.y) * progress - unit * 0.004;
      bridges.push({
        x: left.x + (right.x - left.x) * progress,
        y,
        index: indexKey,
        size: wide ? 0.8 + random(salt + 4, indexKey) * 0.25 : 1,
        bottom: wide ? y + unit * (0.06 + random(salt + 5, indexKey) * 0.006) : null,
      });
    }
  }
  const placements = [...bridges, ...ordered.map((root, index) => ({ ...root, index }))];
  for (const placement of placements) {
    const pick = random(salt, placement.index),
      mound = sources[Math.floor(pick * sources.length)],
      factor = (scale * (placement.size ?? 1)) / mound.unit,
      dw = mound.source.width * factor,
      dh = mound.source.height * factor,
      mirrored = random(salt + 1, placement.index) < 0.5,
      rootX = (mirrored ? mound.source.width - mound.root.x : mound.root.x) * factor,
      x = clamp(placement.x - rootX, 0, w - dw),
      y = clamp(
        placement.bottom == null ? placement.y - mound.root.y * factor : placement.bottom - dh,
        0,
        h - dh,
      );
    ctx.save();
    ctx.translate(x + (mirrored ? dw : 0), y);
    ctx.scale(mirrored ? -factor : factor, factor);
    ctx.drawImage(mound.source, 0, 0);
    ctx.restore();
  }
  const result = { canvas, bounds: canvasBounds(canvas) };
  paintings.set(key, result);
  if (paintings.size > 20) paintings.delete(paintings.keys().next().value);
  return result;
}
