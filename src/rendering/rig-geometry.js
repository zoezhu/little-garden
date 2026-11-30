// Geometry shared by all species; no plant artwork or motion timing dependencies.
export function inRegion(x, y, polygon) {
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const [xi, yi] = polygon[i],
      [xj, yj] = polygon[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** Arc-length bending, not a Gaussian image displacement. The stem's tangent
 * starts unchanged and turns continuously; the whole distal organ is rigid.
 * Normal offsets preserve the drawn stem thickness instead of cross-fading
 * two differently scaled pieces. The source junction itself never moves. */
export function bendPoint(x, y, branch, angle) {
  if (!angle) return [x, y];
  const [ax, ay] = branch.root,
    dx = branch.end[0] - ax,
    dy = branch.end[1] - ay;
  const length = Math.hypot(dx, dy),
    ux = dx / length,
    uy = dy / length;
  const q = (x - ax) * ux + (y - ay) * uy,
    v = -(x - ax) * uy + (y - ay) * ux;
  if (q <= 0) return [x, y];
  const s = Math.min(q, length),
    phi = (angle * s) / length;
  const radius = length / angle,
    c = Math.cos(phi),
    sn = Math.sin(phi);
  const along = radius * sn + Math.max(0, q - length) * c - v * sn;
  const across = radius * (1 - c) + Math.max(0, q - length) * sn + v * c;
  return [ax + ux * along - uy * across, ay + uy * along + ux * across];
}
