// Stage sheets share one authored pixel scale. Only their root origins move;
// a seedling never expands to fill the frame reserved for the mature plant.
export function sequenceLayout(definition, width, height, bounds) {
  const { columns, rows } = definition;
  if (!Number.isInteger(columns) || !Number.isInteger(rows) || columns < 1 || rows < 1)
    throw Error('Invalid growth-sheet grid');
  if (!Array.isArray(definition.frames) || definition.frames.length !== columns * rows)
    throw Error('Growth sheet does not match its grid');
  const seen = new Set();
  const frames = definition.frames.map((frame, index) => {
    if (!/^[a-z][a-z0-9_-]*$/.test(frame.key) || seen.has(frame.key))
      throw Error(`Invalid growth-sheet stage: ${frame.key}`);
    seen.add(frame.key);
    const column = index % columns,
      row = Math.floor(index / columns),
      left = Math.round((column * width) / columns),
      top = Math.round((row * height) / rows),
      rect = frame.rect || [
        left,
        top,
        Math.round(((column + 1) * width) / columns) - left,
        Math.round(((row + 1) * height) / rows) - top,
      ];
    const [x, y, w, h] = rect;
    if (
      rect.length !== 4 ||
      !rect.every(Number.isInteger) ||
      x < 0 ||
      y < 0 ||
      w <= 0 ||
      h <= 0 ||
      x + w > width ||
      y + h > height
    )
      throw Error(`Growth-sheet frame outside image: ${frame.key}`);
    const root = frame.root || definition.root;
    if (
      !Array.isArray(root) ||
      root.length !== 2 ||
      !root.every(Number.isFinite) ||
      root[0] <= 0 ||
      root[0] >= w ||
      root[1] <= 0 ||
      root[1] >= h
    )
      throw Error(`Missing or invalid growth-sheet root: ${frame.key}`);
    const soilCutY = frame.soilCutY ?? definition.soilCutY;
    if (!Number.isFinite(soilCutY) || soilCutY <= 0 || soilCutY > root[1])
      throw Error(`Invalid growth-sheet soil boundary: ${frame.key}`);
    const rootPolygons = frame.rootPolygons ||
      definition.rootPolygons || [
        [
          [root[0] - w * 0.018, soilCutY],
          [root[0] + w * 0.018, soilCutY],
          [root[0] + w * 0.018, root[1] + 1],
          [root[0] - w * 0.018, root[1] + 1],
        ],
      ];
    if (
      !Array.isArray(rootPolygons) ||
      !rootPolygons.length ||
      rootPolygons.some(
        (polygon) =>
          !Array.isArray(polygon) ||
          polygon.length < 3 ||
          polygon.some(
            (point) => !Array.isArray(point) || point.length !== 2 || !point.every(Number.isFinite),
          ),
      )
    )
      throw Error(`Invalid growth-sheet root silhouette: ${frame.key}`);
    return {
      key: frame.key,
      rect,
      root,
      soilCutY,
      rootPolygons,
      buryRoots: (frame.buryRoots ?? definition.buryRoots) === true,
    };
  });
  const scale = Math.min(
    ...frames.flatMap(({ rect: [, , w, h], root: [x, y] }, index) => {
      const box = bounds?.[index] || { l: 0, t: 0, r: w, b: h };
      return [
        480 / Math.max(1, x - box.l),
        480 / Math.max(1, box.r - x),
        820 / Math.max(1, y - box.t),
        130 / Math.max(1, box.b - y),
      ];
    }),
  );
  const size = Math.min(
    512,
    Math.ceil(Math.max(...frames.map(({ rect }) => Math.max(...rect.slice(2))))),
  );
  return {
    scale,
    size,
    frames: frames.map((frame) => {
      const x = 500 - frame.root[0] * scale,
        y = 850 - frame.root[1] * scale,
        point = ([px, py]) => [x + px * scale, y + py * scale],
        polygons = frame.rootPolygons.map((polygon) => {
          const area = polygon.reduce((sum, [px, py], index) => {
            const [qx, qy] = polygon[(index + 1) % polygon.length];
            return sum + px * qy - qx * py;
          }, 0);
          // All retained contours are additive, including where a low fruit
          // overlaps a root or the foliage rectangle in the cutout mask.
          return (area < 0 ? [...polygon].reverse() : polygon).map(point);
        });
      return {
        ...frame,
        x,
        y,
        anchor: {
          rootX: 500,
          rootY: 850,
          soilCutY: y + frame.soilCutY * scale,
          rootPolygon: polygons[0],
          rootPolygons: polygons,
          ...(frame.buryRoots ? { buriedRootPolygons: polygons } : {}),
          plantBottomY: Math.max(850, ...polygons.flat().map((p) => p[1])),
        },
      };
    }),
  };
}

export function sequenceBounds(data, width, frame, scale) {
  const [left, top, w, h] = frame.rect;
  let l = w,
    t = h,
    r = 0,
    b = 0;
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++)
      if (data[((top + y) * width + left + x) * 4 + 3] > 8) {
        l = Math.min(l, x);
        t = Math.min(t, y);
        r = Math.max(r, x + 1);
        b = Math.max(b, y + 1);
      }
  if (r <= l || b <= t) throw Error(`Empty growth-sheet frame: ${frame.key}`);
  return {
    l: frame.x + l * scale,
    t: frame.y + t * scale,
    r: frame.x + r * scale,
    b: frame.y + b * scale,
  };
}
