const { app, BrowserWindow } = require('electron');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const { pathToFileURL } = require('node:url');
const { qaDirectory } = require('../lib/release-paths.cjs');
const { normalizeGarden } = require('../../src/domain/garden.cjs');
const { mergeClusters } = require('../../src/domain/co-planting.cjs');
const { create, DAY } = require('../../src/domain/lifecycle.cjs');
const { DEFAULT_SETTINGS } = require('../../src/domain/preferences.cjs');
const catalog = require('../../src/data/species.json');
const crops = catalog.filter((kind) => kind.category === 'crop');

const root = path.join(__dirname, '../..'),
  output = qaDirectory(root, 'crop-rendering'),
  temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'little-garden-crop-rendering-'));
app.setPath('userData', path.join(temporary, 'userData'));
app.commandLine.appendSwitch('disable-renderer-backgrounding');

function cluster(kinds, pot) {
  let garden = normalizeGarden(
    {
      flowers: kinds.map((kind, index) => ({
        id: `crop-qa-${index}`,
        flower: { ...create(kind, '', 0), bloomed: 100 * DAY, checked: 105 * DAY },
        settings: { ...DEFAULT_SETTINGS, pot },
      })),
    },
    DEFAULT_SETTINGS,
  );
  for (let i = 1; i < kinds.length; i++)
    garden = mergeClusters(garden, `crop-qa-${i}`, 'crop-qa-0', { seed: 18 });
  const group = garden.clusters[0];
  return {
    ...group,
    members: group.memberIds.map((id) => ({
      ...garden.flowers.find((plant) => plant.id === id),
      mirrored: false,
    })),
  };
}

app.whenReady().then(async () => {
  fs.mkdirSync(output, { recursive: true });
  const html = path.join(temporary, 'preview.html');
  const url = (file) => pathToFileURL(path.join(root, file)).href;
  fs.writeFileSync(
    html,
    `<!doctype html><html><script type="module">
    import * as painter from ${JSON.stringify(url('src/rendering/plant-renderer.js'))};
    import * as shared from ${JSON.stringify(url('src/rendering/co-planting-renderer.js'))};
    import {assets} from ${JSON.stringify(url('src/rendering/plant-sources.js'))};
    import {speciesList} from ${JSON.stringify(url('src/data/species.js'))};
    import {canvasBounds} from ${JSON.stringify(url('src/rendering/canvas-bounds.js'))};
    import * as pots from ${JSON.stringify(url('src/rendering/pot-renderer.js'))};
    window.prepared=painter.ready.then(()=>Object.assign(window,{painter,shared,assets,speciesList,canvasBounds,pots}));
    </script></html>`,
  );
  const win = new BrowserWindow({
    show: false,
    webPreferences: { contextIsolation: true, sandbox: true, backgroundThrottling: false },
  });
  const errors = [];
  win.webContents.on('console-message', ({ level, message }) => {
    if (level >= 3 || /unavailable|Missing|Unready|TypeError/.test(message)) errors.push(message);
  });
  const timeout = setTimeout(() => app.exit(1), 90000);
  let failed = false;
  try {
    await win.loadFile(html);
    await win.webContents.executeJavaScript('window.prepared.then(() => true)');
    const result = await win.webContents.executeJavaScript(`(()=>{
      const reports=[],images={},crops=speciesList.filter(kind=>kind.growthStages);
      const animationBefore=painter.plantMeshAvailable('sunflower');
      for(const kind of crops){
        const board=document.createElement('canvas');board.width=900;board.height=1480;
        const ctx=board.getContext('2d');ctx.fillStyle='#f6f4eb';ctx.fillRect(0,0,board.width,board.height);
        ctx.fillStyle='#455840';ctx.font='28px sans-serif';ctx.fillText(kind.name+' · App 实际渲染',30,40);
        const stages=[];
        for(const [index,step] of kind.growthStages.entries()){
          const canvas=document.createElement('canvas');canvas.width=280;canvas.height=310;
          const flower={kind:kind.id,growth:step.day*86400000,wilt:0,dead:false,bloomed:index===11?step.day*86400000:null};
          painter.paint(canvas,flower);
          const box=canvasBounds(canvas),asset=assets[kind.id][step.key];
          const source=asset.source,sourceWidth=source.width;
          const image=canvas.toDataURL();painter.paint(canvas,flower);
          stages.push({key:step.key,box,sourceWidth,identical:image===canvas.toDataURL(),ground:asset.sourceGround});
          const x=(index%3)*300+10,y=Math.floor(index/3)*350+70;
          ctx.drawImage(canvas,x,y);ctx.fillText(String(index+1).padStart(2,'0')+' '+step.label,x+20,y+332);
        }
        images[kind.id]=board.toDataURL('image/png').split(',')[1];reports.push({kind:kind.id,stages});
      }
      const pots=document.createElement('canvas');pots.width=1500;pots.height=Math.ceil(crops.length/5)*350;
      const pc=pots.getContext('2d');pc.fillStyle='#f6f4eb';pc.fillRect(0,0,pots.width,pots.height);
      crops.forEach((kind,i)=>{
        const c=document.createElement('canvas');c.width=280;c.height=300;
        painter.paint(c,{kind:kind.id,growth:kind.days*86400000,wilt:0,bloomed:1},'cream');
        pc.drawImage(c,(i%5)*300,Math.floor(i/5)*350);pc.fillStyle='#455840';pc.font='22px sans-serif';
        pc.fillText(kind.name,(i%5)*300+30,Math.floor(i/5)*350+330);
      });images.pots=pots.toDataURL('image/png').split(',')[1];
      const buriedRoots=[],cornPots=document.createElement('canvas');cornPots.width=1500;cornPots.height=330;
      const cornContext=cornPots.getContext('2d');cornContext.fillStyle='#f6f4eb';cornContext.fillRect(0,0,1500,330);
      for(const [index,id] of Object.keys(window.pots.potDefinitions).entries()){
        const actual=document.createElement('canvas'),expected=document.createElement('canvas');
        actual.width=expected.width=280;actual.height=expected.height=300;
        painter.paint(actual,{kind:'corn',growth:40*86400000,wilt:0,bloomed:1},id);
        const layout=window.pots.potLayout('corn','bloom',id,280,300),{pot}=layout;
        expected.getContext('2d').drawImage(window.pots.potAssets[id].source,pot.x,pot.y,pot.width,pot.height);
        const a=actual.getContext('2d').getImageData(0,0,280,300).data,b=expected.getContext('2d').getImageData(0,0,280,300).data;
        const top=Math.ceil(pot.y+window.pots.potDefinitions[id].frontSoilY*pot.scale)+1;
        let changed=0,maxDifference=0;
        for(let offset=top*280*4;offset<a.length;offset+=4){
          const difference=Math.max(...[0,1,2,3].map(channel=>Math.abs(a[offset+channel]-b[offset+channel])));
          if(difference>1)changed++;maxDifference=Math.max(maxDifference,difference);
        }
        cornContext.drawImage(actual,index*300,0);cornContext.fillStyle='#455840';cornContext.font='18px sans-serif';cornContext.fillText(id,index*300+30,320);
        buriedRoots.push({pot:id,changedPixels:changed,maxDifference});
      }
      images['corn-pots']=cornPots.toDataURL('image/png').split(',')[1];
      return {reports,images,buriedRoots,animationBefore,animationAfter:painter.plantMeshAvailable('sunflower')};
    })()`);
    assert.deepEqual(
      result.reports.map(({ kind }) => kind),
      crops.map(({ id }) => id),
      'every selectable crop renders all its authored stages',
    );
    for (const check of result.buriedRoots)
      assert.ok(
        check.maxDifference <= 8,
        `${check.pot}: no visible support roots on the wall (at most 8/255 channel rounding at resampled mask edges)`,
      );
    assert.equal(
      result.animationAfter,
      result.animationBefore,
      'crop fallback preserves flower animation',
    );
    for (const { kind, stages } of result.reports) {
      assert.equal(stages.length, 12);
      for (const stage of stages) {
        assert.ok(
          stage.box.r > stage.box.l && stage.box.b > stage.box.t,
          `${kind}/${stage.key}: visible painting`,
        );
        assert.ok(stage.sourceWidth <= 512, 'native frame memory remains bounded');
        assert.ok(stage.identical, 'repainting does not alter the drawing');
        assert.equal(stage.ground, 850);
        assert.ok(
          stage.box.l > 0 && stage.box.r < 280 && stage.box.t > 0 && stage.box.b < 310,
          `${kind}/${stage.key}: complete silhouette`,
        );
      }
    }
    const mixedCases = [
      { name: 'existing', kinds: ['sunflower', 'corn', 'pumpkin'] },
      { name: 'low-crops', kinds: ['sunflower', 'pineapple', 'blueberry'] },
      { name: 'tall-crops', kinds: ['sunflower', 'cape-gooseberry', 'red-okra', 'coffee'] },
    ].flatMap(({ name, kinds }) =>
      ['soil', 'cream'].map((pot) => ({ name, group: cluster(kinds, pot) })),
    );
    const mixed = await win.webContents.executeJavaScript(`(()=>{
      const cases=${JSON.stringify(mixedCases)}, reports=[], images={};
      for(const {name,group} of cases){
        const canvas=document.createElement('canvas');canvas.width=1100;canvas.height=620;
        const scene=shared.paintCluster(canvas,group),first=canvas.toDataURL();shared.paintCluster(canvas,group);
        const hits=scene.members.map(member=>{
          let found=false;for(let y=Math.ceil(member.bounds.top*canvas.height);y<member.bounds.bottom*canvas.height&&!found;y+=3)
            for(let x=Math.ceil(member.bounds.left*canvas.width);x<member.bounds.right*canvas.width;x+=3)
              if(shared.clusterHit(scene,x,y)===member.id){found=true;break;}
          return {id:member.id,found};
        });
        reports.push({name,pot:group.settings.pot,hits,stable:first===canvas.toDataURL(),rootBounds:scene.rootBounds});
        const review=document.createElement('canvas');review.width=canvas.width;review.height=canvas.height;
        const ctx=review.getContext('2d');ctx.fillStyle='#f6f4eb';ctx.fillRect(0,0,review.width,review.height);
        ctx.drawImage(canvas,0,0);images['mixed-'+name+'-'+group.settings.pot]=review.toDataURL('image/png').split(',')[1];
      }return {reports,images};
    })()`);
    for (const item of mixed.reports) {
      assert.ok(item.stable);
      assert.ok(
        item.hits.every((hit) => hit.found),
        'flower and crop remain independently selectable',
      );
      assert.ok(item.rootBounds.top > 0.6);
    }
    for (const [name, png] of Object.entries({ ...result.images, ...mixed.images }))
      fs.writeFileSync(path.join(output, `${name}.png`), Buffer.from(png, 'base64'));
    await win.loadFile(path.join(root, 'src/renderer/previews/plant-motion.html'));
    await win.webContents.executeJavaScript('window.organicPreview.ready.then(() => true)');
    const preview = await win.webContents.executeJavaScript(`(() => {
      const report = [];
      for (const kind of organicPreview.species) {
        organicPreview.setSpecies(kind.id);
        if (organicPreview.stagesFor(kind.id).length === 12) organicPreview.play();
        const cards = [...document.querySelectorAll('.plant-card')];
        report.push({kind:kind.id, stages:cards.length, labels:cards.every(card=>card.querySelector('.stage-label').textContent && card.querySelector('canvas').getAttribute('aria-label')), playing:organicPreview.state.playing});
      }
      organicPreview.setView('overview');organicPreview.play();
      return {species:report, total:document.querySelectorAll('.plant-card').length, overviewVisible:!document.querySelector('#gallery').hidden};
    })()`);
    assert.equal(preview.species.length, catalog.length);
    for (const item of preview.species) {
      assert.ok(item.labels);
      if (result.reports.some(({ kind }) => kind === item.kind)) {
        assert.equal(item.stages, 12);
        assert.equal(
          item.playing,
          false,
          'crop preview shows authored stages without promising animation',
        );
      } else assert.equal(item.stages, 3);
    }
    assert.equal(
      preview.total,
      catalog.reduce((count, kind) => count + (kind.growthStages?.length || 3), 0),
    );
    assert.equal(preview.overviewVisible, true, 'overview includes both flowers and crops');
    assert.deepEqual(errors, []);
    fs.writeFileSync(
      path.join(output, 'report.json'),
      JSON.stringify(
        {
          passed: true,
          stages: result.reports,
          buriedRoots: result.buriedRoots,
          mixed: mixed.reports,
          preview,
          errors,
        },
        null,
        2,
      ),
    );
    console.log(`CROP RENDERING QA PASS: ${output}`);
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
