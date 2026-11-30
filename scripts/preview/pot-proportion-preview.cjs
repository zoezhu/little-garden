const { qaDirectory } = require('../lib/release-paths.cjs');
// Isolated, review-only layout: original plant pixels with an image-generated pot.
// Does not load main/app.cjs, alter application assets, or touch the real garden.
const { app, BrowserWindow } = require('electron');
const fs = require('node:fs'),
  path = require('node:path'),
  os = require('node:os');
const { pathToFileURL } = require('node:url');
const root = path.join(__dirname, '../..');
function arg(name, fallback) {
  const exact = process.argv.indexOf('--' + name);
  if (exact >= 0) return process.argv[exact + 1];
  return (
    process.argv.find((v) => v.startsWith('--' + name + '='))?.slice(name.length + 3) ?? fallback
  );
}
const potPath = arg('pot');
if (!potPath || !fs.existsSync(potPath)) throw Error('Supply --pot /absolute/path/to/pot.png');
const out = path.resolve(arg('out', qaDirectory(root, 'pot-proportion')));
const config = {
  potUrl: pathToFileURL(path.resolve(potPath)).href,
  widthRatio: Number(arg('pot-width', '.53')),
  soilFraction: Number(arg('soil-fraction', '.14')),
  soilY: Number(arg('soil-y', '838')),
  frontY: Number(arg('front-y', '846')),
  rootX: Number(arg('root-x', '482')),
  ground: Number(arg('ground', '812')),
  heightRatio: Number(arg('pot-height', '0')),
  potShiftX: Number(arg('pot-shift-x', '0')),
  potShiftY: Number(arg('pot-shift-y', '0')),
  crop: arg('crop', 'alpha'),
  title: arg('title', '原花搭配 · 花盆比例试稿'),
};
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'bloom-pot-proportion-'));
app.setPath('userData', path.join(temp, 'profile'));
app.commandLine.appendSwitch('disable-renderer-backgrounding');
const page = `<!doctype html><html lang="zh"><head><meta charset="utf-8"><base href="${pathToFileURL(path.join(root, 'src/rendering') + path.sep).href}"><style>
*{box-sizing:border-box}body{margin:0;background:white;color:#485143;font-family:-apple-system,BlinkMacSystemFont,'PingFang SC',sans-serif}main{padding:34px 40px 26px;width:1100px}header{display:flex;align-items:baseline;justify-content:space-between;border-bottom:1px solid #eeefe9;padding-bottom:18px}h1{margin:0;font-size:21px;font-weight:500;letter-spacing:.06em}header small{font-size:12px;color:#989d90}.columns{display:grid;grid-template-columns:1fr 1fr;gap:20px}.card{margin:20px 0 0;text-align:center}h2{font-size:13px;font-weight:500;letter-spacing:.1em;color:#898f80;margin:0}.stage{width:100%;height:510px;display:flex;align-items:center;justify-content:center}.stage canvas{width:430px;height:510px}.foot{display:grid;grid-template-columns:1fr 1fr;gap:20px;border-top:1px solid #eeefe9;padding-top:15px}.note{font-size:12px;line-height:1.9;color:#91978b;padding:20px 10px}.small{height:210px;display:flex;align-items:center;gap:18px;justify-content:center}.small canvas{width:170px;height:202px}.small p{font-size:12px;color:#959b8c;line-height:1.9}.fine{font-size:11px;color:#b0b4aa;margin:8px 0 0}
</style></head><body><main><header><h1>${config.title.replace(/[<>&]/g, '')}</h1><small>仅调整花盆 · 原花未重新绘制</small></header><div class="columns"><section class="card"><h2>当前原花 / 一小块土</h2><div class="stage"><canvas id="original" width="860" height="1020"></canvas></div></section><section class="card"><h2>当前原花 / 新盆试搭</h2><div class="stage"><canvas id="proposal" width="860" height="1020"></canvas></div></section></div><div class="foot"><div class="note">两边使用同一份应用向日葵素材。<br>花冠、叶片、颜色与比例不变；右侧只遮住原土，试搭新盆。<div class="fine">设计审核图，未替换应用素材。</div></div><div class="small"><canvas id="desktop" width="340" height="404"></canvas><p>桌面小尺寸<br>看整体比例与轮廓</p></div></div></main><script type="module">
import {ready,assets} from './plant-sources.js';
const config=${JSON.stringify(config)};
function bounds(image,threshold=16){const c=document.createElement('canvas');c.width=image.width;c.height=image.height;const ctx=c.getContext('2d',{willReadFrequently:true});ctx.drawImage(image,0,0);const p=ctx.getImageData(0,0,c.width,c.height).data;let l=c.width,t=c.height,r=0,b=0,transparent=0;for(let y=0;y<c.height;y++)for(let x=0;x<c.width;x++){const a=p[(y*c.width+x)*4+3];if(a>threshold){l=Math.min(l,x);r=Math.max(r,x+1);t=Math.min(t,y);b=Math.max(b,y+1);}if(a===0)transparent++;}return {l,t,r,b,transparent};}
function crownBounds(source){const p=source.getContext('2d').getImageData(0,0,1000,600).data;let l=1000,t=600,r=0,b=0;for(let y=0;y<600;y++)for(let x=0;x<1000;x++)if(p[(y*1000+x)*4+3]>80){l=Math.min(l,x);r=Math.max(r,x+1);t=Math.min(t,y);b=Math.max(b,y+1);}return {l,t,r,b};}
window.previewReady=(async()=>{
 await ready;const asset=assets.sunflower.bloom,source=asset.source,crown=crownBounds(source),sourceBefore=source.getContext('2d').getImageData(0,0,1000,1000).data;
 const image=new Image();image.src=config.potUrl;await image.decode();const detected=bounds(image);if(detected.r<=detected.l)throw Error('Empty pot image');
 const crop=config.crop==='full'?{l:0,t:0,r:image.width,b:image.height}:detected;
 const width=(crown.r-crown.l)*config.widthRatio,height=config.heightRatio?width*config.heightRatio:width*(crop.b-crop.t)/(crop.r-crop.l);
 const pot={x:config.rootX-width/2+config.potShiftX,y:config.soilY-height*config.soilFraction+config.potShiftY,width,height};
 const scene={l:100,t:75,r:900,b:Math.max(1050,pot.y+pot.height+50)};
 function paint(canvas,potted){const ctx=canvas.getContext('2d');ctx.clearRect(0,0,canvas.width,canvas.height);ctx.fillStyle='#fff';ctx.fillRect(0,0,canvas.width,canvas.height);const scale=Math.min(canvas.width/(scene.r-scene.l),canvas.height/(scene.b-scene.t));const ox=(canvas.width-(scene.r-scene.l)*scale)/2-scene.l*scale,oy=(canvas.height-(scene.b-scene.t)*scale)/2-scene.t*scale;ctx.save();ctx.translate(ox,oy);ctx.scale(scale,scale);if(potted){const drawPot=()=>ctx.drawImage(image,crop.l,crop.t,crop.r-crop.l,crop.b-crop.t,pot.x,pot.y,pot.width,pot.height);drawPot();ctx.save();ctx.beginPath();ctx.moveTo(0,0);ctx.lineTo(1000,0);ctx.lineTo(1000,config.ground);ctx.lineTo(501,config.ground);ctx.lineTo(499,844);ctx.lineTo(466,847);ctx.lineTo(468,config.ground);ctx.lineTo(0,config.ground);ctx.closePath();ctx.clip();ctx.drawImage(source,0,0);ctx.restore();ctx.save();ctx.beginPath();ctx.rect(0,config.frontY,1000,1000-config.frontY);ctx.clip();drawPot();ctx.restore();}else ctx.drawImage(source,0,0);ctx.restore();}
 paint(document.querySelector('#original'),false);paint(document.querySelector('#proposal'),true);paint(document.querySelector('#desktop'),true);
 const sourceAfter=source.getContext('2d').getImageData(0,0,1000,1000).data;let sourceChanges=0;for(let i=0;i<sourceBefore.length;i++)if(sourceBefore[i]!==sourceAfter[i])sourceChanges++;
 const originalCanvas=document.querySelector('#original'),proposalCanvas=document.querySelector('#proposal'),scale=Math.min(originalCanvas.width/(scene.r-scene.l),originalCanvas.height/(scene.b-scene.t)),top=(originalCanvas.height-(scene.b-scene.t)*scale)/2-scene.t*scale,compareRows=Math.floor(top+Math.min(config.ground,pot.y)*scale),a=originalCanvas.getContext('2d').getImageData(0,0,originalCanvas.width,compareRows).data,b=proposalCanvas.getContext('2d').getImageData(0,0,proposalCanvas.width,compareRows).data;let upperPlantChanges=0;for(let i=0;i<a.length;i+=4)if(a[i]!==b[i]||a[i+1]!==b[i+1]||a[i+2]!==b[i+2]||a[i+3]!==b[i+3])upperPlantChanges++;
 window.previewReport={createdAt:new Date().toISOString(),original:asset.sourcePath,originalBounds:asset.box,sourceGround:asset.sourceGround,crown,config,potImage:{width:image.width,height:image.height,bounds:detected},potLayout:pot,scene,sourceChangedChannels:sourceChanges,upperPlantComparison:{width:originalCanvas.width,height:compareRows,changedPixels:upperPlantChanges},flowerSourceUnchanged:sourceChanges===0,productionAssetsModified:false};
 return window.previewReport;
})();
</script></body></html>`;
app.whenReady().then(async () => {
  let win;
  try {
    fs.mkdirSync(out, { recursive: true });
    const html = path.join(temp, 'preview.html');
    fs.writeFileSync(html, page);
    win = new BrowserWindow({
      width: 1100,
      height: 900,
      show: false,
      backgroundColor: '#fff',
      webPreferences: {
        backgroundThrottling: false,
        contextIsolation: true,
        nodeIntegration: false,
      },
    });
    await win.loadFile(html);
    const report = await win.webContents.executeJavaScript('window.previewReady');
    await win.webContents.executeJavaScript(
      'new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))',
    );
    fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 2));
    fs.writeFileSync(path.join(out, 'preview.png'), (await win.webContents.capturePage()).toPNG());
    console.log(JSON.stringify({ screenshot: path.join(out, 'preview.png'), report }, null, 2));
    if (process.argv.includes('--show')) win.show();
    else app.exit(0);
  } catch (error) {
    console.error(error.stack || error);
    app.exit(1);
  }
});
app.on('window-all-closed', () => app.quit());
