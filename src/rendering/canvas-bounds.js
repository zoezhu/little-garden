// Keep the original alpha threshold and exclusive right/bottom edges used by
// both atlas frames and whole-plant paintings, including the empty-canvas box.
export function canvasBounds(canvas, contextOptions) {
  const { width, height } = canvas,
    context = contextOptions ? canvas.getContext('2d', contextOptions) : canvas.getContext('2d'),
    pixels = context.getImageData(0, 0, width, height).data;
  let l = width,
    t = height,
    r = 0,
    b = 0;
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++)
      if (pixels[(y * width + x) * 4 + 3] > 16) {
        l = Math.min(l, x);
        t = Math.min(t, y);
        r = Math.max(r, x + 1);
        b = Math.max(b, y + 1);
      }
  return { l, t, r, b };
}
