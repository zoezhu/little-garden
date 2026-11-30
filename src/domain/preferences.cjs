const POT_IDS = new Set(['soil', 'clay', 'cream', 'black', 'enamel', 'pixel']);
const DEFAULT_SETTINGS = Object.freeze({
  pot: 'soil',
  size: 220,
  transparency: 0,
  facing: 'auto',
  top: true,
  pass: false,
  hidden: false,
  reminders: 6,
  quietStart: 22,
  quietEnd: 9,
});

// Validate only explicitly supplied plant preferences. Application settings
// and unknown legacy fields cannot leak into a different plant's settings.
function applyPlantSettings(settings, values) {
  if (['auto', 'original', 'mirrored', 'left', 'right'].includes(values.facing))
    settings.facing = values.facing;
  for (const key of ['top', 'pass', 'hidden']) {
    if (typeof values[key] === 'boolean') settings[key] = values[key];
  }
  if ([160, 220, 280].includes(values.size)) settings.size = values.size;
  if (
    Number.isInteger(values.transparency) &&
    values.transparency >= 0 &&
    values.transparency <= 100
  )
    settings.transparency = values.transparency;
  if ([0, 3, 6, 8].includes(values.reminders)) settings.reminders = values.reminders;
  for (const key of ['quietStart', 'quietEnd']) {
    if (Number.isInteger(values[key]) && values[key] >= 0 && values[key] <= 23)
      settings[key] = values[key];
  }
  if (POT_IDS.has(values.pot)) settings.pot = values.pot;
  return settings;
}

module.exports = { DEFAULT_SETTINGS, POT_IDS, applyPlantSettings };
