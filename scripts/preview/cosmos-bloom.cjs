const { resolveMediaTools } = require('../lib/media-tools.cjs');
const { qaDirectory } = require('../lib/release-paths.cjs');
const { app, BrowserWindow } = require('electron');
const path = require('node:path'),
  fs = require('node:fs'),
  assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { pathToFileURL } = require('node:url');

const flowerVariant = process.argv.includes('--variant=flower');
const version = flowerVariant ? 'continuous-v2-flower' : 'continuous-v1';
const root = path.join(__dirname, '../..'),
  out = qaDirectory(root, version);
const dest = path.join(out, 'exports');
const show = process.argv.includes('--show'),
  exportAssets = process.argv.includes('--export');
const ffmpeg = exportAssets ? resolveMediaTools().ffmpeg : null;
app.setPath('userData', path.join(app.getPath('temp'), `bloom-${version}-preview-${process.pid}`));
app.commandLine.appendSwitch('disable-renderer-backgrounding');

function bounded(promise, label, ms = 60000) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms} ms`)), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}
function execute(win, script, label) {
  return bounded(win.webContents.executeJavaScript(script), label);
}
function saveBase64(file, value) {
  fs.writeFileSync(file, Buffer.from(value, 'base64'));
}

async function exportDiagnostics(win) {
  const images = await execute(
    win,
    `(async()=>{
    const art=await import('../../rendering/cosmos-bloom-renderer.js');await art.ready;
    const renderOptions=${flowerVariant ? '{}' : '{flowerGain:1}'};
    let peakSeconds=2.05;
    if(${flowerVariant}){
      const flowerIndex=art.inspection.branches.findIndex(branch=>branch.id==='flower');let peak=0;
      for(let index=0;index<144;index++){const seconds=index/143*window.continuousPreview.gestureDuration,angle=Math.abs(art.inspection.poseAt(seconds)[flowerIndex]);if(angle>peak){peak=angle;peakSeconds=seconds;}}
    }
    const draw=(background,overlay)=>{
      const canvas=document.createElement('canvas');canvas.width=1000;canvas.height=1000;
      const ctx=canvas.getContext('2d');
      if(overlay)art.renderRigOverlay(ctx);else art.render(ctx,peakSeconds,{width:1000,height:1000,...renderOptions});
      ctx.globalCompositeOperation='destination-over';ctx.fillStyle=background;ctx.fillRect(0,0,1000,1000);
      return canvas.toDataURL('image/png').split(',')[1];
    };
    const detail=document.createElement('canvas');detail.width=1440;detail.height=1200;
    const dc=detail.getContext('2d');dc.fillStyle='#f7f5ed';dc.fillRect(0,0,1440,1200);
    dc.fillStyle='#424f40';dc.font='28px "Songti SC", serif';dc.fillText('整株原画 · 枝条与叶柄局部',30,44);
    dc.fillStyle='#7e8a70';dc.font='16px "PingFang SC", sans-serif';dc.fillText('取自真实 1000 px 渲染，放大 2.3 倍 · 每组左侧浅底、右侧深底',30,77);
    const plant=document.createElement('canvas');plant.width=1000;plant.height=1000;const pc=plant.getContext('2d');
    const regions=[['花苞下接柄',320,410,415,495],['侧枝分叉',410,495,490,590],['右叶根',510,705,565,790],['下叶根',480,785,540,850]];
    for(const [column,seconds] of [-1,2.05,3.5].entries()){
      art.render(pc,seconds,{width:1000,height:1000,...renderOptions});
      for(const [row,region] of regions.entries()){
        const [name,x0,y0,x1,y1]=region,y=100+row*268,x=column*480,sw=x1-x0,sh=y1-y0,scale=2.3;
        for(let bg=0;bg<2;bg++){
          const left=x+12+bg*232;dc.fillStyle=bg?'#243127':'#fffdf7';dc.fillRect(left,y,222,222);
          dc.drawImage(plant,x0,y0,sw,sh,left+(222-sw*scale)/2,y+(222-sh*scale)/2,sw*scale,sh*scale);
        }
        dc.fillStyle='#61705b';dc.font='16px "PingFang SC", sans-serif';dc.fillText(name+' · '+(seconds<0?'静止':seconds.toFixed(2)+' s'),x+16,y+247);
      }
    }
    return {rig:draw('#f7f5ed',true),light:draw('#f7f5ed',false),dark:draw('#243127',false),detail:detail.toDataURL('image/png').split(',')[1],peakSeconds};
  })()`,
    'rig and full-size peak diagnostics',
  );
  saveBase64(path.join(out, 'rig-overlay.png'), images.rig);
  saveBase64(path.join(out, 'peak-light.png'), images.light);
  saveBase64(path.join(out, 'peak-dark.png'), images.dark);
  saveBase64(path.join(out, 'detail-review.png'), images.detail);
  fs.writeFileSync(
    path.join(out, 'diagnostics.json'),
    JSON.stringify({ peakSeconds: images.peakSeconds }, null, 2),
  );
}

async function exportFlowerComparison(win) {
  const baselineDirectory = path.join(root, 'test/fixtures/visual/continuous-v1/gesture');
  const baselineURL = pathToFileURL(baselineDirectory + path.sep).href;
  const result = await execute(
    win,
    `(async()=>{
    const art=await import('../../rendering/cosmos-bloom-renderer.js');await art.ready;
    const {FLOWER_MOTION_GAIN}=await import('../../rendering/cosmos-bloom-rig.js');
    const duration=window.continuousPreview.gestureDuration,frameCount=Math.round(duration*30);
    const flowerIndex=art.inspection.branches.findIndex(branch=>branch.id==='flower');
    if(flowerIndex<0)throw Error('Missing main-flower branch for matched comparison');
    let peakIndex=0,peakAngle=0;
    for(let index=0;index<frameCount;index++){
      const angle=Math.abs(art.inspection.poseAt(index/(frameCount-1)*duration)[flowerIndex]);
      if(angle>peakAngle){peakAngle=angle;peakIndex=index;}
    }
    const seconds=peakIndex/(frameCount-1)*duration,old=new Image();
    await new Promise((resolve,reject)=>{old.onload=resolve;old.onerror=()=>reject(Error('Missing preserved continuous-v1 comparison frame'));old.src=new URL(String(peakIndex).padStart(3,'0')+'.png',${JSON.stringify(baselineURL)}).href;});
    const current=document.createElement('canvas');current.width=640;current.height=640;
    art.render(current.getContext('2d'),seconds,{width:640,height:640});
    const baseline=document.createElement('canvas');baseline.width=640;baseline.height=640;const bc=baseline.getContext('2d',{willReadFrequently:true});bc.drawImage(old,0,0,640,640);
    const oldPixels=bc.getImageData(0,0,640,640).data,newPixels=current.getContext('2d',{willReadFrequently:true}).getImageData(0,0,640,640).data;
    const unchangedRegions={lowerPlant:{worldBounds:[0,590,1000,1000],changedPixels:0,maxAlpha:0,maxChannelDelta:0,samples:[]},budNeighborhood:{worldBounds:[180,285,380,440],note:'This broad rectangle includes the main flower pink petal at its upper-right corner; differences there are not changes to the bud.',changedPixels:0,maxAlpha:0,maxChannelDelta:0,samples:[]}};
    for(const region of Object.values(unchangedRegions)){
      const [x0,y0,x1,y1]=region.worldBounds.map(value=>Math.round(value*.64));
      for(let y=y0;y<y1;y++)for(let x=x0;x<x1;x++){
        const offset=(y*640+x)*4;if([0,1,2,3].some(channel=>oldPixels[offset+channel]!==newPixels[offset+channel])){
          region.changedPixels++;region.maxAlpha=Math.max(region.maxAlpha,oldPixels[offset+3],newPixels[offset+3]);
          for(let channel=0;channel<4;channel++)region.maxChannelDelta=Math.max(region.maxChannelDelta,Math.abs(oldPixels[offset+channel]-newPixels[offset+channel]));
          if(region.samples.length<12)region.samples.push({worldX:x/.64,worldY:y/.64,before:Array.from(oldPixels.slice(offset,offset+4)),after:Array.from(newPixels.slice(offset,offset+4))});
        }
      }
    }
    const canvas=document.createElement('canvas');canvas.width=1280;canvas.height=960;
    const ctx=canvas.getContext('2d');ctx.fillStyle='#f7f5ed';ctx.fillRect(0,0,1280,960);
    const label=(value,x,y,size,color='#61705b')=>{ctx.textAlign='center';ctx.fillStyle=color;ctx.font=size+'px "PingFang SC", sans-serif';ctx.fillText(value,x,y);};
    label('只增强主花，叶子与花苞保持原节奏',640,52,28,'#424f40');
    label('同一动作时刻 · '+seconds.toFixed(2)+' s · 主花峰值附近',640,91,16,'#899379');
    for(const [index,plant] of [old,current].entries()){
      const center=320+index*640;label(index?'花朵协调版':'已确认的 v1',center,137,21,'#424f40');
      ctx.drawImage(plant,center-220,165,440,440);label('放大看动作',center,636,15,'#899379');
      ctx.drawImage(plant,center-80,682,160,160);label('桌面大小 · 160 px',center,875,15,'#899379');
    }
    ctx.strokeStyle='#e1e3d7';ctx.beginPath();ctx.moveTo(640,120);ctx.lineTo(640,896);ctx.stroke();
    label('旧版取自已保存的 v1 原始帧；新版使用相同画布、相同时间与缩放',640,930,14,'#899379');
    return {png:canvas.toDataURL('image/png').split(',')[1],seconds,frame:peakIndex,flowerDegrees:peakAngle*180/Math.PI*FLOWER_MOTION_GAIN,flowerGain:FLOWER_MOTION_GAIN,oldFrame:'test/fixtures/visual/continuous-v1/gesture/'+String(peakIndex).padStart(3,'0')+'.png',unchangedRegions};
  })()`,
    'matched v1 and main-flower comparison',
  );
  saveBase64(path.join(out, 'flower-comparison.png'), result.png);
  const { png, ...report } = result;
  fs.writeFileSync(path.join(out, 'comparison.json'), JSON.stringify(report, null, 2));
}

async function exportAll(win) {
  const gestureDuration = await execute(
    win,
    'window.continuousPreview.gestureDuration',
    'read gesture duration',
  );
  const fps = 30,
    frameCount = Math.round(gestureDuration * fps);
  assert.ok(
    Number.isFinite(gestureDuration) && gestureDuration > 0 && gestureDuration < 6,
    'Invalid gesture duration',
  );
  const gestureDir = path.join(out, 'gesture'),
    poseDir = path.join(out, 'review-poses'),
    sequenceDir = path.join(out, 'review-sequence');
  for (const dir of [dest, gestureDir, poseDir, sequenceDir])
    fs.mkdirSync(dir, { recursive: true });
  fs.copyFileSync(path.join(out, 'detail-review.png'), path.join(dest, 'detail-review.png'));
  if (flowerVariant)
    fs.copyFileSync(
      path.join(out, 'flower-comparison.png'),
      path.join(dest, 'flower-comparison.png'),
    );
  for (let i = 0; i < frameCount; i++) {
    saveBase64(
      path.join(gestureDir, `${String(i).padStart(3, '0')}.png`),
      await execute(
        win,
        `window.continuousPreview.exportPlant(${(i / (frameCount - 1)) * gestureDuration},640)`,
        `gesture ${i + 1}/${frameCount}`,
      ),
    );
    if (i % 15 === 0) console.log(`GESTURE ${i + 1}/${frameCount}`);
  }
  const apng = path.join(dest, 'cosmos-bloom-motion.png');
  execFileSync(
    ffmpeg,
    [
      '-y',
      '-loglevel',
      'error',
      '-framerate',
      String(fps),
      '-i',
      path.join(gestureDir, '%03d.png'),
      '-frames:v',
      String(frameCount),
      '-plays',
      '0',
      '-f',
      'apng',
      apng,
    ],
    { timeout: 60000 },
  );
  saveBase64(
    path.join(dest, 'contact-sheet.png'),
    await execute(win, 'window.continuousPreview.exportContact()', 'contact sheet'),
  );
  saveBase64(
    path.join(dest, 'neutral.png'),
    await execute(win, 'window.continuousPreview.exportPlant(-1,1000)', 'neutral plant'),
  );
  saveBase64(
    path.join(dest, 'review-still.png'),
    await execute(win, 'window.continuousPreview.exportScene(3.05)', 'review still'),
  );
  saveBase64(
    path.join(out, 'review-dark.png'),
    await execute(
      win,
      'window.continuousPreview.exportScene(3.05,{dark:true})',
      'dark alpha check',
    ),
  );
  for (let i = 0; i < frameCount; i++) {
    saveBase64(
      path.join(poseDir, `motion-${String(i).padStart(3, '0')}.png`),
      await execute(
        win,
        `window.continuousPreview.exportScene(${1 + i / fps})`,
        `review pose ${i + 1}/${frameCount}`,
      ),
    );
    if (i % 15 === 0) console.log(`REVIEW ${i + 1}/${frameCount}`);
  }
  for (const [name, time] of [
    ['before', 0],
    ['between', 6.3],
    ['after', 12.3],
    ['quiet', 13],
  ])
    saveBase64(
      path.join(poseDir, `${name}.png`),
      await execute(win, `window.continuousPreview.exportScene(${time})`, `${name} scene`),
    );
  // Include the first quiet frame at exactly13s so a paused video doesn't leave the bubble hanging.
  for (let i = 0; i <= 390; i++) {
    let source;
    if (i === 390) source = 'quiet.png';
    else if (i >= fps && i < fps + frameCount)
      source = `motion-${String(i - fps).padStart(3, '0')}.png`;
    else if (i >= 7 * fps && i < 7 * fps + frameCount)
      source = `motion-${String(i - 7 * fps).padStart(3, '0')}.png`;
    else source = i < 30 ? 'before.png' : i < 210 ? 'between.png' : 'after.png';
    const target = path.join(sequenceDir, `${String(i).padStart(3, '0')}.png`);
    if (fs.existsSync(target)) fs.unlinkSync(target); // Only replace this script's generated frame.
    fs.linkSync(path.join(poseDir, source), target);
  }
  const video = path.join(dest, 'review.mp4');
  execFileSync(
    ffmpeg,
    [
      '-y',
      '-loglevel',
      'error',
      '-framerate',
      '30',
      '-i',
      path.join(sequenceDir, '%03d.png'),
      '-frames:v',
      '391',
      '-c:v',
      'libx264',
      '-preset',
      'medium',
      '-crf',
      '17',
      '-pix_fmt',
      'yuv420p',
      '-movflags',
      '+faststart',
      video,
    ],
    { timeout: 120000 },
  );
  console.log(
    `EXPORTED: ${video}; 13 s, gestures at 1 s and 7 s; ${apng}; transparent ${frameCount} frames / ${gestureDuration} s`,
  );
}

app.whenReady().then(async () => {
  fs.mkdirSync(out, { recursive: true });
  const win = new BrowserWindow({
    width: 980,
    height: 690,
    minWidth: 760,
    minHeight: 650,
    show: false,
    backgroundColor: '#f7f5ed',
    title: flowerVariant ? '一小株 · 花朵协调版' : '一小株 · 整株原画动画',
    webPreferences: { backgroundThrottling: false, contextIsolation: true, nodeIntegration: false },
  });
  let failed = false;
  try {
    await bounded(
      win.loadFile(path.join(root, 'src/renderer/previews/cosmos-bloom.html'), {
        query: { variant: flowerVariant ? 'flower' : 'original' },
      }),
      'load preview',
    );
    await execute(win, 'window.continuousPreview.ready', 'wait for original plant texture');
    await exportDiagnostics(win);
    if (flowerVariant) await exportFlowerComparison(win);
    saveBase64(
      path.join(out, 'neutral.png'),
      await execute(win, 'window.continuousPreview.exportPlant(-1,1000)', 'neutral review plant'),
    );
    saveBase64(
      path.join(out, 'contact-sheet.png'),
      await execute(win, 'window.continuousPreview.exportContact()', 'contact review'),
    );
    saveBase64(
      path.join(out, 'review-still.png'),
      await execute(win, 'window.continuousPreview.exportScene(3.05)', 'review composition'),
    );
    saveBase64(
      path.join(out, 'review-dark.png'),
      await execute(
        win,
        'window.continuousPreview.exportScene(3.05,{dark:true})',
        'dark background review',
      ),
    );
    const report = await execute(
      win,
      'window.continuousPreview.qaReport()',
      'inspect alpha, motion and exact endpoints',
    );
    fs.writeFileSync(
      path.join(out, 'report.json'),
      JSON.stringify({ createdAt: new Date().toISOString(), ...report }, null, 2),
    );
    assert.ok(report.transparent > 0, 'Expected true transparent plant');
    assert.ok(report.opaque > 1000, 'Plant is missing');
    assert.equal(report.edgeVisiblePixels, 0, 'Visible plant pixels hit the canvas boundary');
    assert.ok(report.movingPixels > 1000, 'No perceptible local movement');
    assert.equal(report.neutralRepeatChanges, 0, 'Repeated neutral draws changed color');
    assert.equal(report.endpointChanges, 0, 'Animation must return exactly to rest');
    if (report.groundTop !== null) assert.equal(report.groundChanges, 0, 'Soil moved');
    console.log(
      `QA PASS: ${report.movingPixels} moving pixels, exact neutral endpoints, clear alpha boundaries, ${report.groundTop === null ? 'ground anchor checked by rig tests' : 'soil stationary'}`,
    );
    if (exportAssets) await exportAll(win);
    await execute(
      win,
      'window.continuousPreview.setGesture(2.05,{bubble:true})',
      'pose preview screenshot',
    );
    await execute(
      win,
      'new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))',
      'wait for native composition',
    );
    await new Promise((resolve) => setTimeout(resolve, 220));
    const image = await bounded(win.webContents.capturePage(), 'capture native preview', 15000);
    fs.writeFileSync(path.join(out, 'native-preview.png'), image.toPNG());
    if (show) {
      win.show();
      win.focus();
      await execute(win, 'window.continuousPreview.play()', 'start fresh preview');
      console.log(
        `PREVIEW OPEN pid=${process.pid}; isolated userData; production garden untouched`,
      );
    }
  } catch (error) {
    failed = true;
    console.error(error.stack || error);
  } finally {
    if (failed || !show) app.exit(failed ? 1 : 0);
  }
});
app.on('window-all-closed', () => app.quit());
