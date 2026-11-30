const speciesList = require('./species.json');
const species = Object.fromEntries(speciesList.map((kind) => [kind.id, kind]));
module.exports = { speciesList, species };
