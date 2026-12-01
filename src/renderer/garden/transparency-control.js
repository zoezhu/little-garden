const WRITE_DELAY_MS = 80;

export function transparencyLabel(value) {
  return value === 0 ? '0%，不透明' : value === 100 ? '100%，完全透明' : `${value}% 透明`;
}

export function createTransparencyControl({
  getState,
  isSwitching,
  save,
  onChange,
  timers = globalThis,
}) {
  // Group controls share a draft; a queued write keeps its original group even
  // if the plant is split out or joins another group before the timer fires.
  const drafts = new Map(),
    pendingTimers = new Map(),
    writes = new Set();

  function scope(state) {
    if (!state?.activeFlowerId) return null;
    const clusterId = state.cluster?.id ?? null;
    return {
      key: JSON.stringify(clusterId ? ['cluster', clusterId] : ['flower', state.activeFlowerId]),
      flowerId: state.activeFlowerId,
      // Omitted scope remains compatible with older callers and fixtures.
      ...(Object.hasOwn(state, 'cluster') ? { clusterId } : {}),
    };
  }

  function schedule(key, immediate = false) {
    if (immediate && pendingTimers.has(key)) {
      timers.clearTimeout(pendingTimers.get(key));
      pendingTimers.delete(key);
    }
    if (writes.has(key) || pendingTimers.has(key)) return;
    if (immediate) void persist(key);
    else
      pendingTimers.set(
        key,
        timers.setTimeout(() => {
          pendingTimers.delete(key);
          void persist(key);
        }, WRITE_DELAY_MS),
      );
  }

  async function persist(key) {
    const draft = drafts.get(key);
    if (!draft) return;
    writes.add(key);
    try {
      const saved = await save(draft);
      // A reply to an older write must not clear a newer slider draft.
      if (drafts.get(key) === draft) {
        drafts.delete(key);
        const state = getState();
        if (saved && scope(state)?.key === key) state.settings.transparency = draft.transparency;
      }
    } catch {
      if (drafts.get(key) === draft) drafts.delete(key);
    } finally {
      writes.delete(key);
      if (drafts.has(key)) schedule(key, true);
      onChange();
    }
  }

  return {
    get value() {
      const state = getState();
      return drafts.get(scope(state)?.key)?.transparency ?? state?.settings.transparency ?? 0;
    },
    update(value, immediate = false) {
      const state = getState();
      const target = scope(state);
      if (isSwitching() || !target) return;
      // Batch input while preserving the newest value through delayed broadcasts.
      const { key, ...identity } = target,
        transparency = Number(value),
        draft = drafts.get(key);
      if (!draft && transparency === (state.settings.transparency ?? 0)) return;
      // A range input emits the same value again on release. Retain the draft
      // identity so an in-flight save acknowledges it without writing twice.
      if (draft?.transparency !== transparency) drafts.set(key, { ...identity, transparency });
      onChange();
      schedule(key, immediate);
    },
  };
}
