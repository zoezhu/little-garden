// Browser and main process consume the same catalog; no duplicated day counts.
import catalog from './species.json' with { type: 'json' };
export const speciesList = catalog;
export const speciesById = Object.fromEntries(speciesList.map((kind) => [kind.id, kind]));
