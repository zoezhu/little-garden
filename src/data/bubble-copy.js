import { plantCatalog } from './plant-library.js';
const catalog = plantCatalog.bubbleCopy;

// One approved catalog for desktop speech, reminders and stage previews.
export const bubbleCopyById = catalog;
export function bubbleCopyFor(kind) {
  return Object.hasOwn(catalog, kind) ? catalog[kind] : catalog.sunflower;
}
