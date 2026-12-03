const BUSY_STATUSES = new Set(['checking', 'downloading']);

function downloadSize(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return '';
  return bytes < 1024 * 1024
    ? `${Math.max(1, Math.ceil(bytes / 1024))} KB`
    : `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function statusMessage(state) {
  if (!state) return '正在读取植物库。';
  if (state.pendingVersion || state.status === 'ready') return '更新已下载，下次启动时生效。';
  if (state.status === 'checking') return '正在检查植物库更新…';
  if (state.status === 'downloading') return '正在下载植物内容，桌面上的植物照常陪伴。';
  if (state.status === 'incompatible') return '发现新内容，需要先更新应用。';
  if (state.status === 'error') return '植物库更新未完成，本机植物仍可正常使用。';
  if (state.available) return '有植物库更新，查看后决定是否下载。';
  return state.lastChecked ? '植物库已是最新。' : '本机植物可以离线使用。';
}

// Rendering and opening the notes never initiate a download. Consent belongs
// to the reviewed version, so a newly announced version must be reviewed again.
export function createPlantLibraryView(root, { call, onChange = () => {} }) {
  const $ = (id) => root.querySelector(`#plant-library-${id}`),
    document = root.ownerDocument,
    badge = document.querySelector('#plant-library-badge'),
    nodes = Object.fromEntries(
      [
        'version',
        'status',
        'auto-check',
        'check',
        'review',
        'details',
        'update-title',
        'notes',
        'changes',
        'affected',
        'compatibility',
        'download',
        'defer',
        'download-size',
        'progress',
        'progress-bar',
        'progress-text',
        'error',
      ].map((id) => [id, $(id)]),
    );
  let state = null,
    pending = null,
    reviewedVersion = null,
    localError = '',
    failedAction = null,
    detailsKey = '';

  const busy = () => pending !== null || BUSY_STATUSES.has(state?.status);

  function renderDetails(available) {
    const key = JSON.stringify(available);
    if (key === detailsKey) return;
    detailsKey = key;
    nodes['update-title'].textContent = available ? `本次更新 · ${available.version}` : '本次更新';
    nodes.notes.textContent = available?.notes || '';
    nodes.notes.hidden = !available?.notes;
    const changes = [];
    for (const [action, items] of [
      ['新增', available?.added || []],
      ['更新', available?.updated || []],
    ])
      for (const item of items) {
        const row = document.createElement('li'),
          title = document.createElement('span');
        title.textContent = `${action} · ${item.name}`;
        row.append(title);
        if (item.notes) {
          const note = document.createElement('small');
          note.textContent = item.notes;
          row.append(note);
        }
        changes.push(row);
      }
    nodes.changes.replaceChildren(...changes);
    nodes.changes.hidden = changes.length === 0;
    const affected = available?.affected || [];
    nodes.affected.textContent = affected.length
      ? `涉及已种植物：${affected.map((plant) => `「${plant.name}」`).join('、')}。`
      : '本次更新不涉及已种植物。';
    const size = downloadSize(available?.bytes);
    nodes['download-size'].textContent = size ? `下载约 ${size}` : '';
  }

  function paint() {
    const available = state?.available,
      ready = !!state?.pendingVersion || state?.status === 'ready',
      downloading = state?.status === 'downloading' || pending?.action === 'library-download',
      checking = state?.status === 'checking' || pending?.action === 'library-check',
      incompatible = state?.status === 'incompatible',
      reviewing = !!available && reviewedVersion === available.version && !ready;
    root.setAttribute('aria-busy', String(busy()));
    if (badge) badge.hidden = state?.notification !== true || ready;
    nodes.version.textContent = state?.currentVersion ? `当前 ${state.currentVersion}` : '';
    nodes.status.textContent = downloading
      ? '正在下载植物内容，桌面上的植物照常陪伴。'
      : checking
        ? '正在检查植物库更新…'
        : statusMessage(state);
    nodes['auto-check'].checked =
      pending?.action === 'library-auto-check' ? pending.enabled : state?.autoCheck === true;
    nodes['auto-check'].disabled = !state || pending !== null || downloading;
    nodes.check.disabled = !state || busy() || ready;
    nodes.check.textContent = checking ? '检查中…' : '检查更新';
    nodes.review.hidden = !available || ready;
    nodes.review.disabled = downloading;
    nodes.review.textContent = reviewing ? '收起更新说明' : '查看更新';
    nodes.review.setAttribute('aria-expanded', String(reviewing));
    nodes.details.hidden = !reviewing;
    renderDetails(available);
    nodes.compatibility.hidden = !incompatible;
    nodes.compatibility.textContent = incompatible
      ? `需要更新到应用 ${available?.minAppVersion || '新版本'} 后，才能下载这些内容。`
      : '';
    nodes.download.disabled = !reviewing || busy() || incompatible || ready;
    nodes.download.textContent = downloading
      ? '正在下载…'
      : failedAction === 'library-download'
        ? '重试下载'
        : '下载并更新';
    nodes.defer.disabled = busy();
    nodes.progress.hidden = !downloading;
    const received = Math.max(0, state?.progress?.received || 0),
      total = state?.progress?.total;
    if (Number.isFinite(total) && total > 0) {
      nodes['progress-bar'].max = total;
      nodes['progress-bar'].value = Math.min(received, total);
      nodes['progress-text'].textContent =
        `已下载 ${Math.min(100, Math.floor((received / total) * 100))}% · ${downloadSize(total)}`;
    } else {
      nodes['progress-bar'].removeAttribute('value');
      nodes['progress-text'].textContent = '正在准备下载…';
    }
    const error = localError || state?.error || '';
    nodes.error.hidden = !error;
    nodes.error.textContent = error ? `${error} 本机植物不受影响，可以稍后重试。` : '';
  }

  function render(next) {
    const previousVersion = state?.available?.version;
    state = next || null;
    if (previousVersion !== state?.available?.version || state?.pendingVersion) {
      reviewedVersion = null;
      localError = '';
      failedAction = null;
    }
    paint();
  }

  async function request(action, data) {
    if (pending) return null;
    pending = { action, ...data };
    localError = '';
    failedAction = null;
    paint();
    onChange();
    try {
      const next = await call(action, data);
      if (next) {
        render(next);
        if (next.error) failedAction = action;
      }
      return next;
    } catch (error) {
      localError = error.message || '植物库更新没有完成。';
      failedAction = action;
      return null;
    } finally {
      pending = null;
      paint();
      onChange();
    }
  }

  nodes.check.onclick = () => {
    if (!state || busy() || state.pendingVersion) return null;
    return request('library-check');
  };
  nodes['auto-check'].onchange = (event) => {
    if (!state || pending || state.status === 'downloading') return null;
    return request('library-auto-check', { enabled: event.target.checked });
  };
  nodes.review.onclick = () => {
    if (!state?.available || state.pendingVersion || state.status === 'downloading') return;
    reviewedVersion = reviewedVersion === state.available.version ? null : state.available.version;
    paint();
    onChange();
  };
  nodes.defer.onclick = () => {
    if (!state?.available || busy()) return null;
    reviewedVersion = null;
    return request('library-defer');
  };
  nodes.download.onclick = () => {
    const available = state?.available;
    if (
      !available ||
      reviewedVersion !== available.version ||
      busy() ||
      state.pendingVersion ||
      state.status === 'incompatible'
    )
      return null;
    return request('library-download', { version: available.version });
  };
  paint();
  return { render };
}
