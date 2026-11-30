const isDirection = (value) => value === 'left' || value === 'right';
const validRect = (rect) =>
  rect &&
  ['x', 'y', 'width', 'height'].every((key) => Number.isFinite(rect[key])) &&
  rect.width > 0 &&
  rect.height > 0;

const validShape = (shape) =>
  shape &&
  ['left', 'right', 'top', 'bottom'].every(
    (key) => Number.isFinite(shape[key]) && shape[key] >= 0 && shape[key] <= 1,
  ) &&
  shape.left < shape.right &&
  shape.top < shape.bottom;

function facingShape(shape, mirrored) {
  if (!validShape(shape)) return undefined;
  return mirrored === true
    ? { ...shape, left: 1 - shape.right, right: 1 - shape.left }
    : { ...shape };
}

function anchorPoint(bounds, shape) {
  const y = validShape(shape) ? (shape.top + shape.bottom) / 2 : 0.5;
  const top = Math.min(35, bounds.height);
  return {
    // The artwork's root is registered at the canvas center. Unlike its
    // asymmetric outline, this anchor does not move when mirrored.
    x: bounds.x + bounds.width / 2,
    y: bounds.y + top + y * (bounds.height - top),
  };
}

function nearestDisplay(point, displays) {
  const distance = ({ bounds }) =>
    Math.max(bounds.x - point.x, 0, point.x - bounds.x - bounds.width) ** 2 +
    Math.max(bounds.y - point.y, 0, point.y - bounds.y - bounds.height) ** 2;
  return displays.reduce((nearest, display) =>
    distance(display) < distance(nearest) ? display : nearest,
  );
}

function resolveFacing({ mode = 'auto', bounds, displays = [], previous = 'right', shape } = {}) {
  if (isDirection(mode)) return mode;
  const direction = isDirection(previous) ? previous : 'right';
  const available = Array.isArray(displays)
    ? displays.filter((display) => validRect(display?.bounds))
    : [];
  if (!validRect(bounds) || !available.length) return direction;
  const point = anchorPoint(bounds, shape);
  const display = nearestDisplay(point, available);
  const area = validRect(display.workArea) ? display.workArea : display.bounds;
  const horizontal = (point.x - area.x) / area.width;
  if (horizontal < 0.45) return 'right';
  if (horizontal > 0.55) return 'left';
  return direction;
}

module.exports = { resolveFacing, facingShape };
