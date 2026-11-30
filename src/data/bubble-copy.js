import catalog from './bubble-copy.json' with { type: 'json' };

// One approved catalog for desktop speech, reminders and stage previews.
export const bubbleCopyById = catalog;
export function bubbleCopyFor(kind) {
  return Object.hasOwn(catalog, kind) ? catalog[kind] : catalog.sunflower;
}
