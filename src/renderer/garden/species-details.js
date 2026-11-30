export function dailyIntroduction(kind, now = Date.now()) {
  const introductions = kind?.botany?.introductions;
  if (!Array.isArray(introductions) || !introductions.length) return '';
  const date = new Date(now);
  if (!Number.isFinite(date.getTime())) return '';
  // Use local calendar days, not elapsed 24-hour periods: DST must not skip or
  // repeat a paragraph. The date alone also keeps reopening/restarting stable.
  const day = Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / 86400000;
  const index = ((day % introductions.length) + introductions.length) % introductions.length;
  return typeof introductions[index] === 'string' ? introductions[index] : '';
}
