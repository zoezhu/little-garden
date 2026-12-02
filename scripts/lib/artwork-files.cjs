const fs = require('node:fs');
const path = require('node:path');

const projectRoot = path.resolve(__dirname, '../..');
const artworkFile = 'src/data/artwork.json';
const stages = ['seedling', 'bud', 'bloom'];

function mapping(value, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw Error(`Invalid artwork mapping: ${label}`);
  return Object.entries(value);
}

function assetPath(value) {
  if (
    typeof value !== 'string' ||
    !value.startsWith('assets/') ||
    value.includes('\\') ||
    value.includes('\0') ||
    value.split('/').some((part) => !part || part === '.' || part === '..')
  )
    throw Error(`Invalid artwork path: ${JSON.stringify(value)}`);
  return value;
}

function source(id, file) {
  if (!/^[a-z][a-z0-9-]*(?:\/[a-z]+)?$/.test(id)) throw Error(`Invalid artwork ID: ${id}`);
  return { id, path: assetPath(file) };
}

function plantSources(artwork = readArtwork()) {
  const atlases = mapping(artwork.atlases, 'atlases');
  const stills = mapping(artwork.stills, 'stills');
  const sequences = mapping(artwork.sequences || {}, 'sequences');
  const atlasKinds = new Set(atlases.map(([kind]) => kind));
  const stillKinds = new Set(stills.map(([kind]) => kind));
  const result = [
    ...atlases.map(([kind, file]) => source(`${kind}/atlas`, file)),
    ...stills.flatMap(([kind, files]) => {
      if (atlasKinds.has(kind)) throw Error(`Plant has both an atlas and stills: ${kind}`);
      const keys = mapping(files, `stills.${kind}`).map(([stage]) => stage);
      if (keys.length !== stages.length || stages.some((stage) => !keys.includes(stage)))
        throw Error(`Expected seedling, bud and bloom artwork for ${kind}`);
      return stages.map((stage) => source(`${kind}/${stage}`, files[stage]));
    }),
    ...sequences.map(([kind, definition]) => {
      if (atlasKinds.has(kind) || stillKinds.has(kind))
        throw Error(`Plant has multiple artwork sources: ${kind}`);
      if (
        !definition ||
        !Number.isInteger(definition.columns) ||
        !Number.isInteger(definition.rows) ||
        definition.columns < 1 ||
        definition.rows < 1 ||
        !Array.isArray(definition.frames) ||
        definition.frames.length !== definition.columns * definition.rows
      )
        throw Error(`Invalid growth-sheet grid: ${kind}`);
      const keys = definition.frames.map((frame) => frame?.key);
      if (
        keys.some((key) => typeof key !== 'string' || !/^[a-z][a-z0-9_-]*$/.test(key)) ||
        new Set(keys).size !== keys.length ||
        keys.at(-1) !== 'bloom'
      )
        throw Error(`Invalid growth-sheet stages: ${kind}`);
      return source(`${kind}/sequence`, definition.file);
    }),
  ];
  if (!result.length) throw Error('Artwork contains no plant sources');
  return result.sort((a, b) => a.id.localeCompare(b.id));
}

function potSources(artwork = readArtwork()) {
  const result = mapping(artwork.pots, 'pots').map(([id, file]) => source(id, file));
  if (!result.length) throw Error('Artwork contains no pot sources');
  return result.sort((a, b) => a.id.localeCompare(b.id));
}

function runtimeAssets(artwork = readArtwork()) {
  mapping(artwork.icons, 'icons');
  const files = [
    assetPath(artwork.icons.app),
    assetPath(artwork.icons.tray),
    assetPath(artwork.overviewVideo),
    ...plantSources(artwork).map((item) => item.path),
    ...potSources(artwork).map((item) => item.path),
  ];
  if (new Set(files).size !== files.length) throw Error('Artwork paths must be unique');
  return files.sort();
}

function readArtwork(root = projectRoot) {
  const file = path.join(root, artworkFile);
  if (!fs.lstatSync(file).isFile()) throw Error(`Expected regular artwork manifest: ${file}`);
  const artwork = JSON.parse(fs.readFileSync(file, 'utf8'));
  runtimeAssets(artwork);
  return artwork;
}

module.exports = { artworkFile, readArtwork, runtimeAssets, plantSources, potSources };
