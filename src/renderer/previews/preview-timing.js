import { GESTURE_DURATION } from '../../rendering/gesture-poses.js';

// The automatic-reminder preview waits one second, then repeats at seven.
export function gestureAt(seconds) {
  for (const start of [1, 7])
    if (seconds >= start && seconds < start + GESTURE_DURATION) return seconds - start;
  return -1;
}
