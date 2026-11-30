const catalog = require('../data/bubble-copy.json');

function reminderText(kind, { random = Math.random } = {}) {
  const copy = Object.hasOwn(catalog, kind) ? catalog[kind] : catalog.sunflower;
  const sample = random(),
    index = Number.isFinite(sample)
      ? Math.min(copy.daily.length - 1, Math.max(0, Math.floor(sample * copy.daily.length)))
      : 0;
  return copy.daily[index];
}
module.exports = { reminderText };
