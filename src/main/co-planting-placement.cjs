const spacingConfig = require('../data/co-planting-spacing.json');

function clusterDimensions(size, count, spacing = spacingConfig.reference) {
  const ratio =
      Math.max(
        spacingConfig.min,
        Math.min(spacingConfig.max, Number.isFinite(spacing) ? spacing : spacingConfig.reference),
      ) / 100,
    // Two roots have the smallest frame; keep asymmetric crowns clear even
    // when the bed is wide. This margin never changes the root distances.
    crownRoom = count === 2 ? 0.12 + 0.22 * Math.max(0, ratio - 1) : 0;
  return {
    width: Math.round(size * (1.1 + 0.48 * (count - 1) * ratio + crownRoom)),
    height: Math.round(size * 1.55),
  };
}

function validShape(shape) {
  return !!(
    shape &&
    ['left', 'top', 'right', 'bottom'].every(
      (key) => Number.isFinite(shape[key]) && shape[key] >= 0 && shape[key] <= 1,
    ) &&
    shape.left < shape.right &&
    shape.top < shape.bottom
  );
}

// Shapes use the canvas below the 35px bubble margin, not the entire window.
function surfaceRect(bounds, shape) {
  if (!bounds || !validShape(shape)) return null;
  const height = bounds.height - 35;
  return {
    left: bounds.x + shape.left * bounds.width,
    right: bounds.x + shape.right * bounds.width,
    top: bounds.y + 35 + shape.top * height,
    bottom: bounds.y + 35 + shape.bottom * height,
  };
}

// Both horizontal and vertical overlap must be deliberate. Comparing against
// the smaller root area allows a single flower to join a wider existing group.
function rootOverlap(a, b) {
  if (!a || !b) return 0;
  const width = Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left));
  const height = Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
  const x = width / Math.min(a.right - a.left, b.right - b.left);
  const y = height / Math.min(a.bottom - a.top, b.bottom - b.top);
  return x >= 0.65 && y >= 0.6 ? x * y : 0;
}

function clusterPlacement(
  targetRoot,
  size,
  count,
  pot = 'soil',
  spacing = spacingConfig.reference,
) {
  const dimensions = clusterDimensions(size, count, spacing);
  return {
    ...dimensions,
    x: Math.round((targetRoot.left + targetRoot.right - dimensions.width) / 2),
    y: Math.round(
      targetRoot.bottom - 35 - (dimensions.height - 35) * (pot === 'soil' ? 0.94 : 0.79),
    ),
  };
}

// Clamping each separated window independently would stack flowers at a
// screen edge. Fit the affected group together before restoring the windows.
function separatedPlacements(items, anchor, area) {
  const gap = 16,
    rows = [];
  for (const item of items) {
    let row = rows.at(-1);
    if (!row || row.width + gap + item.width > area.width) {
      row = { items: [], width: 0, height: 0 };
      rows.push(row);
    }
    row.width += (row.items.length ? gap : 0) + item.width;
    row.height = Math.max(row.height, item.height);
    row.items.push(item);
  }
  const totalHeight = rows.reduce((sum, row) => sum + row.height, 0) + (rows.length - 1) * gap;
  let bottom = Math.min(
    area.y + area.height,
    Math.max(area.y + totalHeight, anchor.y + anchor.height),
  );
  const positions = {};
  for (const row of rows.toReversed()) {
    let x = Math.max(
      area.x,
      Math.min(area.x + area.width - row.width, anchor.x + (anchor.width - row.width) / 2),
    );
    for (const item of row.items) {
      positions[item.id] = {
        x: Math.round(x),
        y: Math.round(bottom - item.height),
        width: item.width,
        height: item.height,
      };
      x += item.width + gap;
    }
    bottom -= row.height + gap;
  }
  return positions;
}

module.exports = {
  clusterDimensions,
  validShape,
  surfaceRect,
  rootOverlap,
  clusterPlacement,
  separatedPlacements,
};
