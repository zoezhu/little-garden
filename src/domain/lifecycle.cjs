const DAY = 86400000;
const { absenceTime, segments } = require('./absence.cjs');
const { species, originalSpecies } = require('../data/species.cjs');
const { growthDefinition, growthFor } = require('../shared/plant-growth.js');
const { validateName } = require('./naming.cjs');
const GRACE_DAYS = 3,
  DEATH_DAYS = 30,
  RECOVERY_TIME = 30 * 3600000;

// Status labels and the flower book share these reachable growth milestones.
// A species' rooting period can replace emergence or sprouting entirely.
function stagePlan(kind) {
  const s =
    typeof kind === 'string'
      ? Object.hasOwn(species, kind)
        ? species[kind]
        : null
      : growthFor(kind, species, originalSpecies);
  if (!s) return [];
  if (s.growthStages)
    return s.growthStages.map(({ key, label, day }) => ({ key, label, growth: day * DAY }));
  const candidates = [
    { key: 'emerging', label: '破土', growth: 0, end: 0.4 * DAY },
    { key: 'sprouting', label: '萌芽', growth: 0.4 * DAY, end: s.stages[0] * DAY },
    { key: 'seedling', label: '幼苗', growth: s.stages[0] * DAY, end: s.stages[1] * DAY },
    { key: 'bud', label: '花苞', growth: s.stages[1] * DAY, end: s.days * DAY },
    { key: 'bloom', label: '盛开', growth: s.days * DAY, end: Infinity },
  ];
  const root = (s.rootDays || 0) * DAY,
    plan = root ? [{ key: 'rooting', label: '扎根', growth: 0 }] : [];
  for (const step of candidates)
    if (step.end > root && step.end > step.growth)
      plan.push({ key: step.key, label: step.label, growth: Math.max(root, step.growth) });
  return plan;
}

function create(kind, name = '', now = Date.now()) {
  if (!Object.hasOwn(species, kind)) throw Error('未知花种');
  const assignedName = validateName(name, { allowEmpty: true });
  return {
    kind,
    growthDefinition: growthDefinition(species[kind]),
    name: assignedName || species[kind].name,
    naming: { assigned: !!assignedName, changes: 0 },
    planted: now,
    checked: now,
    lastSeen: now,
    growth: 0,
    wilt: 0,
    together: 0,
    dead: false,
    bloomed: null,
  };
}
function advance(f, now, accompanied, policy = {}) {
  if (!f || f.dead || !Number.isFinite(now) || !Number.isFinite(f.checked)) return f;
  const schedule = growthFor(f, species, originalSpecies);
  const dt = Math.max(0, now - f.checked);
  if (now < f.checked) return f;
  let active = dt;
  if (policy.pauses?.length) {
    for (const interval of segments(f.checked, now, policy))
      if (interval.paused) active -= interval.end - interval.start;
    if (
      active === 0 &&
      (dt > 0 ||
        policy.pauses.some(
          (period) => period.start <= now && (period.end === null || now < period.end),
        ))
    ) {
      f.checked = now;
      return f;
    }
  }
  const absent = absenceTime(f.lastSeen, now, policy);
  if (!accompanied) {
    if (absent >= DEATH_DAYS * DAY) f.dead = true;
    if (f.wilt === 0) {
      let used = absenceTime(f.lastSeen, f.checked, policy);
      for (const s of segments(f.checked, now, policy)) {
        if (s.paused) continue;
        const length = s.end - s.start;
        if (s.protected) {
          if (used <= GRACE_DAYS * DAY) f.growth += length;
        } else {
          f.growth += Math.min(length, Math.max(0, GRACE_DAYS * DAY - used));
          used += length;
        }
      }
    }
    f.wilt = Math.max(
      f.wilt,
      Math.min(1, Math.max(0, (absent / DAY - GRACE_DAYS) / (DEATH_DAYS - GRACE_DAYS))),
    );
  } else {
    f.together += active;
    // Recovery costs up to 30 visible hours; progress survives nights off.
    const recoveryNeeded = f.wilt * RECOVERY_TIME;
    f.wilt = Math.max(0, f.wilt - active / RECOVERY_TIME);
    f.growth += Math.max(0, active - recoveryNeeded);
    f.lastSeen = now;
  }
  f.checked = now;
  // Older saves may have bloomed under a shorter schedule.
  // A corrected catalog must never turn an existing blossom back into a bud.
  f.growth = Number.isFinite(f.bloomed)
    ? schedule.days * DAY
    : Math.min(f.growth, schedule.days * DAY);
  if (!Number.isFinite(f.bloomed) && f.growth >= schedule.days * DAY) f.bloomed = now;
  return f;
}
function stage(f) {
  if (f.dead) return '枯枝';
  if (f.wilt > 0.45) return '正在休养';
  const plan = stagePlan(f);
  if (!plan.length) throw Error('未知花种');
  if (Number.isFinite(f.bloomed)) return plan.at(-1).label;
  return plan.findLast((step) => f.growth >= step.growth)?.label || plan[0]?.label;
}
module.exports = { DAY, species, create, advance, stage, stagePlan };
