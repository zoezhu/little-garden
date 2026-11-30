const { qaDirectory } = require('../lib/release-paths.cjs');
// Production main/renderer with a disposable garden. Never uses the live save.
// electron scripts/qa/plant-greeting-qa.cjs [--archive=/absolute/app.asar]
const electron = require('electron'),
  { app, BrowserWindow } = electron;
const fs = require('node:fs'),
  path = require('node:path'),
  os = require('node:os'),
  assert = require('node:assert/strict'),
  Module = require('node:module');
const root = path.join(__dirname, '../..'),
  argument = process.argv.find((a) => a.startsWith('--archive='));
const sourceRoot = argument ? path.resolve(argument.slice(10)) : root;
const out = qaDirectory(root, 'plant-greeting' + (argument ? '-packaged' : ''));
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'bloom-plant-greeting-qa-')),
  savePath = path.join(profile, 'garden.json');
const DAY = 86400000,
  now = Date.now(),
  checks = [],
  errors = [];
app.setPath('userData', profile);
app.commandLine.appendSwitch('disable-renderer-backgrounding');
const defaults = {
  pot: 'soil',
  size: 160,
  top: true,
  pass: false,
  hidden: false,
  reminders: 0,
  quietStart: 22,
  quietEnd: 9,
  systemContext: false,
};
fs.writeFileSync(
  savePath,
  JSON.stringify({
    version: 2,
    settings: defaults,
    activeFlowerId: 'greeting-0',
    flowers: ['sunflower', 'tulip', 'daisy'].map((kind, i) => ({
      id: 'greeting-' + i,
      flower: {
        kind,
        name: i === 0 ? '小太阳' : i === 1 ? '' : kind,
        planted: now - DAY,
        checked: now,
        lastSeen: now,
        growth: DAY,
        wilt: i === 2 ? 1 : 0,
        dead: i === 2,
        together: 0,
        bloomed: null,
      },
      settings: { ...defaults },
      position: { x: 140 + i * 230, y: 180, width: 160, height: 248 },
      lastNote: now,
      clockQuestion: false,
    })),
  }),
);
app.getLoginItemSettings = () => ({ openAtLogin: false });
app.setLoginItemSettings = () => {
  throw Error('QA must not change login items');
};
const menuCalls = [],
  proxyMenu = new Proxy(electron.Menu, {
    get(target, key) {
      return key === 'buildFromTemplate'
        ? (template) => ({
            popup() {
              menuCalls.push(template.map((item) => item.label));
            },
          })
        : Reflect.get(target, key);
    },
  });
const intercepted = new Proxy(electron, {
    get(target, key) {
      return key === 'Menu' ? proxyMenu : Reflect.get(target, key);
    },
  }),
  originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
  return request === 'electron' ? intercepted : originalLoad.call(this, request, parent, isMain);
};
try {
  require(path.join(sourceRoot, 'src/main/app.cjs'));
} finally {
  Module._load = originalLoad;
}
app.on('web-contents-created', (_e, wc) =>
  wc.on('console-message', (event) => {
    if (event.level === 'error' || event.level === 3) errors.push(event.message);
  }),
);
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const windows = (page) =>
  BrowserWindow.getAllWindows().filter(
    (w) =>
      !w.isDestroyed() &&
      w.webContents
        .getURL()
        .split('?')[0]
        .endsWith('/' + page + '.html'),
  );
const run = (w, script) => w.webContents.executeJavaScript(script);
const call = (w, action, data) =>
  run(w, `window.bloom.call(${JSON.stringify(action)},${JSON.stringify(data)})`);
async function until(fn, label) {
  const start = Date.now();
  while (Date.now() - start < 25000) {
    const result = await fn();
    if (result) return result;
    await delay(40);
  }
  throw Error(label + ' timed out');
}
function pass(label, data) {
  checks.push({ label, pass: true, data });
  console.log('PASS ' + label);
}
const ui = (w) =>
  run(
    w,
    `(()=>{const n=document.querySelector('#note'),name=document.querySelector('#note-name'),text=document.querySelector('#note-text');return {shown:n.classList.contains('shown'),intro:n.classList.contains('introducing'),name:name.textContent,nameHidden:name.hidden,text:text.textContent,textHidden:text.hidden,box:n.getBoundingClientRect().toJSON(),width:innerWidth,height:innerHeight};})()`,
  );
const pixels = (w) => run(w, "document.querySelector('#plant').toDataURL()");
const neutralDifference = (w) =>
  run(
    w,
    `(async()=>{const {paint}=await import('../../rendering/plant-renderer.js'),state=await window.bloom.call('state'),live=document.querySelector('#plant'),c=document.createElement('canvas');c.width=live.width;c.height=live.height;paint(c,state.flower,state.settings.pot);const a=live.getContext('2d').getImageData(0,0,c.width,c.height).data,b=c.getContext('2d').getImageData(0,0,c.width,c.height).data;let changed=0;for(let i=0;i<a.length;i+=4)if(a[i]!==b[i]||a[i+1]!==b[i+1]||a[i+2]!==b[i+2]||a[i+3]!==b[i+3])changed++;return changed;})()`,
  );
async function hit(w) {
  const result = await run(
    w,
    `(()=>{const c=document.querySelector('#plant'),r=c.getBoundingClientRect(),d=c.getContext('2d').getImageData(0,0,c.width,c.height).data;for(let y=50;y<c.height-10;y++)for(let x=10;x<c.width-10;x++){if(d[(y*c.width+x)*4+3]>240){const xx=Math.round(r.left+x*r.width/c.width),yy=Math.round(r.top+y*r.height/c.height),sx=Math.floor((xx-r.left)*c.width/r.width),sy=Math.floor((yy-r.top)*c.height/r.height);if(d[(sy*c.width+sx)*4+3]>240)return{x:xx,y:yy};}}return null;})()`,
  );
  if (!result) throw Error('No hit pixel yet');
  return result;
}
async function doubleClick(w) {
  const p = await hit(w);
  w.setIgnoreMouseEvents(false);
  w.focus();
  w.webContents.sendInputEvent({ type: 'mouseMove', ...p });
  for (const count of [1, 2]) {
    w.webContents.sendInputEvent({ type: 'mouseDown', button: 'left', clickCount: count, ...p });
    w.webContents.sendInputEvent({ type: 'mouseUp', button: 'left', clickCount: count, ...p });
  }
  await delay(50);
  return p;
}
async function synthetic(w, type, extra = {}) {
  const p = await hit(w);
  return run(
    w,
    `document.querySelector('#plant').dispatchEvent(new MouseEvent(${JSON.stringify(type)},{bubbles:true,button:0,clientX:${p.x},clientY:${p.y},${Object.entries(
      extra,
    )
      .map(([k, v]) => k + ':' + JSON.stringify(v))
      .join(',')}}))`,
  );
}
async function capture(w, name) {
  await delay(180);
  fs.writeFileSync(path.join(out, name), (await w.webContents.capturePage()).toPNG());
}
// Sample the same production painter independently of wall-clock playback. This
// catches action aliases, moving ground/pots and failure to return to neutral.
async function inspectInteractionArt(w) {
  const result = await run(
    w,
    `(async()=>{
  const {ready,paint}=await import('../../rendering/plant-renderer.js');await ready;
  const {plantGreeting}=await import('./plant-greeting.js');
  const {speciesList}=await import('../../data/species.js');
  const {bubbleCopyFor}=await import('../../data/bubble-copy.js');
  const {interactionDurationMs}=await import('../../rendering/interaction-motion.js');
  const live=(await window.bloom.call('state')).flower;
  const greetings=Array.from({length:9},(_,turn)=>plantGreeting(live,turn));
  const c=document.createElement('canvas');c.width=280;c.height=360;
  const ctx=c.getContext('2d',{willReadFrequently:true}),sheet=document.createElement('canvas');sheet.width=1120;sheet.height=1200;
  const sc=sheet.getContext('2d');sc.fillStyle='#f7f5ee';sc.fillRect(0,0,sheet.width,sheet.height);
  const rows=speciesList.flatMap(kind=>[
   {kind:kind.id,stage:'seedling',growth:kind.stages[1]*.4*86400000},
   {kind:kind.id,stage:'bud',growth:(kind.stages[1]+kind.days)*.5*86400000},
   {kind:kind.id,stage:'bloom',growth:(kind.days+2)*86400000}
  ]),contacts=['sunflower/seedling','sunflower/bloom','tulip/bloom'],reports=[],diagnostics=[];
  const snap=()=>ctx.getImageData(0,0,c.width,c.height).data;
  function changed(a,b,start=0){let n=0;for(let i=start;i<a.length;i+=4)if(a[i]!==b[i]||a[i+1]!==b[i+1]||a[i+2]!==b[i+2]||a[i+3]!==b[i+3])n++;return n;}
  for(const entry of rows){
   const flower={...live,...entry,wilt:0,dead:false,bloomed:null},key=entry.kind+'/'+entry.stage,row=contacts.indexOf(key);
   for(const pot of row<0?['soil']:['soil','clay']){
    paint(c,flower,pot);const neutral=snap(),neutralPng=c.toDataURL();
    let visibleTop=c.height,visibleBottom=-1;for(let y=0;y<c.height;y++)for(let x=0;x<c.width;x++)if(neutral[(y*c.width+x)*4+3]>20){visibleTop=Math.min(visibleTop,y);visibleBottom=Math.max(visibleBottom,y);}
    // Camera placement varies by species: sample the visible base itself,
    // rather than assuming that soil occupies the canvas's final rows.
    const groundRow=visibleBottom-Math.max(4,Math.floor((visibleBottom-visibleTop+1)*.12)),groundStart=groundRow*c.width*4;
    let groundPixels=0;for(let i=groundStart+3;i<neutral.length;i+=4)if(neutral[i]>20)groundPixels++;
    if(pot==='soil'&&row>=0){sc.fillStyle='#66745c';sc.font='16px sans-serif';sc.fillText(key,12,row*400+24);sc.drawImage(c,0,row*400+38);}
    const poses=[];
    for(const [index,action]of ['wave','nod','peek'].entries()){
     const report={kind:entry.kind,stage:entry.stage,pot,action,duration:interactionDurationMs(action),groundRow,groundPixels,endpointChanges:0,groundChanges:0,movingPixels:0};
     for(const progress of [0,.18,.42,.67,.86,1]){
      paint(c,flower,pot,1,progress,action);const frame=snap();
      if(progress===0||progress===1){const endpointChanges=changed(neutral,frame);report.endpointChanges+=endpointChanges;if(endpointChanges)diagnostics.push({key:key.replace('/','-')+'-'+pot+'-'+action+'-'+progress,neutral:neutralPng,frame:c.toDataURL()});}
      else report.movingPixels=Math.max(report.movingPixels,changed(neutral,frame));
      report.groundChanges+=changed(neutral,frame,groundStart);
      if(progress===.42)poses.push(c.toDataURL());
      if(progress===.18&&pot==='soil'&&row>=0){sc.fillStyle='#66745c';sc.font='16px sans-serif';sc.fillText(action,280*(index+1)+12,row*400+24);sc.drawImage(c,280*(index+1),row*400+38);}
     }
     reports.push(report);
    }
    reports.push({kind:entry.kind,stage:entry.stage,pot,distinctActions:new Set(poses).size});
   }
  }
  return {greetings,oldLines:bubbleCopyFor(live.kind).daily,reports,diagnostics,contact:sheet.toDataURL()};
 })()`,
  );
  fs.writeFileSync(
    path.join(out, '03-interaction-actions.png'),
    Buffer.from(result.contact.split(',')[1], 'base64'),
  );
  for (const diagnostic of result.diagnostics)
    for (const key of ['neutral', 'frame'])
      fs.writeFileSync(
        path.join(out, 'failure-' + diagnostic.key + '-' + key + '.png'),
        Buffer.from(diagnostic[key].split(',')[1], 'base64'),
      );
  const { contact, diagnostics, ...report } = result;
  fs.writeFileSync(path.join(out, 'interaction-art.json'), JSON.stringify(report, null, 2));
  assert.deepEqual(
    result.greetings.slice(0, 3).map((item) => item.action),
    ['wave', 'nod', 'peek'],
  );
  assert.equal(
    new Set(result.greetings.map((item) => item.text)).size,
    9,
    'active gestures need their own varied replies',
  );
  for (const greeting of result.greetings)
    assert.ok(
      !result.oldLines.includes(greeting.text),
      'active reply must not reuse a passive reminder',
    );
  for (const report of result.reports) {
    if ('distinctActions' in report) {
      assert.equal(report.distinctActions, 3, JSON.stringify(report));
      continue;
    }
    assert.ok(
      report.groundPixels > 20,
      'ground comparison must include visible soil/pot: ' + JSON.stringify(report),
    );
    assert.equal(report.endpointChanges, 0, JSON.stringify(report));
    assert.equal(report.groundChanges, 0, JSON.stringify(report));
    assert.ok(report.movingPixels > 15, JSON.stringify(report));
    assert.ok(report.duration >= 2000 && report.duration < 4000);
  }
  pass(
    'All catalog flowers and three stages have distinct interactive actions, fixed ground and exact endpoints; nine active replies are separate from reminders',
    report,
  );
}

app.whenReady().then(async () => {
  let failed = false;
  const watchdog = setTimeout(() => {
    console.error('Greeting QA timed out');
    app.exit(1);
  }, 120000);
  try {
    fs.mkdirSync(out, { recursive: true });
    await until(() => windows('desktop-flower').length === 3, 'three desktop flowers');
    const all = windows('desktop-flower');
    for (const w of all)
      await until(
        async () =>
          !w.webContents.isLoadingMainFrame() &&
          (await run(w, "!!document.querySelector('#note-name') && !!window.bloom")),
        'renderer ready',
      );
    const mapped = {};
    for (const w of all) mapped[(await call(w, 'state')).flower.kind] = w;
    const first = mapped.sunflower,
      second = mapped.tulip,
      dead = mapped.daisy;
    await until(async () => {
      try {
        await hit(first);
        return true;
      } catch {
        return false;
      }
    }, 'painted flower');
    for (const w of all) w.webContents.setBackgroundThrottling(false);
    const beforeBounds = first.getBounds();
    await doubleClick(first);
    let state = await ui(first);
    assert.ok(state.shown && state.intro && state.textHidden);
    assert.equal(state.name, '小太阳');
    assert.equal(windows('garden-window').length, 0);
    assert.equal(await neutralDifference(first), 0);
    await capture(first, '01-name.png');
    pass('Native double-click shows only this plant name, not a settings window');
    await until(async () => (await ui(first)).textHidden === false, 'message after name');
    const messageAt = Date.now();
    state = await ui(first);
    assert.equal(state.intro, false);
    assert.equal(state.name, '小太阳');
    assert.ok(state.text);
    await until(async () => (await neutralDifference(first)) > 0, 'immediate interactive motion');
    assert.ok(
      Date.now() - messageAt < 650,
      'active interaction must begin with the reply, not after the old reminder delay',
    );
    assert.ok(
      state.box.x >= 0 &&
        state.box.y >= 0 &&
        state.box.right <= state.width &&
        state.box.bottom <= state.height,
    );
    await capture(first, '02-message.png');
    assert.deepEqual(first.getBounds(), beforeBounds);
    assert.equal(windows('garden-window').length, 0);
    pass(
      'The new interaction begins immediately with the reply, without resizing or opening flower room',
    );
    await delay(Math.max(0, messageAt + 3200 - Date.now()));
    assert.equal(await neutralDifference(first), 0, 'active action settles back to neutral');
    await delay(Math.max(0, messageAt + 7600 - Date.now()));
    assert.equal(
      await neutralDifference(first),
      0,
      'active action must not repeat at the old seven-second reminder cue',
    );
    assert.ok((await ui(first)).shown);
    pass('Active motion plays once and stays settled while its bubble remains visible');
    await inspectInteractionArt(first);

    await doubleClick(second);
    state = await ui(second);
    assert.equal(state.name, '郁金香');
    assert.equal((await ui(first)).name, '小太阳');
    pass('Each window uses its own name; unnamed plants fall back to species');
    await doubleClick(dead);
    await delay(2300);
    const still = await pixels(dead);
    await delay(500);
    assert.equal(await pixels(dead), still);
    assert.equal(
      (await ui(dead)).text,
      require(path.join(sourceRoot, 'src/data/bubble-copy.json')).daisy.ended,
    );
    pass('Dead plant can show its name and archive message without moving');

    await doubleClick(first);
    await delay(300);
    await doubleClick(first);
    assert.ok((await ui(first)).intro);
    await delay(350);
    assert.ok((await ui(first)).intro, 'old 600ms timer is cleared');
    await until(async () => !(await ui(first)).intro, 'replacement message');
    pass('Repeated double-click restarts one sequence rather than stacking callbacks');
    const greetingText = (await ui(first)).text;
    first.webContents.send('note', '到点的自动提醒');
    await delay(80);
    state = await ui(first);
    assert.equal(state.nameHidden, false);
    assert.equal(state.text, greetingText);
    pass('A scheduled reminder cannot interrupt an active user greeting');
    const cancelPoint = await hit(first);
    first.setIgnoreMouseEvents(false);
    first.webContents.sendInputEvent({
      type: 'mouseDown',
      button: 'left',
      clickCount: 1,
      ...cancelPoint,
    });
    first.webContents.sendInputEvent({
      type: 'mouseUp',
      button: 'left',
      clickCount: 1,
      ...cancelPoint,
    });
    await delay(40);
    assert.equal((await ui(first)).shown, false);
    first.webContents.send('note', '自动提醒仍正常');
    await delay(80);
    state = await ui(first);
    assert.equal(state.nameHidden, true);
    assert.equal(state.text, '自动提醒仍正常');
    assert.equal(
      await neutralDifference(first),
      0,
      'passive reminders retain the observation delay',
    );
    await delay(1250);
    assert.ok(
      (await neutralDifference(first)) > 0,
      'passive reminders retain their original movement',
    );
    pass('Ordinary reminders keep their delayed motion and remove the greeting name header');

    await run(
      first,
      "window.qaPointerEvents=[];for(const type of ['pointerdown','pointermove','pointerup','pointercancel','lostpointercapture'])document.querySelector('#plant').addEventListener(type,event=>window.qaPointerEvents.push({type,id:event.pointerId,x:event.clientX,y:event.clientY,screenX:event.screenX,screenY:event.screenY,buttons:event.buttons}))",
    );
    const p = await hit(first);
    first.setIgnoreMouseEvents(false);
    first.focus();
    first.webContents.sendInputEvent({ type: 'mouseMove', ...p });
    first.webContents.sendInputEvent({ type: 'mouseDown', button: 'left', clickCount: 1, ...p });
    await delay(30);
    assert.ok(!(await ui(first)).shown);
    first.webContents.sendInputEvent({
      type: 'mouseMove',
      x: p.x + 12,
      y: p.y + 5,
      modifiers: ['leftButtonDown'],
    });
    await delay(60);
    assert.equal(
      await run(first, "document.querySelector('#plant').classList.contains('dragging')"),
      true,
      JSON.stringify(await run(first, 'window.qaPointerEvents')),
    );
    first.webContents.sendInputEvent({
      type: 'mouseUp',
      button: 'left',
      clickCount: 1,
      x: p.x + 12,
      y: p.y + 5,
    });
    await delay(80);
    assert.equal(
      await run(first, "document.querySelector('#plant').classList.contains('dragging')"),
      false,
    );
    await synthetic(first, 'dblclick');
    assert.equal((await ui(first)).shown, false, 'drag release must not turn into a greeting');
    pass('Dragging cancels the note and does not accidentally greet');
    await delay(500);
    await run(
      first,
      "document.querySelector('#plant').dispatchEvent(new MouseEvent('dblclick',{bubbles:true,button:0,clientX:0,clientY:0}))",
    );
    assert.equal((await ui(first)).shown, false);
    pass('Transparent padding is not a double-click target');
    await synthetic(first, 'contextmenu');
    await delay(80);
    assert.ok(menuCalls.at(-1).includes('打开花房 / 设置'));
    pass('Right-click still offers flower room/settings');

    await doubleClick(first);
    await until(async () => !(await ui(first)).intro, 'final message');
    await delay(13100);
    assert.equal((await ui(first)).shown, false);
    assert.equal(windows('garden-window').length, 0);
    pass('Greeting automatically disappears after the 13-second message lifetime');
    assert.equal(errors.length, 0, errors.join('\n'));
    fs.writeFileSync(
      path.join(out, 'report.json'),
      JSON.stringify({ profile, sourceRoot, checks, errors }, null, 2),
    );
    console.log('PLANT GREETING QA PASS: ' + checks.length + ' checks; ' + out);
  } catch (error) {
    failed = true;
    console.error(error.stack || error);
    fs.writeFileSync(
      path.join(out, 'report.json'),
      JSON.stringify(
        { profile, sourceRoot, checks, errors, failure: String(error.stack || error) },
        null,
        2,
      ),
    );
  } finally {
    clearTimeout(watchdog);
    app.quit();
    if (failed) app.exit(1);
  }
});
