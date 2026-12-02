// Offline mainland-China holiday calendar; dates follow the computer's local time.
// Source: https://www.beijing.gov.cn/zhengce/zhengcefagui/202511/t20251104_4258873.html
// Weekend make-up workdays deliberately remain protected.
const holidays = {
  2026: [
    ['01-01', '01-03'],
    ['02-15', '02-23'],
    ['04-04', '04-06'],
    ['05-01', '05-05'],
    ['06-19', '06-21'],
    ['09-25', '09-27'],
    ['10-01', '10-07'],
  ],
};
function dateKey(time) {
  const d = new Date(time);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
function returnTime(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return NaN;
  const [y, m, d] = value.split('-').map(Number),
    time = new Date(y, m - 1, d).getTime();
  return dateKey(time) === value ? time : NaN;
}
function calendarKnown(time) {
  return !!holidays[new Date(time).getFullYear()];
}
function dayProtected(time) {
  const d = new Date(time),
    ranges = holidays[d.getFullYear()],
    key = dateKey(time).slice(5);
  // An unknown calendar must never silently penalize someone on holiday.
  return (
    !ranges || d.getDay() === 0 || d.getDay() === 6 || ranges.some(([a, b]) => key >= a && key <= b)
  );
}
function vacations(policy = {}) {
  return (Array.isArray(policy?.vacations) ? policy.vacations : []).filter(
    (v) => v && Number.isFinite(v.start) && Number.isFinite(v.end) && v.end > v.start,
  );
}
function inVacation(time, periods) {
  return periods.some((v) => time >= v.start && time < v.end);
}
function onVacation(time, policy = {}) {
  return inVacation(time, vacations(policy));
}
function* segments(start, end, policy = {}) {
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return;
  // Validate a saved vacation list once per interval, not again for every day.
  const periods = vacations(policy),
    pauses = (Array.isArray(policy.pauses) ? policy.pauses : []).filter(
      (period) =>
        period &&
        Number.isFinite(period.start) &&
        (period.end === null || (Number.isFinite(period.end) && period.end >= period.start)),
    ),
    breaks = [...periods, ...pauses]
      .flatMap((v) => [v.start, v.end])
      .filter((t) => t > start && t < end)
      .sort((a, b) => a - b);
  let i = 0;
  for (let at = start; at < end;) {
    while (i < breaks.length && breaks[i] <= at) i++;
    const d = new Date(at),
      nextDay = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1).getTime();
    const next = Math.min(end, nextDay, breaks[i] ?? Infinity);
    yield {
      start: at,
      end: next,
      protected: dayProtected(at) || inVacation(at, periods),
      paused: pauses.some(
        (period) => at >= period.start && (period.end === null || at < period.end),
      ),
    };
    at = next;
  }
}
function absenceTime(start, end, policy = {}) {
  let total = 0;
  for (const s of segments(start, end, policy))
    if (!s.protected && !s.paused) total += s.end - s.start;
  return total;
}
function setVacation(policy, value, now) {
  const end = value === null ? now : returnTime(value);
  if (!Number.isFinite(end) || (value !== null && end <= now))
    throw Error('请选择未来的回来日期。');
  const history = vacations(policy)
    .map((v) => (v.end > now ? { ...v, end: now } : v))
    .filter((v) => v.end > v.start);
  if (value !== null) history.push({ start: now, end });
  policy.vacations = history;
}
module.exports = {
  dateKey,
  returnTime,
  calendarKnown,
  onVacation,
  segments,
  absenceTime,
  setVacation,
};
