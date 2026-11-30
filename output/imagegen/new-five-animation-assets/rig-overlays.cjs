const { app, BrowserWindow } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const root = path.resolve(__dirname, '../../..');
app.setPath('userData', path.join(app.getPath('temp'), 'bloom-new-five-rigs-' + process.pid));
app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: false, webPreferences: { sandbox: true } });
  try {
    const page = path.join(__dirname, 'rig-overlays.html');
    fs.writeFileSync(page, '<!doctype html><meta charset="utf-8"><body></body>');
    await win.loadFile(page);
    const result = await win.webContents.executeJavaScript(`(async()=>{
      const {rigs}=await import(${JSON.stringify(pathToFileURL(path.join(root, 'src/rendering/plant-rig.js')).href)});
      const kinds=${JSON.stringify(process.argv.slice(2))};
      const result=[];
      for(const kind of kinds){
        const canvas=document.createElement('canvas');canvas.width=1500;canvas.height=540;
        const ctx=canvas.getContext('2d');ctx.fillStyle='#f7f5ee';ctx.fillRect(0,0,1500,540);
        for(const [index,stage]of ['seedling','bud','bloom'].entries()){
          const image=new Image();image.src=${JSON.stringify(pathToFileURL(root + path.sep).href)}+'assets/plants/stills/'+kind+'/'+stage+'.png';
          await image.decode();
          ctx.save();ctx.translate(index*500,25);ctx.scale(.5,.5);ctx.drawImage(image,0,0,1000,1000);
          const rig=rigs[kind+'/'+stage];if(!rig)throw Error('No rig '+kind+'/'+stage);
          ctx.setLineDash([8,5]);ctx.strokeStyle='#9e7a3f';ctx.beginPath();ctx.moveTo(0,rig.groundTop*1000);ctx.lineTo(1000,rig.groundTop*1000);ctx.stroke();ctx.setLineDash([]);
          rig.branches.forEach((branch,i)=>{
            ctx.strokeStyle=['#e84274','#1269c2','#168247','#965bd1','#b77d0d'][i%5];ctx.lineWidth=2;
            ctx.beginPath();branch.region.forEach(([x,y],n)=>n?ctx.lineTo(x,y):ctx.moveTo(x,y));ctx.closePath();ctx.stroke();
            ctx.lineWidth=4;ctx.beginPath();ctx.moveTo(...branch.root);ctx.lineTo(...branch.end);ctx.stroke();
            ctx.fillStyle=ctx.strokeStyle;ctx.beginPath();ctx.arc(...branch.root,5,0,Math.PI*2);ctx.fill();
          });ctx.restore();
          ctx.font='16px sans-serif';ctx.fillStyle='#374d35';ctx.fillText(kind+' / '+stage,index*500+20,22);
        }
        result.push({kind,png:canvas.toDataURL('image/png').split(',')[1]});
      }
      return result;
    })()`);
    for (const item of result) fs.writeFileSync(path.join(__dirname, item.kind + '-rigs.png'), Buffer.from(item.png, 'base64'));
    console.log(result.map(({ kind }) => kind).join(', '));
    app.exit(0);
  } catch (error) {
    console.error(error);
    app.exit(1);
  }
});
