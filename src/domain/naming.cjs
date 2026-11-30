const { species } = require('../data/species.cjs');
const MAX_NAME_LENGTH = 12;

// Both planting and later renaming use the same limit as the input's maxlength.
function validateName(value, { allowEmpty = false } = {}) {
  if (typeof value !== 'string') throw Error('请输入花的名字。');
  const name = value.trim();
  if (!allowEmpty && !name) throw Error('名字不能为空。');
  if (name.length > MAX_NAME_LENGTH) throw Error(`名字最多 ${MAX_NAME_LENGTH} 个字符。`);
  return name;
}

// Persist the distinction between a suggested species label and an assigned
// name, including when someone deliberately chooses the species label.
function normalizeNaming(flower) {
  const saved = flower.naming;
  if (saved && typeof saved === 'object' && typeof saved.assigned === 'boolean') {
    const changes = Number(saved.changes) >= 1 ? 1 : 0;
    flower.naming = { assigned: saved.assigned || changes === 1, changes };
  } else {
    const name = typeof flower.name === 'string' ? flower.name.trim() : '';
    flower.naming = { assigned: !!name && name !== species[flower.kind]?.name, changes: 0 };
  }
  return flower;
}

function assignName(flower, value) {
  const name = validateName(value);
  normalizeNaming(flower);
  if (flower.naming.assigned && name === flower.name?.trim()) return flower;
  if (flower.naming.assigned && flower.naming.changes >= 1)
    throw Error('这株花已经改过一次名字，不能再改了。');
  flower.naming = { assigned: true, changes: flower.naming.assigned ? 1 : 0 };
  flower.name = name;
  return flower;
}

module.exports = { MAX_NAME_LENGTH, validateName, normalizeNaming, assignName };
