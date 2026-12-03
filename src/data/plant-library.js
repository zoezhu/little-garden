import speciesList from './species.json' with { type: 'json' };
import artwork from './artwork.json' with { type: 'json' };
import profiles from './co-planting.json' with { type: 'json' };
import bubbleCopy from './bubble-copy.json' with { type: 'json' };
import { mergePlantLibrary } from '../shared/plant-library-data.js';

export const installedLibrary = globalThis.window?.bloom?.library || null;
export const plantCatalog = mergePlantLibrary(
  { speciesList, artwork, profiles, bubbleCopy },
  installedLibrary?.plants,
);
