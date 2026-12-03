const artwork = require('../data/artwork.cjs');
const {
  app,
  BrowserWindow,
  ipcMain,
  Menu,
  Tray,
  nativeImage,
  screen,
  powerMonitor,
  globalShortcut,
  dialog,
  net,
  protocol,
} = require('electron');
const fs = require('node:fs'),
  path = require('node:path');
const appIconPath = path.join(__dirname, '../..', artwork.icons.app);
const { startPlantLibrary } = require('./plant-library-runtime.cjs');
protocol?.registerSchemesAsPrivileged([
  {
    scheme: 'garden-asset',
    privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true },
  },
]);
const { DAY, stage } = require('../domain/lifecycle.cjs');
const { advanceFlowerRecord } = require('../domain/flower-book.cjs');
const { species } = require('../data/species.cjs');
const { reminderText } = require('../domain/reminder-copy.cjs');
const { place } = require('./window-placement.cjs');
const { resolveFacing, facingShape } = require('./plant-facing.cjs');
const { absenceTime, calendarKnown, onVacation, setVacation } = require('../domain/absence.cjs');
const {
  MAX_FLOWERS,
  countPlantingUnits,
  selectedRecord,
  settingsRecord,
  addFlower,
  selectFlower,
  renameFlower,
} = require('../domain/garden.cjs');
const {
  displayAvailability,
  setPlantDisplay,
  displayClockPolicy,
  rollbackPlantDisplay,
} = require('../domain/plant-display.cjs');
const { resetDisplayClock } = require('../domain/display-clock.cjs');
const { DEFAULT_SETTINGS, applyPlantSettings } = require('../domain/preferences.cjs');
const { flowerFacing } = require('../domain/flower-facing.cjs');
const { loadGarden, saveGarden } = require('./storage.cjs');
const { createWindowsVisibilityPoller } = require('./windows-visibility.cjs');
const { createSettingsWindowLayout } = require('./settings-window-layout.cjs');
const {
  clusterFor,
  canCoPlant,
  mergeClusters,
  splitCluster,
  splitAvailability,
  setClusterSpacing,
  swapClusterMembers,
  fullyGrown,
  SHARED_SETTINGS,
} = require('../domain/co-planting.cjs');
const { displayWidth, singleDimensions } = require('../shared/planting-geometry.js');
const {
  clusterDimensions,
  validShape,
  surfaceRect,
  rootOverlap,
  clusterPlacement,
  separatedPlacements,
} = require('./co-planting-placement.cjs');
const flowers = new Map();
const displayRequests = new Map();
const settingsLayout = createSettingsWindowLayout(
  (bounds) => screen.getDisplayMatching(bounds).workArea,
);
let settingsWin,
  motionWin,
  growthWin,
  tray,
  state,
  storage,
  locked = false,
  lastTick = Date.now();
let settingsReady = false;
let settingsNavigation = null;
let plantLibrary, libraryRuntime;
const smoke = process.argv.includes('--smoke');
if (!app.requestSingleInstanceLock()) app.exit(0);
app.on('second-instance', (_event, argv) => {
  if (argv.includes('--preview-note')) previewNote();
  else if (argv.includes('--preview-motion')) openMotionPreview();
  else if (argv.includes('--preview-growth')) openGrowthPreview();
  else openSettings();
});
function record(id = state?.activeFlowerId) {
  return state?.flowers.find((f) => f.id === id) || null;
}
function cluster(id) {
  return state ? clusterFor(state, id) : null;
}
function desktopId(id) {
  return cluster(id)?.memberIds[0] || id;
}
function runtime(id) {
  return flowers.get(desktopId(id));
}
function desktopRecord(id) {
  return cluster(id) || record(id);
}
function desktopShown(id) {
  return (cluster(id)?.memberIds || [id]).some((memberId) => {
    const member = record(memberId);
    return member && !member.settings.hidden;
  });
}
function firstShownMember(id) {
  return (cluster(id)?.memberIds || [id]).find((memberId) => !record(memberId)?.settings.hidden);
}
function effectiveSettings(id) {
  const r = record(id);
  if (!r) return state.settings;
  const group = cluster(id);
  return group
    ? {
        ...r.settings,
        ...Object.fromEntries(SHARED_SETTINGS.map((key) => [key, group.settings[key]])),
      }
    : r.settings;
}
function sharedSettings(id) {
  return desktopRecord(id)?.settings;
}
function desktopDimensions(id) {
  const group = cluster(id),
    size = effectiveSettings(id).size;
  return group
    ? clusterDimensions(size, group.memberIds.length, group.spacing)
    : singleDimensions(size);
}
function save() {
  if (storage && state) saveGarden(storage, state);
}
function rendererPreferences(preload = false) {
  return {
    contextIsolation: true,
    nodeIntegration: false,
    sandbox: true,
    devTools: !app.isPackaged,
    ...(preload ? { preload: path.join(__dirname, 'preload.cjs') } : {}),
  };
}
function focusWindow(win) {
  win.show();
  win.focus();
}
function desktopVisible(id) {
  const r = record(id),
    rt = runtime(id),
    settings = effectiveSettings(id);
  return !!(
    r &&
    rt &&
    !rt.win.isDestroyed() &&
    rt.win.isVisible() &&
    !locked &&
    !rt.occluded &&
    !rt.full &&
    desktopShown(id) &&
    settings.transparency !== 100
  );
}
function visible(id) {
  return !!record(id) && !record(id).settings.hidden && desktopVisible(id);
}
function tick() {
  if (!state) return;
  const now = Date.now(),
    elapsed = now - lastTick;
  for (const r of state.flowers) {
    if (displayRequests.has(r.id)) continue;
    if (
      !r.flower.dead &&
      (now < r.flower.checked ||
        absenceTime(r.flower.checked, now, displayClockPolicy(r)) > 30 * DAY)
    )
      r.clockQuestion = true;
    if (!r.clockQuestion)
      advanceFlowerRecord(state, r, now, elapsed > 5 * 60000 ? false : visible(r.id), r.settings);
  }
  lastTick = now;
  save();
  send();
}
function catchUp(now) {
  // Startup and wake-up time are always treated as time away. Dead flowers
  // stay archived visually and never acquire a new clock-adjustment question.
  for (const r of state.flowers) {
    if (displayRequests.has(r.id)) continue;
    if (r.flower.dead) {
      r.clockQuestion = false;
      continue;
    }
    if (
      now < r.flower.checked ||
      absenceTime(r.flower.checked, now, displayClockPolicy(r)) > 30 * DAY
    )
      r.clockQuestion = true;
    else if (!r.clockQuestion) advanceFlowerRecord(state, r, now, false, r.settings);
  }
}
function payload(id = state.activeFlowerId, includeBook = false) {
  const r = record(id),
    settings = effectiveSettings(id),
    group = cluster(id),
    desktop = group || r,
    plantingUnitCount = countPlantingUnits(state);
  return {
    recordId: r?.id || null,
    display: r ? displayAvailability(state, r.id, Date.now()) : null,
    coPlantReady: fullyGrown(r),
    flower: r?.flower || null,
    settings,
    position: desktop?.position,
    flowerBounds: desktop?.flowerBounds,
    rootBounds: desktop?.rootBounds,
    cluster: group
      ? {
          ...group,
          splitOne: splitAvailability(state, id),
          splitAll: splitAvailability(state, id, true),
          members: group.memberIds.map((memberId) => {
            const member = record(memberId);
            return {
              id: member.id,
              flower: member.flower,
              settings: member.settings,
              shown: !member.settings.hidden,
              display: displayAvailability(state, member.id, Date.now()),
              clockQuestion: !!member.clockQuestion,
              ...flowerFacing(member.flower, member.settings.facing, member.facingDirection),
            };
          }),
        }
      : null,
    ...(r
      ? flowerFacing(r.flower, settings.facing, r.facingDirection)
      : { visualStage: null, nativeFacing: 'front', facing: 'front', mirrored: false }),
    clockQuestion: !!r?.clockQuestion,
    flowers: state.flowers.map((f) => ({
      id: f.id,
      name: f.flower.name,
      kind: f.flower.kind,
      stage: stage(f.flower),
      shown: !effectiveSettings(f.id).hidden,
      clusterId: cluster(f.id)?.id || null,
    })),
    ...(includeBook ? { book: state.book } : {}),
    activeFlowerId: state.activeFlowerId,
    maxFlowers: MAX_FLOWERS,
    plantingUnitCount,
    canPlant: plantingUnitCount < MAX_FLOWERS,
    calendarKnown: calendarKnown(Date.now()),
    onVacation: onVacation(Date.now(), settings),
    stage: r ? stage(r.flower) : null,
    visible: visible(id),
    desktopVisible: desktopVisible(id),
    paintVersion: runtime(id)?.paintVersion ?? 0,
    platform: process.platform,
    login: app.getLoginItemSettings().openAtLogin,
    ...(includeBook ? { plantLibrary: plantLibrary?.snapshot() } : {}),
  };
}
function send() {
  if (!state) return;
  for (const [id, rt] of flowers)
    if (!rt.win.isDestroyed()) rt.win.webContents.send('state', payload(id));
  if (settingsWin && !settingsWin.isDestroyed())
    settingsWin.webContents.send('state', payload(state.activeFlowerId, true));
}
function boundsSafe(b, r) {
  const group = r && cluster(r.id);
  if (group) return place(b, group.flowerBounds, screen.getAllDisplays());
  const mirrored = r
    ? flowerFacing(r.flower, r.settings.facing, r.facingDirection).mirrored
    : false;
  return place(b, facingShape(r?.flowerBounds, mirrored), screen.getAllDisplays());
}
function updateFacing(r, bounds) {
  const group = cluster(r.id);
  if (group) {
    for (const id of group.memberIds) {
      const member = record(id);
      member.facingDirection = resolveFacing({
        mode: member.settings.facing,
        bounds,
        displays: screen.getAllDisplays(),
        previous: member.facingDirection,
        shape: group.flowerBounds,
      });
    }
    return;
  }
  r.facingDirection = resolveFacing({
    mode: r.settings.facing,
    bounds,
    displays: screen.getAllDisplays(),
    previous: r.facingDirection,
    shape: r.flowerBounds,
  });
}
function setIgnore(rt, value) {
  if (rt && !rt.win.isDestroyed() && rt.ignore !== value) {
    rt.ignore = value;
    rt.win.setIgnoreMouseEvents(value, { forward: true });
  }
}
function geometry(id) {
  const r = record(desktopId(id)),
    rt = runtime(id);
  if (!r || !rt || rt.win.isDestroyed()) return;
  const settings = effectiveSettings(id),
    group = cluster(id),
    desktop = group || r,
    b = rt.win.getBounds(),
    desired = {
      x: desktop.position?.x ?? b.x,
      y: desktop.position?.y ?? b.y,
      ...desktopDimensions(id),
    };
  if (!rt.dragging) updateFacing(r, desired);
  rt.win.setBounds(boundsSafe(desired, r));
  desktop.position = rt.win.getBounds();
  rt.win.setAlwaysOnTop(settings.top, 'floating');
  if (process.platform === 'darwin')
    rt.win.setVisibleOnAllWorkspaces(true, {
      visibleOnFullScreen: false,
      skipTransformProcessType: true,
    });
  setIgnore(rt, settings.pass || settings.transparency === 100);
  if (!desktopShown(id) || rt.full || !rt.ready) rt.win.hide();
  else rt.win.showInactive();
}
function syncWindows() {
  const ids = new Set(
    state.flowers.filter((r) => !effectiveSettings(r.id).hidden).map((r) => desktopId(r.id)),
  );
  for (const [id, rt] of flowers)
    if (!ids.has(id)) {
      flowers.delete(id);
      failDesktopPaint(rt, Error('这株植物的显示已取消。'));
      rt.win.destroy();
    }
  for (const [index, r] of state.flowers.entries()) {
    if (!ids.has(r.id)) continue;
    if (flowers.has(r.id)) {
      geometry(r.id);
      continue;
    }
    const a = screen.getPrimaryDisplay().workArea,
      group = cluster(r.id),
      desktop = group || r,
      s = displayWidth(effectiveSettings(r.id).size),
      dimensions = desktopDimensions(r.id),
      anchor = state.flowers[0]?.position;
    const desired = {
      x:
        desktop.position?.x ??
        (anchor?.x ?? a.x + a.width - s - 24) - index * (Math.round(s * 0.7) + 20),
      y: desktop.position?.y ?? anchor?.y ?? a.y + a.height - dimensions.height - 12,
      ...dimensions,
    };
    updateFacing(r, desired);
    const b = boundsSafe(desired, r);
    const win = new BrowserWindow({
      ...b,
      icon: appIconPath,
      frame: false,
      transparent: true,
      hasShadow: false,
      resizable: false,
      skipTaskbar: true,
      show: false,
      backgroundColor: '#00000000',
      webPreferences: rendererPreferences(true),
    });
    const rt = {
      win,
      occluded: false,
      full: false,
      dragging: false,
      dragOffset: null,
      ignore: false,
      helperBusy: false,
      ready: false,
      paintVersion: 0,
      paintedVersion: -1,
      paintWaiters: new Set(),
    };
    flowers.set(r.id, rt);
    win.webContents.once('render-process-gone', () =>
      failDesktopPaint(rt, Error('植物画面未能加载，请重试显示。')),
    );
    desktop.position = b;
    win.on('close', (e) => {
      if (!app.quitting) {
        e.preventDefault();
        if (cluster(r.id)) openSettings(firstShownMember(r.id), { section: 'display' });
        else requestPlantDisplay(r.id, false);
      }
    });
    // macOS may clamp the initial transparent window to the work area. Restore
    // the saved placement after construction; only painted pixels must fit.
    win.webContents.once('did-finish-load', () => {
      const current = record(r.id);
      if (current && runtime(r.id)?.win === win && !win.isDestroyed()) {
        geometry(r.id);
        win.setBounds(boundsSafe(desktopRecord(r.id).position || b, current));
        desktopRecord(r.id).position = win.getBounds();
        save();
        send();
      }
    });
    win.loadFile(path.join(__dirname, '../renderer/desktop/desktop-flower.html'));
  }
}
function beginPlantDisplay(data) {
  const pending = displayRequests.get(data?.flowerId),
    // Repeated restore requests must retain the original hidden snapshot.
    // The intermediate shown state has not been painted or committed yet.
    previous = data?.shown && pending?.data.shown ? pending.previous : record(data?.flowerId);
  state = setPlantDisplay(state, data, Date.now());
  const change = { data, previous, token: Symbol('display') };
  displayRequests.set(data.flowerId, change);
  return change;
}
function failDesktopPaint(rt, error) {
  rt.paintError = error;
  for (const waiter of rt.paintWaiters) waiter.finish(error);
}
function waitForDesktopPaint(rt, version, timeout = 20000) {
  if (rt.paintError) return Promise.reject(rt.paintError);
  if (rt.paintedVersion >= version) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const waiter = {
      version,
      finish(error) {
        clearTimeout(timer);
        rt.paintWaiters.delete(waiter);
        if (error) reject(error);
        else resolve();
      },
    };
    const timer = setTimeout(
      () => waiter.finish(Error('植物画面加载超时，已保留隐藏状态，请重试显示。')),
      timeout,
    );
    rt.paintWaiters.add(waiter);
  });
}
async function finishPlantDisplay(change) {
  const { data, previous, token } = change;
  syncWindows();
  const rt = runtime(data.flowerId);
  if (rt) rt.paintVersion++;
  // Broadcast before waiting: a retained group window must receive the newly
  // shown member before it can acknowledge its completed painting.
  save();
  send();
  try {
    if (data.shown && rt) await waitForDesktopPaint(rt, rt.paintVersion);
  } catch (error) {
    if (
      previous?.settings.hidden &&
      displayRequests.get(data.flowerId)?.token === token &&
      record(data.flowerId)?.settings.hidden === false &&
      (cluster(data.flowerId)?.id || null) === (data.clusterId || null) &&
      runtime(data.flowerId) === rt
    ) {
      state = rollbackPlantDisplay(state, previous, { clusterId: data.clusterId }, Date.now());
      syncWindows();
      const remaining = runtime(data.flowerId);
      if (remaining) remaining.paintVersion++;
      save();
      send();
    }
    throw error;
  } finally {
    if (displayRequests.get(data.flowerId)?.token === token) displayRequests.delete(data.flowerId);
  }
}
async function changePlantDisplay(data) {
  tick();
  await finishPlantDisplay(beginPlantDisplay(data));
}
async function requestPlantDisplay(id, shown) {
  if (!record(id)) return;
  try {
    await changePlantDisplay({ flowerId: id, clusterId: cluster(id)?.id || null, shown });
    save();
    send();
  } catch (error) {
    openSettings(id, { section: 'display', message: error.message });
  }
}
function rootArea(id) {
  const r = record(id),
    rt = runtime(id),
    desktop = desktopRecord(id);
  if (!r || !rt || rt.win.isDestroyed() || !desktop.rootBounds) return null;
  const mirrored =
    !cluster(id) && flowerFacing(r.flower, r.settings.facing, r.facingDirection).mirrored;
  return surfaceRect(rt.win.getBounds(), facingShape(desktop.rootBounds, mirrored));
}
function mergeCandidate(id) {
  const settings = effectiveSettings(id);
  if (!desktopVisible(id) || settings.pass) return null;
  const source = rootArea(id);
  if (!source) return null;
  let best = null;
  for (const [otherId, rt] of flowers) {
    if (otherId === desktopId(id) || rt.dragging || !desktopVisible(otherId)) continue;
    const settings = effectiveSettings(otherId);
    if (settings.pass || !canCoPlant(state, id, otherId)) continue;
    const area = rootArea(otherId),
      score = rootOverlap(source, area);
    if (score && (!best || score > best.score)) best = { id: otherId, area, score };
  }
  return best;
}
let hinted = new Set();
function showMergeHint(id, target) {
  const next = new Set(target ? [desktopId(id), target.id] : []);
  for (const ownerId of new Set([...hinted, ...next])) {
    if (hinted.has(ownerId) === next.has(ownerId)) continue;
    const rt = flowers.get(ownerId);
    if (rt && !rt.win.isDestroyed())
      rt.win.webContents.send('co-plant-hint', { active: next.has(ownerId) });
  }
  hinted = next;
}
function finishDrag(id, canceled = false) {
  const rt = runtime(id),
    r = record(id);
  if (!rt || !r) return;
  const wasDragging = rt.dragging;
  rt.dragging = false;
  rt.dragOffset = null;
  showMergeHint(id, null);
  const target = wasDragging && !canceled ? mergeCandidate(id) : null;
  if (target) {
    const next = mergeClusters(state, id, target.id),
      group = clusterFor(next, target.id);
    group.position = clusterPlacement(
      target.area,
      group.settings.size,
      group.memberIds.length,
      group.settings.pot,
      group.spacing,
    );
    state = next;
    syncWindows();
  } else {
    updateFacing(r, rt.win.getBounds());
    rt.win.setBounds(boundsSafe(rt.win.getBounds(), r));
    desktopRecord(id).position = rt.win.getBounds();
  }
  save();
  send();
}
function placeSeparated(previous) {
  const anchor = previous.position;
  if (!anchor) return;
  const owners = [...new Set(previous.memberIds.filter((id) => record(id)).map(desktopId))];
  const items = owners
    .map((id) => {
      const group = cluster(id),
        ids = group?.memberIds || [id];
      return {
        id,
        order:
          ids.reduce((sum, memberId) => sum + (previous.layout[memberId]?.x || 0), 0) / ids.length,
        ...desktopDimensions(id),
      };
    })
    .sort((a, b) => a.order - b.order);
  const positions = separatedPlacements(items, anchor, screen.getDisplayMatching(anchor).workArea);
  for (const item of items) desktopRecord(item.id).position = positions[item.id];
}
function openSettings(id, navigation = null) {
  if (typeof id === 'string' && record(id)) {
    state = selectFlower(state, id);
    save();
    send();
  }
  settingsNavigation = navigation;
  if (settingsWin && !settingsWin.isDestroyed()) {
    if (settingsReady) {
      settingsWin.webContents.send('settings-opened', settingsNavigation);
      settingsNavigation = null;
      focusWindow(settingsWin);
    }
    return;
  }
  settingsLayout.reset();
  settingsReady = false;
  settingsWin = new BrowserWindow({
    title: '',
    icon: appIconPath,
    width: 600,
    height: 320,
    minWidth: 600,
    minHeight: 260,
    show: false,
    backgroundColor: '#f7f5ed',
    webPreferences: rendererPreferences(true),
  });
  settingsWin.setMenuBarVisibility(false);
  settingsWin.loadFile(path.join(__dirname, '../renderer/garden/garden-window.html'));
  settingsWin.on('closed', () => {
    settingsWin = null;
    settingsReady = false;
    settingsNavigation = null;
  });
}
function openMotionPreview() {
  if (motionWin && !motionWin.isDestroyed()) {
    focusWindow(motionWin);
    return;
  }
  motionWin = new BrowserWindow({
    title: '一小株 · 花与叶慢慢舒展',
    icon: appIconPath,
    width: 1080,
    height: 710,
    minWidth: 820,
    minHeight: 610,
    backgroundColor: '#f7f5ed',
    webPreferences: rendererPreferences(true),
  });
  motionWin.loadFile(path.join(__dirname, '../renderer/previews/plant-motion.html'), {
    query: {
      // Release assets are authenticated and decoded by the renderer in memory.
      overviewVideo:
        fs.existsSync(path.join(__dirname, '../../assets/protected')) ||
        fs.existsSync(path.join(__dirname, '../..', artwork.overviewVideo))
          ? '1'
          : '0',
    },
  });
  motionWin.on('closed', () => (motionWin = null));
}
function openGrowthPreview() {
  if (growthWin && !growthWin.isDestroyed()) {
    focusWindow(growthWin);
    return;
  }
  growthWin = new BrowserWindow({
    title: '一小株 · 每天长一点点',
    icon: appIconPath,
    width: 1090,
    height: 820,
    minWidth: 760,
    minHeight: 620,
    backgroundColor: '#f7f5ee',
    webPreferences: rendererPreferences(true),
  });
  growthWin.loadFile(path.join(__dirname, '../renderer/previews/daily-growth.html'), {
    query: { kind: selectedRecord(state)?.flower.kind || 'sunflower' },
  });
  growthWin.on('closed', () => (growthWin = null));
}
function menu(id) {
  if (typeof id === 'string' && record(id)) {
    state = selectFlower(state, id);
    save();
    send();
  }
  const r = selectedRecord(state);
  const settings = r && effectiveSettings(r.id);
  const selectedId = r?.id;
  const update = (change) => {
    const current = record(selectedId);
    if (!current) return;
    tick();
    change(current, runtime(selectedId));
    save();
    send();
  };
  Menu.buildFromTemplate([
    { label: '打开花房 / 设置', click: () => openSettings() },
    ...(cluster(selectedId)
      ? [
          {
            label: '调整排列',
            click: () => openSettings(selectedId, { section: 'co-planting', action: 'reorder' }),
          },
        ]
      : []),
    { label: '预览植物动作', click: openMotionPreview },
    { label: '预览每日生长', click: openGrowthPreview },
    {
      label: `${settings?.hidden ? '显示' : '隐藏'}「${r?.flower.name || '这株植物'}」`,
      enabled: !!r,
      click: () => requestPlantDisplay(selectedId, !!settings?.hidden),
    },
    {
      label: '始终置顶',
      type: 'checkbox',
      enabled: !!r,
      checked: !!settings?.top,
      click: (i) =>
        update((current) => {
          sharedSettings(current.id).top = i.checked;
          geometry(current.id);
        }),
    },
    {
      label: '鼠标穿透',
      type: 'checkbox',
      enabled: !!r,
      checked: !!settings?.pass,
      click: (i) =>
        update((current, rt) => {
          const settings = sharedSettings(current.id);
          settings.pass = i.checked;
          setIgnore(rt, i.checked || settings.transparency === 100);
        }),
    },
    { type: 'separator' },
    { label: '退出一小株', click: () => app.quit() },
  ]).popup();
}
function reminderEligible(r, now = Date.now()) {
  if (!r || powerMonitor.getSystemIdleTime() > 300) return false;
  const f = r.flower,
    s = r.settings,
    h = new Date(now).getHours(),
    { quietStart: a, quietEnd: b } = s;
  return (
    visible(r.id) &&
    !f.dead &&
    !r.clockQuestion &&
    s.reminders &&
    !onVacation(now, s) &&
    !(a > b ? h >= a || h < b : h >= a && h < b) &&
    now - (r.lastNote || now) >= s.reminders * 3600000
  );
}
function remind() {
  if (!state) return;
  for (const r of state.flowers) {
    if (!reminderEligible(r)) continue;
    r.lastNote = Date.now();
    runtime(r.id).win.webContents.send(
      'note',
      cluster(r.id)
        ? { flowerId: r.id, text: reminderText(r.flower.kind) }
        : reminderText(r.flower.kind),
    );
    save();
    break;
  }
}
function previewNote() {
  const r = selectedRecord(state),
    rt = r && runtime(r.id);
  if (!rt || rt.win.isDestroyed() || r.settings.hidden) return;
  const before = rt.win.getBounds(),
    a = screen.getDisplayMatching(before).workArea;
  const x = Math.round(Math.max(a.x, Math.min(before.x, a.x + a.width - before.width))),
    y = Math.round(Math.max(a.y, Math.min(before.y, a.y + a.height - before.height)));
  rt.win.setPosition(x, y);
  rt.win.webContents.send(
    'note',
    cluster(r.id)
      ? { flowerId: r.id, text: reminderText(r.flower.kind) }
      : reminderText(r.flower.kind),
  );
  setTimeout(() => {
    if (rt.win.isDestroyed() || rt.dragging) return;
    const b = rt.win.getBounds();
    if (b.x === x && b.y === y && record(r.id)) {
      rt.win.setBounds(before);
      desktopRecord(r.id).position = before;
      save();
    }
  }, 14000);
}
const checkWindows = createWindowsVisibilityPoller({
  desktopWindows: flowers,
  getRecord: (id) => {
    const r = record(id);
    return r ? { ...r, settings: { ...effectiveSettings(id), hidden: !desktopShown(id) } } : null;
  },
  advanceClock: tick,
  applyGeometry: geometry,
  broadcast: send,
});
function recoverDesktopWindows() {
  tick();
  for (const id of new Set(state.flowers.map((r) => desktopId(r.id)))) {
    const settings = sharedSettings(id);
    if (!desktopShown(id)) continue;
    settings.pass = false;
    if (settings.transparency === 100) settings.transparency = 0;
    const rt = runtime(id);
    if (rt) {
      rt.full = false;
      rt.occluded = false;
    }
  }
  syncWindows();
  openSettings();
  save();
  send();
}
app.whenReady().then(() => {
  if (process.platform === 'darwin') app.setActivationPolicy('accessory');
  storage = path.join(app.getPath('userData'), 'garden.json');
  try {
    if (net && protocol) {
      libraryRuntime = startPlantLibrary({
        app,
        net,
        protocol,
        getGarden: () => state,
        onChange: () => {
          if (state && settingsWin && !settingsWin.isDestroyed())
            settingsWin.webContents.send('state', payload(state.activeFlowerId, true));
        },
      });
      plantLibrary = libraryRuntime.library;
    }
    state = loadGarden(storage, DEFAULT_SETTINGS, {
      onRecovery: (backup) =>
        dialog.showErrorBox('存档需要检查', `已保留原始存档备份：${backup}\n请不要删除备份。`),
    });
  } catch (error) {
    dialog.showErrorBox('无法读取存档', error.message);
    app.quit();
    return;
  }
  catchUp(Date.now());
  syncWindows();
  save();
  plantLibrary?.start();
  const traySource = nativeImage.createFromPath(path.join(__dirname, '../..', artwork.icons.tray)),
    traySize = process.platform === 'darwin' ? 18 : 16;
  const icon = traySource.resize({ width: traySize, height: traySize, quality: 'best' });
  icon.addRepresentation({
    scaleFactor: 2,
    buffer: traySource
      .resize({ width: traySize * 2, height: traySize * 2, quality: 'best' })
      .toPNG(),
  });
  icon.setTemplateImage(process.platform === 'darwin');
  tray = new Tray(icon);
  tray.setToolTip('一小株');
  tray.on('click', () => openSettings());
  tray.on('right-click', () => menu());
  globalShortcut.register('CommandOrControl+Shift+B', recoverDesktopWindows);
  for (const event of ['lock-screen', 'suspend'])
    powerMonitor.on(event, () => {
      tick();
      locked = true;
      save();
    });
  for (const event of ['unlock-screen', 'resume'])
    powerMonitor.on(event, () => {
      const now = Date.now();
      catchUp(now);
      locked = false;
      lastTick = now;
      save();
      send();
      const question = state.flowers.find((r) => r.clockQuestion);
      if (question) openSettings(question.id);
    });
  for (const event of ['display-removed', 'display-metrics-changed'])
    screen.on(event, () => {
      for (const r of state.flowers) geometry(r.id);
      save();
      send();
    });
  setInterval(tick, 10000);
  setInterval(remind, 60000);
  setInterval(checkWindows, 3000);
  const question = state.flowers.find((r) => r.clockQuestion);
  if (!state.flowers.length || question) openSettings(question?.id);
  if (process.argv.includes('--preview-note')) setTimeout(previewNote, 1500);
  if (process.argv.includes('--preview-motion')) openMotionPreview();
  if (process.argv.includes('--preview-growth')) openGrowthPreview();
  if (smoke)
    setTimeout(
      () =>
        require('./smoke-test.cjs')({
          app,
          getFlowerWin: () => runtime(state.activeFlowerId)?.win,
          openSettings,
          getSettings: () => settingsWin,
        }),
      500,
    );
  app.on('activate', () => openSettings());
});
app.on('before-quit', () => {
  plantLibrary?.dispose();
  app.quitting = true;
  tick();
  globalShortcut.unregisterAll();
});
app.on('window-all-closed', () => {});
ipcMain.on?.('plant-library:catalog', (event) => {
  const senderURL = event.senderFrame?.url || event.sender.getURL();
  const { pathToFileURL } = require('node:url');
  const rendererRoot = pathToFileURL(path.join(__dirname, '../renderer') + path.sep).href;
  event.returnValue = senderURL.startsWith(rendererRoot)
    ? libraryRuntime?.rendererCatalog || null
    : null;
});
ipcMain.handle('bloom', async (e, action, data) => {
  // Renderer teardown may send its final visibility/drag messages after a
  // sibling window is gone. Never inspect a destroyed native window.
  if (app.quitting) return;
  const sender = [...flowers].find(
      ([, rt]) => !rt.win.isDestroyed() && rt.win.webContents.id === e.sender.id,
    ),
    fromSettings =
      settingsWin && !settingsWin.isDestroyed() && e.sender.id === settingsWin.webContents.id;
  if (!sender && !fromSettings) throw Error('Invalid sender');
  const id = sender?.[0] || state.activeFlowerId,
    r = record(id),
    rt = flowers.get(id);
  if (action === 'state') return payload(id, fromSettings);
  if (action.startsWith('library-')) {
    if (!fromSettings || !plantLibrary) throw Error('请在设置中管理植物库。');
    if (action === 'library-check') return plantLibrary.check();
    if (action === 'library-auto-check') {
      if (typeof data?.enabled !== 'boolean') throw Error('无效的植物库设置。');
      return plantLibrary.setAutoCheck(data.enabled);
    }
    if (action === 'library-defer') return plantLibrary.defer();
    if (action === 'library-download') return plantLibrary.download({ version: data?.version });
    throw Error('未知植物库操作。');
  }
  if (action === 'desktop-ready') {
    if (!sender || !Number.isInteger(data?.version) || data.version !== rt.paintVersion) return;
    rt.ready = true;
    rt.paintedVersion = data.version;
    geometry(id);
    for (const waiter of rt.paintWaiters) if (waiter.version <= data.version) waiter.finish();
    save();
    send();
    return true;
  }
  if (action === 'plant-bounds' || action === 'root-bounds') {
    if (!sender || !validShape(data)) return;
    const desktop = desktopRecord(id);
    desktop[action === 'root-bounds' ? 'rootBounds' : 'flowerBounds'] = data;
    if (!rt.dragging) {
      if (action === 'plant-bounds') rt.win.setBounds(boundsSafe(rt.win.getBounds(), r));
      desktop.position = rt.win.getBounds();
      save();
    }
    return;
  }
  if (action === 'hover') {
    if (sender && !rt.dragging) {
      const settings = effectiveSettings(id);
      setIgnore(rt, settings.pass || settings.transparency === 100 || !data);
    }
    return;
  }
  if (action === 'menu' || action === 'settings') {
    const requested =
      typeof data?.flowerId === 'string' ? data.flowerId : sender ? firstShownMember(id) || id : id;
    if (sender && !(cluster(id)?.memberIds || [id]).includes(requested))
      throw Error('这株花不在当前合栽中。');
    if (action === 'menu') menu(requested);
    else openSettings(requested);
    return;
  }
  if (action === 'visibility') {
    if (sender && process.platform === 'darwin') {
      tick();
      rt.occluded = !data;
    }
    return;
  }
  if (action === 'drag-start') {
    const settings = effectiveSettings(id);
    if (!sender || settings.pass || !desktopShown(id) || settings.transparency === 100) return;
    showMergeHint(id, null);
    rt.dragging = true;
    const p = screen.getCursorScreenPoint(),
      b = rt.win.getBounds();
    rt.dragOffset = { x: p.x - b.x, y: p.y - b.y };
    setIgnore(rt, false);
    return;
  }
  if (action === 'drag') {
    if (sender && rt.dragging) {
      const p = screen.getCursorScreenPoint();
      rt.win.setPosition(p.x - rt.dragOffset.x, p.y - rt.dragOffset.y);
      showMergeHint(id, mergeCandidate(id));
    }
    return;
  }
  if (action === 'drag-end' || action === 'drag-cancel') {
    if (sender) finishDrag(id, action === 'drag-cancel');
    return;
  }
  if (!fromSettings) throw Error('This action requires the settings window');
  if (action === 'settings-ready') {
    settingsReady = true;
    if (settingsNavigation) {
      settingsWin.webContents.send('settings-opened', settingsNavigation);
      settingsNavigation = null;
    }
    focusWindow(settingsWin);
    return true;
  }
  if (action === 'settings-layout') return settingsLayout.fit(settingsWin, data);
  if (action === 'select-flower') {
    state = selectFlower(state, data);
    save();
    send();
    return payload(state.activeFlowerId, true);
  }
  if (action === 'rename-flower') state = renameFlower(state, data);
  if (action === 'plant') {
    tick();
    state = addFlower(state, data);
    syncWindows();
  }
  if (action === 'plant-display') await changePlantDisplay(data);
  if (action === 'settings-save') {
    const targetId = settingsRecord(state, data).id,
      values = data && typeof data === 'object' ? data : {},
      clusterId = cluster(targetId)?.id || null;
    if (Object.hasOwn(values, 'clusterId') && values.clusterId !== clusterId)
      throw Error('合栽已经变化，请重新调整设置。');
    tick();
    // Older renderers still submit hidden as a preference. Keep their request
    // compatible, but enforce the same lifecycle and capacity rules before
    // applying any of its other settings.
    const changesDisplay = typeof values.hidden === 'boolean',
      displayChange = changesDisplay
        ? beginPlantDisplay({ flowerId: targetId, clusterId, shown: !values.hidden })
        : null;
    const target = record(targetId),
      group = cluster(targetId),
      preferences = Object.fromEntries(Object.entries(values).filter(([key]) => key !== 'hidden'));
    if (group) {
      applyPlantSettings(
        group.settings,
        Object.fromEntries(
          Object.entries(preferences).filter(([key]) => SHARED_SETTINGS.includes(key)),
        ),
      );
      applyPlantSettings(
        target.settings,
        Object.fromEntries(
          Object.entries(preferences).filter(([key]) => !SHARED_SETTINGS.includes(key)),
        ),
      );
    } else applyPlantSettings(target.settings, preferences);
    if (!Object.hasOwn(values, 'flowerId') && typeof values.login === 'boolean')
      app.setLoginItemSettings({ openAtLogin: values.login });
    if (displayChange) await finishPlantDisplay(displayChange);
    else geometry(target.id);
    const settings = effectiveSettings(target.id);
    setIgnore(runtime(target.id), settings.pass || settings.transparency === 100);
  }
  if (action === 'cluster-spacing') {
    const next = setClusterSpacing(state, data?.flowerId, data?.clusterId, data?.spacing),
      previous = runtime(data.flowerId)?.win.getBounds() || cluster(data.flowerId)?.position;
    state = next;
    const group = cluster(data.flowerId),
      dimensions = clusterDimensions(group.settings.size, group.memberIds.length, group.spacing);
    if (previous)
      group.position = {
        ...previous,
        ...dimensions,
        // Keep one integer center: repeatedly rounding half-pixel width
        // differences would otherwise walk the group sideways while sliding.
        x: previous.x + Math.floor(previous.width / 2) - Math.floor(dimensions.width / 2),
      };
    geometry(data.flowerId);
  }
  if (action === 'cluster-swap') state = swapClusterMembers(state, data);
  if (action === 'split-cluster') {
    const target = settingsRecord(state, data),
      group = cluster(target.id);
    if (!group || data?.clusterId !== group.id) throw Error('合栽已经变化，请重新选择。');
    const availability = splitAvailability(state, target.id, data.all === true);
    if (!availability.allowed) throw Error(availability.reason);
    tick();
    showMergeHint(target.id, null);
    state = splitCluster(state, target.id, data.all === true);
    placeSeparated(group);
    syncWindows();
  }
  if (action === 'app-settings-save' && typeof data?.login === 'boolean')
    app.setLoginItemSettings({ openAtLogin: data.login });
  if (action === 'vacation') {
    const target = settingsRecord(state, data),
      date = data && typeof data === 'object' ? data.date : data;
    tick();
    setVacation(target.settings, date, Date.now());
  }
  if (action === 'clock') {
    if (!r?.clockQuestion) return payload(state.activeFlowerId, true);
    const now = Date.now();
    if (data === 'elapsed') {
      if (now < r.flower.checked)
        throw Error('电脑时间早于上次记录，请选择「电脑时间有误，保留状态」。');
      advanceFlowerRecord(state, r, now, false, r.settings);
    } else resetDisplayClock(r, now);
    r.clockQuestion = false;
    lastTick = now;
  }
  if (action === 'export') {
    const result = await dialog.showSaveDialog(settingsWin, {
      defaultPath: '一小株存档.json',
      filters: [{ name: '存档', extensions: ['json'] }],
    });
    if (!result.canceled) fs.writeFileSync(result.filePath, JSON.stringify(state, null, 2));
    return !result.canceled;
  }
  if (action === 'card') {
    const explicit =
      data && typeof data === 'object' && !Array.isArray(data) && Object.hasOwn(data, 'flowerId');
    const target = explicit ? settingsRecord(state, data) : r,
      image = typeof data === 'string' ? data : data?.image;
    if (!target) return false;
    if (
      typeof image !== 'string' ||
      !image.startsWith('data:image/png;base64,') ||
      image.length > 15000000
    )
      throw Error('无效图片');
    const name =
      String(target.flower.name || species[target.flower.kind]?.name || '一小株')
        // Windows filenames also forbid ASCII control characters.
        // eslint-disable-next-line no-control-regex
        .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_')
        .replace(/[. ]+$/, '') || '一小株';
    const result = await dialog.showSaveDialog(settingsWin, {
      defaultPath: name + '-生长记录.png',
      filters: [{ name: '图片', extensions: ['png'] }],
    });
    if (result.canceled) return false;
    fs.writeFileSync(result.filePath, Buffer.from(image.split(',')[1], 'base64'));
    return true;
  }
  if (action === 'farewell') {
    throw Error('不再支持手动移除植物，请使用桌面显示设置。');
  }
  save();
  send();
  return payload(state.activeFlowerId, true);
});
