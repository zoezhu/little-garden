/**
 * A small, hand-posed "hello" for independently cut-out plant parts.
 *
 * This file intentionally knows nothing about pixels, meshes, or displacement
 * fields. The renderer rotates whole leaves/petals around their attachments.
 * All angles are clockwise degrees. Petal foreshortening is a rigid local-Y
 * scale (1 at rest), and headLift is a fraction of the visible plant height.
 */
export const GESTURE_DURATION = 4.8;

const clamp = (value, low, high) => Math.max(low, Math.min(high, value));
const cleanZero = (value) => (Math.abs(value) < 1e-12 ? 0 : value);

function neutral() {
  return {
    leafAngles: [0, 0, 0, 0],
    petalAngles: [0, 0, 0, 0, 0, 0, 0, 0],
    petalForeshorten: [1, 1, 1, 1, 1, 1, 1, 1],
    headAngle: 0,
    budAngle: 0,
    headLift: 0,
  };
}

/** Minimum-jerk easing: zero speed AND acceleration at every authored pose. */
function poseTrack(poses) {
  return (time) => {
    if (time <= poses[0][0]) return poses[0][1];
    if (time >= poses.at(-1)[0]) return poses.at(-1)[1];
    const next = poses.findIndex((pose) => pose[0] > time);
    const previous = next - 1;
    const span = poses[next][0] - poses[previous][0];
    const u = (time - poses[previous][0]) / span;
    const eased = u * u * u * (u * (u * 6 - 15) + 10);
    return poses[previous][1] + (poses[next][1] - poses[previous][1]) * eased;
  };
}

// Keep a clearly visible excursion, but lower its FREQUENCY rather than its
// amplitude. One broad rise, a suspended crest, then one unhurried return.
// There are no rapid back-and-forth accents inside this 4.8-second gesture.
const leafFlick = poseTrack([
  [0, 0],
  [0.18, 0.05],
  [1.9, 25],
  [2.1, 25],
  [4.55, 0],
]);

const petalFlick = poseTrack([
  [0, 0],
  [0.25, 0],
  [2.05, 6.2],
  [2.23, 6.2],
  [4.58, 0],
]);

// A separate tilt-in-depth track; never lengthens or rubber-stretches a petal.
const petalTilt = poseTrack([
  [0, 0],
  [0.25, 0],
  [2.07, 0.045],
  [2.25, 0.045],
  [4.58, 0],
]);

const headNod = poseTrack([
  [0, 0],
  [0.3, 0],
  [2.1, 1.2],
  [2.3, 1.2],
  [4.6, 0],
]);

const budNod = poseTrack([
  [0, 0],
  [0.28, 0],
  [1.98, 9],
  [2.18, 9],
  [4.6, 0],
]);

const headRise = poseTrack([
  [0, 0],
  [0.28, 0],
  [2.1, -0.003],
  [2.3, -0.003],
  [4.6, 0],
]);

// Order: upper-left, upper-right, lower-left, lower-right. Positive rotation
// lifts a left-facing leaf and negative rotation lifts a right-facing leaf.
const leafParts = [
  { delay: 0, gain: 1, sign: 1 },
  { delay: 0.105, gain: 0.94, sign: -1 },
  { delay: 0.055, gain: 0.74, sign: 1 },
  { delay: 0.17, gain: 0.78, sign: -1 },
];

// Petals follow the leaves slightly later, with small nonuniform delays.
// Their excursion is visible, but the slow cadence is shared with the leaves.
const petalParts = [
  { delay: 0.06, gain: 0.88, sign: 1 },
  { delay: 0.14, gain: 1, sign: -1 },
  { delay: 0.02, gain: 0.78, sign: 1 },
  { delay: 0.19, gain: 0.94, sign: -1 },
  { delay: 0.09, gain: 0.83, sign: 1 },
  { delay: 0.0, gain: 0.96, sign: -1 },
  { delay: 0.16, gain: 0.8, sign: 1 },
  { delay: 0.04, gain: 0.91, sign: -1 },
];

/**
 * Sample one gesture, in seconds. Caller schedules gestures after the speech
 * bubble has been visible for 1 second, then again at bubble + 7 seconds.
 * No looping is implicit: a settled plant remains perfectly still.
 */
export function motionAt(seconds, options = {}) {
  const requestedIntensity = Number(options?.intensity ?? 1);
  const intensity = Number.isFinite(requestedIntensity) ? clamp(requestedIntensity, 0, 1.4) : 1;
  if (!Number.isFinite(seconds) || seconds <= 0 || seconds >= GESTURE_DURATION || intensity === 0) {
    return neutral();
  }
  return {
    leafAngles: leafParts.map(({ delay, gain, sign }) =>
      cleanZero(leafFlick(seconds - delay) * gain * sign * intensity),
    ),
    petalAngles: petalParts.map(({ delay, gain, sign }) =>
      cleanZero(petalFlick(seconds - delay) * gain * sign * intensity),
    ),
    petalForeshorten: petalParts.map(
      ({ delay, gain }) => 1 - petalTilt(seconds - delay) * gain * intensity,
    ),
    headAngle: cleanZero(headNod(seconds) * intensity),
    budAngle: cleanZero(budNod(seconds - 0.055) * intensity),
    headLift: cleanZero(headRise(seconds) * intensity),
  };
}
