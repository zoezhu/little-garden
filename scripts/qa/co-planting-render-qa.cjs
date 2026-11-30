const { app, BrowserWindow } = require('electron');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { pathToFileURL } = require('node:url');
const { normalizeGarden } = require('../../src/domain/garden.cjs');
const { mergeClusters } = require('../../src/domain/co-planting.cjs');
const { create, DAY } = require('../../src/domain/lifecycle.cjs');
const { DEFAULT_SETTINGS } = require('../../src/domain/preferences.cjs');
const { qaDirectory } = require('../lib/release-paths.cjs');

const root = path.join(__dirname, '../..'),
  output = qaDirectory(root, 'co-planting-render'),
  temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'bloom-co-planting-render-'));
app.setPath('userData', path.join(temporary, 'userData'));
app.commandLine.appendSwitch('disable-renderer-backgrounding');
function fixture(kinds, pot = 'soil', seed = 18) {
  const now = Date.now();
  let garden = normalizeGarden(
    {
      flowers: kinds.map((kind, index) => ({
        id: `render-${index}`,
        flower: {
          ...create(kind, `合栽 ${index + 1}`, now - 120 * DAY),
          checked: now,
          lastSeen: now,
          bloomed: now - 8 * DAY,
          wilt: 0,
        },
        settings: { ...DEFAULT_SETTINGS, pot },
      })),
    },
    DEFAULT_SETTINGS,
  );
  for (let i = 1; i < kinds.length; i++)
    garden = mergeClusters(garden, `render-${i}`, 'render-0', { seed });
  const cluster = garden.clusters[0];
  return {
    ...cluster,
    members: cluster.memberIds.map((id) => ({
      ...garden.flowers.find((r) => r.id === id),
      mirrored: false,
    })),
  };
}

app.whenReady().then(async () => {
  fs.mkdirSync(output, { recursive: true });
  const html = path.join(temporary, 'preview.html'),
    moduleURL = pathToFileURL(path.join(root, 'src/rendering/co-planting-renderer.js')).href,
    cases = [
      ['两株 · 品种高矮', fixture(['sunflower', 'tulip'])],
      ['五株 · 同种随机', fixture(Array(5).fill('sunflower'))],
      ['五株 · 混合株型', fixture(['sunflower', 'tulip', 'daisy', 'cosmos', 'lavender'])],
      ['贴地株型', fixture(['lithops-lesliei', 'androsace-tapete', 'gentiana-sino-ornata'])],
      ['同款陶盆', fixture(['sunflower', 'tulip', 'daisy'], 'cream')],
      ['同款搪瓷杯', fixture(['sunflower', 'tulip', 'daisy'], 'enamel')],
    ];
  fs.writeFileSync(
    html,
    `<!doctype html><html lang="zh-CN"><style>body{margin:0;background:#f7f5ed;color:#3d493d;font:16px -apple-system,sans-serif;display:grid;grid-template-columns:1fr 1fr}section{padding:12px 20px;border-bottom:1px solid #d8ddce}h2{font-size:16px;font-weight:500}canvas{width:520px;height:310px;display:block}</style><script type="module">import {ready,paintCluster,clusterHit} from ${JSON.stringify(moduleURL)};window.prepared=ready.then(()=>{window.paintCluster=paintCluster;window.clusterHit=clusterHit;});</script></html>`,
  );
  const win = new BrowserWindow({
    width: 1120,
    height: 1140,
    show: false,
    webPreferences: { contextIsolation: true, sandbox: true, backgroundThrottling: false },
  });
  const errors = [];
  win.webContents.on('console-message', (_event, _level, message) => {
    if (/Error|unavailable/.test(message)) errors.push(message);
  });
  let failed = false;
  const timeout = setTimeout(() => app.exit(1), 90000);
  try {
    await win.loadFile(html);
    await win.webContents.executeJavaScript('window.prepared');
    const report = await win.webContents.executeJavaScript(`(async()=>{
      const cases=${JSON.stringify(cases)}, results=[];
      for(const [label,cluster] of cases){
        const section=document.createElement('section'),title=document.createElement('h2'),canvas=document.createElement('canvas');
        title.textContent=label;canvas.width=1040;canvas.height=620;section.append(title,canvas);document.body.append(section);
        const scene=window.paintCluster(canvas,cluster);
        const first=canvas.toDataURL();window.paintCluster(canvas,cluster);const identical=first===canvas.toDataURL();
        const memberHits=scene.members.map(member=>{
          let found=false;for(let y=Math.ceil(member.bounds.top*canvas.height);y<member.bounds.bottom*canvas.height&&!found;y+=3)
            for(let x=Math.ceil(member.bounds.left*canvas.width);x<member.bounds.right*canvas.width;x+=3)
              if(window.clusterHit(scene,x,y)===member.id){found=true;break;}
          return {id:member.id,found,height:member.height*member.layout.stem,root:member.root};
        });
        results.push({label,identical,memberHits,rootBounds:scene.rootBounds});
        if(label==='五株 · 同种随机'){
          window.paintCluster(canvas,cluster,{activeId:cluster.members[0].id,progress:0.5,interaction:'wave'});
          const active=canvas.toDataURL();results.at(-1).animated=active!==first;window.paintCluster(canvas,cluster);
        }
      }
      return results;
    })()`);
    for (const result of report) {
      assert.equal(result.identical, true, `${result.label}: stable repaint`);
      assert.ok(
        result.memberHits.every((m) => m.found),
        `${result.label}: every member remains clickable`,
      );
      assert.ok(result.rootBounds.top > 0.65, `${result.label}: roots exclude flower heads`);
    }
    assert.ok(report[1].animated, 'A member animates without redrawing different random heights');
    const heights = report[1].memberHits.map((m) => m.height).sort((a, b) => a - b);
    assert.ok(
      heights.every((height, i) => i === 0 || height - heights[i - 1] > 5),
      'Five sunflowers have distinct heights',
    );
    await win.webContents.executeJavaScript(
      'new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))',
    );
    // A desktop's physical height must not crop the bottom two review panels.
    const contact = await win.webContents.executeJavaScript(`(()=>{
      const canvas=document.createElement('canvas');canvas.width=2240;canvas.height=2280;
      const ctx=canvas.getContext('2d');ctx.fillStyle='#f7f5ed';ctx.fillRect(0,0,2240,2280);
      ctx.fillStyle='#3d493d';ctx.font='32px -apple-system, "PingFang SC", sans-serif';
      [...document.querySelectorAll('section')].forEach((section,i)=>{
        const x=40+(i%2)*1120,y=50+Math.floor(i/2)*760;
        ctx.fillText(section.querySelector('h2').textContent,x,y);
        ctx.drawImage(section.querySelector('canvas'),x,y+30,1040,620);
      });return canvas.toDataURL('image/png').split(',')[1];
    })()`);
    fs.writeFileSync(path.join(output, 'contact.png'), Buffer.from(contact, 'base64'));
    fs.writeFileSync(
      path.join(output, 'report.json'),
      JSON.stringify({ passed: true, report, errors }, null, 2),
    );
    console.log(`CO-PLANTING RENDER QA PASS: ${output}`);
  } catch (error) {
    failed = true;
    console.error(error.stack);
    fs.writeFileSync(
      path.join(output, 'report.json'),
      JSON.stringify({ passed: false, error: error.stack, errors }, null, 2),
    );
  } finally {
    clearTimeout(timeout);
    win.destroy();
    app.exit(failed ? 1 : 0);
  }
});
