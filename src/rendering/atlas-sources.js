import artwork from '../data/artwork.json' with { type: 'json' };
import { artworkURL } from './artwork-url.js';
import { canvasBounds as bounds } from './canvas-bounds.js';

const specs = {
  sunflower: {
    rows: [
      [0, 314, 236],
      [314, 312, 246],
      [626, 398, 308],
    ],
  },
  tulip: {
    rows: [
      [0, 320, 247],
      [320, 334, 270],
      [654, 370, 296],
    ],
  },
  daisy: {
    rows: [
      [0, 270, 197],
      [270, 298, 244],
      [568, 319, 244],
    ],
  },
};
export const motionAssets = {};
const makeCanvas = (w, h) => {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
};
function columns(image, sy, sh) {
  const c = makeCanvas(image.width, sh),
    ctx = c.getContext('2d');
  ctx.drawImage(image, 0, sy, image.width, sh, 0, 0, image.width, sh);
  const p = ctx.getImageData(0, 0, c.width, sh).data,
    w = c.width,
    seen = new Int32Array(w * sh),
    queue = new Int32Array(w * sh),
    parts = [];
  let label = 0;
  for (let start = 0; start < seen.length; start++) {
    if (seen[start] || p[start * 4 + 3] < 20) continue;
    label++;
    let head = 0,
      tail = 1,
      l = w,
      r = 0;
    queue[0] = start;
    seen[start] = label;
    while (head < tail) {
      const i = queue[head++],
        x = i % w,
        y = Math.floor(i / w);
      l = Math.min(l, x);
      r = Math.max(r, x + 1);
      for (const [dx, dy] of [
        [-1, 0],
        [1, 0],
        [0, -1],
        [0, 1],
      ]) {
        const xx = x + dx,
          yy = y + dy,
          j = yy * w + xx;
        if (xx >= 0 && xx < w && yy >= 0 && yy < sh && !seen[j] && p[j * 4 + 3] >= 20) {
          seen[j] = label;
          queue[tail++] = j;
        }
      }
    }
    if (tail > 300) parts.push({ l, r, area: tail, label });
  }
  const plants = parts
    .sort((a, b) => b.area - a.area)
    .slice(0, 6)
    .sort((a, b) => a.l - b.l);
  if (plants.length !== 6) throw Error('Atlas must contain six separate plants');
  return plants.map((p) => ({
    left: Math.max(0, p.l - 3),
    right: Math.min(w, p.r + 3),
    label: p.label,
    labels: seen,
    stride: w,
  }));
}
function prepare(image, spec) {
  const cw = image.width / 6;
  return spec.rows.map(([sy, sh, soilY]) => {
    const regions = columns(image, sy, sh),
      w = Math.ceil(cw * 1.8),
      h = Math.ceil(sh * 1.4),
      rootY = Math.round(h * 0.8),
      frames = [];
    for (let i = 0; i < 5; i++) {
      const region = regions[i],
        cellWidth = region.right - region.left;
      const cell = makeCanvas(cellWidth, sh),
        cc = cell.getContext('2d');
      cc.drawImage(image, region.left, sy, cellWidth, sh, 0, 0, cellWidth, sh);
      const clean = cc.getImageData(0, 0, cellWidth, sh);
      for (let y = 0; y < soilY; y++)
        for (let x = 0; x < cellWidth; x++)
          if (region.labels[y * region.stride + region.left + x] !== region.label)
            clean.data[(y * cellWidth + x) * 4 + 3] = 0;
      cc.putImageData(clean, 0, 0);
      const pixels = cc.getImageData(0, 0, cell.width, sh).data,
        xs = [];
      // Register on the earth mound (fixed root base), not on the moving leaves.
      for (let y = soilY; y < Math.min(sh, soilY + 55); y++)
        for (let x = 0; x < cellWidth; x++) {
          const p = (y * cell.width + x) * 4,
            r = pixels[p],
            g = pixels[p + 1],
            b = pixels[p + 2];
          if (pixels[p + 3] > 80 && r > g * 1.06 && g > b * 1.05) xs.push(x);
        }
      xs.sort((a, b) => a - b);
      const rootX = xs.length ? xs[Math.floor(xs.length / 2)] : cellWidth / 2;
      const frame = makeCanvas(w, h),
        ctx = frame.getContext('2d');
      ctx.drawImage(cell, Math.round(w / 2 - rootX), rootY - soilY);
      frames.push(frame);
    }
    // Fixed ground layer from the neutral drawing, never from moving poses.
    const soil = makeCanvas(w, h);
    soil.getContext('2d').drawImage(frames[0], 0, rootY, w, h - rootY, 0, rootY, w, h - rootY);
    for (const frame of frames) {
      const c = frame.getContext('2d');
      c.clearRect(0, rootY, w, h - rootY);
      c.drawImage(soil, 0, 0);
    }
    const boxes = frames.map(bounds),
      box = {
        l: Math.min(...boxes.map((b) => b.l)),
        t: Math.min(...boxes.map((b) => b.t)),
        r: Math.max(...boxes.map((b) => b.r)),
        b: Math.max(...boxes.map((b) => b.b)),
      };
    return { frames, box, rootY };
  });
}
export const motionReady = Promise.all(
  Object.entries(specs).map(
    ([kind, spec]) =>
      new Promise((resolve, reject) => {
        const image = new Image();
        image.onload = () => {
          try {
            motionAssets[kind] = prepare(image, spec);
            resolve();
          } catch (error) {
            reject(error);
          }
        };
        image.onerror = () => reject(Error('Missing motion atlas: ' + kind));
        artworkURL(artwork.atlases[kind])
          .then((url) => {
            image.src = url;
          })
          .catch(reject);
      }),
  ),
);
