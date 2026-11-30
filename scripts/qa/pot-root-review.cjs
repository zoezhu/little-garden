const { qaDirectory } = require('../lib/release-paths.cjs');
const { app, BrowserWindow } = require('electron');
const fs = require('node:fs'),
  path = require('node:path');
const root = path.join(__dirname, '../..'),
  out = qaDirectory(root, 'pot-root-anchors');
app.setPath('userData', path.join(app.getPath('temp'), `bloom-pot-roots-${process.pid}`));
app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: false, webPreferences: { backgroundThrottling: false } });
  try {
    fs.mkdirSync(out, { recursive: true });
    await win.loadFile(path.join(root, 'src/renderer/previews/cosmos-bloom.html'));
    const result = await win.webContents.executeJavaScript(`(async()=>{
      const a=await import('../../rendering/plant-sources.js'),r=await import('../../rendering/plant-rig.js'),p=await import('../../rendering/pot-root-anchors.js');await a.ready;
      const sheets=[],maskedSheets=[],report={};
      for(let n=0;n<a.species.length;n+=2){
        const c=document.createElement('canvas');c.width=1800;c.height=680;const ctx=c.getContext('2d');ctx.fillStyle='#f7f5ed';ctx.fillRect(0,0,c.width,c.height);
        for(let j=0;j<2;j++){
          const kind=a.species[n+j]?.id;if(!kind)continue;
          for(let k=0;k<3;k++){
            const stage=a.stages[k],asset=a.assets[kind][stage],ox=k*600,oy=j*340,ground=r.rigs[kind+'/'+stage]?.groundTop??.842;
            ctx.save();ctx.translate(ox,oy);ctx.fillStyle='#233423';ctx.font='18px sans-serif';ctx.fillText(kind+' / '+stage+' | ground '+Math.round(ground*1000),10,25);
            ctx.drawImage(asset.source,200,680,600,300,0,40,600,300);
            ctx.strokeStyle='#d7555566';ctx.fillStyle='#a53333';ctx.font='10px sans-serif';ctx.lineWidth=1;
            for(let y=700;y<=950;y+=25){ctx.beginPath();ctx.moveTo(0,y-680+40);ctx.lineTo(600,y-680+40);ctx.stroke();ctx.fillText(String(y),2,y-680+38);}
            for(let x=250;x<=750;x+=50){ctx.beginPath();ctx.moveTo(x-200,40);ctx.lineTo(x-200,340);ctx.stroke();ctx.fillText(String(x),x-198,52);}
            ctx.restore();const anchor=p.potPlantAnchors[kind][stage],pixels=asset.source.getContext('2d').getImageData(0,0,1000,1000).data,greenRows={};
            for(let y=anchor.soilCutY-10;y<=anchor.plantBottomY+5;y+=5){
              const runs=[];let from=null,last=null;
              for(let x=250;x<800;x++){const i=(y*1000+x)*4;const green=pixels[i+3]>90&&pixels[i+1]>pixels[i]*.95&&pixels[i+1]>pixels[i+2]*1.15;if(green){if(from===null)from=x;last=x;}else if(from!==null&&x-last>4){if(last-from>=3)runs.push([from,last]);from=null;}}
              if(from!==null&&last-from>=3)runs.push([from,last]);greenRows[y]=runs;
            }
            report[kind+'/'+stage]={box:asset.box,ground,sourceGround:asset.sourceGround,greenRows};
          }
        }sheets.push(c.toDataURL('image/png').split(',')[1]);
        ctx.fillStyle='#f7f5ed';ctx.fillRect(0,0,c.width,c.height);
        for(let j=0;j<2;j++){
          const kind=a.species[n+j]?.id;if(!kind)continue;
          for(let k=0;k<3;k++){
            const stage=a.stages[k],asset=a.assets[kind][stage],anchor=p.potPlantAnchors[kind][stage],ox=k*600,oy=j*340;
            const mask=document.createElement('canvas');mask.width=mask.height=1000;const m=mask.getContext('2d');
            m.beginPath();m.rect(0,0,1000,anchor.soilCutY);
            for(const polygon of anchor.rootPolygons){m.moveTo(...polygon[0]);for(const point of polygon.slice(1))m.lineTo(...point);m.closePath();}
            m.clip();m.drawImage(asset.source,0,0);
            ctx.save();ctx.translate(ox,oy);ctx.fillStyle='#233423';ctx.font='18px sans-serif';ctx.fillText(kind+' / '+stage+' | root '+anchor.rootX+','+anchor.rootY,10,25);
            ctx.drawImage(mask,200,680,600,300,0,40,600,300);ctx.restore();
          }
        }maskedSheets.push(c.toDataURL('image/png').split(',')[1]);
      }return {sheets,maskedSheets,report};
    })()`);
    result.sheets.forEach((png, i) =>
      fs.writeFileSync(path.join(out, `roots-${i + 1}.png`), Buffer.from(png, 'base64')),
    );
    result.maskedSheets.forEach((png, i) =>
      fs.writeFileSync(path.join(out, `masked-roots-${i + 1}.png`), Buffer.from(png, 'base64')),
    );
    fs.writeFileSync(path.join(out, 'source-report.json'), JSON.stringify(result.report, null, 2));
    console.log(JSON.stringify(result.report));
    app.exit(0);
  } catch (error) {
    console.error(error);
    app.exit(1);
  }
});
