// Visual growth reads the saved biological clock; it never advances that clock.
// No midnight steps, Date.now(), randomness or additional save fields.
import { speciesList, speciesById, originalSpecies } from '../data/species.js';
import { growthFor } from '../shared/plant-growth.js';
export const DAY = 86400000;
export const schedules = Object.fromEntries(
  speciesList.map((kind) => [kind.id, { bud: kind.stages[1], bloom: kind.days }]),
);
const growthRanges = {
  'saussurea-laniceps': { stem: 0.9, budStem: 0.97, leaf: 0.91, width: 0.87, head: 0.94 },
  'rheum-nobile': { stem: 0.86, budStem: 0.88, leaf: 0.91, width: 0.87, head: 0.96 },
  'meconopsis-grandis': { stem: 0.84, budStem: 0.91, leaf: 0.88, width: 0.85, head: 0.89 },
  'androsace-tapete': { stem: 0.97, budStem: 0.99, leaf: 0.95, width: 0.93, head: 0.95 },
  'gentiana-sino-ornata': { stem: 0.89, budStem: 0.95, leaf: 0.92, width: 0.89, head: 0.91 },
  'oxalis-triangularis': { stem: 0.9, budStem: 0.95, leaf: 0.9, width: 0.9, head: 0.92 },
  'convallaria-majalis': { stem: 0.9, budStem: 0.95, leaf: 0.92, width: 0.91, head: 0.94 },
  'albuca-spiralis': { stem: 0.92, budStem: 0.95, leaf: 0.94, width: 0.94, head: 0.95 },
  'lithops-lesliei': { stem: 1, budStem: 1, leaf: 1, width: 1, head: 0.94 },
  'mimosa-pudica': { stem: 0.9, budStem: 0.95, leaf: 0.92, width: 0.91, head: 0.94 },
};

// These paintings were authored independently at almost mature leaf spread.
// Calibrate the plant around its root, leaving the soil, pot and camera fixed.
// Each range follows its own habit; low cushions keep their shape as they grow.
const youngPlantScales = {
  'saussurea-laniceps': { seedling: [0.58, 0.78], bud: [0.78, 0.94] },
  'rheum-nobile': { seedling: [0.46, 0.68], bud: [0.78, 0.96] },
  'meconopsis-grandis': { seedling: [0.72, 0.9], bud: [0.94, 1] },
  'androsace-tapete': { seedling: [0.64, 0.86], bud: [0.9, 1] },
  'gentiana-sino-ornata': { seedling: [0.72, 0.9], bud: [0.94, 1] },
};

const clamp = (value) => Math.max(0, Math.min(1, value));
const lerp = (a, b, t) => a + (b - a) * t;
const smooth = (t) => {
  t = clamp(t);
  return t * t * (3 - 2 * t);
};

export function growthProfile(flower) {
  const definition = growthFor(flower, speciesById, originalSpecies);
  const schedule = definition && { bud: definition.stages[1], bloom: definition.days };
  if (!schedule) return null;
  const days = Math.max(0, Number.isFinite(flower.growth) ? flower.growth / DAY : 0);
  const plan = definition.growthStages,
    stepIndex = plan
      ? Number.isFinite(flower.bloomed)
        ? plan.length - 1
        : Math.max(
            0,
            plan.findLastIndex((step) => days >= step.day),
          )
      : -1,
    stage = plan
      ? plan[stepIndex].key
      : Number.isFinite(flower.bloomed)
        ? 'bloom'
        : days < schedule.bud
          ? 'seedling'
          : days < schedule.bloom
            ? 'bud'
            : 'bloom';
  // Old saves and read-only planting previews need no migration. A genuine
  // bloom timestamp supplies the age of a flower whose growth is already capped.
  const bloomDays =
    stage !== 'bloom'
      ? 0
      : Number.isFinite(flower.bloomed) && Number.isFinite(flower.checked)
        ? Math.max(0, (flower.checked - flower.bloomed) / DAY)
        : Math.max(0, days - schedule.bloom);
  const progress = clamp(
    plan
      ? stepIndex === plan.length - 1
        ? 1
        : (days - plan[stepIndex].day) / (plan[stepIndex + 1].day - plan[stepIndex].day)
      : stage === 'seedling'
        ? days / schedule.bud
        : stage === 'bud'
          ? (days - schedule.bud) / (schedule.bloom - schedule.bud)
          : bloomDays / 3,
  );
  // Display size stays compact at every stage; growth changes anatomy only.
  const p = {
    kind: flower.kind,
    stage,
    progress,
    layoutScale: 0.56,
    plantScale: 1,
    stemScale: 1,
    leafLength: 1,
    leafWidth: 1,
    headLength: 1,
    headWidth: 1,
    bodyLength: 1,
    bodyWidth: 1,
    poseDays: Math.max(0, bloomDays - 3),
    poseAmount: stage === 'bloom' ? smooth((bloomDays - 3) / 2) : 0,
  };
  // A fully authored sequence already includes its changing anatomy and scale.
  // Preserve every drawing instead of applying a flower's three-stage morph.
  if (plan) return { ...p, poseDays: 0, poseAmount: 0 };
  const scaleRange = youngPlantScales[flower.kind]?.[stage];
  if (scaleRange) p.plantScale = lerp(...scaleRange, smooth(progress));
  if (stage === 'seedling') {
    p.stemScale = lerp(0.54, 1, progress);
    p.leafLength = lerp(0.88, 1, progress);
    p.leafWidth = lerp(0.83, 1, progress);
  } else if (stage === 'bud') {
    p.stemScale = lerp(0.9, 1, progress);
    p.leafLength = lerp(0.94, 1, progress);
    p.leafWidth = lerp(0.92, 1, progress);
    p.headLength = lerp(0.88, 1, progress);
    p.headWidth = lerp(0.8, 1, progress);
  } else {
    p.headLength = lerp(0.96, 1, progress);
    p.headWidth = lerp(flower.kind === 'tulip' ? 0.86 : 0.9, 1, progress);
  }
  // These are anatomical ranges, not a second zoom. Compact rosettes and
  // cushions expand their leaves without being flattened into tiny seedlings.
  const ranges = growthRanges[flower.kind];
  if (ranges) {
    if (stage === 'seedling') {
      p.stemScale = lerp(ranges.stem, 1, progress);
      p.leafLength = lerp(ranges.leaf, 1, progress);
      p.leafWidth = lerp(ranges.width, 1, progress);
    } else if (stage === 'bud') {
      p.stemScale = lerp(ranges.budStem, 1, progress);
      p.headLength = lerp(ranges.head, 1, progress);
      p.headWidth = lerp(flower.kind === 'androsace-tapete' ? 0.94 : 0.88, 1, progress);
    } else {
      p.headLength = lerp(ranges.head, 1, progress);
      p.headWidth = lerp(flower.kind === 'androsace-tapete' ? 0.95 : 0.9, 1, progress);
    }
    if (flower.kind === 'androsace-tapete') p.poseAmount *= 0.3;
    if (flower.kind === 'lithops-lesliei') {
      p.poseAmount *= 0.2;
      if (stage === 'seedling') {
        p.bodyLength = lerp(0.96, 1, progress);
        p.bodyWidth = lerp(0.92, 1, progress);
      }
    }
  }
  return p;
}

export function organGrowth(branch, profile) {
  if (!profile) return { length: 1, width: 1, angle: 0 };
  // Paired succulent bodies become fuller without acquiring a stem or
  // receiving the swaying posture used by ordinary leaves and flower heads.
  if (branch.role === 'body')
    return {
      length: profile.bodyLength ?? 1,
      width: profile.bodyWidth ?? 1,
      angle: 0,
    };
  // Animation channels describe motion, not botany: these two young shoots
  // intentionally use bud/flower motion channels but still grow as leaves.
  const leaf =
    typeof branch.channel === 'number' ||
    /leaf|blade|cotyledon|feather|shoot|folded-crown|young-top-pair/.test(branch.id);
  let phase = 0;
  for (const char of branch.id) phase = (phase + char.charCodeAt(0) * 0.137) % (Math.PI * 2);
  const angle =
    ((profile.poseAmount * (leaf ? 1.7 : 0.75) * Math.PI) / 180) *
    (0.72 * Math.sin((profile.poseDays * Math.PI * 2) / 6.4 + phase) +
      0.28 * Math.sin((profile.poseDays * Math.PI * 2) / 9.7 - phase));
  return {
    length: leaf ? profile.leafLength : profile.headLength,
    width: leaf ? profile.leafWidth : profile.headWidth,
    angle,
  };
}

// Distal tissue grows beyond the end of its petiole. The root and the narrow
// connecting neck do not get scaled into a thicker, pasted-on joint.
export function organCoordinates(q, v, length, growth) {
  if (!growth) return [q, v];
  return [
    q + (growth.length - 1) * Math.max(0, q - length),
    v * (1 + (growth.width - 1) * smooth(q / length)),
  ];
}

export function stemPoint(x, y, groundTop, profile) {
  if (!profile || profile.stemScale === 1) return [x, y];
  const ground = groundTop * 1000 - 8,
    distance = ground - y;
  if (distance <= 0) return [x, y];
  return [x, y + distance * (1 - profile.stemScale) * smooth(distance / 80)];
}

// A stem changes the height of a leaf/flower attachment, not the shape of its
// distal tissue. Both ends follow the stem; only the short connecting section
// interpolates their displacement. Beyond the end the complete organ receives
// one translation, so neither its width nor its height is flattened.
export function stemAttachedPoint(x, y, branch, groundTop, profile) {
  if (!profile || profile.stemScale === 1) return [x, y];
  const [rx, ry] = branch.root,
    [ex, ey] = branch.end,
    dx = ex - rx,
    dy = ey - ry,
    lengthSquared = dx * dx + dy * dy;
  const root = stemPoint(rx, ry, groundTop, profile),
    end = stemPoint(ex, ey, groundTop, profile);
  const t = smooth(((x - rx) * dx + (y - ry) * dy) / lengthSquared);
  return [x + lerp(root[0] - rx, end[0] - ex, t), y + lerp(root[1] - ry, end[1] - ey, t)];
}
