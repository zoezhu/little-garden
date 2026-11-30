const artwork = require('../../src/data/artwork.json');
const species = require('../../src/data/species.json');
const overviewWidth = 100 + 210 * species.length;
const { resolveMediaTools } = require('../lib/media-tools.cjs');
const { qaDirectory } = require('../lib/release-paths.cjs');
const { app, BrowserWindow } = require('electron');
const fs = require('node:fs'),
  path = require('node:path'),
  assert = require('node:assert/strict');
const { execFile } = require('node:child_process'),
  { promisify } = require('node:util');
const { pathToFileURL } = require('node:url');
const run = promisify(execFile),
  root = path.join(__dirname, '../..');
const out = qaDirectory(root, 'preview-video'),
  poses = path.join(out, 'poses'),
  sequence = path.join(out, 'sequence');
const framesDirectory = qaDirectory(root, 'plant-motion', 'frames');
const runtimeVideo = path.join(root, artwork.overviewVideo);
assert.ok(
  fs.existsSync(framesDirectory),
  'No plant frame cache for this version. Run npm run export:flowers first.',
);
const { ffmpeg, ffprobe } = resolveMediaTools({ probe: true });
const fps = 30,
  frameCount = 144,
  totalFrames = 13 * fps + 1;
app.setPath('userData', path.join(app.getPath('temp'), `bloom-preview-video-${process.pid}`));
app.commandLine.appendSwitch('disable-renderer-backgrounding');
function bounded(promise, label, ms = 60000) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(Error(label + ' timed out')), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}
const execute = (win, script, label) => bounded(win.webContents.executeJavaScript(script), label);
function save(file, base64) {
  fs.writeFileSync(file, Buffer.from(base64, 'base64'));
}
const scene = (time, index) => `window.organicPreview.exportScene(${time},{savedFrame:${index}})`;

// Inspect the actual draw calls used by exportScene, including wrapped lines.
// The observer is temporary and never changes a product source file.
const inspectScript = `(async()=>{
 const proto=CanvasRenderingContext2D.prototype,round=proto.roundRect,text=proto.fillText,draw=proto.drawImage;
 const blocks=[],current=new WeakMap();
 proto.roundRect=function(x,y,width,height,...rest){const block={x,y,width,height,lines:[]};blocks.push(block);current.set(this,block);return round.call(this,x,y,width,height,...rest);};
 proto.drawImage=function(...args){current.delete(this);return draw.apply(this,args);};
 proto.fillText=function(value,x,y,...args){const block=current.get(this);if(block&&y>=block.y&&y<=block.y+block.height){const m=this.measureText(value);block.lines.push({text:String(value),x,y,width:m.width,left:x-m.width/2,right:x+m.width/2,top:y-m.actualBoundingBoxAscent,bottom:y+m.actualBoundingBoxDescent});}return text.call(this,value,x,y,...args);};
 let png;
 try{png=await window.organicPreview.exportScene(3.1,{savedFrame:63});}
 finally{proto.roundRect=round;proto.fillText=text;proto.drawImage=draw;}
 const {bubbleCopyFor}=await import('../../data/bubble-copy.js');
 const expected=window.organicPreview.stages.flatMap(stage=>window.organicPreview.species.map(kind=>({kind:kind.id,stage,text:bubbleCopyFor(kind.id).preview[stage]})));
 return {png,blocks,expected};
})()`;

app.whenReady().then(async () => {
  app.dock?.hide();
  if (process.platform === 'darwin') app.setActivationPolicy('accessory');
  for (const dir of [out, poses, sequence]) fs.mkdirSync(dir, { recursive: true });
  const win = new BrowserWindow({
    width: 1080,
    height: 710,
    show: false,
    focusable: false,
    skipTaskbar: true,
    backgroundColor: '#f7f5ee',
    webPreferences: { backgroundThrottling: false, contextIsolation: true, nodeIntegration: false },
  });
  const errors = [];
  win.webContents.on('console-message', (details) => {
    if (details.level === 'error') errors.push(details.message);
  });
  let failed = false;
  try {
    await bounded(
      win.loadFile(path.join(root, 'src/renderer/previews/plant-motion.html'), {
        query: { framesRoot: pathToFileURL(framesDirectory + path.sep).href },
      }),
      'load preview',
    );
    await execute(win, 'window.organicPreview.ready', 'load all original paintings');
    const inventory = await execute(
      win,
      '({species:window.organicPreview.species,stages:window.organicPreview.stages,duration:window.organicPreview.gestureDuration})',
      'read inventory',
    );
    assert.equal(inventory.species.length, species.length);
    assert.equal(inventory.stages.length, 3);
    assert.equal(inventory.duration, 4.8);
    for (const kind of inventory.species)
      for (const stage of inventory.stages)
        for (let index = 0; index < frameCount; index++)
          assert.ok(
            fs.existsSync(
              path.join(
                framesDirectory,
                kind.id + '-' + stage,
                String(index).padStart(3, '0') + '.png',
              ),
            ),
            `Missing saved plant frame for ${kind.id}/${stage}/${index}; run npm run export:flowers.`,
          );
    const inspection = await execute(win, inspectScript, 'inspect all stage bubble drawings');
    assert.equal(inspection.blocks.length, species.length * 3);
    const bubbleReports = inspection.blocks.map((block, index) => {
      const expected = inspection.expected[index];
      assert.equal(
        block.lines.map((line) => line.text).join(''),
        expected.text,
        expected.kind + '/' + expected.stage + ' copy',
      );
      assert.ok(
        block.width <= 198 && block.x >= 0 && block.x + block.width <= overviewWidth,
        'bubble remains in its column',
      );
      for (const line of block.lines) {
        assert.ok(
          /[^\p{P}\p{Z}]/u.test(line.text),
          expected.kind + '/' + expected.stage + ' no punctuation-only line',
        );
        assert.ok(
          line.left >= block.x + 10 && line.right <= block.x + block.width - 10,
          expected.kind + '/' + expected.stage + ' horizontal padding',
        );
        assert.ok(
          line.top >= block.y + 1 && line.bottom <= block.y + block.height - 1,
          expected.kind + '/' + expected.stage + ' vertical padding',
        );
      }
      return { ...expected, ...block };
    });
    save(path.join(out, 'copy-layout.png'), inspection.png);
    for (let index = 0; index < frameCount; index++) {
      save(
        path.join(poses, 'motion-' + String(index).padStart(3, '0') + '.png'),
        await execute(win, scene(1 + index / fps, index), 'compose saved overview ' + index),
      );
      if (index % 24 === 0) console.log('COMPOSE ' + (index + 1) + '/' + frameCount);
    }
    for (const [name, time] of [
      ['before', 0],
      ['between', 6.3],
      ['after', 12.3],
      ['quiet', 13],
    ])
      save(path.join(poses, name + '.png'), await execute(win, scene(time, 0), 'compose ' + name));
    const timeline = [];
    for (let index = 0; index < totalFrames; index++) {
      let source;
      if (index === 13 * fps) source = 'quiet.png';
      else if (index >= fps && index < fps + frameCount)
        source = 'motion-' + String(index - fps).padStart(3, '0') + '.png';
      else if (index >= 7 * fps && index < 7 * fps + frameCount)
        source = 'motion-' + String(index - 7 * fps).padStart(3, '0') + '.png';
      else source = index < fps ? 'before.png' : index < 7 * fps ? 'between.png' : 'after.png';
      const file = path.join(sequence, String(index).padStart(3, '0') + '.png');
      if (fs.existsSync(file)) fs.unlinkSync(file);
      fs.linkSync(path.join(poses, source), file);
      timeline.push(source);
    }
    const video = path.join(out, 'review.mp4');
    await run(
      ffmpeg,
      [
        '-y',
        '-loglevel',
        'error',
        '-framerate',
        String(fps),
        '-i',
        path.join(sequence, '%03d.png'),
        '-frames:v',
        String(totalFrames),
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
    const probe = JSON.parse(
      (
        await run(
          ffprobe,
          [
            '-v',
            'error',
            '-select_streams',
            'v:0',
            '-show_entries',
            'stream=width,height,avg_frame_rate,nb_frames,duration',
            '-of',
            'json',
            video,
          ],
          { timeout: 15000 },
        )
      ).stdout,
    ).streams[0];
    assert.equal(probe.width, overviewWidth);
    assert.equal(probe.height, 1120);
    assert.equal(probe.avg_frame_rate, '30/1');
    assert.equal(Number(probe.nb_frames), totalFrames);
    assert.ok(Number(probe.duration) >= 13 && Number(probe.duration) < 13.1);
    await run(
      ffmpeg,
      [
        '-y',
        '-loglevel',
        'error',
        '-i',
        video,
        '-vf',
        'select=eq(n\\,93)',
        '-frames:v',
        '1',
        path.join(out, 'decoded-frame-3.1s.png'),
      ],
      { timeout: 30000 },
    );
    assert.equal(timeline[93], timeline[273]);
    assert.equal(timeline[0], 'before.png');
    assert.equal(timeline[180], 'between.png');
    assert.equal(timeline[370], 'after.png');
    assert.equal(timeline[390], 'quiet.png');
    assert.deepEqual(errors, []);
    assert.equal(win.isVisible(), false);
    assert.equal(win.isFocused(), false);
    fs.mkdirSync(path.dirname(runtimeVideo), { recursive: true });
    fs.copyFileSync(video, runtimeVideo);
    fs.copyFileSync(path.join(poses, 'motion-063.png'), path.join(out, 'overview.png'));
    const report = {
      createdAt: new Date().toISOString(),
      source: `Existing ${species.length * 3 * frameCount} plant frames; no animation recomputation`,
      fps,
      gestureDuration: 4.8,
      gestureStarts: [1, 7],
      bubbleDuration: 13,
      totalFrames,
      video: probe,
      bubbles: bubbleReports,
      errors,
      hiddenWindow: true,
      changedAssets: [artwork.overviewVideo],
    };
    fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 2));
    console.log(
      `PASS: ${species.length * 3} approved bubbles, no text overflow, saved plant frames, 30 fps / 13 s sequence; runtime overview video updated`,
    );
  } catch (error) {
    failed = true;
    console.error(error.stack || error);
  } finally {
    win.destroy();
    app.exit(failed ? 1 : 0);
  }
});
app.on('window-all-closed', () => app.quit());
