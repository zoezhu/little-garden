const fs = require('node:fs'),
  path = require('node:path'),
  assert = require('node:assert/strict');
const { version: appVersion } = require('../../package.json');
const delay = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitForHeight(win, predicate, label) {
  const start = Date.now();
  while (Date.now() - start < 4000) {
    if (predicate(win.getBounds().height)) return;
    await delay(40);
  }
  throw Error(label);
}
async function capture(win, label) {
  let timer;
  try {
    return await Promise.race([
      win.webContents.capturePage(undefined, { stayHidden: true, stayAwake: true }),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(Error('Screenshot timed out: ' + label)), 12000);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
module.exports = async ({ app, flowerWin, getFlowerWin, openSettings, getSettings }) => {
  const watchdog = setTimeout(() => {
    console.error('DESKTOP QA timed out');
    app.exit(1);
  }, 75000);
  try {
    openSettings();
    await delay(1200);
    const w = getSettings(),
      run = (js) => w.webContents.executeJavaScript(js);
    let s = await run("window.bloom.call('state')");
    assert.equal(s.flowers.length, 0, 'Each smoke run starts with an isolated empty garden');
    console.log('DESKTOP QA: settings loaded');
    await run("window.bloom.call('plant',{kind:'tulip',name:'测试小花',pot:'soil'})");
    flowerWin = getFlowerWin ? getFlowerWin() : flowerWin;
    await delay(600);
    s = await run("window.bloom.call('state')");
    assert.equal(s.flower.kind, 'tulip');
    assert.equal(s.flower.name, '测试小花');
    assert.equal(await run("document.querySelector('#living').hidden"), true);
    assert.equal(await run("document.querySelector('.hero').hidden"), false);
    const initialBounds = w.getBounds();
    await run("document.querySelector('[data-page=settings]').click()");
    assert.equal(await run("document.querySelector('#living').hidden"), false);
    assert.equal(await run("document.querySelector('.hero').hidden"), true);
    await waitForHeight(
      w,
      (height) => height > initialBounds.height,
      'settings must expand for its controls',
    );
    assert.equal(w.getBounds().width, initialBounds.width, 'settings retains the current width');
    if (process.argv.includes('--holiday-smoke')) {
      const future = require('../domain/absence.cjs').dateKey(Date.now() + 45 * 86400000);
      await run(
        `document.querySelector('#vacation-return').value=${JSON.stringify(future)};document.querySelector('#vacation-start').click()`,
      );
      await delay(300);
      s = await run("window.bloom.call('state')");
      assert.equal(s.onVacation, true);
      assert.equal(s.settings.vacations.length > 0, true);
      assert.equal(await run("document.querySelector('#vacation-end').hidden"), false);
      assert.equal(
        await run("document.querySelector('#vacation-status').textContent.includes('正在放假')"),
        true,
      );
      assert.ok(
        w.getBounds().height > initialBounds.height,
        'holiday controls retain the expanded settings window',
      );
      const disk = JSON.parse(
        fs.readFileSync(path.join(app.getPath('userData'), 'garden.json'), 'utf8'),
      );
      assert.deepEqual(
        disk.flowers.find((f) => f.id === s.activeFlowerId).settings.vacations,
        s.settings.vacations,
      );
      await run("document.querySelector('#vacation-end').click()");
      await delay(200);
      s = await run("window.bloom.call('state')");
      assert.equal(s.onVacation, false);
      assert.equal(await run("document.querySelector('#vacation-end').hidden"), true);
      await run(
        "document.querySelector('#vacation-return').value='';document.querySelector('#vacation-start').click()",
      );
      await delay(200);
      assert.equal(
        await run("document.querySelector('#message').textContent.includes('回来日期')"),
        true,
      );
      await run("document.querySelector('[data-page=status]').click()");
      assert.equal(await run("document.querySelector('#living').hidden"), true);
      await waitForHeight(
        w,
        (height) => height === initialBounds.height,
        'status must restore the original window height',
      );
      console.log(
        'HOLIDAY UI QA PASS: vacation controls, persistence, cancellation, validation, adaptive settings height and original status size',
      );
      return;
    }
    assert.equal(await run("!!document.querySelector('[data-page=ending],#farewell')"), false);
    assert.equal(await run("document.querySelector('#plant-memory').hidden"), false);
    openSettings();
    await delay(100);
    assert.equal(await run("document.querySelector('.hero').hidden"), false);
    assert.equal(await run("document.querySelector('#plant-memory').hidden"), true);
    await run("window.bloom.call('settings-save',{top:false,size:160,pot:'cream'})");
    assert.equal(flowerWin.isAlwaysOnTop(), false);
    assert.equal(flowerWin.getBounds().width, 130);
    await assert.rejects(run("window.bloom.call('settings-save',{hidden:true})"), /10|成熟|盛开/);
    assert.equal(flowerWin.isVisible(), true, 'Young plants cannot be hidden');
    await run("window.bloom.call('settings-save',{hidden:false,top:true,size:220,pot:'soil'})");
    assert.equal(flowerWin.isVisible(), true);
    await delay(200);
    const originalPosition = flowerWin.getBounds(),
      destination = require('electron').screen.getDisplayMatching(originalPosition).bounds.x + 80;
    // Edge transparency has a dedicated placement regression. Here exercise
    // the drag lifecycle without relying on native off-screen window clamping.
    await flowerWin.webContents.executeJavaScript("window.bloom.call('drag-start')");
    flowerWin.setPosition(destination, originalPosition.y);
    for (let attempt = 0; attempt < 50 && flowerWin.getBounds().x !== destination; attempt++)
      await delay(40);
    await flowerWin.webContents.executeJavaScript("window.bloom.call('drag-end')");
    assert.equal(flowerWin.getBounds().x, destination, 'Dragging keeps the chosen position');
    flowerWin.setBounds(originalPosition);
    console.log('DESKTOP QA: planting, settings and dragging passed');
    // A screen-sized background window must not trigger automatic hiding.
    if (process.platform === 'darwin') {
      const { screen } = require('electron');
      w.setBounds(screen.getPrimaryDisplay().bounds);
      for (let i = 0; i < 5; i++) {
        await delay(3100);
        assert.equal(flowerWin.isVisible(), true, 'flower disappeared during visibility polling');
      }
      w.setBounds({ width: 600, height: 320 });
    }
    await delay(600);
    console.log('DESKTOP QA: visibility passed');
    const out = app.isPackaged
      ? path.join(app.getPath('userData'), 'qa', `v${appVersion}`)
      : path.join(__dirname, '../../artifacts/qa', `v${appVersion}`, 'smoke');
    fs.mkdirSync(out, { recursive: true });
    flowerWin.webContents.send('note', '今天辛苦啦。\n伸个懒腰吧，我也晃晃叶子。');
    await delay(800);
    const gap = await flowerWin.webContents.executeJavaScript(
      "(()=>{const c=document.querySelector('#plant'),p=c.getContext('2d').getImageData(0,0,c.width,c.height).data;let t=c.height;for(let y=0;y<c.height;y++){for(let x=0;x<c.width;x++)if(p[(y*c.width+x)*4+3]>12){t=y;break;}if(t<c.height)break;}return c.offsetTop+t/c.height*c.clientHeight-document.querySelector('#note').getBoundingClientRect().bottom;})()",
    );
    assert.ok(gap >= 7 && gap <= 9, 'bubble should sit 8px above visible plant');
    console.log('DESKTOP QA: bubble position passed; capturing windows');
    await run("document.querySelector('[data-page=status]').click()");
    app.focus({ steal: true });
    w.show();
    w.focus();
    await delay(300);
    fs.writeFileSync(path.join(out, 'settings.png'), (await capture(w, 'settings')).toPNG());
    console.log('DESKTOP QA: settings captured');
    fs.writeFileSync(path.join(out, 'flower.png'), (await capture(flowerWin, 'flower')).toPNG());
    console.log('DESKTOP QA: settings and flower captured');
    // Snapshot the approved mature art without waiting 15 days or altering the production save.
    await flowerWin.webContents.executeJavaScript(
      "(async()=>{let a=await import('../../rendering/plant-renderer.js');await a.ready;a.paint(document.querySelector('canvas'),{kind:'sunflower',growth:20*86400000,wilt:0},'soil')})()",
    );
    fs.writeFileSync(
      path.join(out, 'mature.png'),
      (await capture(flowerWin, 'mature flower')).toPNG(),
    );
    s = await run("window.bloom.call('state')");
    assert.equal(s.flowers.length, 1);
    assert.equal(s.flower.name, '测试小花');
    console.log(
      'DESKTOP QA PASS: planting, renderer, settings, layering, resizing, display eligibility and retained records; screenshots in ' +
        out,
    );
  } catch (e) {
    console.error('DESKTOP QA FAILED', e);
    process.exitCode = 1;
  } finally {
    clearTimeout(watchdog);
    if (process.exitCode) app.exit(process.exitCode);
    else app.quit();
  }
};
