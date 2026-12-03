const { mergePlantLibrary } = require('../shared/plant-library-data.js');
const base = {
  speciesList: require('./species.json'),
  artwork: require('./artwork.json'),
  profiles: require('./co-planting.json'),
  bubbleCopy: require('./bubble-copy.json'),
};
const catalog = mergePlantLibrary(base);
const species = Object.fromEntries(catalog.speciesList.map((kind) => [kind.id, kind]));

function configurePlantLibrary(entries) {
  const next = mergePlantLibrary(base, entries);
  catalog.speciesList.splice(0, catalog.speciesList.length, ...next.speciesList);
  for (const key of ['artwork', 'profiles', 'bubbleCopy', 'pixels', 'rigs', 'anchors']) {
    for (const name of Object.keys(catalog[key])) delete catalog[key][name];
    Object.assign(catalog[key], next[key]);
  }
  for (const id of Object.keys(species)) delete species[id];
  Object.assign(species, Object.fromEntries(catalog.speciesList.map((kind) => [kind.id, kind])));
}

module.exports = { catalog, species, configurePlantLibrary };
