// Give the viewer one second to notice the note; repeat six seconds later.
export function noteMotion(sway, timers = globalThis) {
  let pending = [];
  function cancel() {
    pending.forEach((id) => timers.clearTimeout(id));
    pending = [];
  }
  return {
    cancel,
    start() {
      cancel();
      pending = [1000, 7000].map((delay) => timers.setTimeout(sway, delay));
    },
  };
}
