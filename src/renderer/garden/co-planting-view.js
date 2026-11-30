// The selected plant remains the settings target. Group rows carry stable IDs
// independently of selection, including for plants with identical names.
export function createCoPlantingView(
  root,
  {
    speciesById,
    paint,
    aspect = null,
    split,
    spacingConfig = { min: 25, max: 160, step: 5, default: 55, reference: 100 },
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
    message = get('#co-planting-message');
  let signature = '',
    groupId = null,
    busy = false,
    splitOne = null,
    splitAll = null;

  spacing.min = spacingConfig.min;
  spacing.max = spacingConfig.max;
  spacing.step = spacingConfig.step;
  spacing.oninput = () => {
    if (!busy) updateSpacing(spacing.value, false);
  };
  spacing.onchange = () => {
    if (!busy) updateSpacing(spacing.value, true);
  };

  function setBusy(value) {
    busy = value;
    root.setAttribute('aria-busy', String(value));
    spacing.disabled = value;
    for (const button of root.querySelectorAll('button')) {
      const plan = button === all ? splitAll : splitOne;
      button.disabled = value || plan?.allowed === false;
      button.title = plan?.allowed === false ? plan.reason || '没有足够的种植名额。' : '';
    }
  }

  const savedSpacing = (cluster) =>
    cluster ? (cluster.spacing ?? spacingConfig.reference ?? 100) : spacingConfig.default;

  function renderSpacing(cluster, value = savedSpacing(cluster)) {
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
        canvas.style.width = `${96 * ratio}px`;
      }
      paint(canvas, value === savedSpacing(cluster) ? cluster : { ...cluster, spacing: value });
    }
  }

  function capacityMessage(plan, label) {
    if (plan?.allowed !== false) return '';
    if (Number.isFinite(plan.resultingCount))
      return `${label}后将占 ${plan.resultingCount} 个名额，最多 ${plan.max ?? 3} 个。`;
    return `${label}：${plan.reason || '没有足够的种植名额。'}`;
  }

  return {
    setBusy,
    renderSpacing,
    message(text) {
      message.textContent = text;
    },
    render(state, spacingDraft) {
      const cluster = state.cluster,
        members = cluster?.members || [];
      // Capacity can change while membership and the selected group stay the
      // same (for example, when another desktop plant is added or removed).
      splitOne = cluster?.splitOne ?? null;
      splitAll = cluster?.splitAll ?? null;
      const blocked =
        splitOne?.allowed === false &&
        splitAll?.allowed === false &&
        Number.isFinite(splitOne.resultingCount) &&
        splitOne.resultingCount === splitAll.resultingCount
          ? [capacityMessage(splitOne, '拆开')]
          : [capacityMessage(splitOne, '分出一株'), capacityMessage(splitAll, '全部分开')].filter(
              Boolean,
            );
      capacity.textContent = blocked.length ? blocked.join(' ') + ' 请先移除或合栽其他花。' : '';
      capacity.hidden = !blocked.length;
      setBusy(busy);
      group.hidden = !cluster;
      guide.hidden = !!cluster;
      guide.textContent = state.coPlantReady
        ? '已经完全长成。把栽种方式相同、也已长成的花拖到土壤或盆口重叠处，松手即可合栽。'
        : '完全长成后，把栽种方式相同的花拖到土壤或盆口重叠处，松手即可合栽。';
      if (groupId !== (cluster?.id ?? null)) {
        message.textContent = '';
        groupId = cluster?.id ?? null;
      }
      if (!cluster) {
        signature = '';
        list.replaceChildren();
        return;
      }
      caption.textContent = `一起种着 · ${members.length} 株`;
      canvas.setAttribute('aria-label', `${members.length} 株花的合栽预览`);
      renderSpacing(cluster, spacingDraft ?? savedSpacing(cluster));
      const nextSignature = JSON.stringify([
        cluster.id,
        state.recordId ?? state.activeFlowerId,
        members.map(({ id, flower }) => [id, flower.name, flower.kind]),
      ]);
      if (signature === nextSignature) return;
      signature = nextSignature;
      list.replaceChildren();
      for (const [index, member] of members.entries()) {
        const name = member.flower.name || speciesById.get(member.flower.kind)?.name || '小花',
          duplicate = members.some(
            (other) => other.id !== member.id && other.flower.name === member.flower.name,
          ),
          label = name + (duplicate ? ` · 第 ${index + 1} 株` : ''),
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
        button.textContent = '分出这株';
        button.setAttribute('aria-label', `分出「${label}」`);
        button.onclick = () => {
          if (!busy && splitOne?.allowed !== false)
            split({ flowerId: member.id, clusterId: cluster.id, all: false });
        };
        row.append(copy, button);
        list.append(row);
      }
      const targetId = state.recordId ?? state.activeFlowerId;
      all.onclick = () => {
        if (!busy && splitAll?.allowed !== false)
          split({ flowerId: targetId, clusterId: cluster.id, all: true });
      };
      setBusy(busy);
    },
  };
}
