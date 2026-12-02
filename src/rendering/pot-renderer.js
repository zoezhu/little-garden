import artwork from '../data/artwork.json' with { type: 'json' };
import { artworkURL } from './artwork-url.js';
import { assets, ready as sourcesReady } from './plant-sources.js';
import { plantCamera } from './plant-camera.js';
import { potPlantAnchors } from './pot-root-anchors.js';

export const potDefinitions = {
  cream: {
    bodyBBox: { l: 192, t: 245, r: 1456, b: 875 },
    soilCenter: { x: 824, y: 402.5 },
    frontSoilY: 423.5,
  },
  clay: {
    bodyBBox: { l: 182, t: 207, r: 1470, b: 864 },
    soilCenter: { x: 824, y: 378 },
    frontSoilY: 399,
  },
  black: {
    bodyBBox: { l: 222, t: 242, r: 1425, b: 860 },
    soilCenter: { x: 824, y: 399 },
    frontSoilY: 419,
  },
  enamel: {
    bodyBBox: { l: 224, t: 130, r: 1337, b: 901 },
    soilCenter: { x: 780, y: 303 },
    frontSoilY: 321,
  },
  pixel: {
    bodyBBox: { l: 152, t: 256, r: 1491, b: 810 },
    soilCenter: { x: 824, y: 370 },
    frontSoilY: 392,
  },
};
export const potAssets = {};
const matureWidths = { sunflower: 539 };

function alphaBox(canvas, cut = canvas.height) {
  const { width, height } = canvas,
    data = canvas.getContext('2d').getImageData(0, 0, width, height).data;
  let l = width,
    t = height,
    r = 0,
    b = 0;
  for (let y = 0; y < Math.min(height, cut); y++)
    for (let x = 0; x < width; x++)
      if (data[(y * width + x) * 4 + 3] > 8) {
        l = Math.min(l, x);
        t = Math.min(t, y);
        r = Math.max(r, x + 1);
        b = Math.max(b, y + 1);
      }
  return { l, t, r, b };
}

export const ready = Promise.all([
  sourcesReady,
  ...Object.keys(potDefinitions).map(
    (id) =>
      new Promise((resolve) => {
        const image = new Image();
        image.onload = () => {
          try {
            const source = document.createElement('canvas');
            source.width = image.naturalWidth;
            source.height = image.naturalHeight;
            source.getContext('2d').drawImage(image, 0, 0);
            potAssets[id] = {
              source,
              width: source.width,
              height: source.height,
              box: alphaBox(source),
            };
          } catch (error) {
            console.warn(`Painted pot unavailable: ${id}; using original soil.`, error);
          }
          resolve();
        };
        image.onerror = (error) => {
          console.warn(`Missing painted pot: ${id}; using original soil.`, error);
          resolve();
        };
        artworkURL(artwork.pots[id])
          .then((url) => {
            image.src = url;
          })
          .catch(image.onerror);
      }),
  ),
]).then(() => {
  for (const [kind, stages] of Object.entries(assets))
    if (!matureWidths[kind]) {
      const source = stages.bloom.source,
        unit = source.width / 1000,
        box = alphaBox(source, potPlantAnchors[kind].bloom.soilCutY * unit);
      matureWidths[kind] = (box.r - box.l) / unit;
    }
});

export function potLayout(kind, stage, id, w, h, scale = 1) {
  const definition = potDefinitions[id],
    image = potAssets[id],
    anchor = potPlantAnchors[kind]?.[stage];
  if (!definition || !image || !anchor) return null;
  const { factor } = plantCamera(kind, assets[kind], w, h, scale),
    bodyWidth = matureWidths[kind] * 0.78 * factor;
  const potScale = bodyWidth / (definition.bodyBBox.r - definition.bodyBBox.l);
  const px = w / 2 - definition.soilCenter.x * potScale,
    py = h * 0.92 - image.box.b * potScale;
  const root = { x: w / 2, y: py + definition.soilCenter.y * potScale };
  return {
    factor,
    plant: { x: root.x - anchor.rootX * factor, y: root.y - anchor.rootY * factor },
    pot: {
      x: px,
      y: py,
      width: image.width * potScale,
      height: image.height * potScale,
      scale: potScale,
    },
    root,
    anchor,
    bodyWidth,
    visiblePotBounds: {
      l: px + image.box.l * potScale,
      t: py + image.box.t * potScale,
      r: px + image.box.r * potScale,
      b: py + image.box.b * potScale,
    },
  };
}

export function paintPotted(ctx, flower, id, scale, painting, stage, size = ctx.canvas) {
  const layout = potLayout(flower.kind, stage, id, size.width, size.height, scale);
  if (!layout) return false;
  const { pot, plant, root, factor, anchor } = layout,
    asset = potAssets[id],
    definition = potDefinitions[id];
  ctx.drawImage(asset.source, pot.x, pot.y, pot.width, pot.height);
  ctx.save();
  if (flower.dead) ctx.filter = 'grayscale(1) brightness(.65)';
  else if (flower.wilt > 0) ctx.filter = 'saturate(' + (1 - flower.wilt * 0.65) + ')';
  const lean = flower.dead ? 0.18 : (flower.wilt || 0) * 0.12;
  ctx.translate(root.x, root.y);
  ctx.rotate(lean);
  ctx.translate(-root.x, -root.y);
  ctx.drawImage(painting, plant.x, plant.y, 1000 * factor, 1000 * factor);
  ctx.restore();
  // Exposed support roots belong behind the pot's front soil and rim. Their
  // own contours keep low leaves and hanging fruit visible in front of it.
  ctx.save();
  ctx.beginPath();
  if (anchor.buriedRootPolygons) {
    ctx.save();
    ctx.translate(root.x, root.y);
    ctx.rotate(lean);
    ctx.translate(-root.x, -root.y);
    // A two-pixel margin covers the resampled root edge as well. Re-clipping
    // exactly on its antialiased outline would leave a faint root on the rim.
    for (const dx of [-2, 0, 2])
      for (const dy of [-2, 0, 2])
        for (const polygon of anchor.buriedRootPolygons) {
          polygon.forEach(([x, y], index) =>
            index
              ? ctx.lineTo(plant.x + x * factor + dx, plant.y + y * factor + dy)
              : ctx.moveTo(plant.x + x * factor + dx, plant.y + y * factor + dy),
          );
          ctx.closePath();
        }
    ctx.restore();
    ctx.clip();
    ctx.beginPath();
    ctx.rect(0, pot.y + definition.frontSoilY * pot.scale, size.width, size.height);
  } else {
    ctx.rect(
      root.x - 24 * factor,
      pot.y + definition.frontSoilY * pot.scale,
      48 * factor,
      pot.height,
    );
  }
  ctx.clip();
  // The pot artwork is translucent at some pixels. Replace the buried roots
  // there instead of accumulating another translucent coat over them.
  if (anchor.buriedRootPolygons) ctx.globalCompositeOperation = 'copy';
  ctx.drawImage(asset.source, pot.x, pot.y, pot.width, pot.height);
  ctx.restore();
  return true;
}
