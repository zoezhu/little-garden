const { qaDirectory } = require('../lib/release-paths.cjs');
// Real production renderers, preload IPC and preview DOM with a private fixture.
// No production main process, live garden or login settings touched.
// electron scripts/qa/bubble-copy-qa.cjs [--archive=/absolute/app.asar]
const { app, BrowserWindow, ipcMain } = require('electron');
const fs = require('node:fs'),
  path = require('node:path'),
  os = require('node:os'),
  assert = require('node:assert/strict');
const root = path.join(__dirname, '../..'),
  argument = process.argv.find((value) => value.startsWith('--archive='));
const sourceRoot = argument ? path.resolve(argument.slice(10)) : root;
const out = qaDirectory(root, 'bubble-copy' + (argument ? '-packaged' : ''));
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'bloom-bubble-copy-qa-'));
const savePath = path.join(profile, 'garden.json'),
  DAY = 86400000,
  now = Date.now();
const catalog = JSON.parse(
  fs.readFileSync(path.join(sourceRoot, 'src/data/bubble-copy.json'), 'utf8'),
);
const species = JSON.parse(fs.readFileSync(path.join(sourceRoot, 'src/data/species.json'), 'utf8'));
const { reminderText } = require(path.join(sourceRoot, 'src/domain/reminder-copy.cjs'));
const { MAX_FLOWERS } = require(path.join(sourceRoot, 'src/domain/garden.cjs'));
const { singleDimensions } = require(path.join(sourceRoot, 'src/shared/planting-geometry.js'));
const smallest = singleDimensions(160);
const actions = ['wave', 'nod', 'peek'],
  stages = ['seedling', 'bud', 'bloom'];
const fixtures = new Map(),
  checks = [],
  errors = [],
  desktopNotes = [],
  previewNotes = [];
let longest = null;
app.setPath('userData', profile);
app.commandLine.appendSwitch('disable-renderer-backgrounding');
fs.writeFileSync(savePath, JSON.stringify({ qa: true, flowers: [], sourceRoot }));
const initialSave = fs.readFileSync(savePath, 'utf8');
app.on('web-contents-created', (_event, wc) =>
  wc.on('console-message', (event) => {
    if (event.level === 'error' || event.level === 3) errors.push(event.message);
  }),
);
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const run = (win, script) => win.webContents.executeJavaScript(script);
async function until(fn, label, timeout = 25000) {
  const started = Date.now();
  while (Date.now() - started < timeout) {
    const result = await fn();
    if (result) return result;
    await delay(20);
  }
  throw Error(label + ' timed out');
}
function pass(label, data) {
  checks.push({ label, pass: true, data });
  console.log('PASS ' + label);
}
function stateFor(kind, mode) {
  return {
    flower: {
      kind: kind.id,
      name: mode === 'healthy' ? '一二三四五六七八九十甲乙' : mode === 'ended' ? '测试旧株' : '',
      planted: now - DAY,
      checked: now,
      lastSeen: now,
      growth: DAY,
      wilt: mode === 'recovering' ? 0.4 : 0,
      dead: mode === 'ended',
      together: 0,
      bloomed: null,
    },
    settings: {
      pot: 'soil',
      size: 160,
      top: false,
      pass: false,
      hidden: false,
      reminders: 0,
      quietStart: 22,
      quietEnd: 9,
    },
    visible: true,
    clockQuestion: false,
    activeFlowerId: 'qa-' + mode,
    flowers: [],
    maxFlowers: MAX_FLOWERS,
    canPlant: true,
  };
}
ipcMain.handle('bloom', (event, action) => {
  const state = fixtures.get(event.sender.id);
  if (!state) throw Error('Unrecognized QA renderer');
  if (action === 'state') return state;
  if (['plant-bounds', 'hover', 'visibility'].includes(action)) return;
  throw Error('QA did not authorize IPC action ' + action);
});
async function createFlower(kind, mode) {
  const win = new BrowserWindow({
    ...smallest,
    frame: false,
    show: false,
    transparent: true,
    resizable: false,
    webPreferences: {
      preload: path.join(sourceRoot, 'src/main/preload.cjs'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
    },
  });
  fixtures.set(win.webContents.id, stateFor(kind, mode));
  await win.loadFile(path.join(sourceRoot, 'src/renderer/desktop/desktop-flower.html'));
  await painted(win);
  return win;
}
async function resetFlower(win, kind, mode) {
  fixtures.set(win.webContents.id, stateFor(kind, mode));
  await win.loadFile(path.join(sourceRoot, 'src/renderer/desktop/desktop-flower.html'));
  await painted(win);
}
const hitScript = `(()=>{const c=document.querySelector('#plant');if(!c)return null;const r=c.getBoundingClientRect(),p=c.getContext('2d').getImageData(0,0,c.width,c.height).data;
 for(let y=35;y<c.height-5;y++)for(let x=5;x<c.width-5;x++)if(p[(y*c.width+x)*4+3]>240){
  const px=Math.round(r.left+x*r.width/c.width),py=Math.round(r.top+y*r.height/c.height),sx=Math.floor((px-r.left)*c.width/r.width),sy=Math.floor((py-r.top)*c.height/r.height);
  if(p[(sy*c.width+sx)*4+3]>240)return{x:px,y:py};
 }return null;})()`;
async function painted(win) {
  await until(
    async () => !win.webContents.isLoadingMainFrame() && (await run(win, hitScript)),
    'painted desktop flower',
  );
}
const noteState = (win) =>
  run(
    win,
    `(()=>{const note=document.querySelector('#note'),name=document.querySelector('#note-name'),text=document.querySelector('#note-text'),range=document.createRange();range.selectNodeContents(text);
 return {shown:note.classList.contains('shown'),intro:note.classList.contains('introducing'),name:name.textContent,nameHidden:name.hidden,text:text.textContent,textHidden:text.hidden,
 box:note.getBoundingClientRect().toJSON(),lines:Array.from(range.getClientRects(),rect=>rect.toJSON()),scrollWidth:note.scrollWidth,clientWidth:note.clientWidth,scrollHeight:note.scrollHeight,clientHeight:note.clientHeight,
 textScrollWidth:text.scrollWidth,textClientWidth:text.clientWidth,width:innerWidth,height:innerHeight};})()`,
  );
async function clickGreeting(win, kind, mode, turn, expected) {
  const point = await until(() => run(win, hitScript), 'clickable flower');
  await run(
    win,
    `document.querySelector('#plant').dispatchEvent(new MouseEvent('dblclick',{bubbles:true,button:0,clientX:${point.x},clientY:${point.y}}))`,
  );
  const intro = await noteState(win);
  assert.ok(intro.shown && intro.intro && intro.textHidden, kind.id + ' ' + mode + ' name first');
  const name = fixtures.get(win.webContents.id).flower.name || kind.name;
  assert.equal(intro.name, name);
  const note = await until(
    async () => {
      const current = await noteState(win);
      return current.shown && !current.intro && !current.textHidden ? current : null;
    },
    'greeting text',
    3000,
  );
  assert.equal(note.name, name);
  assert.equal(note.nameHidden, false);
  assert.equal(note.text, expected, kind.id + ' ' + mode + ' ' + turn);
  await inspectNote(win, { kind: kind.id, mode, turn, expected }, note);
}
async function inspectNote(win, record, note) {
  const label = record.kind + ' ' + record.mode + ' ' + record.turn;
  assert.equal(note.width, smallest.width, label + ' uses smallest desktop window');
  assert.equal(note.height, smallest.height);
  assert.ok(
    note.box.x >= 0 &&
      note.box.y >= 0 &&
      note.box.right <= smallest.width + 0.5 &&
      note.box.bottom <= smallest.height + 0.5,
    label + ' fits viewport',
  );
  assert.ok(
    note.scrollWidth <= note.clientWidth + 1 && note.scrollHeight <= note.clientHeight + 1,
    label + ' has no internal clipping',
  );
  assert.ok(note.textScrollWidth <= note.textClientWidth + 1, label + ' wraps text');
  for (const line of note.lines)
    assert.ok(
      line.x >= note.box.x &&
        line.right <= note.box.right + 0.5 &&
        line.y >= note.box.y &&
        line.bottom <= note.box.bottom + 0.5,
      label + ' shows every text line',
    );
  const result = { ...record, height: note.box.height, lineCount: note.lines.length };
  desktopNotes.push(result);
  if (!longest || result.height > longest.height) {
    const file = 'bubble-' + record.kind + '-' + record.mode + '-' + record.turn + '.png';
    longest = { ...result, file };
    await run(
      win,
      'new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))',
    );
    await delay(180);
    fs.writeFileSync(path.join(out, file), (await win.webContents.capturePage()).toPNG());
  }
}
async function dismissGreeting(win) {
  const state = fixtures.get(win.webContents.id);
  win.webContents.send('state', { ...state, visible: false });
  await until(async () => !(await noteState(win)).shown, 'dismiss greeting');
  win.webContents.send('state', state);
  await delay(25);
}
async function passiveNote(win, kind, mode, turn, text) {
  win.webContents.send('note', text);
  const note = await until(async () => {
    const current = await noteState(win);
    return current.shown && current.text === text ? current : null;
  }, 'passive copy');
  assert.equal(note.nameHidden, true);
  await inspectNote(win, { kind: kind.id, mode, turn, expected: text }, note);
}
function checkNoBatteryFeature() {
  const forbidden =
    /readBatteryPercent|batteryPercent|isOnBatteryPower|navigator\.getBattery|Win32_Battery|IOPSCopy|power-context|low-battery|电量|充电|电池/;
  function files(directory) {
    return fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
      const file = path.join(directory, entry.name);
      return entry.isDirectory()
        ? files(file)
        : /\.(?:js|cjs|json|html|css|ps1|swift)$/.test(entry.name)
          ? [file]
          : [];
    });
  }
  const scanned = files(path.join(sourceRoot, 'src')),
    failures = [];
  for (const file of scanned) {
    const content = fs.readFileSync(file, 'utf8'),
      match = content.match(forbidden);
    if (match) failures.push({ file, match: match[0] });
  }
  assert.deepEqual(
    failures,
    [],
    'Production code must not retain battery-reading APIs or battery copy',
  );
  for (const kind of species)
    assert.equal(catalog[kind.id].power, undefined, kind.id + ' battery copy removed');
  pass('生产代码与文案已移除电量读取和电量提示', { sourceFiles: scanned.length });
}
async function checkDesktop(windows, kind) {
  const copy = catalog[kind.id];
  await Promise.all([
    (async () => {
      const win = windows.healthy;
      for (let turn = 0; turn < 9; turn++)
        await clickGreeting(
          win,
          kind,
          'healthy',
          turn,
          copy.greeting[actions[turn % 3]][Math.floor(turn / 3)],
        );
      await dismissGreeting(win);
      for (let turn = 0; turn < 2; turn++) {
        const text = reminderText(kind.id, { random: () => (turn ? 0.999 : 0) });
        assert.equal(text, copy.daily[turn]);
        await passiveNote(win, kind, 'daily', turn, text);
      }
    })(),
    (async () => {
      for (let turn = 0; turn < 3; turn++)
        await clickGreeting(
          windows.recovering,
          kind,
          'recovering',
          turn,
          copy.recovering[actions[turn]],
        );
    })(),
    clickGreeting(windows.ended, kind, 'ended', 0, copy.ended),
  ]);
  pass(kind.name + '：9 条主动回应、3 条恢复回应、结束文字和 2 条日常均走真实气泡路径');
}
async function checkPreview(win) {
  await run(win, 'window.organicPreview.ready');
  for (const kind of species) {
    const actual = await run(
      win,
      `(()=>{window.organicPreview.setSpecies(${JSON.stringify(kind.id)});window.organicPreview.setGesture(-1,{speaking:true});return [...document.querySelectorAll('#gallery .plant-card')].map(card=>({species:card.querySelector('.plant-name').textContent,text:card.querySelector('.note').textContent}));})()`,
    );
    assert.equal(actual.length, 3);
    for (let index = 0; index < 3; index++) {
      assert.equal(actual[index].species, kind.name);
      assert.equal(actual[index].text, catalog[kind.id].preview[stages[index]]);
      previewNotes.push({ kind: kind.id, stage: stages[index], text: actual[index].text });
    }
  }
  await run(
    win,
    "window.organicPreview.setSpecies('sunflower');window.organicPreview.setGesture(-1,{speaking:true})",
  );
  await delay(100);
  fs.writeFileSync(
    path.join(out, '02-preview-copy.png'),
    (await win.webContents.capturePage()).toPNG(),
  );
  pass(`${species.length} 个品种 × 三阶段的预览文字与实际 DOM 一致`);
}
app.whenReady().then(async () => {
  fs.mkdirSync(out, { recursive: true });
  let failed = false;
  const watchdog = setTimeout(() => {
    console.error('Bubble copy QA timed out');
    app.exit(1);
  }, 180000);
  try {
    assert.ok(species.length > 0);
    assert.deepEqual(Object.keys(catalog).sort(), species.map((kind) => kind.id).sort());
    checkNoBatteryFeature();
    const windows = {};
    for (const mode of ['healthy', 'recovering', 'ended'])
      windows[mode] = await createFlower(species[0], mode);
    const exported = await run(
      windows.healthy,
      "import('../../data/bubble-copy.js').then(module=>module.bubbleCopyById)",
    );
    assert.deepEqual(exported, catalog);
    for (let index = 0; index < species.length; index++) {
      const kind = species[index];
      if (index)
        await Promise.all(
          Object.entries(windows).map(([mode, win]) => resetFlower(win, kind, mode)),
        );
      await checkDesktop(windows, kind);
    }
    const preview = new BrowserWindow({
      width: 1080,
      height: 710,
      show: false,
      backgroundColor: '#f7f5ee',
      webPreferences: {
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        backgroundThrottling: false,
      },
    });
    await preview.loadFile(path.join(sourceRoot, 'src/renderer/previews/plant-motion.html'));
    await checkPreview(preview);
    assert.equal(desktopNotes.length, species.length * 15);
    assert.equal(previewNotes.length, species.length * stages.length);
    assert.equal(errors.length, 0, errors.join('\n'));
    assert.equal(fs.readFileSync(savePath, 'utf8'), initialSave, 'QA fixture remains untouched');
    if (longest)
      fs.copyFileSync(
        path.join(out, longest.file),
        path.join(out, '01-longest-desktop-bubble.png'),
      );
    pass(
      `${desktopNotes.length + previewNotes.length} 条文案均已覆盖，最小 ${smallest.width} px 窗口气泡无裁切、无溢出，临时存档未修改`,
      {
        desktop: desktopNotes.length,
        preview: previewNotes.length,
        longest,
      },
    );
    fs.writeFileSync(
      path.join(out, 'report.json'),
      JSON.stringify(
        { sourceRoot, profile, checks, desktopNotes, previewNotes, longest, errors },
        null,
        2,
      ),
    );
    console.log(
      'BUBBLE COPY QA PASS: ' +
        checks.length +
        ' checks, ' +
        (desktopNotes.length + previewNotes.length) +
        ' copy entries; ' +
        out,
    );
  } catch (error) {
    failed = true;
    console.error(error.stack || error);
    fs.writeFileSync(
      path.join(out, 'report.json'),
      JSON.stringify(
        {
          sourceRoot,
          profile,
          checks,
          desktopNotes,
          previewNotes,
          longest,
          errors,
          failure: String(error.stack || error),
        },
        null,
        2,
      ),
    );
  } finally {
    clearTimeout(watchdog);
    app.exit(failed ? 1 : 0);
  }
});
