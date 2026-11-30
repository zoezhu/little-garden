function place(b, shape, displays) {
  if (!displays.length) return { ...b };
  const s = shape || { left: 0, top: 0, right: 1, bottom: 1 };
  const left = s.left * b.width,
    right = s.right * b.width;
  const top = 35 + s.top * (b.height - 35),
    bottom = 35 + s.bottom * (b.height - 35);
  const cx = b.x + (left + right) / 2,
    cy = b.y + (top + bottom) / 2;
  const distance = (d) => {
    const a = d.bounds;
    return (
      Math.max(a.x - cx, 0, cx - a.x - a.width) ** 2 +
      Math.max(a.y - cy, 0, cy - a.y - a.height) ** 2
    );
  };
  // Compare visible centers, not transparent margins; retain the first display
  // on a tie without sorting or mutating Electron's display list.
  const a = displays.reduce((nearest, display) =>
    distance(display) < distance(nearest) ? display : nearest,
  ).bounds;
  return {
    ...b,
    x: Math.round(Math.max(a.x - left, Math.min(a.x + a.width - right, b.x))),
    y: Math.round(Math.max(a.y - top, Math.min(a.y + a.height - bottom, b.y))),
  };
}
module.exports = { place };
