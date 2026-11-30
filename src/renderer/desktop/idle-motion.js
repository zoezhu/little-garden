export const IDLE_MIN_MS = 30 * 60 * 1000;
export const IDLE_MAX_MS = 60 * 60 * 1000;
export const IDLE_GAP_MIN_MS = 3000;
export const IDLE_GAP_MAX_MS = 10000;
export const IDLE_LATE_MS = 1000;

// This clock belongs to one visible plant, not the reminder preference. Keep
// only one pending timeout; hidden/sleeping time never queues catch-up motions.
export function idleMotion(
  play,
  {
    timers = globalThis,
    random = Math.random,
    now = Date.now,
    canPlay = () => true,
    durationMs = 4800,
  } = {},
) {
  let active = false,
    pending,
    generation = 0;
  function clear() {
    generation++;
    if (pending !== undefined) timers.clearTimeout(pending);
    pending = undefined;
  }
  function between(min, max) {
    const sample = random();
    return Math.round(
      min + (max - min) * (Number.isFinite(sample) ? Math.max(0, Math.min(1, sample)) : 0),
    );
  }
  function schedule(callback, delay) {
    clear();
    if (!active) return;
    const token = generation,
      due = now() + delay;
    pending = timers.setTimeout(() => {
      if (!active || token !== generation) return;
      pending = undefined;
      // A suspended computer or changed wall clock must not replay a stale pair.
      if (Math.abs(now() - due) > IDLE_LATE_MS) {
        cycle();
        return;
      }
      callback();
    }, delay);
  }
  function cycle() {
    schedule(first, between(IDLE_MIN_MS, IDLE_MAX_MS));
  }
  function first() {
    if (!canPlay()) {
      cycle();
      return;
    }
    play();
    schedule(
      () => {
        if (!canPlay()) {
          cycle();
          return;
        }
        play();
        schedule(cycle, durationMs);
      },
      durationMs + between(IDLE_GAP_MIN_MS, IDLE_GAP_MAX_MS),
    );
  }
  return {
    setActive(value) {
      const next = !!value;
      if (next === active) return;
      active = next;
      clear();
      if (active) cycle();
    },
    cancel() {
      active = false;
      clear();
    },
  };
}
