const fs = require('node:fs');
const path = require('node:path');

// Check third-party notices and remove Electron's example app before signing.
module.exports = function cleanPackage({ appOutDir, packager }) {
  const resources = packager.getResourcesDir(appOutDir),
    starter = path.join(resources, 'default_app.asar');
  for (const [original, packaged] of [
    ['LICENSE', 'Electron-LICENSE.txt'],
    ['LICENSES.chromium.html', 'Chromium-LICENSES.html'],
  ]) {
    const source = path.join(packager.projectDir, 'node_modules/electron/dist', original),
      destination = path.join(resources, 'licenses', packaged);
    for (const file of [source, destination])
      if (!fs.lstatSync(file).isFile())
        throw Error(`Expected a regular third-party license: ${file}`);
    if (!fs.readFileSync(source).equals(fs.readFileSync(destination)))
      throw Error(
        `Packaged third-party license differs from the Electron distribution: ${packaged}`,
      );
  }
  let starterInfo;
  try {
    starterInfo = fs.lstatSync(starter);
  } catch (error) {
    if (error.code === 'ENOENT') return;
    throw error;
  }
  const application = path.join(resources, 'app.asar');
  if (!fs.lstatSync(application).isFile())
    throw Error(
      `Refusing to clean a package without a regular application archive: ${application}`,
    );
  if (!starterInfo.isFile()) throw Error(`Expected a regular Electron starter archive: ${starter}`);
  fs.unlinkSync(starter);
};
