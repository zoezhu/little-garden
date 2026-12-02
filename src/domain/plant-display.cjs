const { MAX_FLOWERS, countPlantingUnits, plantingUnits } = require('./planting-capacity.cjs');
const {
  displayClockPolicy,
  validateDisplayPauses,
  startDisplayPause,
  endDisplayPause,
  resetDisplayClock,
} = require('./display-clock.cjs');

const DISPLAY_AFTER = 10 * 86400000;
const unitFor = (garden, id) => plantingUnits(garden).find((unit) => unit.memberIds.includes(id));

function displayAvailability(garden, id, now = Date.now()) {
  const unit = unitFor(garden, id);
  if (!unit)
    return {
      shown: false,
      canHide: false,
      canShow: false,
      eligibleAt: null,
      reason: '找不到这株植物，请重新选择。',
      scope: 'plant',
      memberIds: [],
    };
  const record = unit.records.find((member) => member.id === id),
    flower = record.flower,
    shown = record.settings?.hidden !== true,
    terminal = Number.isFinite(flower.bloomed),
    eligibleAt = terminal && !flower.dead ? flower.bloomed + DISPLAY_AFTER : null,
    validTime = Number.isFinite(now) && (flower.dead || now >= flower.checked),
    uncertain = !flower.dead && record.clockQuestion,
    canHide = validTime && !uncertain && (flower.dead || (eligibleAt !== null && now > eligibleAt)),
    canShow =
      validTime &&
      (unit.records.some((member) => member.settings?.hidden !== true) ||
        countPlantingUnits(garden) < MAX_FLOWERS);
  return {
    shown,
    canHide,
    canShow,
    eligibleAt,
    reason: !validTime
      ? '时间记录需要确认，请稍后重试。'
      : !shown
        ? canShow
          ? ''
          : `桌面已显示${MAX_FLOWERS}处，请先收起其他植物，再恢复显示。`
        : canHide
          ? ''
          : uncertain
            ? '请先确认这株植物的时间变化。'
            : terminal
              ? '盛开或成熟超过10天后，才能关闭桌面显示；枯枝可以随时收起。'
              : '仍在生长的植物需等盛开或成熟超过10天后收起；枯枝可以随时收起。',
    scope: 'plant',
    memberIds: [id],
  };
}

function setPlantDisplay(garden, data, now = Date.now()) {
  if (!data || typeof data.shown !== 'boolean' || typeof data.flowerId !== 'string')
    throw Error('无效的植物显示设置。');
  const unit = unitFor(garden, data.flowerId);
  if (!unit) throw Error('找不到这株植物，请重新选择。');
  if ((data.clusterId ?? null) !== (unit.cluster?.id ?? null))
    throw Error('合栽已经变化，请重新选择。');
  const record = unit.records.find((member) => member.id === data.flowerId);
  if (!Number.isFinite(now) || (!record.flower.dead && now < record.flower.checked))
    throw Error('时间记录需要确认，请稍后重试。');
  const availability = displayAvailability(garden, data.flowerId, now);
  if (data.shown === availability.shown) return structuredClone(garden);
  if (!(data.shown ? availability.canShow : availability.canHide)) throw Error(availability.reason);
  const next = structuredClone(garden),
    target = next.flowers.find((member) => member.id === data.flowerId);
  target.settings.hidden = !data.shown;
  // Dead plants no longer use the clock. Keep their optional pause history
  // ordered after a clock rollback without blocking a display-only change.
  const previous = target.displayPauses?.at(-1),
    boundary = target.flower.dead
      ? Math.max(
          now,
          Number.isFinite(target.flower.checked) ? target.flower.checked : -Infinity,
          previous?.end ?? previous?.start ?? -Infinity,
        )
      : now;
  if (data.shown) endDisplayPause(target, boundary);
  else startDisplayPause(target, boundary);
  return next;
}

function normalizeDisplayState(garden) {
  for (const record of garden.flowers) {
    validateDisplayPauses(record);
    // Old hidden saves have no reliable hiding date. Preserve their last
    // saved life state instead of charging the unknown hidden interval.
    if (record.settings?.hidden === true) startDisplayPause(record, record.flower.checked);
    else endDisplayPause(record, record.flower.checked);
    validateDisplayPauses(record);
  }
  return garden;
}

// Only a failed restoration may bypass the normal maturity rule. The caller
// owns its pending-request token; a stale composition must still be rejected.
function rollbackPlantDisplay(garden, previousRecord, { clusterId } = {}, now = Date.now()) {
  if (
    previousRecord?.settings?.hidden !== true ||
    typeof previousRecord.id !== 'string' ||
    !previousRecord.flower ||
    !Number.isFinite(now)
  )
    throw Error('无效的植物显示恢复记录。');
  const unit = unitFor(garden, previousRecord.id),
    current = unit?.records.find((record) => record.id === previousRecord.id);
  if (!current || current.flower.kind !== previousRecord.flower.kind)
    throw Error('找不到这株植物，请重新选择。');
  if ((clusterId ?? null) !== (unit.cluster?.id ?? null)) throw Error('合栽已经变化，请重新选择。');
  validateDisplayPauses(previousRecord);
  const next = structuredClone(garden);
  if (current.settings.hidden === true) return next;
  const target = next.flowers.find((record) => record.id === previousRecord.id);
  target.settings.hidden = true;
  if (previousRecord.displayPauses)
    target.displayPauses = structuredClone(previousRecord.displayPauses);
  else delete target.displayPauses;
  startDisplayPause(target, previousRecord.flower.checked);
  // Keep edits made while the renderer was loading, such as naming and size.
  // A failed first paint never earns growth, companionship or an absence cost.
  for (const key of ['growth', 'together', 'wilt', 'dead', 'bloomed', 'lastSeen'])
    target.flower[key] = previousRecord.flower[key];
  if (!target.flower.dead)
    target.flower.checked = Math.max(current.flower.checked, previousRecord.flower.checked, now);
  validateDisplayPauses(target);
  return next;
}

module.exports = {
  displayAvailability,
  setPlantDisplay,
  normalizeDisplayState,
  displayClockPolicy,
  resetDisplayClock,
  rollbackPlantDisplay,
};
