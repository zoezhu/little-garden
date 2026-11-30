import { speciesById } from '../../data/species.js';
import { bubbleCopyFor } from '../../data/bubble-copy.js';

export const GREETING_NAME_MS = 600;
export const NOTE_VISIBLE_MS = 13000;

const actions = ['wave', 'nod', 'peek'];

export function plantGreeting(flower, turn = 0) {
  if (!flower) return null;
  const kind = speciesById[flower.kind],
    copy = bubbleCopyFor(flower.kind);
  const name = String(flower.name || '').trim() || kind?.name || '小花';
  if (flower.dead) return { name, text: copy.ended, action: null };
  const index = Number.isFinite(turn) ? Math.abs(Math.trunc(turn)) % 9 : 0;
  const action = actions[index % actions.length];
  const text =
    flower.wilt > 0
      ? copy.recovering[action]
      : copy.greeting[action][Math.floor(index / actions.length)];
  return { name, text, action };
}

// One sequence per desktop flower; restarting cannot leave old messages or
// animations behind. Motion starts only after the message, never at the name.
export function notePresentation(
  { showName, showMessage, hide, startMotion, stopMotion },
  timers = globalThis,
) {
  let pending = [],
    greetingActive = false;
  function cancel() {
    pending.forEach((id) => timers.clearTimeout(id));
    pending = [];
    greetingActive = false;
    stopMotion();
    hide();
  }
  function later(fn, ms) {
    const id = timers.setTimeout(() => {
      pending = pending.filter((item) => item !== id);
      fn();
    }, ms);
    pending.push(id);
  }
  function message(text, name = '', action) {
    showMessage(text, name);
    if (action !== null) startMotion(action);
    later(cancel, NOTE_VISIBLE_MS);
  }
  return {
    cancel,
    greet(greeting) {
      cancel();
      if (!greeting) return;
      greetingActive = true;
      showName(greeting.name);
      later(() => message(greeting.text, greeting.name, greeting.action), GREETING_NAME_MS);
    },
    // A scheduled reminder never takes over a deliberate user interaction.
    show(text) {
      if (greetingActive) return;
      cancel();
      message(String(text ?? ''));
    },
  };
}
