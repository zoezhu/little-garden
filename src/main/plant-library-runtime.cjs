const fs = require('node:fs');
const path = require('node:path');
const { configurePlantLibrary } = require('../data/plant-library.cjs');

function startPlantLibrary({ app, net, protocol, getGarden, onChange }) {
  const { createPlantLibrary } = require('./plant-library.cjs');
  const channel = require('../data/plant-library-channel.json');
  const builtin = require('../data/plant-library-builtin.json');
  const profile = app.getPath('userData');
  const library = createPlantLibrary({
    directory: path.join(profile, 'plant-library'),
    ...channel,
    appVersion: require('../../package.json').version,
    builtin,
    fetch: (url, options) => net.fetch(url, options),
    onChange,
    getGarden: () => {
      const current = getGarden();
      if (current) return current;
      try {
        return JSON.parse(fs.readFileSync(path.join(profile, 'garden.json'), 'utf8'));
      } catch {
        return null;
      }
    },
  });
  const installed = library.initializeSync();
  configurePlantLibrary(installed.plants);
  const assets = {},
    files = new Map();
  for (const plant of installed.plants)
    for (const file of plant.files) {
      const local = installed.assets[file.path];
      if (!local) continue;
      assets[file.path] = `garden-asset://content/${file.sha256}`;
      files.set(file.sha256, file.path);
    }
  protocol.handle('garden-asset', async (request) => {
    const url = new URL(request.url);
    const hash = url.pathname.slice(1);
    if (request.method !== 'GET' || url.host !== 'content' || url.search || !files.has(hash))
      return new Response('Not found', { status: 404 });
    return new Response(library.readAsset(files.get(hash)), {
      headers: { 'Content-Type': 'image/png', 'Access-Control-Allow-Origin': '*' },
    });
  });
  return {
    library,
    rendererCatalog: { plants: installed.plants, assets },
    warning: installed.warning || '',
  };
}

module.exports = { startPlantLibrary };
