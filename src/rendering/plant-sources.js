import { motionReady, motionAssets } from './atlas-sources.js';
import { speciesList } from '../data/species.js';
import artwork from '../data/artwork.json' with { type: 'json' };
import { artworkURL } from './artwork-url.js';
import { canvasBounds } from './canvas-bounds.js';
import { loadSequence } from './sequence-sources.js';

export const species = speciesList.map(({ id, name }) => ({ id, name }));
export const stages = ['seedling', 'bud', 'bloom'];
export const assets = Object.fromEntries(species.map(({ id }) => [id, {}]));
const canvas = () => {
  const c = document.createElement('canvas');
  c.width = 1000;
  c.height = 1000;
  return c;
};

export function bounds(source) {
  return canvasBounds(source, { willReadFrequently: true });
}
function entry(source, sourcePath, extra = {}) {
  return { source, sourcePath, width: 1000, height: 1000, box: bounds(source), ...extra };
}

export const ready = Promise.all([
  ...speciesList
    .filter(({ id }) => Object.hasOwn(artwork.sequences || {}, id))
    .map(async ({ id, growthStages }) => {
      const definition = artwork.sequences[id];
      if (
        growthStages &&
        growthStages.map((stage) => stage.key).join('/') !==
          definition.frames.map((stage) => stage.key).join('/')
      )
        throw Error(`Growth-sheet stages do not match the growth plan: ${id}`);
      assets[id] = await loadSequence(id, definition);
    }),
  motionReady.then(() => {
    for (const { id: kind } of species.filter(({ id }) => Object.hasOwn(artwork.atlases, id)))
      for (let index = 0; index < 3; index++) {
        const stage = stages[index],
          original = motionAssets[kind][index],
          frame = original.frames[0],
          box = bounds(frame);
        const source = canvas(),
          ctx = source.getContext('2d'),
          height = [540, 780, 850][index];
        const scale = Math.min(860 / (box.r - box.l), height / (box.b - box.t));
        const x = (1000 - (box.r - box.l) * scale) / 2,
          y = 950 - (box.b - box.t) * scale;
        ctx.drawImage(
          frame,
          box.l,
          box.t,
          box.r - box.l,
          box.b - box.t,
          x,
          y,
          (box.r - box.l) * scale,
          (box.b - box.t) * scale,
        );
        // Keep the desktop's established framing, including its motion margin.
        // This is layout metadata only; the authored 1000 px painting is unchanged.
        const displayBox = {
          l: x + (original.box.l - box.l) * scale,
          t: y + (original.box.t - box.t) * scale,
          r: x + (original.box.r - box.l) * scale,
          b: y + (original.box.b - box.t) * scale,
        };
        assets[kind][stage] = entry(source, `${artwork.atlases[kind]} neutral row ${index}`, {
          sourceGround: y + (original.rootY - box.t) * scale,
          displayBox,
        });
      }
  }),
  ...species
    .filter(({ id }) => Object.hasOwn(artwork.stills, id))
    .flatMap(({ id }) =>
      stages.map(
        (stage) =>
          new Promise((resolve, reject) => {
            const image = new Image();
            image.onload = () => {
              try {
                const source = canvas();
                source.getContext('2d').drawImage(image, 0, 0, 1000, 1000);
                assets[id][stage] = entry(source, artwork.stills[id][stage]);
                resolve();
              } catch (error) {
                reject(error);
              }
            };
            image.onerror = () => reject(Error(`Missing whole-plant source ${id}/${stage}`));
            artworkURL(artwork.stills[id][stage])
              .then((url) => {
                image.src = url;
              })
              .catch(reject);
          }),
      ),
    ),
]);
