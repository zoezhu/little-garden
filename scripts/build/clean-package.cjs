const fs = require('node:fs');
const path = require('node:path');

// A local electronDist can retain Electron's example app. Remove that one
// archive after our app has been packed and before electron-builder signs it.
module.exports = function cleanPackage({ appOutDir, packager }) {
  const resources = packager.getResourcesDir(appOutDir),
    starter = path.join(resources, 'default_app.asar');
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
