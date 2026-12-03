export function growthDefinition(species) {
  if (!species) return null;
  return Object.fromEntries(
    ['days', 'stages', 'rootDays', 'growthStages']
      .filter((key) => species[key] !== undefined)
      .map((key) => [key, structuredClone(species[key])]),
  );
}

export function validGrowthDefinition(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const { days, stages, rootDays, growthStages } = value;
  if (
    !Number.isFinite(days) ||
    days <= 0 ||
    days > 3650 ||
    !Array.isArray(stages) ||
    stages.length !== 2 ||
    !stages.every((day) => Number.isFinite(day) && day >= 0 && day <= days) ||
    stages[0] > stages[1] ||
    (rootDays !== undefined && (!Number.isFinite(rootDays) || rootDays < 0 || rootDays > days))
  )
    return false;
  if (growthStages === undefined) return true;
  return (
    Array.isArray(growthStages) &&
    growthStages.length >= 2 &&
    growthStages.length <= 64 &&
    growthStages.every(
      (step, index, steps) =>
        step !== null &&
        typeof step === 'object' &&
        !Array.isArray(step) &&
        typeof step.key === 'string' &&
        step.key.trim().length > 0 &&
        typeof step.label === 'string' &&
        step.label.trim().length > 0 &&
        Number.isFinite(step.day) &&
        step.day >= 0 &&
        step.day <= days &&
        (index === 0 ? step.day === 0 : step.day > steps[index - 1].day),
    ) &&
    new Set(growthStages.map((step) => step.key)).size === growthStages.length &&
    growthStages.at(-1).day === days
  );
}

export function growthFor(flower, catalog, originalCatalog = catalog) {
  if (!flower || !Object.hasOwn(catalog, flower.kind)) return null;
  if (validGrowthDefinition(flower?.growthDefinition)) return flower.growthDefinition;
  return Object.hasOwn(originalCatalog, flower.kind)
    ? originalCatalog[flower.kind]
    : catalog[flower.kind];
}
