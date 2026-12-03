const { randomBytes, randomUUID } = require('node:crypto');
const { profiles } = require('../data/plant-library.cjs').catalog;
const spacingRange = require('../data/co-planting-spacing.json');
const displaySizes = require('../data/display-sizes.json');
const { DEFAULT_SETTINGS, POT_IDS, applyPlantSettings } = require('./preferences.cjs');
const { MAX_FLOWERS, countPlantingUnits } = require('./planting-capacity.cjs');

const DAY = 86400000;
const MATURE_AFTER_DAYS = 5;
const MAX_CLUSTER_MEMBERS = 5;
const SHARED_SETTINGS = ['pot', 'size', 'top', 'pass', 'transparency'];
const object = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const copy = (value) => structuredClone(value);
const finiteRange = (value, low, high) => Number.isFinite(value) && value >= low && value <= high;
const compact = (kind) => ['cushion', 'succulent'].includes(profiles[kind]?.habit);
const validSpacing = (value) =>
  Number.isInteger(value) && finiteRange(value, spacingRange.min, spacingRange.max);

function clusterFor(garden, flowerId) {
  return garden.clusters?.find((cluster) => cluster.memberIds.includes(flowerId)) || null;
}

function fullyGrown(record) {
  const flower = record?.flower;
  return !!(
    flower &&
    Object.hasOwn(profiles, flower.kind) &&
    !flower.dead &&
    !record.clockQuestion &&
    flower.wilt === 0 &&
    Number.isFinite(flower.bloomed) &&
    Number.isFinite(flower.checked) &&
    flower.checked - flower.bloomed >= MATURE_AFTER_DAYS * DAY
  );
}

function unit(garden, flowerId) {
  const record = garden.flowers.find((item) => item.id === flowerId);
  if (!record) return null;
  const cluster = clusterFor(garden, flowerId);
  return {
    record,
    cluster,
    ids: cluster?.memberIds || [flowerId],
    settings: cluster?.settings || record.settings,
  };
}

function canCoPlant(garden, sourceId, targetId) {
  const source = unit(garden, sourceId),
    target = unit(garden, targetId);
  if (!source || !target || sourceId === targetId || source.ids.includes(targetId)) return false;
  if (source.settings.pot !== target.settings.pot || !POT_IDS.has(source.settings.pot))
    return false;
  const ids = [...source.ids, ...target.ids];
  return (
    ids.length <= MAX_CLUSTER_MEMBERS &&
    ids.every((id) => {
      const record = garden.flowers.find((record) => record.id === id);
      return record.settings.hidden !== true && fullyGrown(record);
    })
  );
}

function sharedSettings(settings) {
  const normalized = applyPlantSettings({ ...DEFAULT_SETTINGS }, settings || {});
  return Object.fromEntries(SHARED_SETTINGS.map((key) => [key, normalized[key]]));
}

function randomGenerator(seed) {
  let value = seed >>> 0;
  return () => {
    value += 0x6d2b79f5;
    let n = Math.imul(value ^ (value >>> 15), value | 1);
    n ^= n + Math.imul(n ^ (n >>> 7), n | 61);
    return ((n ^ (n >>> 14)) >>> 0) / 4294967296;
  };
}

function heightBase(kind) {
  const range = profiles[kind].heightCm;
  // One common mapping for every species. A low cushion never fills a camera
  // reserved for tall plants; compression keeps its tiny flowers legible.
  return 0.3 + 0.7 * Math.sqrt((range[0] + range[1]) / 2 / 200);
}

function layoutHeights(records, previous, random) {
  const layout = Object.fromEntries(records.map(({ id }) => [id, null]));
  const byKind = new Map();
  for (const record of records) {
    const list = byKind.get(record.flower.kind) || [];
    list.push(record);
    byKind.set(record.flower.kind, list);
  }
  for (const [kind, peers] of byKind) {
    const amplitude = profiles[kind].variation,
      low = 1 - amplitude,
      high = 1 + amplitude,
      requestedGap = [0, 0, 0.12, 0.085, 0.06, 0.05][peers.length],
      gap =
        peers.length === 1
          ? 0
          : Math.min(requestedGap, (amplitude * 2 * 0.84) / (peers.length - 1));
    const ordered = peers
      .map((record) => ({
        record,
        order: previous[record.id]
          ? previous[record.id].variation * previous[record.id].stem
          : low + random() * amplitude * 2,
      }))
      .sort((a, b) => a.order - b.order);
    // Reserve a visibly different height for every neighbour before drawing
    // the remaining randomness. Three upright peers differ by at least 8.5%,
    // five by 5%; compact plants keep their narrower anatomical limits.
    const slack = amplitude * 2 - gap * (peers.length - 1),
      offsets = ordered.map(() => random() * slack).sort((a, b) => a - b),
      targets = ordered.map((_, index) => low + index * gap + offsets[index]);
    const kept = peers.filter(({ id }) => previous[id]);
    const occupied = kept.map(({ id }) => previous[id].variation * previous[id].stem);
    let canKeep =
      kept.length > 0 &&
      occupied.every((height, index) =>
        occupied.slice(index + 1).every((other) => Math.abs(height - other) >= gap),
      );
    const assignments = new Map();
    if (canKeep) {
      for (const { id } of kept) assignments.set(id, previous[id].variation * previous[id].stem);
      for (const { record } of ordered.filter(({ record }) => !previous[record.id])) {
        const sortedHeights = [...occupied].sort((a, b) => a - b),
          middles = sortedHeights
            .slice(1)
            .map((value, index) => (value + sortedHeights[index]) / 2),
          candidates = [low, high, ...middles, ...targets];
        const best = candidates
          .map((height) => ({
            height,
            distance: occupied.length
              ? Math.min(...occupied.map((other) => Math.abs(height - other)))
              : Infinity,
          }))
          .sort((a, b) => b.distance - a.distance)[0];
        if (best.distance < gap) {
          canKeep = false;
          break;
        }
        occupied.push(best.height);
        assignments.set(record.id, best.height);
      }
    }
    // If older peers are too close, keep their relative height order and move
    // only as far as needed to fit the minimum gaps in the permitted range.
    const repacked = targets.map((target, index) => {
      const id = ordered[index].record.id,
        desired = previous[id] ? previous[id].variation * previous[id].stem : target;
      return Math.max(
        low + index * gap,
        Math.min(high - (peers.length - 1 - index) * gap, desired),
      );
    });
    for (let index = 1; index < repacked.length; index++)
      repacked[index] = Math.max(repacked[index], repacked[index - 1] + gap);
    for (const [index, { record }] of ordered.entries()) {
      const retained = canKeep && previous[record.id];
      const target = canKeep
        ? assignments.get(record.id)
        : kept.length
          ? repacked[index]
          : targets[index];
      const variation = compact(kind) ? target : 1 + (target - 1) * 0.23;
      layout[record.id] = retained
        ? copy(retained)
        : {
            variation,
            stem: compact(kind) ? 1 : target / variation,
            lean: previous[record.id]?.lean ?? (compact(kind) ? 0 : (random() - 0.5) * 0.07),
            x: 0.5,
            depth: 0.5,
          };
    }
  }
  return layout;
}

function positionLayout(garden, records, previous, layout, random) {
  // Prefer the user's original left-to-right order. New joins receive room
  // at the edge, while existing flower dimensions are retained when possible.
  const sorted = records
    .map((record, index) => {
      const oldGroup = clusterFor(garden, record.id),
        oldPosition = oldGroup?.position || record.position;
      return {
        record,
        index,
        order: oldPosition
          ? oldPosition.x + oldPosition.width * (oldGroup ? (previous[record.id]?.x ?? 0.5) : 0.5)
          : index * 100,
      };
    })
    .sort((a, b) => a.order - b.order || a.index - b.index);
  const heights = records.map(
    (record) =>
      heightBase(record.flower.kind) * layout[record.id].variation * layout[record.id].stem,
  );
  const min = Math.min(...heights),
    max = Math.max(...heights);
  sorted.forEach(({ record }, index) => {
    const appearance = layout[record.id];
    const height = heightBase(record.flower.kind) * appearance.variation * appearance.stem;
    const spacing = 0.76 / Math.max(1, records.length - 1),
      jitter =
        (Math.min(0.04, spacing * 0.2) * (random() - 0.5)) /
        Math.max(1, profiles[record.flower.kind].spread);
    // A bounded perturbation creates uneven gaps without swapping plants or
    // collapsing neighbouring root positions; broad crowns get less jitter.
    appearance.x = records.length === 1 ? 0.5 : 0.12 + spacing * index + jitter;
    // Lower depth values are further back. Root depth is placement, never
    // used to fake a taller plant by lifting it above the soil.
    appearance.depth =
      records.length <= 2
        ? 0.45 + (random() - 0.5) * 0.18
        : 0.25 + (max === min ? 0.5 : (max - height) / (max - min)) * 0.5 + (random() - 0.5) * 0.08;
  });
  return layout;
}

function buildLayout(garden, ids, seed, previous = {}) {
  // Saved ids are opaque strings; a legacy id may equal an Object member.
  // Only explicitly saved appearances count as existing companions.
  previous = Object.assign(Object.create(null), previous);
  const random = randomGenerator(seed),
    records = ids.map((id) => garden.flowers.find((record) => record.id === id)),
    layout = layoutHeights(records, previous, random);
  return positionLayout(garden, records, previous, layout, random);
}

function mergeClusters(garden, sourceId, targetId, options = {}) {
  if (
    [unit(garden, sourceId), unit(garden, targetId)].some((item) =>
      item?.ids.some(
        (id) => garden.flowers.find((record) => record.id === id)?.settings.hidden === true,
      ),
    )
  )
    throw Error('请先恢复显示这两处栽种中的所有植物，才能继续合栽。');
  if (!canCoPlant(garden, sourceId, targetId))
    throw Error('只有完全长成、状态良好且栽种方式相同的花才能合栽。');
  const next = copy(garden);
  const source = unit(next, sourceId),
    target = unit(next, targetId),
    carrier = target.cluster || source.cluster;
  const ids = [...target.ids, ...source.ids];
  const seed = Number.isInteger(options.seed) ? options.seed >>> 0 : randomBytes(4).readUInt32LE();
  const previous = { ...source.cluster?.layout, ...target.cluster?.layout };
  const position = options.position || target.cluster?.position || target.record.position;
  const cluster = {
    id: target.cluster?.id || randomUUID(),
    memberIds: ids,
    seed,
    spacing: carrier ? (carrier.spacing ?? spacingRange.reference) : spacingRange.default,
    layout: buildLayout(next, ids, seed, previous),
    settings: sharedSettings(target.settings),
    ...(position ? { position: copy(position) } : {}),
  };
  next.clusters = (next.clusters || []).filter(
    (item) => item.id !== source.cluster?.id && item.id !== target.cluster?.id,
  );
  next.clusters.push(cluster);
  return next;
}

function setClusterSpacing(garden, flowerId, clusterId, spacing) {
  if (
    typeof flowerId !== 'string' ||
    !flowerId.trim() ||
    !garden.flowers.some((record) => record.id === flowerId)
  )
    throw Error('找不到这棵小花，请重新选择。');
  const current = clusterFor(garden, flowerId);
  if (!current || typeof clusterId !== 'string' || current.id !== clusterId)
    throw Error('合栽已经变化，请重新调整间距。');
  if (!validSpacing(spacing))
    throw Error(`花株间距需为${spacingRange.min}%至${spacingRange.max}%的整数。`);
  const next = copy(garden),
    cluster = clusterFor(next, flowerId);
  cluster.spacing = spacing;
  if (spacing !== (current.spacing ?? spacingRange.reference)) clearClusterBounds(cluster);
  return next;
}

function swapClusterMembers(garden, data) {
  const { flowerId, clusterId, firstId, secondId, expectedOrder } = object(data) ? data : {};
  if (typeof flowerId !== 'string' || !garden.flowers.some((record) => record.id === flowerId))
    throw Error('找不到这棵小花，请重新选择。');
  const current = clusterFor(garden, flowerId);
  if (!current || typeof clusterId !== 'string' || current.id !== clusterId)
    throw Error('合栽已经变化，请重新调整排列。');
  if (
    typeof firstId !== 'string' ||
    typeof secondId !== 'string' ||
    firstId === secondId ||
    !current.memberIds.includes(firstId) ||
    !current.memberIds.includes(secondId)
  )
    throw Error('请选择这组合栽中的两株不同小花。');
  const order = [...current.memberIds].sort((a, b) => current.layout[a].x - current.layout[b].x);
  if (
    !Array.isArray(expectedOrder) ||
    expectedOrder.length !== order.length ||
    order.some((id, index) => expectedOrder[index] !== id)
  )
    throw Error('花株排列已经变化，请重新选择。');
  const next = copy(garden),
    cluster = clusterFor(next, flowerId),
    first = cluster.layout[firstId],
    second = cluster.layout[secondId];
  // Identity, height and depth belong to the plant; only its horizontal place moves.
  [first.x, second.x] = [second.x, first.x];
  clearClusterBounds(cluster);
  return next;
}

function clearClusterBounds(cluster) {
  delete cluster.flowerBounds;
  delete cluster.rootBounds;
}

function retainClusterMembers(cluster, ids) {
  cluster.memberIds = ids;
  cluster.layout = Object.fromEntries(ids.map((id) => [id, cluster.layout[id]]));
  clearClusterBounds(cluster);
}

function spreadApart(garden, cluster, ids, remaining) {
  const anchor =
    cluster.position ||
    garden.flowers.find((record) => record.id === cluster.memberIds[0])?.position;
  if (!anchor) return;
  const baseline = anchor.y + anchor.height,
    placements = ids
      .map((id) => garden.flowers.find((record) => record.id === id))
      .filter(Boolean)
      .map((record) => {
        const size = record.settings.size || DEFAULT_SETTINGS.size;
        return { record, width: displaySizes[size] ?? size };
      }),
    total = placements.reduce((sum, { width }) => sum + width + 20, 0);
  let x = remaining ? anchor.x + anchor.width + 24 : anchor.x + (anchor.width - total + 20) / 2;
  for (const { record, width } of placements) {
    const height = Math.round(width * 1.55);
    record.position = { x: Math.round(x), y: Math.round(baseline - height), width, height };
    x += width + 20;
  }
}

function splitAvailability(garden, flowerId, all = false) {
  const currentCount = countPlantingUnits(garden),
    record = garden.flowers.find((item) => item.id === flowerId),
    cluster = clusterFor(garden, flowerId);
  if (!record || !cluster)
    return {
      allowed: false,
      resultingCount: currentCount,
      max: MAX_FLOWERS,
      reason: record ? '这株花没有合栽。' : '找不到这棵小花，请重新选择。',
    };
  const resultingCount = countPlantingUnits(splitDraft(garden, flowerId, all)),
    allowed = resultingCount <= MAX_FLOWERS;
  return {
    allowed,
    resultingCount,
    max: MAX_FLOWERS,
    reason: allowed
      ? ''
      : `拆分后会占用${resultingCount}个养花名额，最多${MAX_FLOWERS}个。请先合栽或收起其他植物，再分开。`,
  };
}

function splitDraft(garden, flowerId, all) {
  const next = copy(garden),
    cluster = clusterFor(next, flowerId);
  const removed = all ? [...cluster.memberIds] : [flowerId];
  const rest = cluster.memberIds.filter((id) => !removed.includes(id));
  if (rest.length < 2) {
    spreadApart(next, cluster, cluster.memberIds, false);
    next.clusters = next.clusters.filter((item) => item.id !== cluster.id);
  } else {
    spreadApart(next, cluster, removed, true);
    retainClusterMembers(cluster, rest);
  }
  return next;
}

function splitCluster(garden, flowerId, all = false) {
  const availability = splitAvailability(garden, flowerId, all);
  if (!availability.allowed) throw Error(availability.reason);
  return splitDraft(garden, flowerId, all);
}

function normalizeClusters(garden) {
  if (!Object.hasOwn(garden, 'clusters')) garden.clusters = [];
  else validateClusters(garden);
  for (const cluster of garden.clusters) {
    if (!Object.hasOwn(cluster.settings, 'hidden')) continue;
    // Presence marks the old whole-clump display model. Migrate its effective
    // state once; afterwards every member owns its display preference.
    for (const id of cluster.memberIds)
      garden.flowers.find((record) => record.id === id).settings.hidden = cluster.settings.hidden;
    delete cluster.settings.hidden;
  }
  return garden;
}

// Removal is the only automatic pruning path. Wilt, death and clock questions
// retain the composition, and can be handled for each flower or split by hand.
function pruneClusters(garden) {
  const ids = new Set(garden.flowers.map((record) => record.id));
  garden.clusters = (garden.clusters || []).filter((cluster) => {
    const remaining = cluster.memberIds.filter((id) => ids.has(id));
    if (remaining.length < 2) {
      spreadApart(garden, cluster, remaining, false);
      return false;
    }
    if (remaining.length !== cluster.memberIds.length) retainClusterMembers(cluster, remaining);
    return true;
  });
  return garden;
}

function validBounds(bounds) {
  return (
    object(bounds) &&
    ['left', 'top', 'right', 'bottom'].every((key) => finiteRange(bounds[key], 0, 1)) &&
    bounds.left < bounds.right &&
    bounds.top < bounds.bottom
  );
}

function validateClusters(garden) {
  if (!Object.hasOwn(garden, 'clusters')) return;
  if (!Array.isArray(garden.clusters)) throw Error('存档中的合栽列表无效。');
  const records = new Map();
  for (const record of garden.flowers || [])
    records.set(record.id, (records.get(record.id) || 0) + 1);
  const groupIds = new Set(),
    members = new Set();
  for (const cluster of garden.clusters) {
    if (
      !object(cluster) ||
      typeof cluster.id !== 'string' ||
      !cluster.id.trim() ||
      groupIds.has(cluster.id) ||
      !Array.isArray(cluster.memberIds) ||
      cluster.memberIds.length < 2 ||
      cluster.memberIds.length > MAX_CLUSTER_MEMBERS ||
      !Number.isInteger(cluster.seed) ||
      !finiteRange(cluster.seed, 0, 4294967295) ||
      !object(cluster.layout) ||
      !object(cluster.settings)
    )
      throw Error('存档中的合栽记录无效。');
    groupIds.add(cluster.id);
    for (const id of cluster.memberIds) {
      const appearance = cluster.layout[id];
      if (
        typeof id !== 'string' ||
        !id.trim() ||
        records.get(id) !== 1 ||
        members.has(id) ||
        !object(appearance) ||
        !finiteRange(appearance.variation, 0.75, 1.25) ||
        !finiteRange(appearance.stem, 0.75, 1.25) ||
        !finiteRange(appearance.lean, -0.15, 0.15) ||
        !finiteRange(appearance.x, 0, 1) ||
        !finiteRange(appearance.depth, 0, 1)
      )
        throw Error('存档中的合栽成员或外观无效。');
      members.add(id);
    }
    if (
      Object.keys(cluster.layout).length !== cluster.memberIds.length ||
      !POT_IDS.has(cluster.settings.pot) ||
      ![160, 220, 280].includes(cluster.settings.size) ||
      !['top', 'pass'].every((key) => typeof cluster.settings[key] === 'boolean') ||
      (Object.hasOwn(cluster.settings, 'hidden') && typeof cluster.settings.hidden !== 'boolean') ||
      !Number.isInteger(cluster.settings.transparency) ||
      !finiteRange(cluster.settings.transparency, 0, 100)
    )
      throw Error('存档中的合栽设置无效。');
    // Missing spacing denotes the original 100% layout. Do not rewrite old
    // saves merely to materialize a default or redraw their random appearance.
    if (Object.hasOwn(cluster, 'spacing') && !validSpacing(cluster.spacing))
      throw Error('存档中的合栽间距无效。');
    if (
      Object.hasOwn(cluster, 'position') &&
      (!object(cluster.position) ||
        !['x', 'y', 'width', 'height'].every((key) => Number.isFinite(cluster.position[key])) ||
        cluster.position.width <= 0 ||
        cluster.position.height <= 0)
    )
      throw Error('存档中的合栽位置无效。');
    for (const key of ['flowerBounds', 'rootBounds'])
      if (Object.hasOwn(cluster, key) && !validBounds(cluster[key]))
        throw Error('存档中的合栽边界无效。');
  }
}

module.exports = {
  MATURE_AFTER_DAYS,
  MAX_CLUSTER_MEMBERS,
  SHARED_SETTINGS,
  profiles,
  heightBase,
  fullyGrown,
  clusterFor,
  canCoPlant,
  mergeClusters,
  setClusterSpacing,
  swapClusterMembers,
  splitCluster,
  splitAvailability,
  normalizeClusters,
  pruneClusters,
  validateClusters,
};
