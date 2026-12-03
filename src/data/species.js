// Browser and main process consume the same catalog; no duplicated day counts.
import { plantCatalog } from './plant-library.js';
import original from './species.json' with { type: 'json' };
export const speciesList = plantCatalog.speciesList;
export const speciesById = Object.fromEntries(speciesList.map((kind) => [kind.id, kind]));
export const originalSpecies = Object.fromEntries(original.map((kind) => [kind.id, kind]));
