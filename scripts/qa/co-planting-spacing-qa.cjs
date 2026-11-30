// Render spacing at native desktop dimensions, using only a disposable profile.
const { app, BrowserWindow } = require('electron');
const fs = require('node:fs'),
  os = require('node:os'),
  path = require('node:path');
const assert = require('node:assert/strict');
const { pathToFileURL } = require('node:url');
const { qaDirectory } = require('../lib/release-paths.cjs');
const { normalizeGarden } = require('../../src/domain/garden.cjs');
const { mergeClusters } = require('../../src/domain/co-planting.cjs');
const { create, DAY } = require('../../src/domain/lifecycle.cjs');
const { DEFAULT_SETTINGS } = require('../../src/domain/preferences.cjs');
const { clusterDimensions } = require('../../src/main/co-planting-placement.cjs');
const spacingConfig = require('../../src/data/co-planting-spacing.json');
const profiles = require('../../src/data/co-planting.json');
const root = path.join(__dirname, '../..'),
  out = qaDirectory(root, 'co-planting-spacing'),
  temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'bloom-spacing-qa-'));
app.setPath('userData', path.join(temporary, 'profile'));
app.commandLine.appendSwitch('disable-renderer-backgrounding');
const now = Date.now(),
  spacings = [...new Set([25, 40, 50, spacingConfig.default, 100, 160])].sort((a, b) => a - b);
function fixture(kinds, pot, size) {
  let garden = normalizeGarden(
    {
      flowers: kinds.map((kind, index) => ({
        id: `spacing-${index}`,
        flower: {
          ...create(kind, `间距 ${index + 1}`, now - 100 * DAY),
          checked: now,
          lastSeen: now,
          bloomed: now - 8 * DAY,
        },
        settings: { ...DEFAULT_SETTINGS, pot, size },
      })),
    },
    DEFAULT_SETTINGS,
  );
  for (let index = 1; index < kinds.length; index++)
    garden = mergeClusters(garden, `spacing-${index}`, 'spacing-0', { seed: 37 });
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
  fs.mkdirSync(out, { recursive: true });
  const cases = [];
  for (const kind of Object.keys(profiles))
    for (const count of [2, 5])
      for (const pot of ['soil', 'cream'])
        cases.push({
          label: `${kind}/${count}/${pot}`,
          cluster: fixture(Array(count).fill(kind), pot, 220),
        });
  for (const size of [160, 280])
    for (const count of [2, 3, 4, 5])
      for (const pot of ['soil', 'cream', 'enamel', 'pixel'])
        cases.push({
          label: `mixed/${count}/${pot}/${size}`,
          cluster: fixture(
            ['sunflower', 'hydrangea', 'androsace-tapete', 'cosmos', 'lithops-lesliei'].slice(
              0,
              count,
            ),
            pot,
            size,
          ),
        });
  const reviews = [
    { label: '两株 · 土壤', cluster: fixture(['sunflower', 'tulip'], 'soil', 160) },
    { label: '五株 · 土壤', cluster: fixture(Array(5).fill('sunflower'), 'soil', 160) },
    { label: '两株 · 白陶盆', cluster: fixture(['sunflower', 'tulip'], 'cream', 160) },
    {
      label: '五株 · 白陶盆',
      cluster: fixture(['sunflower', 'tulip', 'daisy', 'cosmos', 'lavender'], 'cream', 160),
    },
  ];
  for (const item of [...cases, ...reviews])
    item.dimensions = spacings.map((spacing) => ({
      spacing,
      ...clusterDimensions(item.cluster.settings.size, item.cluster.memberIds.length, spacing),
    }));
  const html = path.join(temporary, 'spacing.html');
  fs.writeFileSync(
    html,
    `<!doctype html><script type="module">import {ready,paintCluster,clusterHit,clusterAspect} from ${JSON.stringify(pathToFileURL(path.join(root, 'src/rendering/co-planting-renderer.js')).href)};window.prepared=ready.then(()=>{window.paintCluster=paintCluster;window.clusterHit=clusterHit;window.clusterAspect=clusterAspect;});</script>`,
  );
  const win = new BrowserWindow({
    width: 900,
    height: 700,
    show: false,
    webPreferences: { contextIsolation: true, sandbox: true, backgroundThrottling: false },
  });
  let failed = false;
  const errors = [],
    timeout = setTimeout(() => app.exit(1), 180000);
  win.webContents.on('console-message', (event) => {
    if (event.level === 'error' || event.level === 3) errors.push(event.message);
  });
  try {
    await win.loadFile(html);
    await win.webContents.executeJavaScript('window.prepared');
    const result = await win.webContents.executeJavaScript(`(()=>{
      const cases=${JSON.stringify(cases)},reviews=${JSON.stringify(reviews)},spacings=${JSON.stringify(spacings)},defaultSpacing=${JSON.stringify(spacingConfig.default)},reports=[];
      const canvas=document.createElement('canvas');
      // Keep exact pixel comparisons on one raster backend across repeated readbacks.
      canvas.getContext('2d',{willReadFrequently:true});
      function render(item,dimension){
        canvas.width=dimension.width*2;canvas.height=(dimension.height-35)*2;
        const cluster={...item.cluster,spacing:dimension.spacing},before=JSON.stringify(cluster),scene=window.paintCluster(canvas,cluster),ctx=canvas.getContext('2d');
        const edges=[ctx.getImageData(0,0,canvas.width,2),ctx.getImageData(0,canvas.height-2,canvas.width,2),ctx.getImageData(0,0,2,canvas.height),ctx.getImageData(canvas.width-2,0,2,canvas.height)];
        const clippedEdges=edges.map((image,index)=>image.data.some((v,i)=>i%4===3&&v>20)?['top','bottom','left','right'][index]:null).filter(Boolean),cropped=clippedEdges.length>0;
        let neededWidth=0;
        if(cropped){
          const padded=document.createElement('canvas');padded.width=canvas.width+1200;padded.height=canvas.height;window.paintCluster(padded,cluster);
          const pixels=padded.getContext('2d').getImageData(0,0,padded.width,padded.height).data;let left=padded.width,right=0;
          for(let y=0;y<padded.height;y++)for(let x=0;x<padded.width;x++)if(pixels[(y*padded.width+x)*4+3]>20){left=Math.min(left,x);right=Math.max(right,x);}
          neededWidth=2*Math.max(0,600-left,right-(600+canvas.width));
        }
        const roots=scene.members.map(m=>({id:m.id,x:m.root.x,y:m.root.y,factor:m.factor,lean:m.lean,height:m.height})).sort((a,b)=>a.id.localeCompare(b.id));
        const rootWidth=(scene.rootBounds.right-scene.rootBounds.left)*canvas.width;
        const span=Math.max(...roots.map(m=>m.x))-Math.min(...roots.map(m=>m.x));
        let legacyMatches=true;
        if(dimension.spacing===100){const previous=canvas.toDataURL(),legacy={...cluster};delete legacy.spacing;window.paintCluster(canvas,legacy);legacyMatches=previous===canvas.toDataURL()&&window.clusterAspect(legacy)===window.clusterAspect(cluster);}
        const pixels=ctx.getImageData(0,0,canvas.width,canvas.height).data;
        let hit=false;
        for(let y=2;y<canvas.height-2&&!hit;y+=3)for(let x=2;x<canvas.width-2;x+=3){
          if(pixels[(y*canvas.width+x)*4+3]>70&&window.clusterHit(scene,x,y)){hit=true;break;}
        }
        return {spacing:dimension.spacing,cropped,clippedEdges,neededWidth,roots,rootWidth,span,hit,legacyMatches,unchanged:before===JSON.stringify(cluster),aspect:window.clusterAspect(cluster),nativeAspect:canvas.width/canvas.height};
      }
      for(const item of cases) reports.push({label:item.label,variants:item.dimensions.map(d=>render(item,d))});
      const contact=document.createElement('canvas');contact.width=700*spacings.length;contact.height=1120;
      const ctx=contact.getContext('2d');ctx.fillStyle='#f7f5ed';ctx.fillRect(0,0,contact.width,contact.height);ctx.fillStyle='#3d493d';ctx.font='18px -apple-system,"PingFang SC",sans-serif';
      reviews.forEach((item,row)=>item.dimensions.forEach((dimension,column)=>{
        render(item,dimension);const x=column*700+(700-dimension.width)/2,y=row*280;
        ctx.fillText(item.label+' · '+dimension.spacing+'%',column*700+24,y+28);
        ctx.drawImage(canvas,x,y+48,dimension.width,dimension.height-35);
      }));
      const compact=document.createElement('canvas');compact.width=900;compact.height=560;
      const compactContext=compact.getContext('2d');compactContext.fillStyle='#f7f5ed';compactContext.fillRect(0,0,900,560);compactContext.fillStyle='#3d493d';compactContext.font='18px -apple-system,"PingFang SC",sans-serif';
      reviews.forEach((item,index)=>{const dimension=item.dimensions.find(d=>d.spacing===defaultSpacing);render(item,dimension);const left=(index%2)*450,top=Math.floor(index/2)*280;compactContext.fillText(item.label+' · 默认'+defaultSpacing+'%',left+24,top+28);compactContext.drawImage(canvas,left+(450-dimension.width)/2,top+48,dimension.width,dimension.height-35);});
      return {reports,png:contact.toDataURL('image/png').split(',')[1],compact:compact.toDataURL('image/png').split(',')[1]};
    })()`);
    fs.writeFileSync(path.join(out, 'spacing-comparison.png'), Buffer.from(result.png, 'base64'));
    fs.writeFileSync(
      path.join(out, `default-${spacingConfig.default}.png`),
      Buffer.from(result.compact, 'base64'),
    );
    fs.writeFileSync(path.join(out, 'diagnostics.json'), JSON.stringify(result.reports, null, 2));
    for (const { label, variants } of result.reports) {
      const normal = variants.find((variant) => variant.spacing === 100);
      assert.ok(
        variants.every(
          (variant, index) => index === 0 || variant.rootWidth > variants[index - 1].rootWidth,
        ),
        `${label}: shared soil/rim width follows spacing`,
      );
      for (const variant of variants) {
        assert.equal(
          variant.cropped,
          false,
          `${label}/${variant.spacing}: artwork is not clipped at ${variant.clippedEdges}`,
        );
        assert.equal(
          variant.legacyMatches,
          true,
          `${label}: legacy missing spacing keeps 100% pixels`,
        );
        assert.ok(variant.hit, `${label}/${variant.spacing}: moved artwork remains clickable`);
        assert.equal(variant.unchanged, true, `${label}: drawing never rewrites random parameters`);
        assert.ok(
          Math.abs(variant.aspect - variant.nativeAspect) < 1e-10,
          `${label}: preview/native aspect matches`,
        );
        assert.ok(
          Math.abs(variant.span / normal.span - variant.spacing / 100) < 1e-8,
          `${label}: root distances scale proportionally`,
        );
        for (let index = 0; index < variant.roots.length; index++)
          for (const key of ['y', 'factor', 'lean', 'height'])
            assert.ok(
              Math.abs(variant.roots[index][key] - normal.roots[index][key]) < 1e-8,
              `${label}/${variant.spacing}: ${key} remains fixed`,
            );
      }
    }
    assert.deepEqual(errors, []);
    fs.writeFileSync(path.join(out, 'spacing-comparison.png'), Buffer.from(result.png, 'base64'));
    fs.writeFileSync(
      path.join(out, 'report.json'),
      JSON.stringify(
        {
          passed: true,
          cases: result.reports.length,
          variants: result.reports.length * spacings.length,
          reports: result.reports,
          errors,
        },
        null,
        2,
      ),
    );
    console.log(
      'CO-PLANTING SPACING QA PASS: ' +
        result.reports.length * spacings.length +
        ' variants; ' +
        out,
    );
  } catch (error) {
    failed = true;
    console.error(error.stack);
    fs.writeFileSync(
      path.join(out, 'report.json'),
      JSON.stringify({ passed: false, error: error.stack, errors }, null, 2),
    );
  } finally {
    clearTimeout(timeout);
    win.destroy();
    app.exit(failed ? 1 : 0);
  }
});
