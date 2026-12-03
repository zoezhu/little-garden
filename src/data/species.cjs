const { catalog, species } = require('./plant-library.cjs');
const speciesList = catalog.speciesList;
const originalSpecies = Object.fromEntries(
  require('./species.json').map((kind) => [kind.id, kind]),
);
module.exports = { speciesList, species, originalSpecies };
