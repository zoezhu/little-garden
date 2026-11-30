import spacingConfig from '../../data/co-planting-spacing.json' with { type: 'json' };

export { spacingConfig };
const WRITE_DELAY_MS = 80;

export function createCoPlantingSpacingControl({
  getState,
  isBusy,
  save,
  onChange,
  timers = globalThis,
}) {
  const drafts = new Map(),
    pending = new Map(),
    writes = new Set(),
    flushRequested = new Set();

  function schedule(clusterId, immediate) {
    if (immediate) {
      flushRequested.add(clusterId);
      if (pending.has(clusterId)) {
        timers.clearTimeout(pending.get(clusterId));
        pending.delete(clusterId);
      }
    }
    if (writes.has(clusterId) || pending.has(clusterId)) return;
    if (immediate) void persist(clusterId);
    else
      pending.set(
        clusterId,
        timers.setTimeout(() => {
          pending.delete(clusterId);
          void persist(clusterId);
        }, WRITE_DELAY_MS),
      );
  }

  async function persist(clusterId) {
    const draft = drafts.get(clusterId);
    if (!draft) return;
    writes.add(clusterId);
    flushRequested.delete(clusterId);
    try {
      const saved = await save(draft);
      if (drafts.get(clusterId) === draft) {
        drafts.delete(clusterId);
        const state = getState();
        if (saved && state?.cluster?.id === clusterId) state.cluster.spacing = draft.spacing;
      }
    } catch {
      if (drafts.get(clusterId) === draft) drafts.delete(clusterId);
    } finally {
      writes.delete(clusterId);
      if (drafts.has(clusterId)) schedule(clusterId, flushRequested.has(clusterId));
      else flushRequested.delete(clusterId);
      onChange();
    }
  }

  return {
    get value() {
      const cluster = getState()?.cluster;
      // Existing groups predating this setting retain their original 100%.
      // The compact default belongs only to newly created groups.
      return cluster
        ? (drafts.get(cluster.id)?.spacing ?? cluster.spacing ?? spacingConfig.reference)
        : spacingConfig.default;
    },
    update(raw, immediate = false) {
      const state = getState(),
        cluster = state?.cluster,
        flowerId = state?.recordId ?? state?.activeFlowerId;
      if (isBusy() || !cluster?.id || !flowerId || !cluster.memberIds.includes(flowerId)) return;
      if (typeof raw !== 'number' && (typeof raw !== 'string' || !raw.trim())) return;
      const value = Number(raw);
      if (!Number.isFinite(value)) return;
      const spacing = Math.max(
          spacingConfig.min,
          Math.min(
            spacingConfig.max,
            spacingConfig.min +
              Math.round((value - spacingConfig.min) / spacingConfig.step) * spacingConfig.step,
          ),
        ),
        draft = drafts.get(cluster.id);
      if (!draft && spacing === (cluster.spacing ?? spacingConfig.reference)) return;
      // Keep the captured target when a release repeats the latest input value.
      // Selecting another member of this group shares the same pending draft.
      if (draft?.spacing !== spacing)
        drafts.set(cluster.id, { flowerId, clusterId: cluster.id, spacing });
      onChange();
      schedule(cluster.id, immediate);
    },
  };
}
