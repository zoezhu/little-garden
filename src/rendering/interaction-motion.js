// Deliberate responses to a double click. These poses have their own timing
// and anatomical targets; automatic reminders keep using the original rig.
const durations = Object.freeze({ wave: 2400, nod: 2200, peek: 2800 });
const anatomicalAmplitudes = {
  wool: { wave: 8, nod: 4, peek: 3.5 },
  tower: { wave: 6, nod: 2.4, peek: 2 },
  poppy: { wave: 12, nod: 7, peek: 5 },
  cushion: { wave: 3.4, nod: 2.4, peek: 2.8 },
  gentian: { wave: 10, nod: 5, peek: 4.5 },
  oxalis: { wave: 7, nod: 3.4, peek: 3 },
  lily: { wave: 6.5, nod: 4, peek: 3 },
  albuca: { wave: 6, nod: 4.5, peek: 3 },
  sensitive: { wave: 4.5, nod: 3, peek: 2.8 },
};

export const interactionActions = Object.freeze(Object.keys(durations));
export function interactionDurationMs(action) {
  return durations[action] ?? durations.wave;
}

function pulse(progress, start, end) {
  if (progress <= start || progress >= end) return 0;
  // A squared sine brings both position and velocity back to rest.
  return Math.sin((Math.PI * (progress - start)) / (end - start)) ** 2;
}
const riseSign = (branch) => (branch.end[0] < branch.root[0] ? 1 : -1);
const flexibility = (branch) => Math.max(0.65, Math.min(1.1, Math.abs(branch.gain ?? 1)));
const topFirst = (a, b) => a.branch.end[1] - b.branch.end[1];
const neutralShape = Object.freeze({ width: 1, length: 1 });

// Folding narrows tissue across an organ's own axis. A pinna closes its paired
// leaflets without translating its attachment or bending the whole plant.
// The original rigs have no such profile and retain their exact old geometry.
export function interactionShape(config, action, progress, index, strength = 1) {
  if (!Number.isFinite(progress) || progress <= 0 || progress >= 1) return neutralShape;
  const branch = config.branches[index],
    profile = config.interactionProfile,
    amount = Number.isFinite(strength) ? Math.max(0, Math.min(1, strength)) : 1;
  if (!branch || !amount) return neutralShape;
  const reminder = action === 'reminder';
  if (!reminder && !interactionActions.includes(action)) return neutralShape;
  if (profile === 'stone') {
    const beat = pulse(progress, 0.06, 0.94) * amount;
    return branch.role === 'body'
      ? { width: 1 + (reminder ? 0.012 : 0.024) * beat, length: 1 }
      : { width: 1 + 0.018 * beat, length: 1 };
  }
  if (!['oxalis', 'sensitive'].includes(profile) || typeof branch.channel !== 'number')
    return neutralShape;
  const leaves = config.branches.filter((part) => typeof part.channel === 'number'),
    first = [...leaves].sort((a, b) => a.end[0] - b.end[0])[0],
    selected = branch.responseGroup === first?.responseGroup;
  if (!reminder && action === 'wave' && !selected) return neutralShape;
  const delay = reminder ? (branch.delay ?? 0) / 5 : action === 'peek' ? index * 0.018 : 0,
    beat = pulse(progress, 0.06 + delay, Math.min(0.96, 0.89 + delay)) * amount,
    closure =
      profile === 'sensitive'
        ? reminder
          ? 0.1
          : action === 'wave'
            ? 0.68
            : 0.2
        : reminder
          ? 0.055
          : 0.21;
  return { width: 1 - closure * beat, length: 1 };
}

/** One bend angle in radians per authored organ. Its attachment never moves. */
export function interactionPose(config, action, progress, strength = 1) {
  const result = config.branches.map(() => 0);
  if (
    !interactionActions.includes(action) ||
    !Number.isFinite(progress) ||
    progress <= 0 ||
    progress >= 1
  )
    return result;
  const amount = Number.isFinite(strength) ? Math.max(0, Math.min(1, strength)) : 1;
  const organs = config.branches.map((branch, index) => ({ branch, index }));
  const leaves = organs.filter(({ branch }) => typeof branch.channel === 'number');
  const crowns = organs.filter(({ branch }) => typeof branch.channel === 'string').sort(topFirst);
  const top = crowns[0] ?? [...leaves].sort(topFirst)[0];
  const set = (organ, degrees) => {
    if (organ)
      result[organ.index] = (degrees * flexibility(organ.branch) * amount * Math.PI) / 180 || 0;
  };

  // Fleshy Lithops leaves do not wave like foliage. The flower can make a
  // restrained response; before flowering, interactionShape supplies the tiny
  // expansion of its paired body instead of inventing a long flexible stem.
  if (config.interactionProfile === 'stone') {
    const flower = crowns[0];
    if (flower)
      set(
        flower,
        action === 'peek'
          ? 1.8 * (pulse(progress, 0.06, 0.48) - 0.8 * pulse(progress, 0.54, 0.95))
          : 2.2 * (pulse(progress, 0.04, 0.45) + 0.6 * pulse(progress, 0.51, 0.95)),
      );
    return result;
  }

  // Each silhouette needs its own response: a cushion cannot bow like a long
  // flower stalk, and the weight of a bract spire limits its excursion.
  if (config.interactionProfile) {
    const profile = config.interactionProfile;
    const amplitudes = anatomicalAmplitudes[profile];
    if (amplitudes) {
      if (action === 'wave') {
        const waving = [...(leaves.length ? leaves : organs)].sort(
          (a, b) => a.branch.end[0] - b.branch.end[0],
        )[0];
        if (waving)
          set(
            waving,
            riseSign(waving.branch) *
              amplitudes.wave *
              (pulse(progress, 0.04, 0.45) + 0.72 * pulse(progress, 0.49, 0.95)),
          );
      } else if (action === 'nod') {
        const targets = crowns.length ? crowns : [...leaves].sort(topFirst).slice(0, 2);
        const sequence = ['gentian', 'cushion', 'lily'].includes(profile);
        for (const [index, organ] of (sequence
          ? targets
          : targets.slice(0, crowns.length ? 1 : 2)
        ).entries()) {
          const delay = sequence ? index * 0.07 : 0;
          const beat = pulse(progress, 0.04 + delay, 0.49 + delay);
          // The flexible poppy peduncle settles with one small, slower rebound.
          const settle =
            profile === 'poppy'
              ? -0.22 * pulse(progress, 0.56, 0.95)
              : 0.58 * pulse(progress, 0.55 + delay / 3, 0.95);
          set(
            organ,
            (crowns.length ? 1 : -riseSign(organ.branch)) * amplitudes.nod * (beat + settle),
          );
        }
      } else {
        for (const organ of leaves) {
          const left = organ.branch.end[0] < organ.branch.root[0];
          set(
            organ,
            riseSign(organ.branch) *
              amplitudes.peek *
              pulse(progress, left ? 0.04 : 0.3, left ? 0.62 : 0.94),
          );
        }
        for (const [index, organ] of crowns.entries()) {
          const delay = ['gentian', 'cushion', 'lily'].includes(profile) ? index * 0.06 : 0;
          set(
            organ,
            amplitudes.peek *
              (pulse(progress, 0.06 + delay, 0.48 + delay) -
                0.8 * pulse(progress, 0.55 + delay / 3, 0.95)),
          );
        }
      }
      return result;
    }
  }

  if (action === 'wave') {
    // Only one leaf waves. A plant with flower spikes but no isolated leaf
    // responds with its outermost spike, leaving the central stem still.
    const candidates = leaves.length ? leaves : organs;
    const waving = [...candidates].sort(
      (a, b) => a.branch.end[0] - b.branch.end[0] || topFirst(a, b),
    )[0];
    if (waving)
      set(
        waving,
        riseSign(waving.branch) *
          (15 * pulse(progress, 0.04, 0.43) + 12 * pulse(progress, 0.46, 0.92)),
      );
  } else if (action === 'nod') {
    const beat = 9 * pulse(progress, 0.04, 0.46) + 6.8 * pulse(progress, 0.49, 0.94);
    if (crowns.length) set(top, beat);
    else {
      // Cotyledons can answer before a head exists: both tips dip together.
      for (const leaf of [...leaves].sort(topFirst).slice(0, 2))
        set(leaf, -riseSign(leaf.branch) * beat);
    }
  } else {
    const left = leaves.filter(({ branch }) => branch.end[0] < branch.root[0]);
    const right = leaves.filter(({ branch }) => branch.end[0] >= branch.root[0]);
    for (const leaf of left) set(leaf, 8.5 * pulse(progress, 0.04, 0.63));
    for (const leaf of right) set(leaf, -8.5 * pulse(progress, 0.3, 0.93));
    // The head looks one way, then the other, independently of the leaves.
    if (crowns.length) {
      set(top, 5.5 * pulse(progress, 0.08, 0.49) - 5 * pulse(progress, 0.5, 0.94));
      if (!leaves.length)
        for (const organ of crowns.slice(1)) {
          const isLeft = organ.branch.end[0] < top.branch.end[0];
          set(
            organ,
            riseSign(organ.branch) * 7 * pulse(progress, isLeft ? 0.04 : 0.3, isLeft ? 0.63 : 0.93),
          );
        }
    }
  }
  return result;
}
