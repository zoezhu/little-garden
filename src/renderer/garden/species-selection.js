export const speciesCategories = [
  { id: 'flower', label: '花卉' },
  { id: 'crop', label: '农作物' },
];

export const speciesCategory = (kind) => (kind?.category === 'crop' ? 'crop' : 'flower');

export function plantingTime(kind) {
  return `约 ${kind.days} 天${speciesCategory(kind) === 'crop' ? '成熟' : '盛开'}`;
}

// Selection is a short-lived browsing preference, never part of a planted record.
export function createSpeciesSelection(catalog) {
  const byId = new Map(catalog.map((kind) => [kind.id, kind]));
  const remembered = new Map();
  let category = 'flower';
  const list = () => catalog.filter((kind) => speciesCategory(kind) === category);
  const selected = () => remembered.get(category) ?? list()[0]?.id ?? null;
  return {
    get category() {
      return category;
    },
    get selected() {
      return selected();
    },
    selectCategory(value) {
      if (!speciesCategories.some(({ id }) => id === value)) return false;
      category = value;
      return true;
    },
    select(id) {
      const kind = byId.get(id);
      if (!kind) return false;
      category = speciesCategory(kind);
      remembered.set(category, id);
      return true;
    },
    reset() {
      category = 'flower';
      remembered.clear();
    },
  };
}
