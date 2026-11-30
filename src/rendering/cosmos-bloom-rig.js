import { inRegion, bendPoint } from './rig-geometry.js';
export { inRegion, bendPoint } from './rig-geometry.js';
import { motionAt } from './gesture-poses.js';

// These are anatomical paths in ONE uncut painting, in a 1000 × 1000 world.
// Region boundaries pass through empty alpha, never through a leaf or bud.
// A flexible petiole joins a rigid distal leaf: no pasted replacement parts.
export const branches = [
  {
    id: 'bud',
    root: [454, 552],
    end: [332, 442],
    channel: 'bud',
    region: [
      [180, 285],
      [349, 285],
      [365, 412],
      [407, 448],
      [453, 506],
      [469, 556],
      [454, 563],
      [438, 534],
      [397, 491],
      [313, 462],
      [185, 455],
    ],
  },
  {
    id: 'upper-leaf',
    root: [454, 552],
    end: [416, 525],
    channel: 0,
    region: [
      [300, 470],
      [368, 464],
      [407, 490],
      [454, 532],
      [463, 568],
      [424, 577],
      [382, 559],
      [300, 574],
    ],
  },
  {
    id: 'right-leaf',
    root: [530, 766],
    end: [554, 688],
    channel: 1,
    region: [
      [519, 778],
      [533, 705],
      [521, 649],
      [482, 602],
      [486, 562],
      [639, 547],
      [724, 633],
      [711, 790],
      [549, 802],
    ],
  },
  {
    id: 'lower-leaf',
    root: [514, 824],
    end: [480, 787],
    channel: 2,
    region: [
      [370, 683],
      [477, 682],
      [495, 749],
      [519, 796],
      [529, 845],
      [494, 845],
      [431, 829],
      [370, 797],
    ],
  },
  {
    id: 'flower',
    root: [469, 550],
    end: [493, 462],
    channel: 'flower',
    region: [
      [275, 0],
      [950, 0],
      [950, 563],
      [564, 563],
      [478, 580],
      [453, 559],
      [474, 487],
      [420, 444],
      [365, 355],
      [310, 322],
      [275, 280],
    ],
  },
];

// Keep every approved leaf/bud channel untouched. Only the main corolla and
// its own stalk receive this extra excursion (1.2° → 5.4° at the crest).
export const FLOWER_MOTION_GAIN = 4.5;
const flowerBoostRegion = [
  [275, 0],
  [950, 0],
  [950, 563],
  [500, 580],
  [469, 560],
  [465, 540],
  [472, 490],
  [431, 448],
  [404, 409],
  [390, 366],
  [375, 342],
  [365, 315],
  [337, 288],
  [275, 268],
];

function regionWeight(x, y, polygon, feather) {
  if (!inRegion(x, y, polygon)) return 0;
  let distance = Infinity;
  for (let i = 0; i < polygon.length; i++) {
    const a = polygon[i],
      b = polygon[(i + 1) % polygon.length],
      dx = b[0] - a[0],
      dy = b[1] - a[1];
    const t = Math.max(0, Math.min(1, ((x - a[0]) * dx + (y - a[1]) * dy) / (dx * dx + dy * dy)));
    distance = Math.min(distance, Math.hypot(x - a[0] - t * dx, y - a[1] - t * dy));
  }
  const u = Math.min(1, distance / feather);
  return u * u * u * (u * (u * 6 - 15) + 10);
}

// The old broad flower region also touches the bud's narrow green sepal tip.
// This additional envelope excludes it and the leaf fork; increasing the
// flower motion must not quietly change those already-approved animations.
export function flowerBoostWeight(x, y) {
  return regionWeight(x, y, flowerBoostRegion, 6);
}

export function branchAt(x, y) {
  if (y >= 842) return -1;
  return branches.findIndex((branch) => inRegion(x, y, branch.region));
}

export function branchWeights(x, y) {
  if (y >= 830) return branches.map(() => 0);
  return branches.map((branch) => {
    if (!inRegion(x, y, branch.region)) return 0;
    let distance = Infinity;
    for (let i = 0; i < branch.region.length; i++) {
      const a = branch.region[i],
        b = branch.region[(i + 1) % branch.region.length],
        dx = b[0] - a[0],
        dy = b[1] - a[1];
      const t = Math.max(0, Math.min(1, ((x - a[0]) * dx + (y - a[1]) * dy) / (dx * dx + dy * dy)));
      distance = Math.min(distance, Math.hypot(x - a[0] - t * dx, y - a[1] - t * dy));
    }
    // The narrow feather is in surrounding transparent space. It prevents a
    // hard classification boundary from folding empty mesh cells into paint.
    const u = Math.min(1, distance / 12),
      root = Math.max(0, Math.min(1, (830 - y) / 18));
    return u * u * u * (u * (u * 6 - 15) + 10) * root * root * (3 - 2 * root);
  });
}

export function poseAt(seconds) {
  const motion = motionAt(seconds);
  return branches.map((branch) => {
    const degrees =
      branch.channel === 'bud'
        ? motion.budAngle
        : branch.channel === 'flower'
          ? motion.headAngle
          : motion.leafAngles[branch.channel];
    return (degrees * Math.PI) / 180;
  });
}

export function transformPoint(
  x,
  y,
  angles,
  weights = branchWeights(x, y),
  { flowerGain = FLOWER_MOTION_GAIN } = {},
) {
  if (typeof weights === 'number') weights = branches.map((_, index) => Number(index === weights));
  let dx = 0,
    dy = 0;
  for (let i = 0; i < branches.length; i++)
    if (weights[i]) {
      const point = bendPoint(x, y, branches[i], angles[i]);
      if (branches[i].channel === 'flower' && flowerGain !== 1 && angles[i]) {
        const boost = weights[branches.length] ?? flowerBoostWeight(x, y);
        if (boost) {
          const amplified = bendPoint(x, y, branches[i], angles[i] * flowerGain);
          point[0] += (amplified[0] - point[0]) * boost;
          point[1] += (amplified[1] - point[1]) * boost;
        }
      }
      dx += (point[0] - x) * weights[i];
      dy += (point[1] - y) * weights[i];
    }
  return [x + dx, y + dy];
}
