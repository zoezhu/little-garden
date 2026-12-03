const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const cleanPackage = require('../../scripts/build/clean-package.cjs');

function fixture(t, platform = 'darwin') {
  const appOutDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bloom-package-cleanup-')),
    resources =
      platform === 'darwin'
        ? path.join(appOutDir, '一小株.app', 'Contents', 'Resources')
        : path.join(appOutDir, 'resources');
  t.after(() => fs.rmSync(appOutDir, { recursive: true, force: true }));
  fs.mkdirSync(resources, { recursive: true });
  const distribution = path.join(appOutDir, 'node_modules/electron/dist'),
    licenses = path.join(resources, 'licenses');
  fs.mkdirSync(distribution, { recursive: true });
  fs.mkdirSync(licenses);
  for (const [original, packaged, text] of [
    ['LICENSE', 'Electron-LICENSE.txt', 'Original Electron copyright and permission notice'],
    [
      'LICENSES.chromium.html',
      'Chromium-LICENSES.html',
      '<html>Chromium third-party notices</html>',
    ],
  ]) {
    fs.writeFileSync(path.join(distribution, original), text);
    fs.writeFileSync(path.join(licenses, packaged), text);
  }
  return {
    resources,
    distribution,
    licenses,
    application: path.join(resources, 'app.asar'),
    starter: path.join(resources, 'default_app.asar'),
    context: {
      appOutDir,
      packager: {
        projectDir: appOutDir,
        getResourcesDir(directory) {
          assert.equal(directory, appOutDir);
          return resources;
        },
      },
    },
  };
}

test('package cleanup removes only the Electron starter from macOS and Windows resources', (t) => {
  for (const platform of ['darwin', 'win32']) {
    const f = fixture(t, platform),
      other = path.join(f.resources, 'icon.icns');
    fs.writeFileSync(f.application, 'real application');
    fs.writeFileSync(f.starter, 'Electron example');
    fs.writeFileSync(other, 'keep this resource');
    cleanPackage(f.context);
    assert.equal(fs.existsSync(f.starter), false);
    assert.equal(fs.readFileSync(f.application, 'utf8'), 'real application');
    assert.equal(fs.readFileSync(other, 'utf8'), 'keep this resource');
  }
});

test('an already clean package is unchanged', (t) => {
  const f = fixture(t);
  fs.writeFileSync(f.application, 'real application');
  cleanPackage(f.context);
  cleanPackage(f.context);
  assert.deepEqual(fs.readdirSync(f.resources).sort(), ['app.asar', 'licenses']);
  assert.equal(fs.readFileSync(f.application, 'utf8'), 'real application');
});

test('cleanup cannot remove the starter when the real application is missing or is not a file', (t) => {
  const f = fixture(t);
  fs.writeFileSync(f.starter, 'Electron example');
  assert.throws(() => cleanPackage(f.context), { code: 'ENOENT' });
  assert.equal(fs.readFileSync(f.starter, 'utf8'), 'Electron example');
  fs.mkdirSync(f.application);
  assert.throws(() => cleanPackage(f.context), /without a regular application archive/);
  assert.equal(fs.readFileSync(f.starter, 'utf8'), 'Electron example');
});

test('cleanup never recursively removes a directory named like the starter archive', (t) => {
  const f = fixture(t);
  fs.writeFileSync(f.application, 'real application');
  fs.mkdirSync(f.starter);
  fs.writeFileSync(path.join(f.starter, 'keep.txt'), 'keep');
  assert.throws(() => cleanPackage(f.context), /regular Electron starter archive/);
  assert.equal(fs.readFileSync(path.join(f.starter, 'keep.txt'), 'utf8'), 'keep');
});

test('packaging preserves complete Electron and Chromium notices on macOS and Windows', (t) => {
  for (const platform of ['darwin', 'win32']) {
    const f = fixture(t, platform);
    fs.writeFileSync(f.application, 'real application');
    cleanPackage(f.context);
    for (const [original, packaged] of [
      ['LICENSE', 'Electron-LICENSE.txt'],
      ['LICENSES.chromium.html', 'Chromium-LICENSES.html'],
    ])
      assert.deepEqual(
        fs.readFileSync(path.join(f.licenses, packaged)),
        fs.readFileSync(path.join(f.distribution, original)),
      );
  }
});

test('packaging rejects missing or altered third-party notices even without a starter app', (t) => {
  for (const filename of ['Electron-LICENSE.txt', 'Chromium-LICENSES.html']) {
    const f = fixture(t),
      notice = path.join(f.licenses, filename);
    fs.writeFileSync(f.application, 'real application');
    fs.unlinkSync(notice);
    assert.throws(() => cleanPackage(f.context), { code: 'ENOENT' });
    fs.writeFileSync(notice, 'A partial or replaced notice');
    assert.throws(() => cleanPackage(f.context), /third-party license differs/);
    fs.unlinkSync(notice);
    fs.symlinkSync(path.join(f.distribution, 'LICENSE'), notice);
    assert.throws(() => cleanPackage(f.context), /regular third-party license/);
  }
});
