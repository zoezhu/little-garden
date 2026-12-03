import { plantCatalog } from '../data/plant-library.js';
import { rigs as rose } from './rigs/rose.js';
import { rigs as hydrangea } from './rigs/hydrangea.js';
import { rigs as pansy } from './rigs/pansy.js';
import { rigs as lavender } from './rigs/lavender.js';
import { rigs as daffodil } from './rigs/daffodil.js';
import { rigs as marigold } from './rigs/marigold.js';
import { rigs as sunflower } from './rigs/sunflower.js';
import { rigs as tulip } from './rigs/tulip.js';
import { rigs as daisy } from './rigs/daisy.js';
import { rigs as cosmos } from './rigs/cosmos.js';
import { rigs as snowRabbit } from './rigs/saussurea-laniceps.js';
import { rigs as nobleRhubarb } from './rigs/rheum-nobile.js';
import { rigs as bluePoppy } from './rigs/meconopsis-grandis.js';
import { rigs as cushion } from './rigs/androsace-tapete.js';
import { rigs as gentian } from './rigs/gentiana-sino-ornata.js';
import { rigs as oxalis } from './rigs/oxalis-triangularis.js';
import { rigs as lily } from './rigs/convallaria-majalis.js';
import { rigs as albuca } from './rigs/albuca-spiralis.js';
import { rigs as lithops } from './rigs/lithops-lesliei.js';
import { rigs as mimosa } from './rigs/mimosa-pudica.js';
import { motionAt, GESTURE_DURATION } from './gesture-poses.js';
import { inRegion, bendPoint } from './rig-geometry.js';
export { GESTURE_DURATION };
export const rigs = {
  ...rose,
  ...hydrangea,
  ...pansy,
  ...lavender,
  ...daffodil,
  ...marigold,
  ...sunflower,
  ...tulip,
  ...daisy,
  ...cosmos,
  ...snowRabbit,
  ...nobleRhubarb,
  ...bluePoppy,
  ...cushion,
  ...gentian,
  ...oxalis,
  ...lily,
  ...albuca,
  ...lithops,
  ...mimosa,
  ...plantCatalog.rigs,
};

export function weightFor(branch, config, x, y) {
  const stop = config.groundTop * 1000 - 8;
  if (y >= stop || !inRegion(x, y, branch.region)) return 0;
  let distance = Infinity;
  for (let i = 0; i < branch.region.length; i++) {
    const p = branch.region[i],
      q = branch.region[(i + 1) % branch.region.length],
      dx = q[0] - p[0],
      dy = q[1] - p[1];
    const u = Math.max(0, Math.min(1, ((x - p[0]) * dx + (y - p[1]) * dy) / (dx * dx + dy * dy)));
    distance = Math.min(distance, Math.hypot(x - p[0] - dx * u, y - p[1] - dy * u));
  }
  const t = Math.min(1, distance / (branch.feather ?? 12)),
    g = Math.min(1, (stop - y) / 8);
  return t * t * t * (t * (t * 6 - 15) + 10) * g * g * (3 - 2 * g);
}

export function poseFor(config, seconds) {
  if (!Number.isFinite(seconds) || seconds <= 0 || seconds >= GESTURE_DURATION)
    return config.branches.map(() => 0);
  return config.branches.map((branch) => {
    const delay = branch.delay ?? 0;
    const local = Math.max(0, ((seconds - delay) * GESTURE_DURATION) / (GESTURE_DURATION - delay));
    const motion = motionAt(local),
      channel = branch.channel;
    const degrees =
      channel === 'flower'
        ? motion.headAngle * 4.5
        : channel === 'bud'
          ? motion.budAngle
          : motion.leafAngles[channel];
    return (degrees * (branch.gain ?? 1) * Math.PI) / 180;
  });
}

export function transformFor(config, x, y, seconds) {
  const angles = poseFor(config, seconds);
  let dx = 0,
    dy = 0;
  for (let i = 0; i < config.branches.length; i++) {
    const branch = config.branches[i],
      weight = weightFor(branch, config, x, y);
    if (weight && angles[i]) {
      const p = bendPoint(x, y, branch, angles[i]);
      dx += (p[0] - x) * weight;
      dy += (p[1] - y) * weight;
    }
  }
  return [x + dx, y + dy];
}
