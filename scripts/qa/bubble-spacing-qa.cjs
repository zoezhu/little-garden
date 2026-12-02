const { qaDirectory } = require('../lib/release-paths.cjs');
// Production HTML, renderer and preload with isolated fixture IPC. Offscreen
// Chromium paints supply screenshots without opening or changing the live app.
// electron scripts/qa/bubble-spacing-qa.cjs [--archive=/absolute/app.asar]
const { app, BrowserWindow, ipcMain } = require('electron');
const fs = require('node:fs'),
  path = require('node:path'),
  os = require('node:os'),
  assert = require('node:assert/strict');
const root = path.join(__dirname, '../..'),
  archive = process.argv.find((arg) => arg.startsWith('--archive='));
const sourceRoot = archive ? path.resolve(archive.slice(10)) : root,
  out = qaDirectory(root, 'bubble-spacing' + (archive ? '-packaged' : ''));
const { singleDimensions } = require(path.join(sourceRoot, 'src/shared/planting-geometry.js'));
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'bloom-bubble-spacing-qa-'));
const catalog = JSON.parse(
  fs.readFileSync(path.join(sourceRoot, 'src/data/bubble-copy.json'), 'utf8'),
);
const checks = [],
  errors = [],
  now = Date.now();
let win,
  paintVersion = 0,
  lastPaint;
let state = {
  flower: {
    kind: 'sunflower',
    name: '小葵',
    planted: now - 86400000,
    checked: now,
    lastSeen: now,
    growth: 86400000,
    wilt: 0,
    dead: false,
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
};
app.setPath('userData', profile);
app.commandLine.appendSwitch('disable-renderer-backgrounding');
fs.writeFileSync(path.join(profile, 'garden.json'), JSON.stringify({ qa: true, state }));
const fixtureSave = fs.readFileSync(path.join(profile, 'garden.json'), 'utf8');
ipcMain.handle('bloom', (event, action) => {
  assert.equal(event.sender.id, win.webContents.id);
  if (action === 'state') return state;
  if (['plant-bounds', 'hover', 'visibility'].includes(action)) return;
  throw Error('Unexpected QA IPC ' + action);
});
app.on('web-contents-created', (_event, wc) =>
  wc.on('console-message', (event) => {
    if (event.level === 'error' || event.level === 3) errors.push(event.message);
  }),
);
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const run = (script) => win.webContents.executeJavaScript(script);
async function until(fn, label, timeout = 20000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    const result = await fn();
    if (result) return result;
    await delay(20);
  }
  throw Error(label + ' timed out');
}
const settled = () =>
  run('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))');
const read = () =>
  run(`(()=>{const note=document.querySelector('#note'),name=document.querySelector('#note-name'),text=document.querySelector('#note-text'),style=getComputedStyle(note),range=document.createRange();
 const target=text.hidden?name:text;range.selectNodeContents(target);const lines=[...range.getClientRects()].filter(rect=>rect.width>0).map(rect=>rect.toJSON());
 return {shown:note.classList.contains('shown'),intro:note.classList.contains('introducing'),name:name.textContent,text:text.textContent,textHidden:text.hidden,nameHidden:name.hidden,
 box:note.getBoundingClientRect().toJSON(),nameBox:name.getBoundingClientRect().toJSON(),nameScroll:name.scrollWidth,nameClient:name.clientWidth,nameOverflow:getComputedStyle(name).textOverflow,
 lines,paddingLeft:parseFloat(style.paddingLeft),paddingRight:parseFloat(style.paddingRight),scrollWidth:note.scrollWidth,clientWidth:note.clientWidth,scrollHeight:note.scrollHeight,clientHeight:note.clientHeight,
 textScroll:text.scrollWidth,textClient:text.clientWidth,width:innerWidth,height:innerHeight};})()`);
function verify(note, label, { intro = false, longName = false } = {}) {
  assert.ok(note.shown, label + ' visible');
  assert.equal(note.intro, intro, label + ' phase');
  assert.equal(note.textHidden, intro);
  assert.equal(note.paddingLeft, note.paddingRight, label + ' CSS padding remains symmetric');
  assert.equal(note.paddingLeft, intro ? 11 : 13);
  assert.ok(
    note.box.x >= 0 &&
      note.box.y >= 0 &&
      note.box.right <= note.width + 0.5 &&
      note.box.bottom <= note.height + 0.5,
    label + ' fits viewport',
  );
  assert.ok(note.box.width <= note.width - 16 + 0.5, label + ' respects existing maximum width');
  assert.ok(
    note.scrollWidth <= note.clientWidth + 1 && note.scrollHeight <= note.clientHeight + 1,
    label + ' container does not overflow',
  );
  if (!intro) assert.ok(note.textScroll <= note.textClient + 1, label + ' body does not clip');
  assert.ok(note.lines.length, label + ' has visible text lines');
  const longest = note.lines.reduce((a, b) => (a.width > b.width ? a : b)),
    left = longest.left - note.box.left,
    right = note.box.right - longest.right;
  if (!(intro && longName)) {
    assert.ok(
      Math.abs(left - right) <= 1,
      label +
        ' longest line must have equal visual side space: ' +
        JSON.stringify({ left, right, lines: note.lines, box: note.box }),
    );
    for (const line of note.lines)
      assert.ok(
        line.left >= note.box.left &&
          line.right <= note.box.right + 0.5 &&
          line.top >= note.box.top &&
          line.bottom <= note.box.bottom + 0.5,
        label + ' text remains inside bubble',
      );
  }
  if (longName) {
    assert.equal(note.nameOverflow, 'ellipsis');
    assert.ok(
      note.nameBox.right <= note.box.right && note.nameBox.left >= note.box.left,
      label + ' long name stays in bubble',
    );
  }
  const result = {
    label,
    width: note.width,
    bubbleWidth: note.box.width,
    bubbleHeight: note.box.height,
    lineCount: note.lines.length,
    left,
    right,
    sideDifference: Math.abs(left - right),
    nameEllipsized: note.nameScroll > note.nameClient,
  };
  checks.push(result);
  console.log(
    'PASS ' +
      label +
      (intro && longName
        ? ' (name ellipsis)'
        : ' (side difference ' + result.sideDifference.toFixed(3) + ' px)'),
  );
  return result;
}
async function capture(name) {
  await settled();
  await delay(100);
  const version = paintVersion;
  win.webContents.invalidate();
  await until(() => paintVersion > version, 'offscreen paint');
  assert.ok(lastPaint && !lastPaint.isEmpty());
  fs.writeFileSync(path.join(out, name), lastPaint.toPNG());
}
async function dismiss() {
  win.webContents.send('state', { ...state, visible: false });
  await until(async () => !(await read()).shown, 'dismiss');
  win.webContents.send('state', state);
  await settled();
}
async function show(text, label) {
  win.webContents.send('note', text);
  await until(async () => {
    const note = await read();
    return note.shown && !note.intro && note.text === text;
  }, label);
  await settled();
  return verify(await read(), label);
}
async function click() {
  const point = await run(
    `(()=>{const c=document.querySelector('#plant'),r=c.getBoundingClientRect(),p=c.getContext('2d').getImageData(0,0,c.width,c.height).data;for(let y=30;y<c.height-5;y++)for(let x=5;x<c.width-5;x++)if(p[(y*c.width+x)*4+3]>240){const px=Math.round(r.left+x*r.width/c.width),py=Math.round(r.top+y*r.height/c.height),sx=Math.floor((px-r.left)*c.width/r.width),sy=Math.floor((py-r.top)*c.height/r.height);if(p[(sy*c.width+sx)*4+3]>240)return{x:px,y:py};}return null;})()`,
  );
  assert.ok(point, 'painted clickable flower');
  await run(
    `document.querySelector('#plant').dispatchEvent(new MouseEvent('dblclick',{bubbles:true,button:0,clientX:${point.x},clientY:${point.y}}))`,
  );
}
async function greeting(label, longName = false) {
  await click();
  verify(await read(), label + ' name', { intro: true, longName });
  await until(
    async () => {
      const note = await read();
      return note.shown && !note.intro && !note.textHidden;
    },
    label + ' body',
    3000,
  );
  await settled();
  verify(await read(), label + ' body', { longName });
}
async function resize(size) {
  state = { ...state, settings: { ...state.settings, size } };
  const { width, height } = singleDimensions(size);
  win.setSize(width, height);
  await until(async () => (await read()).width === width, 'resize ' + size);
  await settled();
}
app.whenReady().then(async () => {
  fs.mkdirSync(out, { recursive: true });
  let failed = false;
  const watchdog = setTimeout(() => {
    console.error('Spacing QA timed out');
    app.exit(1);
  }, 90000);
  try {
    win = new BrowserWindow({
      ...singleDimensions(state.settings.size),
      frame: false,
      show: false,
      transparent: true,
      resizable: true,
      webPreferences: {
        preload: path.join(sourceRoot, 'src/main/preload.cjs'),
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        backgroundThrottling: false,
        offscreen: true,
      },
    });
    win.webContents.setFrameRate(30);
    win.webContents.on('paint', (_event, _rect, image) => {
      paintVersion++;
      lastPaint = image;
    });
    await win.loadFile(path.join(sourceRoot, 'src/renderer/desktop/desktop-flower.html'));
    await until(
      () =>
        run(
          "!!document.querySelector('#plant').getContext('2d').getImageData(0,0,560,720).data.some((value,index)=>index%4===3&&value>240)",
        ),
      'painted flower',
    );
    for (const size of [160, 220, 280]) {
      await resize(size);
      await dismiss();
      await show('让我看看，是谁点了我。', size + ' screenshot sentence');
      await capture(size + '-screenshot-sentence.png');
      await show(catalog.sunflower.ended, size + ' long sentence');
      await show('嗨。', size + ' short sentence');
      await show('先伸伸叶子。\n慢慢来，今天长一点点。', size + ' explicit line break');
      await show(catalog.sunflower.daily[1], size + ' automatic reminder');
      state = {
        ...state,
        flower: { ...state.flower, name: '小葵', planted: state.flower.planted + 1 },
      };
      win.webContents.send('state', state);
      await settled();
      await greeting(size + ' short-name greeting');
      await dismiss();
      state = {
        ...state,
        flower: {
          ...state.flower,
          name: '这是一株名字稍微有一点点长的小向日葵',
          planted: state.flower.planted + 1,
        },
      };
      win.webContents.send('state', state);
      await settled();
      await greeting(size + ' long-name greeting', true);
      await capture(size + '-long-name.png');
      await dismiss();
    }
    await show(catalog.sunflower.ended, '280 before shrinking');
    for (const size of [160, 280, 220, 160]) {
      await resize(size);
      const note = await read();
      assert.equal(note.text, catalog.sunflower.ended);
      verify(note, size + ' same message after resize');
    }
    await show('好。', '160 changed to short after resizing');
    assert.equal(errors.length, 0, errors.join('\n'));
    assert.equal(fs.readFileSync(path.join(profile, 'garden.json'), 'utf8'), fixtureSave);
    fs.writeFileSync(
      path.join(out, 'report.json'),
      JSON.stringify({ sourceRoot, profile, checks, errors }, null, 2),
    );
    console.log('BUBBLE SPACING QA PASS: ' + checks.length + ' layout checks; ' + out);
  } catch (error) {
    failed = true;
    console.error(error.stack || error);
    fs.writeFileSync(
      path.join(out, 'report.json'),
      JSON.stringify(
        { sourceRoot, profile, checks, errors, failure: String(error.stack || error) },
        null,
        2,
      ),
    );
  } finally {
    clearTimeout(watchdog);
    app.exit(failed ? 1 : 0);
  }
});
