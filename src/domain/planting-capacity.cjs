// Capacity counts independent desktop plantings, not biological records.
// Keep this module independent of garden/co-planting so both mutations enforce
// the same limit without a circular dependency.
const MAX_FLOWERS = 5;

function plantingUnits(garden) {
  const flowers = garden.flowers || [],
    ids = new Set(flowers.map((record) => record.id)),
    grouped = new Set(),
    units = [];
  for (const cluster of garden.clusters || []) {
    const members = [...new Set(cluster.memberIds)].filter((id) => ids.has(id) && !grouped.has(id));
    if (members.length < 2) continue;
    for (const id of members) grouped.add(id);
    units.push({
      memberIds: members,
      records: members.map((id) => flowers.find((record) => record.id === id)),
      settings: cluster.settings,
      cluster,
    });
  }
  for (const record of flowers)
    if (!grouped.has(record.id))
      units.push({
        memberIds: [record.id],
        records: [record],
        settings: record.settings,
        cluster: null,
      });
  return units;
}

function countPlantingUnits(garden) {
  return plantingUnits(garden).filter((unit) =>
    unit.records.some((record) => record.settings?.hidden !== true),
  ).length;
}

module.exports = { MAX_FLOWERS, countPlantingUnits, plantingUnits };
