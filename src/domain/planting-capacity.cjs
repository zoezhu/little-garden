// Capacity counts independent desktop plantings, not biological records.
// Keep this module independent of garden/co-planting so both mutations enforce
// the same limit without a circular dependency.
const MAX_FLOWERS = 3;

function countPlantingUnits(garden) {
  const flowers = garden.flowers || [],
    ids = new Set(flowers.map((record) => record.id)),
    grouped = new Set();
  let count = flowers.length;
  for (const cluster of garden.clusters || []) {
    const members = [...new Set(cluster.memberIds)].filter((id) => ids.has(id) && !grouped.has(id));
    if (members.length < 2) continue;
    for (const id of members) grouped.add(id);
    count -= members.length - 1;
  }
  return count;
}

module.exports = { MAX_FLOWERS, countPlantingUnits };
