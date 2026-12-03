import { plantCatalog } from '../data/plant-library.js';
const { profiles } = plantCatalog;
import spacingConfig from '../data/co-planting-spacing.json' with { type: 'json' };
import { NOTE_MARGIN, spacingRatio, clusterDimensions } from '../shared/planting-geometry.js';
import { assets } from './plant-sources.js';
import { plantSource, soilSource } from './plant-cutout.js';
import { potPlantAnchors } from './pot-root-anchors.js';
import { potAssets, potLayout } from './pot-renderer.js';
import { plantCamera, sourceGround } from './plant-camera.js';
import { growthProfile } from './growth-profile.js';
import { canvasBounds } from './canvas-bounds.js';
import { plantFrame, plantMeshAvailable } from './plant-renderer.js';
import { clusterSoil } from './cluster-soil.js';

export { ready } from './plant-renderer.js';

const measurements = new Map(),
  snapshotsByCanvas = new WeakMap();
const clamp = (value, low, high) => Math.max(low, Math.min(high, value));
const midpoint = (range) => (range[0] + range[1]) / 2;
const tallest = 200;
// Match native-window rounding, including its fixed 35px note margin. Settings
// previews can resize only their width to this aspect and keep flowers steady.
function frameAspect(cluster, spacing, padded = true) {
  const size = cluster.settings?.size || 220,
    count = cluster.memberIds?.length || cluster.members?.length || 2,
    { width, height } = clusterDimensions(size, count, spacing, { crownPadding: padded });
  return width / (height - NOTE_MARGIN);
}
export function clusterAspect(cluster, spacing = cluster.spacing) {
  return frameAspect(cluster, spacing);
}
const normalized = (box, width, height) => ({
  left: clamp(box.l / width, 0, 1),
  top: clamp(box.t / height, 0, 1),
  right: clamp(box.r / width, 0, 1),
  bottom: clamp(box.b / height, 0, 1),
});

function measure(kind, stage = 'bloom') {
  const key = `${kind}/${stage}`;
  if (!measurements.has(key)) {
    const source = plantSource(kind, stage),
      soil = soilSource(kind, stage),
      box = canvasBounds(source),
      soilBox = canvasBounds(soil),
      ratio = 1000 / source.width;
    measurements.set(key, {
      box: Object.fromEntries(Object.entries(box).map(([k, v]) => [k, v * ratio])),
      soil,
      soilBox,
      anchor: potPlantAnchors[kind][stage],
    });
  }
  return measurements.get(key);
}

// Root hit regions deliberately exclude flowers and leaves. The main process
// receives canonical single-plant coordinates and applies its facing decision.
export function singleRootBounds(canvas, flower, pot = 'soil') {
  if (!flower || !assets[flower.kind]) return null;
  const stage = growthProfile(flower)?.stage;
  if (!stage) return null;
  const w = canvas.width,
    h = canvas.height,
    potted = pot !== 'soil' && potLayout(flower.kind, stage, pot, w, h);
  if (potted) {
    const half = potted.bodyWidth * 0.37,
      depth = Math.max(h * 0.018, potted.bodyWidth * 0.075);
    return normalized(
      {
        l: potted.root.x - half,
        r: potted.root.x + half,
        t: potted.root.y - depth,
        b: potted.root.y + depth,
      },
      w,
      h,
    );
  }
  const { factor, x, rootY } = plantCamera(flower.kind, assets[flower.kind], w, h),
    y = rootY - sourceGround(flower.kind, stage) * factor,
    { soil, soilBox } = measure(flower.kind, stage),
    unit = 1000 / soil.width;
  return normalized(
    {
      l: x + soilBox.l * unit * factor,
      r: x + soilBox.r * unit * factor,
      t: y + soilBox.t * unit * factor,
      b: y + soilBox.b * unit * factor,
    },
    w,
    h,
  );
}

function activeSnapshots(canvas, members) {
  let cache = snapshotsByCanvas.get(canvas);
  if (!cache) {
    cache = new Map();
    snapshotsByCanvas.set(canvas, cache);
  }
  const activeIds = new Set(members.map((member) => member.id));
  for (const id of cache.keys()) if (!activeIds.has(id)) cache.delete(id);
  return cache;
}

function snapshot(cache, member, layout, progress, interaction) {
  const profile = growthProfile(member.flower),
    key = JSON.stringify([member.flower, layout.stem, profile]);
  let cached = cache.get(member.id);
  if (!cached) {
    const image = document.createElement('canvas');
    image.width = image.height = 1000;
    cached = { image, key: null };
    cache.set(member.id, cached);
  }
  const active = progress > 0 && progress < 1;
  if (cached.key !== key || active || cached.animated) {
    const frame = plantFrame(member.flower, { stem: layout.stem ?? 1, progress, interaction }),
      context = cached.image.getContext('2d', { willReadFrequently: true });
    context.clearRect(0, 0, 1000, 1000);
    if (frame) context.drawImage(frame, 0, 0, 1000, 1000);
    cached.key = key;
    cached.animated = active;
  }
  return cached.image;
}

function drawPot(ctx, id, box) {
  const asset = potAssets[id],
    source = asset.source,
    crop = asset.box,
    sw = crop.r - crop.l,
    sh = crop.b - crop.t,
    dw = box.r - box.l,
    dh = box.b - box.t,
    cap = sw * 0.24,
    end = Math.min(dw * 0.28, (cap * dh) / sh);
  // Preserve both sides and the handle; extend only the central body/rim.
  ctx.drawImage(source, crop.l, crop.t, cap, sh, box.l, box.t, end, dh);
  ctx.drawImage(
    source,
    crop.l + cap,
    crop.t,
    sw - cap * 2,
    sh,
    box.l + end,
    box.t,
    dw - end * 2,
    dh,
  );
  ctx.drawImage(source, crop.r - cap, crop.t, cap, sh, box.r - end, box.t, end, dh);
}

function transformedBounds(item) {
  const { box, anchor } = item.metric,
    points = [
      [box.l, box.t],
      [box.r, box.t],
      [box.r, box.b],
      [box.l, box.b],
    ].map(([x, y]) => {
      const dx = (x - anchor.rootX) * item.factor * (item.member.mirrored ? -1 : 1),
        dy = (y - anchor.rootY) * item.factor,
        c = Math.cos(item.lean),
        s = Math.sin(item.lean);
      return [item.root.x + dx * c - dy * s, item.root.y + dx * s + dy * c];
    });
  return {
    l: Math.min(...points.map((p) => p[0])),
    t: Math.min(...points.map((p) => p[1])) - Math.max(0, (item.layout.stem - 1) * item.height),
    r: Math.max(...points.map((p) => p[0])),
    b: Math.max(...points.map((p) => p[1])),
  };
}

export function paintCluster(
  canvas,
  cluster,
  { activeId = null, progress = 0, interaction = null, selectedId = null } = {},
) {
  const ctx = canvas.getContext('2d'),
    w = canvas.width,
    h = canvas.height;
  ctx.clearRect(0, 0, w, h);
  if (!cluster?.members?.length) {
    snapshotsByCanvas.delete(canvas);
    return { members: [], rootBounds: null };
  }
  const shown = cluster.members.filter(
    (member) => member.shown !== false && member.settings?.hidden !== true,
  );
  if (!shown.length) {
    snapshotsByCanvas.delete(canvas);
    return { members: [], rootBounds: null };
  }
  // A preview and desktop canvas may draw the same IDs with different poses.
  // Own snapshots per surface and release departed members' 1000px images.
  const snapshots = activeSnapshots(canvas, shown),
    pot = cluster.settings?.pot || 'soil',
    potted = pot !== 'soil' && !!potAssets[pot],
    ratio = spacingRatio(cluster.spacing),
    aspect = clusterAspect(cluster),
    drawingHeight = Math.min(h, w / aspect),
    drawingWidth = drawingHeight * aspect,
    // Saved percentages always refer to the original 100% composition.
    // A tighter default for new groups must not reinterpret existing ones.
    baseWidth = drawingHeight * frameAspect(cluster, spacingConfig.reference, false),
    offset = (w - drawingWidth) / 2,
    bottom = h * 0.94,
    usableHeight = drawingHeight * (potted ? 0.59 : 0.72),
    entries = cluster.members.map((member, index) => {
      const data = profiles[member.flower.kind],
        savedLayout = cluster.layout[member.id] || {
          variation: 1,
          stem: 1,
          lean: 0,
          x: index / Math.max(1, cluster.members.length - 1),
          depth: 0.5,
        },
        metric = measure(member.flower.kind),
        // Preserve headroom in the original mesh rather than clipping petals.
        // A small remaining height adjustment is uniform around the root.
        safeStem = plantMeshAvailable(member.flower.kind)
          ? Math.min(
              savedLayout.stem,
              (metric.anchor.rootY - 12) / (metric.anchor.rootY - metric.box.t),
            )
          : 1,
        layout = { ...savedLayout, stem: safeStem },
        baseline = 0.3 + 0.7 * Math.sqrt(midpoint(data.heightCm) / tallest),
        height = usableHeight * baseline * (layout.variation ?? 1) * (savedLayout.stem / safeStem),
        factor = height / (metric.anchor.rootY - metric.box.t);
      return { id: member.id, member, layout, metric, height, factor, lean: layout.lean ?? 0 };
    }),
    maxHalfWidth = Math.max(
      ...entries.map((e) => (e.metric.box.r - e.metric.box.l) * e.factor * 0.5),
    ),
    side = Math.min(baseWidth * 0.3, Math.max(baseWidth * 0.075, maxHalfWidth * 0.92));
  for (const item of entries) {
    const depth = clamp(item.layout.depth ?? 0.5, 0, 1);
    item.root = {
      x: w / 2 + (clamp(item.layout.x, 0, 1) - 0.5) * (baseWidth - side * 2) * ratio,
      y: bottom - drawingHeight * (potted ? 0.19 : 0.065) + (depth - 0.5) * drawingHeight * 0.014,
    };
    item.bounds = transformedBounds(item);
  }
  // Keep the full saved composition for camera, spacing and shared soil.
  // Removing a member from measurement would move or resize its neighbours.
  const visibleEntries = entries.filter((item) => shown.includes(item.member));
  const left = Math.max(
      offset + drawingWidth * 0.035,
      Math.min(...entries.map((e) => e.root.x)) - drawingHeight * (potted ? 0.16 : 0.175),
    ),
    right = Math.min(
      offset + drawingWidth * 0.965,
      Math.max(...entries.map((e) => e.root.x)) + drawingHeight * (potted ? 0.16 : 0.175),
    ),
    soilDepth = drawingHeight * 0.135,
    ground = { l: left, r: right, t: bottom - soilDepth, b: bottom },
    container = { l: left, r: right, t: bottom - drawingHeight * 0.25, b: bottom };
  const soil = potted
    ? null
    : clusterSoil(
        right - left,
        ground.b - ground.t,
        cluster.seed,
        drawingHeight,
        entries.map((item) => ({ x: item.root.x - left, y: item.root.y - ground.t })),
      );
  if (potted) drawPot(ctx, pot, container);
  else ctx.drawImage(soil.canvas, left, ground.t);
  visibleEntries.sort(
    (a, b) => (a.layout.depth ?? 0.5) - (b.layout.depth ?? 0.5) || b.height - a.height,
  );
  for (const item of visibleEntries) {
    item.image = snapshot(
      snapshots,
      item.member,
      item.layout,
      item.id === activeId ? progress : 0,
      item.id === activeId ? interaction : null,
    );
    ctx.save();
    if (item.id === selectedId) {
      ctx.shadowColor = '#668250';
      ctx.shadowBlur = drawingHeight * 0.025;
    }
    if (item.member.flower.dead) ctx.filter = 'grayscale(1) brightness(.65)';
    else if (item.member.flower.wilt > 0)
      ctx.filter = `saturate(${1 - item.member.flower.wilt * 0.65})`;
    ctx.translate(item.root.x, item.root.y);
    ctx.rotate(
      item.lean + (item.member.flower.dead ? 0.18 : (item.member.flower.wilt || 0) * 0.12),
    );
    ctx.scale(item.member.mirrored ? -item.factor : item.factor, item.factor);
    ctx.drawImage(item.image, -item.metric.anchor.rootX, -item.metric.anchor.rootY, 1000, 1000);
    ctx.restore();
    // Cover this stem tip before painting the next member. Drawing all root
    // patches last would punch soil-shaped holes in fruit growing in front.
    ctx.save();
    ctx.beginPath();
    ctx.rect(
      item.root.x - drawingHeight * 0.012,
      item.root.y + drawingHeight * 0.003,
      drawingHeight * 0.024,
      drawingHeight * 0.06,
    );
    ctx.clip();
    if (potted) drawPot(ctx, pot, container);
    else ctx.drawImage(soil.canvas, left, ground.t);
    ctx.restore();
  }
  const root = potted
    ? {
        l: left + (right - left) * 0.12,
        r: right - (right - left) * 0.12,
        t: bottom - drawingHeight * 0.22,
        b: bottom - drawingHeight * 0.15,
      }
    : {
        l: left + soil.bounds.l,
        r: left + soil.bounds.r,
        t: ground.t + soil.bounds.t,
        b: ground.t + soil.bounds.b,
      };
  return {
    rootBounds: normalized(root, w, h),
    members: visibleEntries.map((item) => ({ ...item, bounds: normalized(item.bounds, w, h) })),
  };
}

export function clusterHit(scene, x, y) {
  for (const item of [...(scene?.members || [])].reverse()) {
    const angle =
        item.lean + (item.member.flower.dead ? 0.18 : (item.member.flower.wilt || 0) * 0.12),
      dx = x - item.root.x,
      dy = y - item.root.y,
      c = Math.cos(angle),
      s = Math.sin(angle),
      px = Math.floor(
        ((dx * c + dy * s) / item.factor) * (item.member.mirrored ? -1 : 1) +
          item.metric.anchor.rootX,
      ),
      py = Math.floor((-dx * s + dy * c) / item.factor + item.metric.anchor.rootY);
    if (
      px >= 0 &&
      py >= 0 &&
      px < 1000 &&
      py < 1000 &&
      item.image.getContext('2d').getImageData(px, py, 1, 1).data[3] > 70
    )
      return item.id;
  }
  return null;
}
