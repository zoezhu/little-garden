const { qaDirectory } = require('../lib/release-paths.cjs');
const { app, BrowserWindow } = require('electron');
const fs = require('node:fs'),
  path = require('node:path');
const root = path.join(__dirname, '../..'),
  out = qaDirectory(root, 'organic-sources');
app.setPath('userData', path.join(app.getPath('temp'), `bloom-organic-sources-${process.pid}`));
app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: false, webPreferences: { backgroundThrottling: false } });
  try {
    fs.mkdirSync(out, { recursive: true });
    await win.loadFile(path.join(root, 'src/renderer/previews/cosmos-bloom.html'));
    const result = await win.webContents.executeJavaScript(`(async()=>{
      const a=await import('../../rendering/plant-sources.js');await a.ready;const output={};
      for(const kind of ['sunflower','tulip','daisy'])for(const stage of a.stages){
        const asset=a.assets[kind][stage],c=document.createElement('canvas');c.width=c.height=1000;const ctx=c.getContext('2d');
        ctx.fillStyle='#f7f5ed';ctx.fillRect(0,0,1000,1000);ctx.drawImage(asset.source,0,0);
        ctx.strokeStyle='#92a08255';ctx.fillStyle='#61705b';ctx.font='14px sans-serif';
        for(let n=100;n<1000;n+=100){ctx.beginPath();ctx.moveTo(n,0);ctx.lineTo(n,1000);ctx.moveTo(0,n);ctx.lineTo(1000,n);ctx.stroke();ctx.fillText(String(n),n+2,18);ctx.fillText(String(n),3,n-2);}
        output[kind+'-'+stage]={png:c.toDataURL('image/png').split(',')[1],box:asset.box,ground:asset.sourceGround};
      }return output;
    })()`);
    const report = {};
    for (const [key, { png, ...meta }] of Object.entries(result)) {
      fs.writeFileSync(path.join(out, key + '.png'), Buffer.from(png, 'base64'));
      report[key] = meta;
    }
    fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 2));
    console.log(JSON.stringify(report));
    app.exit(0);
  } catch (error) {
    console.error(error);
    app.exit(1);
  }
});
