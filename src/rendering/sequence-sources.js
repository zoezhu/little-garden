import { artworkURL } from './artwork-url.js';
import { sequenceLayout, sequenceBounds } from './sequence-layout.js';
import { potPlantAnchors } from './pot-root-anchors.js';

// Only requested frames receive a canvas. A full twelve-stage catalog does not
// keep 120 extra 1000-square RGBA surfaces resident in each application window.
const frames = new Map();
const FRAME_LIMIT = 16;

function frameSource(key, image, frame, layout) {
  let source = frames.get(key);
  if (source) frames.delete(key);
  else {
    source = document.createElement('canvas');
    source.width = source.height = layout.size;
    const ctx = source.getContext('2d'),
      unit = layout.size / 1000,
      [x, y, w, h] = frame.rect;
    ctx.drawImage(
      image,
      x,
      y,
      w,
      h,
      frame.x * unit,
      frame.y * unit,
      w * layout.scale * unit,
      h * layout.scale * unit,
    );
  }
  frames.set(key, source);
  while (frames.size > FRAME_LIMIT) frames.delete(frames.keys().next().value);
  return source;
}

export function loadSequence(kind, definition) {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => {
      try {
        const width = image.naturalWidth,
          height = image.naturalHeight,
          geometry = sequenceLayout(definition, width, height),
          inspection = document.createElement('canvas');
        inspection.width = width;
        inspection.height = height;
        const ctx = inspection.getContext('2d', { willReadFrequently: true });
        ctx.drawImage(image, 0, 0);
        const data = ctx.getImageData(0, 0, width, height).data,
          bounds = geometry.frames.map((frame) =>
            sequenceBounds(data, width, { ...frame, x: 0, y: 0 }, 1),
          ),
          // Transparent margins differ between rows. Fit the actual painted
          // silhouettes once, using the same scale for every growth stage.
          layout = sequenceLayout(definition, width, height, bounds);
        const assets = Object.fromEntries(
          layout.frames.map((frame, index) => {
            const box = bounds[index];
            const asset = {
              get source() {
                return frameSource(`${kind}/${frame.key}`, image, frame, layout);
              },
              sourcePath: `${definition.file} stage ${frame.key}`,
              width: 1000,
              height: 1000,
              box: {
                l: frame.x + box.l * layout.scale,
                t: frame.y + box.t * layout.scale,
                r: frame.x + box.r * layout.scale,
                b: frame.y + box.b * layout.scale,
              },
              sourceGround: 850,
              cameraScale: 1,
              static: true,
            };
            return [frame.key, asset];
          }),
        );
        potPlantAnchors[kind] = Object.fromEntries(
          layout.frames.map((frame) => [frame.key, frame.anchor]),
        );
        // Release the inspection backing store; the decoded atlas is sufficient
        // for every later frame, and frame creation needs no pixel readback.
        inspection.width = inspection.height = 0;
        resolve(assets);
      } catch (error) {
        reject(error);
      }
    };
    image.onerror = () => reject(Error(`Missing growth sheet: ${kind}`));
    artworkURL(definition.file)
      .then((url) => {
        image.src = url;
      })
      .catch(reject);
  });
}
