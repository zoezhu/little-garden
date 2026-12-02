export function displayState(state) {
  if (!state?.flower) return null;
  const display = state.display;
  return {
    shown: display?.shown ?? state.settings?.hidden !== true,
    canHide: display?.canHide === true,
    canShow: display?.canShow === true,
    reason: typeof display?.reason === 'string' ? display.reason : '正在读取桌面显示状态。',
  };
}

function targetOf(state) {
  if (!state?.activeFlowerId) return null;
  return {
    flowerId: state.activeFlowerId,
    clusterId: state.cluster?.id ?? null,
    members: JSON.stringify(state.cluster?.memberIds || [state.activeFlowerId]),
  };
}

function matches(state, target) {
  const current = targetOf(state);
  return (
    current &&
    current.flowerId === target.flowerId &&
    current.clusterId === target.clusterId &&
    current.members === target.members
  );
}

// The main process owns eligibility, capacity and the clock. A delayed reply
// must never overwrite another plant or a group whose membership has changed.
export function createPlantDisplayControl({
  getState,
  isBusy,
  save,
  onChange,
  onSaved,
  onMessage,
}) {
  let pending = null;
  return {
    get busy() {
      return pending !== null;
    },
    get pendingShown() {
      return pending && matches(getState(), pending) ? pending.shown : null;
    },
    async update(shown) {
      const state = getState(),
        target = targetOf(state),
        display = displayState(state);
      if (
        pending ||
        isBusy() ||
        !target ||
        !display ||
        typeof shown !== 'boolean' ||
        shown === display.shown
      ) {
        onChange();
        return null;
      }
      if (!(shown ? display.canShow : display.canHide)) {
        onMessage(display.reason);
        onChange();
        return null;
      }
      pending = { ...target, shown };
      onMessage('');
      onChange();
      try {
        const next = await save({ flowerId: target.flowerId, clusterId: target.clusterId, shown });
        if (next && matches(getState(), target) && matches(next, target)) onSaved(next);
        return next;
      } catch (error) {
        if (matches(getState(), target)) onMessage(error.message);
        return null;
      } finally {
        pending = null;
        onChange();
      }
    },
  };
}
