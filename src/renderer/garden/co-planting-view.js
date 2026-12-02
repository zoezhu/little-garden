// Plant IDs own their appearance; screen order comes from the saved root positions.
export function createCoPlantingView(
  root,
  {
    speciesById,
    paint,
    paintMember = () => {},
    aspect = null,
    split,
    swap = async () => null,
    spacingConfig,
    updateSpacing = () => {},
  },
) {
  const get = (selector) => root.querySelector(selector),
    guide = get('#co-planting-guide'),
    group = get('#co-planting-group'),
    canvas = get('#co-planting-preview'),
    caption = get('#co-planting-caption'),
    list = get('#co-planting-members'),
    capacity = get('#co-planting-capacity'),
    spacing = get('#co-planting-spacing'),
    spacingValue = get('#co-planting-spacing-value'),
    all = get('#co-planting-split-all'),
    message = get('#co-planting-message'),
    toggle = get('#co-planting-reorder-toggle'),
    reorder = get('#co-planting-reorder'),
    cards = get('#co-planting-reorder-cards'),
    hint = get('#co-planting-reorder-hint'),
    pair = get('#co-planting-swap-pair'),
    undoButton = get('#co-planting-swap-undo'),
    status = get('#co-planting-reorder-status'),
    memberCards = new Map();
  let signature = '',
    groupId = null,
    composition = '',
    currentState = null,
    currentSpacing,
    busy = false,
    editing = false,
    selectedId = null,
    pending = null,
    undo = null,
    splitOne = null,
    splitAll = null;

  const blocked = () => busy || !!pending;
  const orderedMembers = (cluster) =>
    (cluster?.members || [])
      .map((member, index) => ({ member, x: cluster.layout?.[member.id]?.x ?? index }))
      .sort((a, b) => a.x - b.x)
      .map(({ member }) => member);
  const orderOf = (cluster) => orderedMembers(cluster).map(({ id }) => id);
  const keyOf = (cluster, order = orderOf(cluster)) => JSON.stringify([cluster?.id, order]);
  const nameOf = (member) =>
    member.flower.name || speciesById.get(member.flower.kind)?.name || '小花';
  const labelOf = (member, cluster) => {
    const name = nameOf(member),
      duplicate = cluster.members.some((other) => other.id !== member.id && nameOf(other) === name);
    // Keep the temporary number with the plant, including after a swap.
    return (
      name +
      (duplicate ? ` · 第 ${cluster.memberIds.indexOf(member.id) + 1} 株` : '') +
      (member.shown === false ? ' · 未显示' : '')
    );
  };
  const savedSpacing = (cluster) =>
    cluster ? (cluster.spacing ?? spacingConfig.reference) : spacingConfig.default;

  spacing.min = spacingConfig.min;
  spacing.max = spacingConfig.max;
  spacing.step = spacingConfig.step;
  spacing.oninput = () => {
    if (!blocked()) updateSpacing(spacing.value, false);
  };
  spacing.onchange = () => {
    if (!blocked()) updateSpacing(spacing.value, true);
  };

  function updateDisabled() {
    const value = blocked();
    root.setAttribute('aria-busy', String(value));
    spacing.disabled = value;
    for (const button of root.querySelectorAll('button')) {
      const plan = button === all ? splitAll : button.dataset.split === 'one' ? splitOne : null;
      button.disabled = value || plan?.allowed === false || (button === undoButton && !undo);
      button.title = plan?.allowed === false ? plan.reason || '没有足够的种植名额。' : '';
    }
  }

  function setBusy(value) {
    busy = value;
    updateDisabled();
  }

  function renderSpacing(cluster, value = savedSpacing(cluster)) {
    currentSpacing = value;
    spacing.value = value;
    spacingValue.value = `${value}%${value === spacingConfig.default ? ' · 默认' : ''}`;
    spacing.setAttribute(
      'aria-valuetext',
      `${value}%${value === spacingConfig.default ? '，默认间距' : ''}`,
    );
    if (cluster) {
      if (aspect) {
        const ratio = aspect(cluster, value),
          width = Math.round(canvas.height * ratio);
        if (canvas.width !== width) canvas.width = width;
        canvas.style.width = `${(editing ? 190 : 96) * ratio}px`;
      }
      paint(canvas, value === savedSpacing(cluster) ? cluster : { ...cluster, spacing: value }, {
        selectedId: editing ? selectedId : null,
      });
    }
  }

  function renderReorder() {
    const cluster = currentState?.cluster,
      members = orderedMembers(cluster);
    root.dataset.reordering = String(editing);
    toggle.hidden = !cluster;
    toggle.textContent = editing ? '完成' : '调整排列';
    toggle.setAttribute('aria-expanded', String(editing));
    reorder.hidden = !editing || !cluster;
    pair.hidden = members.length !== 2;
    undoButton.hidden = !undo;
    if (!cluster || !editing) {
      updateDisabled();
      return;
    }
    const selected = members.find((member) => member.id === selectedId);
    hint.textContent = selected
      ? `再选一株，与「${labelOf(selected, cluster)}」交换位置。`
      : members.length === 2
        ? '点击“交换左右”，或依次点选两株小花。'
        : '依次点选两株，交换它们的位置。';
    const activeIds = new Set(members.map(({ id }) => id)),
      focused = document.activeElement,
      scrollLeft = cards.scrollLeft;
    for (const [id, card] of memberCards) {
      if (activeIds.has(id)) continue;
      card.button.remove();
      memberCards.delete(id);
    }
    for (const [index, member] of members.entries()) {
      let card = memberCards.get(member.id);
      if (!card) {
        const button = document.createElement('button'),
          art = document.createElement('canvas'),
          label = document.createElement('span');
        button.type = 'button';
        button.className = 'co-planting-reorder-card';
        button.dataset.flowerId = member.id;
        art.width = 160;
        art.height = 190;
        art.setAttribute('aria-hidden', 'true');
        button.append(art, label);
        button.onclick = (event) => {
          if (!(event?.detail > 1)) return choose(member.id, cluster.id);
        };
        card = { button, art, label, appearance: '' };
        memberCards.set(member.id, card);
      }
      const label = labelOf(member, cluster),
        layout = cluster.layout?.[member.id],
        // Keep a recognizable snapshot while editing. Clock ticks, names and
        // horizontal slots do not require repainting; opening refreshes its pose.
        appearance = JSON.stringify([
          member.flower.kind,
          member.mirrored,
          member.flower.wilt,
          member.flower.dead,
          layout?.variation,
          layout?.stem,
          layout?.lean,
          layout?.depth,
          cluster.settings?.size,
          cluster.seed,
        ]);
      card.label.textContent = label;
      card.button.setAttribute('aria-label', `选择「${label}」交换位置`);
      card.button.setAttribute('aria-pressed', String(member.id === selectedId));
      if (cards.children[index] !== card.button)
        cards.insertBefore(card.button, cards.children[index] || null);
      if (card.appearance !== appearance) {
        paintMember(card.art, member, cluster);
        card.appearance = appearance;
      }
    }
    updateDisabled();
    if (cards.contains(focused)) restoreFocus(focused);
    cards.scrollLeft = scrollLeft;
  }

  function restoreFocus(element) {
    if (
      element &&
      editing &&
      !blocked() &&
      !root.hidden &&
      !document.hidden &&
      document.hasFocus() &&
      root.contains(element) &&
      !element.disabled &&
      !element.hidden &&
      document.activeElement === document.body
    )
      element.focus({ preventScroll: true });
  }

  function refreshReorder() {
    renderReorder();
    renderSpacing(currentState?.cluster, currentSpacing);
  }

  function openReorder() {
    if (blocked() || !currentState?.cluster) return false;
    for (const card of memberCards.values()) card.appearance = '';
    editing = true;
    selectedId = null;
    refreshReorder();
    return true;
  }

  function choose(id, clusterId) {
    if (blocked() || !editing || currentState?.cluster?.id !== clusterId) return;
    if (!currentState.cluster.memberIds.includes(id)) return;
    if (selectedId && selectedId !== id) return exchange(selectedId, id);
    selectedId = selectedId === id ? null : id;
    refreshReorder();
  }

  async function exchange(firstId, secondId, undoing = false) {
    const cluster = currentState?.cluster;
    if (blocked() || !editing || !cluster) return;
    const expectedOrder = orderOf(cluster),
      nextOrder = [...expectedOrder],
      first = nextOrder.indexOf(firstId),
      second = nextOrder.indexOf(secondId);
    if (first < 0 || second < 0 || first === second) return;
    [nextOrder[first], nextOrder[second]] = [nextOrder[second], nextOrder[first]];
    const operation = {
      clusterId: cluster.id,
      before: keyOf(cluster, expectedOrder),
      after: keyOf(cluster, nextOrder),
      invalidated: false,
    };
    const active = document.activeElement,
      focused = cards.contains(active) || active === pair || active === undoButton ? active : null;
    let focusMoved = false;
    const onFocus = ({ target }) => {
      if (target !== focused && target !== document.body) focusMoved = true;
    };
    document.addEventListener('focusin', onFocus);
    pending = operation;
    selectedId = null;
    status.textContent = '';
    refreshReorder();
    try {
      const next = await swap({
        flowerId: currentState.recordId ?? currentState.activeFlowerId,
        clusterId: cluster.id,
        firstId,
        secondId,
        expectedOrder,
      });
      if (!next) throw Error('换位未保存，请重试。');
      // The state broadcast can arrive before the IPC reply. Rendering either
      // path is safe; only our expected composition earns an undo action.
      if (!operation.invalidated && currentState?.cluster?.id === cluster.id) {
        render(next, currentSpacing);
        if (composition === operation.after && !operation.invalidated) {
          undo = undoing ? null : { firstId, secondId, composition };
          status.textContent = undoing ? '已撤销交换' : '已交换';
        }
      }
    } catch (error) {
      if (currentState?.cluster?.id === cluster.id && !operation.invalidated)
        status.textContent = error.message;
    } finally {
      document.removeEventListener('focusin', onFocus);
      pending = null;
      refreshReorder();
      if (!operation.invalidated && !focusMoved) restoreFocus(focused);
    }
  }

  toggle.onclick = () => {
    if (blocked()) return;
    if (!editing) openReorder();
    else {
      editing = false;
      selectedId = null;
      refreshReorder();
    }
  };
  pair.onclick = (event) => {
    if (event?.detail > 1) return;
    const order = orderOf(currentState?.cluster);
    if (order.length === 2) return exchange(order[0], order[1]);
  };
  undoButton.onclick = () => {
    if (undo?.composition === composition) return exchange(undo.firstId, undo.secondId, true);
  };

  function capacityMessage(plan, label) {
    if (plan?.allowed !== false) return '';
    if (Number.isFinite(plan.resultingCount))
      return `${label}后将占 ${plan.resultingCount} 个名额，最多 ${plan.max ?? 5} 个。`;
    return `${label}：${plan.reason || '没有足够的种植名额。'}`;
  }

  function render(state, spacingDraft) {
    const cluster = state.cluster,
      members = orderedMembers(cluster),
      nextComposition = keyOf(cluster);
    currentState = state;
    if (groupId !== (cluster?.id ?? null)) {
      message.textContent = '';
      status.textContent = '';
      groupId = cluster?.id ?? null;
      editing = false;
      selectedId = null;
      undo = null;
      memberCards.clear();
      cards.replaceChildren();
      if (pending) pending.invalidated = true;
    }
    if (composition !== nextComposition) {
      selectedId = null;
      undo = null;
      status.textContent = '';
      if (pending && nextComposition !== pending.before && nextComposition !== pending.after)
        pending.invalidated = true;
      composition = nextComposition;
    }
    // Capacity can change independently from membership or the selected plant.
    splitOne = cluster?.splitOne ?? null;
    splitAll = cluster?.splitAll ?? null;
    const restrictions =
      splitOne?.allowed === false &&
      splitAll?.allowed === false &&
      Number.isFinite(splitOne.resultingCount) &&
      splitOne.resultingCount === splitAll.resultingCount
        ? [capacityMessage(splitOne, '拆开')]
        : [capacityMessage(splitOne, '分出一株'), capacityMessage(splitAll, '全部分开')].filter(
            Boolean,
          );
    capacity.textContent = restrictions.length
      ? restrictions.join(' ') + ' 请先关闭符合条件的植物的桌面显示，或合栽腾出名额。'
      : '';
    capacity.hidden = !restrictions.length;
    group.hidden = !cluster;
    guide.hidden = !!cluster;
    guide.textContent = state.coPlantReady
      ? '已经完全长成。把栽种方式相同、也已长成的花拖到土壤或盆口重叠处，松手即可合栽。'
      : '完全长成后，把栽种方式相同的花拖到土壤或盆口重叠处，松手即可合栽。';
    renderReorder();
    if (!cluster) {
      signature = '';
      list.replaceChildren();
      return;
    }
    const hiddenCount = members.filter((member) => member.shown === false).length;
    caption.textContent = `一起种着 · ${members.length} 株${hiddenCount ? ` · ${hiddenCount} 株未显示` : ''}`;
    canvas.setAttribute('aria-label', `${members.length - hiddenCount} 株植物的桌面合栽预览`);
    renderSpacing(cluster, spacingDraft ?? savedSpacing(cluster));
    const nextSignature = JSON.stringify([
      cluster.id,
      state.recordId ?? state.activeFlowerId,
      members.map((member) => [member.id, labelOf(member, cluster), member.flower.kind]),
    ]);
    if (signature === nextSignature) return;
    signature = nextSignature;
    list.replaceChildren();
    for (const member of members) {
      const label = labelOf(member, cluster),
        row = document.createElement('li'),
        copy = document.createElement('div'),
        title = document.createElement('strong'),
        species = document.createElement('span'),
        button = document.createElement('button');
      row.dataset.flowerId = member.id;
      title.textContent = label;
      species.textContent = speciesById.get(member.flower.kind)?.name || member.flower.kind;
      copy.className = 'co-planting-member-copy';
      copy.append(title, species);
      button.type = 'button';
      button.dataset.split = 'one';
      button.textContent = '分出这株';
      button.setAttribute('aria-label', `分出「${label}」`);
      button.onclick = () => {
        if (!blocked() && splitOne?.allowed !== false)
          split({ flowerId: member.id, clusterId: cluster.id, all: false });
      };
      row.append(copy, button);
      list.append(row);
    }
    const targetId = state.recordId ?? state.activeFlowerId;
    all.onclick = () => {
      if (!blocked() && splitAll?.allowed !== false)
        split({ flowerId: targetId, clusterId: cluster.id, all: true });
    };
    updateDisabled();
  }

  renderSpacing(null);

  return {
    setBusy,
    renderSpacing,
    render,
    openReorder,
    handleKeydown(event) {
      if (event.key !== 'Escape' || !editing || !selectedId || blocked()) return false;
      event.preventDefault();
      selectedId = null;
      refreshReorder();
      return true;
    },
    message(text) {
      message.textContent = text;
    },
  };
}
