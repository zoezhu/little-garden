const { qaDirectory } = require('../lib/release-paths.cjs');
// Review-only composition. Reuses the untouched organic plant source and scales
// each authored pot uniformly. Never loads the app main process or garden data.
// Usage: Electron scripts/preview/pot-collection-preview.cjs --config /abs/pots.json
const { app, BrowserWindow } = require('electron');
const fs = require('node:fs'),
  path = require('node:path'),
  os = require('node:os');
const crypto = require('node:crypto');
const { pathToFileURL } = require('node:url');
const root = path.join(__dirname, '../..');
function arg(name, fallback) {
  const index = process.argv.indexOf('--' + name);
  if (index >= 0) return process.argv[index + 1];
  return (
    process.argv.find((value) => value.startsWith('--' + name + '='))?.slice(name.length + 3) ??
    fallback
  );
}
const configPath = path.resolve(arg('config', ''));
if (!arg('config') || !fs.existsSync(configPath))
  throw Error('Supply --config /absolute/path/to/pots.json');
const input = JSON.parse(fs.readFileSync(configPath, 'utf8'));
const out = path.resolve(arg('out', input.out || qaDirectory(root, 'pot-collection')));
const escape = (value) =>
  String(value).replace(
    /[&<>"']/g,
    (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char],
  );
function prepare(entry) {
  if (!/^[a-z0-9-]+$/.test(entry.id)) throw Error('Each pot requires a simple unique id');
  const file = path.resolve(path.dirname(configPath), entry.file);
  if (!fs.existsSync(file)) throw Error('Missing pot: ' + file);
  for (const name of ['bodyBBox', 'rimBBox']) {
    const box = entry[name];
    if (
      !box ||
      !['l', 't', 'r', 'b'].every((key) => Number.isFinite(box[key])) ||
      box.r <= box.l ||
      box.b <= box.t
    )
      throw Error(entry.id + ': invalid ' + name);
  }
  if (
    !entry.soilCenter ||
    !Number.isFinite(entry.soilCenter.x) ||
    !Number.isFinite(entry.soilCenter.y) ||
    !Number.isFinite(entry.frontSoilY)
  )
    throw Error(entry.id + ': supply soilCenter:{x,y} and frontSoilY');
  return { ...entry, file, url: pathToFileURL(file).href };
}
if (!Array.isArray(input.pots) || input.pots.length !== 4) throw Error('Provide exactly four pots');
const config = {
  title: input.title || '花盆系列 · 原花搭配',
  widthRatio: input.widthRatio ?? 0.78,
  rootX: 482,
  rootY: 839,
  groundY: 812,
  ...input,
  pots: input.pots.map(prepare),
  reference: input.reference ? prepare(input.reference) : null,
  comparison: input.comparison
    ? {
        ...input.comparison,
        before: prepare({ ...input.comparison.before, id: 'comparison-before' }),
      }
    : null,
};
if (!(config.widthRatio > 0 && config.widthRatio < 2)) throw Error('Invalid widthRatio');
if (new Set(config.pots.map((pot) => pot.id)).size !== 4) throw Error('Duplicate pot id');
if (config.comparison && !config.pots.some((pot) => pot.id === config.comparison.afterId))
  throw Error('comparison.afterId must name one of the four pots');
const sourcePaths = [
  'src/rendering/plant-sources.js',
  'src/rendering/atlas-sources.js',
  'assets/plants/atlases/sunflower.png',
].map((file) => path.join(root, file));
const hash = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const sourceHashesBefore = Object.fromEntries(sourcePaths.map((file) => [file, hash(file)]));
const potHashesBefore = Object.fromEntries(
  [
    ...config.pots,
    ...(config.reference ? [config.reference] : []),
    ...(config.comparison ? [config.comparison.before] : []),
  ].map((pot) => [pot.file, hash(pot.file)]),
);
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'bloom-pot-collection-'));
app.setPath('userData', path.join(temp, 'profile'));
app.commandLine.appendSwitch('disable-renderer-backgrounding');
const styles = `
*{box-sizing:border-box}body{margin:0;background:#fff;color:#4d5748;font-family:-apple-system,BlinkMacSystemFont,'PingFang SC',sans-serif}main{width:1000px;padding:30px 36px 24px}header{display:flex;align-items:baseline;justify-content:space-between;padding-bottom:19px;border-bottom:1px solid #edf0e8}h1{margin:0;font-size:21px;font-weight:500;letter-spacing:.06em}header small{font-size:12px;color:#969e8f}.grid{display:grid;grid-template-columns:1fr 1fr;gap:12px 28px;padding:14px 0 20px}.card{text-align:center;margin:0;padding:8px 0 6px}.card h2{font-size:14px;font-weight:500;letter-spacing:.08em;margin:0 0 6px}.card .caption{font-size:11px;line-height:1.5;color:#939b8c;margin:2px 0 0}.stage{height:375px;display:flex;align-items:center;justify-content:center}.stage canvas,.stage img{display:block;width:320px;height:375px}footer{border-top:1px solid #edf0e8;display:flex;align-items:center;justify-content:space-between;gap:20px;padding-top:15px}.note{font-size:12px;line-height:1.9;color:#969e8e}.note strong{font-weight:500;color:#747e6b}.reference{display:flex;align-items:center;gap:8px}.reference canvas,.reference img{display:block;width:120px;height:141px}.reference span{font-size:11px;line-height:1.8;color:#939b8a;white-space:nowrap}
`;
const header = `<header><h1>${escape(config.title)}</h1><small>花用应用原素材 · 只设计盆</small></header>`;
const cards = config.pots
  .map(
    (pot) =>
      `<section class="card"><h2>${escape(pot.label || pot.id)}</h2><div class="stage"><canvas id="${pot.id}" width="640" height="750"></canvas></div><p class="caption">${escape(pot.caption || '')}</p></section>`,
  )
  .join('');
const footer = `<footer><div class="note"><strong>与已确认白陶盆保持同一比例基准</strong><br>四款花冠、叶片、颜色与大小完全一致。<br>每个盆独立设计造型与材质；这是审核稿，未替换应用。</div>${config.reference ? `<div class="reference"><canvas id="reference" width="240" height="282"></canvas><span>已确认<br>${escape(config.reference.label || '暖白陶盆')}<br>比例参照</span></div>` : ''}</footer>`;
const page = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><base href="${pathToFileURL(path.join(root, 'src/rendering') + path.sep).href}"><title>${escape(config.title)}</title><style>${styles}</style></head><body><main>${header}<div class="grid">${cards}</div>${footer}</main>${config.comparison ? '<canvas id="comparison-before" width="640" height="750" hidden></canvas>' : ''}<script type="module">
import {ready,assets} from './plant-sources.js';
const config=${JSON.stringify(config).replace(/</g, '\\u003c')};
function alphaBounds(image,threshold=16){const c=document.createElement('canvas');c.width=image.width;c.height=image.height;const ctx=c.getContext('2d',{willReadFrequently:true});ctx.drawImage(image,0,0);const p=ctx.getImageData(0,0,c.width,c.height).data;let l=c.width,t=c.height,r=0,b=0,transparent=0;for(let y=0;y<c.height;y++)for(let x=0;x<c.width;x++){const alpha=p[(y*c.width+x)*4+3];if(alpha>threshold){l=Math.min(l,x);r=Math.max(r,x+1);t=Math.min(t,y);b=Math.max(b,y+1);}if(alpha===0)transparent++;}return {l,t,r,b,transparent};}
function crownBounds(source){const pixels=source.getContext('2d').getImageData(0,0,1000,600).data;let l=1000,t=600,r=0,b=0;for(let y=0;y<600;y++)for(let x=0;x<1000;x++)if(pixels[(y*1000+x)*4+3]>80){l=Math.min(l,x);r=Math.max(r,x+1);t=Math.min(t,y);b=Math.max(b,y+1);}return {l,t,r,b};}
function mapBox(box,layout){return {l:layout.x+box.l*layout.scale,t:layout.y+box.t*layout.scale,r:layout.x+box.r*layout.scale,b:layout.y+box.b*layout.scale};}
window.previewReady=(async()=>{
 await ready;
 const asset=assets.sunflower.bloom,source=asset.source,crown=crownBounds(source),before=source.getContext('2d').getImageData(0,0,1000,1000).data;
 const entries=await Promise.all([...config.pots,...(config.reference?[{...config.reference,id:'reference'}]:[]),...(config.comparison?[config.comparison.before]:[])].map(async(entry)=>{
   const image=new Image();image.src=entry.url;await image.decode();
   const bounds=alphaBounds(image);if(bounds.r<=bounds.l||bounds.b<=bounds.t)throw Error(entry.id+': empty image');
   for(const name of ['bodyBBox','rimBBox']){const box=entry[name];if(box.l<0||box.t<0||box.r>image.width||box.b>image.height)throw Error(entry.id+': '+name+' outside PNG');}
   if(bounds.transparent<image.width*image.height*.05)throw Error(entry.id+': PNG must have real transparency');
   const bodyWidth=(crown.r-crown.l)*(entry.widthRatio??config.widthRatio),scale=bodyWidth/(entry.bodyBBox.r-entry.bodyBBox.l);
   const layout={x:config.rootX-entry.soilCenter.x*scale,y:config.rootY-entry.soilCenter.y*scale,scale,bodyWidth,frontY:config.rootY+(entry.frontSoilY-entry.soilCenter.y)*scale};
   return {entry,image,bounds,layout,displayBounds:mapBox(bounds,layout),displayBody:mapBox(entry.bodyBBox,layout),displayRim:mapBox(entry.rimBBox,layout)};
 }));
 const scene={l:80,t:70,r:920,b:Math.max(1050,...entries.map(item=>item.displayBounds.b+30))};
 const reports=[];
 for(const item of entries){
   const {entry,image,layout}=item,canvas=document.getElementById(entry.id),ctx=canvas.getContext('2d');
   const scale=Math.min(canvas.width/(scene.r-scene.l),canvas.height/(scene.b-scene.t)),ox=(canvas.width-(scene.r-scene.l)*scale)/2-scene.l*scale,oy=(canvas.height-(scene.b-scene.t)*scale)/2-scene.t*scale;
   ctx.fillStyle='#fff';ctx.fillRect(0,0,canvas.width,canvas.height);ctx.save();ctx.translate(ox,oy);ctx.scale(scale,scale);
   const drawPot=()=>ctx.drawImage(image,layout.x,layout.y,image.width*layout.scale,image.height*layout.scale);
   // The original mound is deliberately excluded, retaining only the unaltered
   // narrow stem pixels below groundY. The authored pot's front soil then covers
   // the lowest stem edge so the plant emerges from soil, not a cut-out seam.
   drawPot();ctx.save();ctx.beginPath();
   ctx.moveTo(0,0);ctx.lineTo(1000,0);ctx.lineTo(1000,config.groundY);
   ctx.lineTo(501,config.groundY);ctx.lineTo(499,844);ctx.lineTo(466,847);ctx.lineTo(468,config.groundY);
   ctx.lineTo(0,config.groundY);ctx.closePath();ctx.clip();ctx.drawImage(source,0,0);ctx.restore();
   ctx.save();ctx.beginPath();ctx.rect(0,layout.frontY,1000,Math.max(0,1500-layout.frontY));ctx.clip();drawPot();ctx.restore();ctx.restore();
   reports.push({id:entry.id,label:entry.label,file:entry.file,image:{width:image.width,height:image.height,bounds:item.bounds},bodyBBox:entry.bodyBBox,rimBBox:entry.rimBBox,soilCenter:entry.soilCenter,frontSoilY:entry.frontSoilY,layout,displayBounds:item.displayBounds,displayBody:item.displayBody,displayRim:item.displayRim,bodyToCrownRatio:layout.bodyWidth/(crown.r-crown.l),uniformScale:true,canvas:canvas.toDataURL('image/png')});
 }
 const after=source.getContext('2d').getImageData(0,0,1000,1000).data;let changed=0;for(let i=0;i<before.length;i++)if(before[i]!==after[i])changed++;
 return {createdAt:new Date().toISOString(),original:asset.sourcePath,originalBounds:asset.box,sourceGround:asset.sourceGround,crown,scene,config,sourceChangedChannels:changed,flowerSourceUnchanged:changed===0,productionAssetsModified:false,pots:reports};
})();
</script></body></html>`;
app.whenReady().then(async () => {
  let win;
  try {
    fs.mkdirSync(out, { recursive: true });
    const working = path.join(temp, 'render.html');
    fs.writeFileSync(working, page);
    win = new BrowserWindow({
      width: 1000,
      height: 1120,
      show: false,
      backgroundColor: '#fff',
      webPreferences: {
        backgroundThrottling: false,
        contextIsolation: true,
        nodeIntegration: false,
      },
    });
    await win.loadFile(working);
    const report = await win.webContents.executeJavaScript('window.previewReady');
    const pngs = Object.fromEntries(report.pots.map((pot) => [pot.id, pot.canvas]));
    for (const pot of report.pots) {
      fs.writeFileSync(
        path.join(out, pot.id + '.png'),
        Buffer.from(pot.canvas.split(',')[1], 'base64'),
      );
      delete pot.canvas;
    }
    const sourceHashesAfter = Object.fromEntries(sourcePaths.map((file) => [file, hash(file)]));
    const potHashesAfter = Object.fromEntries(
      Object.keys(potHashesBefore).map((file) => [file, hash(file)]),
    );
    Object.assign(report, {
      sourceHashesBefore,
      sourceHashesAfter,
      potHashesBefore,
      potHashesAfter,
      filesUnchanged:
        JSON.stringify(sourceHashesBefore) === JSON.stringify(sourceHashesAfter) &&
        JSON.stringify(potHashesBefore) === JSON.stringify(potHashesAfter),
    });
    if (!report.flowerSourceUnchanged || !report.filesUnchanged)
      throw Error('Original source unexpectedly changed');
    // Export resolved images, not file-module imports: this HTML works directly
    // in ordinary local browsers without a web server or relaxed CORS flags.
    const staticCards = cards.replace(
      /<canvas id="([^"]+)"[^>]*><\/canvas>/g,
      (_, id) =>
        '<img src="' +
        pngs[id] +
        '" alt="' +
        escape(config.pots.find((pot) => pot.id === id)?.label || id) +
        '，应用原向日葵搭配试稿">',
    );
    const staticFooter = footer.replace(
      /<canvas id="reference"[^>]*><\/canvas>/,
      '<img src="' + (pngs.reference || '') + '" alt="已确认白陶盆比例参照">',
    );
    const review =
      '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>' +
      escape(config.title) +
      '</title><style>' +
      styles +
      '</style></head><body><main>' +
      header +
      '<div class="grid">' +
      staticCards +
      '</div>' +
      staticFooter +
      '</main></body></html>';
    const html = path.join(out, 'preview.html');
    fs.writeFileSync(html, review);
    await win.loadFile(html);
    await win.webContents.executeJavaScript(
      'Promise.all([...document.images].map(image=>image.decode()))',
    );
    const height = await win.webContents.executeJavaScript(
      'Math.ceil(document.querySelector("main").getBoundingClientRect().height)',
    );
    win.setContentSize(1000, height);
    await win.webContents.executeJavaScript(
      'new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))',
    );
    fs.writeFileSync(path.join(out, 'preview.png'), (await win.webContents.capturePage()).toPNG());
    if (config.comparison) {
      const details = config.comparison,
        before = report.pots.find((pot) => pot.id === 'comparison-before'),
        after = report.pots.find((pot) => pot.id === details.afterId);
      const title = escape(details.title || '搪瓷杯 · 加深一版');
      const comparisonStyle =
        styles +
        '.stage{height:480px}.stage img{width:400px;height:468.75px}.grid{padding-top:20px;padding-bottom:18px}footer{padding:18px 0 4px}.note{font-size:13px}';
      const beforeAfter =
        '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>' +
        title +
        '</title><style>' +
        comparisonStyle +
        '</style></head><body><main><header><h1>' +
        title +
        '</h1><small>同一朵原花 · 同一杯口宽度</small></header><div class="grid"><section class="card"><h2>' +
        escape(details.beforeLabel || '之前') +
        '</h2><div class="stage"><img src="' +
        pngs['comparison-before'] +
        '" alt="调整前的搪瓷杯搭配原向日葵"></div></section><section class="card"><h2>' +
        escape(details.afterLabel || '杯身加深后') +
        '</h2><div class="stage"><img src="' +
        pngs[details.afterId] +
        '" alt="杯身加深后的搪瓷杯搭配同一原向日葵"></div></section></div><footer><div class="note">' +
        escape(details.note || '只调整杯身深度；花的大小、颜色与形态不变。') +
        '<br>设计审核稿，未替换应用素材。</div></footer></main></body></html>';
      const comparisonHtml = path.join(out, 'before-after.html');
      fs.writeFileSync(comparisonHtml, beforeAfter);
      await win.loadFile(comparisonHtml);
      await win.webContents.executeJavaScript(
        'Promise.all([...document.images].map(image=>image.decode()))',
      );
      const comparisonHeight = await win.webContents.executeJavaScript(
        'Math.ceil(document.querySelector("main").getBoundingClientRect().height)',
      );
      win.setContentSize(1000, comparisonHeight);
      await win.webContents.executeJavaScript(
        'new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))',
      );
      fs.writeFileSync(
        path.join(out, 'before-after.png'),
        (await win.webContents.capturePage()).toPNG(),
      );
      report.comparison = {
        before: before.id,
        after: after.id,
        samePlantSource: true,
        sameCamera: true,
        bodyWidthUnchanged: Math.abs(before.layout.bodyWidth - after.layout.bodyWidth) < 0.001,
        beforeHeightToWidth:
          (before.bodyBBox.b - before.bodyBBox.t) / (before.bodyBBox.r - before.bodyBBox.l),
        afterHeightToWidth:
          (after.bodyBBox.b - after.bodyBBox.t) / (after.bodyBBox.r - after.bodyBBox.l),
        beforeAfterHtml: comparisonHtml,
        beforeAfterPng: path.join(out, 'before-after.png'),
      };
    }
    fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 2));
    console.log(
      JSON.stringify(
        {
          preview: path.join(out, 'preview.png'),
          html,
          report: path.join(out, 'report.json'),
          flowerSourceUnchanged: report.flowerSourceUnchanged,
          filesUnchanged: report.filesUnchanged,
          pots: report.pots.map(({ id, bodyToCrownRatio, layout }) => ({
            id,
            bodyToCrownRatio,
            layout,
          })),
        },
        null,
        2,
      ),
    );
    if (process.argv.includes('--show')) win.show();
    else app.exit(0);
  } catch (error) {
    console.error(error.stack || error);
    app.exit(1);
  }
});
app.on('window-all-closed', () => app.quit());
