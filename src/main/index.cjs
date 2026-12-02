const { app } = require('electron');
const fs = require('node:fs');
const path = require('node:path');

// Keep the profile identity stable across project renames. QA harnesses load
// app.cjs directly after choosing their own isolated profile.
const profile = process.argv.includes('--smoke')
  ? fs.mkdtempSync(path.join(app.getPath('temp'), 'bloom-smoke-'))
  : app.commandLine.hasSwitch('user-data-dir')
    ? app.getPath('userData')
    : path.join(app.getPath('appData'), 'bloom-desktop');
fs.mkdirSync(profile, { recursive: true });
app.setPath('userData', profile);
app.setPath('sessionData', profile);

require('./app.cjs');
