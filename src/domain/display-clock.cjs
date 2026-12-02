function displayClockPolicy(record, policy = record?.settings || {}) {
  return record?.displayPauses?.length ? { ...policy, pauses: record.displayPauses } : policy;
}

function validateDisplayPauses(record) {
  if (!Object.hasOwn(record, 'displayPauses')) return;
  if (!Array.isArray(record.displayPauses)) throw Error('存档中的暂停显示记录无效。');
  let end = -Infinity;
  for (const period of record.displayPauses) {
    if (
      !period ||
      !Number.isFinite(period.start) ||
      period.start < end ||
      !(period.end === null || (Number.isFinite(period.end) && period.end >= period.start))
    )
      throw Error('存档中的暂停显示记录无效。');
    end = period.end === null ? Infinity : period.end;
  }
}

function startDisplayPause(record, now) {
  if (record.displayPauses?.at(-1)?.end === null) return;
  record.displayPauses ||= [];
  record.displayPauses.push({ start: now, end: null });
}

function endDisplayPause(record, now) {
  const period = record.displayPauses?.at(-1);
  if (period?.end === null) period.end = Math.max(period.start, now);
}

// An explicit clock correction starts a new timing baseline. Keeping old
// future-dated pause intervals would silently freeze later visible growth.
function resetDisplayClock(record, now) {
  if (!Number.isFinite(now)) throw Error('无效的时间记录。');
  const paused = record.displayPauses?.at(-1)?.end === null;
  record.flower.checked = now;
  record.flower.lastSeen = now;
  if (paused) record.displayPauses = [{ start: now, end: null }];
  else delete record.displayPauses;
}

module.exports = {
  displayClockPolicy,
  validateDisplayPauses,
  startDisplayPause,
  endDisplayPause,
  resetDisplayClock,
};
