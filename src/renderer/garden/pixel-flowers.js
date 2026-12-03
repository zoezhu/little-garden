import { plantCatalog } from '../../data/plant-library.js';
import plantPixels from '../../data/plant-pixels.json' with { type: 'json' };
// Small, intentionally schematic seed-packet illustrations. These are drawn
// independently of the grown flower artwork, so choosing a flower leaves its
// eventual appearance to be discovered.
const GRID = 24;
const foliage = { g: '#718650', l: '#9cad70', s: '#af9574' };
const designs = {
  sunflower: {
    colors: { P: '#e4b94e', p: '#f3d36e', C: '#aa7c3d', c: '#c59343' },
    head: [
      '......PPPP......',
      '.....PppppP.....',
      '.PPP.PppppP.PPP.',
      'PpppPPppppPPpppP',
      'PpppppCCCCpppppP',
      '.PpppCCCCCCpppP.',
      'PPppCCccccCCppPP',
      'PpppCCccccCCpppP',
      'PPppCCCCCCCCppPP',
      '.PpppCCCCCCpppP.',
      'PpppppCCCCpppppP',
      'PpppPPppppPPpppP',
      '.PPP.PppppP.PPP.',
      '.....PppppP.....',
      '......PPPP......',
    ],
    top: 0,
  },
  tulip: {
    colors: { P: '#d8898c', p: '#edada9', c: '#f5c7b8' },
    head: [
      '..PP......PP..',
      '.PppP.PP.PppP.',
      'PppppPccPppppP',
      'PpppppccpppppP',
      'PpppppccpppppP',
      'PpppppccpppppP',
      '.PppppccppppP.',
      '.PPpppccpppPP.',
      '..PPppppppPP..',
      '....PPPPPP....',
    ],
    top: 2,
    leaves: 'long',
  },
  daisy: {
    colors: { P: '#c8c2a6', p: '#f1eddd', c: '#dcb451' },
    head: [
      '......PppP......',
      '......PppP......',
      '..Ppp.PppP.ppP..',
      '..PppppppppppP..',
      '...pppccccppp...',
      'PppppccccccppppP',
      'PppppccccccppppP',
      '...pppccccppp...',
      '..PppppppppppP..',
      '..Ppp.PppP.ppP..',
      '......PppP......',
      '......PppP......',
    ],
    top: 2,
  },
  rose: {
    colors: { P: '#c98287', p: '#e8a4a5', c: '#f4c6b9' },
    head: [
      '....PPPPPP....',
      '..PPppppppPP..',
      '.PpppccccpppP.',
      'PppccPPPPccppP',
      'PpcPPppppPPcpP',
      'PpcPpcccpPPcpP',
      'PpcPpppppPPcpP',
      '.PccPPPPPPccP.',
      '.PPccccccccPP.',
      '..PPppppppPP..',
      '....PPPPPP....',
    ],
    top: 2,
  },
  hydrangea: {
    colors: { P: '#91a7cd', p: '#bdc9e5', c: '#dce1ef' },
    head: [
      '......pppp......',
      '....pppccppp....',
      '..ppppcppcpppp..',
      '.ppccppccppccpp.',
      '.pcppcPPPPcppcp.',
      'pppccPPppPPccppp',
      'pccpPPpccpPPpccp',
      'pcppPPpccpPPppcp',
      'ppccpPPppPPpccpp',
      '.ppcppPPPPppcpp.',
      '..ppccppppccpp..',
      '....pppppppp....',
    ],
    top: 1,
  },
  lavender: { colors: { P: '#9180b0', p: '#b6a2ca', c: '#d6c6e1' }, top: 1, leaves: 'slender' },
  daffodil: {
    colors: { P: '#e9dfb4', p: '#fff3c9', c: '#dfb853', C: '#c99c3d' },
    head: [
      '......PppP......',
      '.....PppppP.....',
      '.....PppppP.....',
      '.PPppppppppppPP.',
      'PpppppccccpppppP',
      'PppppcCCCCcppppP',
      '.PpppcCccCcpppP.',
      '..PppcCccCcppP..',
      '...pppccccppp...',
      '..PppppppppppP..',
      '..PpppP..PpppP..',
      '...PPP....PPP...',
    ],
    top: 2,
    leaves: 'long',
  },
  pansy: {
    colors: { P: '#9b86b4', p: '#c5b0d0', c: '#efdca1', C: '#826b99' },
    head: [
      '..PPPP....PPPP..',
      '.PppppP..PppppP.',
      'PppppppPPppppppP',
      'PppppppPPppppppP',
      '.PpppCCCCCCpppP.',
      '..PpcCCccCCcpP..',
      '..PccCCccCCccP..',
      '.PccccCCCCccccP.',
      '.PccccccccccccP.',
      '..PccccccccccP..',
      '....PccccccP....',
      '.....PPPPPP.....',
    ],
    top: 2,
  },
  marigold: {
    colors: { P: '#d88e43', p: '#efac54', c: '#f5cc7c' },
    head: [
      '....PPPPPPPP....',
      '..PPppccppccPP..',
      '.PppccppccppppP.',
      'PPccppccppccppPP',
      'PpppccppccppccpP',
      'PpccppccccccpppP',
      'PpppccccccppccpP',
      'PpccppccppccpppP',
      'PPppccppccppccPP',
      '.PppppccppccppP.',
      '..PPccppccppPP..',
      '....PPPPPPPP....',
    ],
    top: 2,
    leaves: 'slender',
  },
  cosmos: {
    colors: { P: '#d98f9d', p: '#efb1bd', c: '#e4bf64' },
    head: [
      '..PP..PPPP..PP..',
      '.PppPPppppPPppP.',
      '.PppppppppppppP.',
      '..PppppppppppP..',
      'PPppppccccppppPP',
      'PpppppccccpppppP',
      'PpppppccccpppppP',
      'PPppppccccppppPP',
      '..PppppppppppP..',
      '.PppppppppppppP.',
      '.PppPPppppPPppP.',
      '..PP..PPPP..PP..',
    ],
    top: 2,
    leaves: 'slender',
  },
  'saussurea-laniceps': {
    colors: { P: '#b8b6a9', p: '#eee9d9', c: '#faf6e9', C: '#84758c' },
    plant: [
      '......pppp......',
      '....ppccccpp....',
      '...pccccccccp...',
      '..pccCccccCccp..',
      '..pccccccccccp..',
      '..ppcccCccccpp..',
      '..lPpppppppPl...',
      '.llggllllggll...',
      'llg..lggl..gll..',
      '.lgg.lggl.ggl...',
      '..lgglgglggl....',
      '....lggggl......',
      '......gg........',
    ],
    top: 8,
  },
  'rheum-nobile': {
    colors: { P: '#c3bd91', p: '#e7dfac', c: '#f5edca' },
    plant: [
      '.......pp.......',
      '......pccp......',
      '......pccp......',
      '.....pccPcp.....',
      '.....PpcpcP.....',
      '....pccPcccp....',
      '....PcccpccP....',
      '...pccPcccPcp...',
      '...PccpccpccP...',
      '..pccPccPccpcp..',
      '..PccpcccpcccP..',
      '..pPccccPcccPp..',
      '.ll.PppppppP.ll.',
      'llgll..gg..llgll',
      'lgggll.gg.llgggl',
      '.lgggglgglggggl.',
      '..llgglgglggll..',
      '....llggggll....',
      '.......gg.......',
    ],
    top: 2,
  },
  'meconopsis-grandis': {
    colors: { P: '#688cbe', p: '#91b7d9', c: '#c6dce4', C: '#dcbd65' },
    head: [
      '..PPPP..PPPP..',
      '.PppccPPccppP.',
      'PpppccccccpppP',
      'PpppccccccpppP',
      '.PpppCCCCpppP.',
      '.PppCCCCCCppP.',
      '..PppCCCCppP..',
      '.PpppccccpppP.',
      '.PppccccccppP.',
      '..PppccccppP..',
      '...PPppppPP...',
      '.....PPPP.....',
    ],
    top: 2,
    leaves: 'long',
  },
  'androsace-tapete': {
    colors: { P: '#cb91a9', p: '#edbccb', c: '#f5dccb' },
    plant: [
      '.......llpppl.......',
      '....llppppcpllll....',
      '..llppcplpppllpppl..',
      '.lgllppplllgllpcppl.',
      'llpppllglppplgppplll',
      'lppcplgglpcpplgglgll',
      '.lppplgggppplggggll.',
      '..llggggggggggggll..',
    ],
    top: 13,
  },
  'gentiana-sino-ornata': {
    colors: { P: '#6474a9', p: '#899bd0', c: '#b2bfdc' },
    plant: [
      '......Pp..pP......',
      '......PpccpP......',
      '..Pp.pPpccpPp.pP..',
      '..PpcpPpccpPpcpP..',
      '...Pcp.PppP.pcP...',
      '...Pcp..pp..pcP...',
      '....pp..gg..pp....',
      '.l..gg..gg..gg..l.',
      '..lg.gl.gg.lg.gl..',
      '...lg.glgglg.gl...',
      '....lg.lggl.gl....',
      '.....lggggggl.....',
      '.......lggl.......',
      '........gg........',
    ],
    top: 7,
  },
  'oxalis-triangularis': {
    colors: { P: '#76516e', p: '#a57696', c: '#e9c9d4' },
    plant: [
      '........c.......',
      '.......ccc......',
      '..PP...g........',
      '.PppP..g..PP....',
      '..PppP.g.PppP...',
      '.PpppPPgPPpppP..',
      '..PPP..g..PPP...',
      '....g..g..g.....',
      '....g..g..g.....',
      '.PP.g..g..g.PP..',
      'PppPg..g..gPppP.',
      '.PppPP.g.PPppP..',
      'PppppPgggPppppP.',
      '.PPPP..g..PPPP..',
      '......ggg.......',
    ],
    top: 6,
  },
  'convallaria-majalis': {
    colors: { P: '#c9ccaf', p: '#f2eedb', c: '#e0ddbf' },
    plant: [
      '........ggg.....',
      '.......g...Pp...',
      '......g....pp...',
      '..l...g...Pp....',
      '..ll..g...pp....',
      '..lgl.g..Pp.....',
      '..lgllg..pp.....',
      '...lglg.Pp......',
      '...lgllgpp..l...',
      '....lgllg..ll...',
      '....lgglg.lll...',
      '.....lgglglll...',
      '......lgggll....',
      '.......lggl.....',
      '........gg......',
    ],
    top: 6,
  },
  'albuca-spiralis': {
    colors: { P: '#c9b769', p: '#e8dba1', c: '#f4e9bd' },
    plant: [
      '........gg......',
      '.......g..Pp....',
      '.......g.PcpP...',
      '.......g..pp....',
      '......Pp........',
      '.....PcpP.......',
      '......pp........',
      '.......g........',
      '..lll..g..lll...',
      '.lg..l.g.l..gl..',
      '..ll.l.g.l.ll...',
      '.....l.g.l......',
      '....l..g..l.....',
      '.....l.g.l......',
      '......lgl.......',
      '.......g........',
    ],
    top: 5,
  },
  'lithops-lesliei': {
    colors: { P: '#b09a76', p: '#d2bf98', c: '#e4c66e', C: '#8f946f' },
    plant: [
      '.......c.c........',
      '......ccccc.......',
      '.......ccc........',
      '........c.........',
      '..PPPPP..PPPPP....',
      '.PppCppPPCppppP...',
      'PpCppCppPppCpppP..',
      'PppppCppPpppCppP..',
      '.PpppppPPpppppP...',
      '..PPPPPPPPPPPP....',
    ],
    top: 11,
  },
  'mimosa-pudica': {
    colors: { P: '#c18fa9', p: '#e1b5cc', c: '#f0d6df' },
    plant: [
      '..........pcp.....',
      '.........ppcpp....',
      '..l.l.....pcp.....',
      '...lgl.....g......',
      '..l.lgl....g......',
      '.....lgg...g..l.l.',
      '.......gg..glgl...',
      '...l.l..gglgl.l...',
      '....lgl..ggl......',
      '...l.lgl.gg.......',
      '......lggg........',
      '........gg........',
      '........gg........',
    ],
    top: 8,
  },
  tomato: {
    colors: { P: '#b96850', p: '#d98664', c: '#edb08b' },
    plant: [
      '.......ll.......',
      '..lll..gl..lll..',
      '...lgg.gl.ggl...',
      '......gggg......',
      '..gg...gg...gg..',
      '.PppP..gg..PppP.',
      '.PcpP..gg..PcpP.',
      '..PP...gg...PP..',
      '....lllgglll....',
      '.....lggggl.....',
      '....gg.gg.gg....',
      '...PppPggPppP...',
      '...PcpPggPcpP...',
      '....PP.gg.PP....',
      '.......gg.......',
    ],
    top: 6,
  },
  strawberry: {
    colors: { P: '#b96367', p: '#dd9390', c: '#f0c5aa' },
    plant: [
      '.......lll........',
      '..lll.llgll.lll...',
      '.llgll.lgl.llgll..',
      '..lgl..ggg..lgl...',
      '...ggg..g..ggg....',
      '.....ggggggg......',
      '..ggg...g...ggg...',
      '.PpppP..g..PpppP..',
      '.PpcpP..g..PpcpP..',
      '..Ppp...g...ppP...',
      '...P...ggg...P....',
    ],
    top: 10,
  },
  chili: {
    colors: { P: '#b96753', p: '#dc8c66', c: '#edaf7c' },
    plant: [
      '.......lg.......',
      '..ll...gg...ll..',
      '...lgl.gg.lgl...',
      '.....lggggl.....',
      '..gg...gg...gg..',
      '..Pp...gg...Pp..',
      '..Pcp..gg...Pcp.',
      '...Pp..gg....Pp.',
      '....P..gg.....P.',
      '....ll.gg.ll....',
      '.....lggggl.....',
      '.....Ppgg.......',
      '.....PcpP.......',
      '......Pp........',
      '.......P........',
      '.......gg.......',
    ],
    top: 5,
  },
  wheat: {
    colors: { P: '#bb994f', p: '#ddbc6c', c: '#eed99a' },
    plant: [
      '.......c........',
      '......pcp.......',
      '..c...pcp...c...',
      '.pcp..pcp..pcp..',
      '.pcp...P...pcp..',
      '.pcp...g...pcp..',
      '..P....g....P...',
      '..g....g....g...',
      '..g.l..g..l.g...',
      '..g..l.g.l..g...',
      '...g..lgl..g....',
      '...g...g...g....',
      '..l.g..g..g.l...',
      '...l.g.g.g.l....',
      '....lgggggl.....',
      '......ggg.......',
    ],
    top: 5,
  },
  rice: {
    colors: { P: '#bca061', p: '#dfc984', c: '#ede0b1' },
    plant: [
      '.......ggg........',
      '......g...gpc.....',
      '.....g..pc..pc....',
      '..gg.g....pc..pc..',
      '.g..gg..pc..pc....',
      'g.pc.g............',
      'g..pcg.....gg.....',
      'g....g....g..pc...',
      '.g...g...g.pc..pc.',
      '.g.l.g...g...pc...',
      '..g.lg..g.l.......',
      '..g..g.g.l........',
      '...g.g.gl.........',
      '...lgggg..........',
      '....lggl..........',
      '.....gg...........',
    ],
    top: 5,
  },
  corn: {
    colors: { P: '#b6a062', p: '#d4bd82', c: '#e6d59d' },
    plant: [
      '.......p........',
      '.....p.p.p......',
      '......ppp.......',
      '.......g........',
      '..lll..g..lll...',
      '....lglg.lgl....',
      '......gggl......',
      '.......g...Pp...',
      '..lll..g..lgPp..',
      '....lglg.lgll...',
      '......gglgll....',
      '.......ggll.....',
      '..ll...gg.......',
      '...lgl.gg..lll..',
      '.....lggglgl....',
      '.......gg.......',
      '.......gg.......',
      '......gggg......',
    ],
    top: 3,
  },
  pumpkin: {
    colors: { P: '#bd843f', p: '#dda458', c: '#efc480' },
    plant: [
      '..llll....llll......',
      '.llggll..llggll.....',
      '..lggl....lggl......',
      '....ggg..ggg........',
      '.......gg...........',
      '....gggggggggg......',
      '..PPgPP.....PPgPP...',
      '.PppPppP...PppPppP..',
      'PpcpPpcpP.PpcpPpcpP.',
      'PpcpPpcpP.PpcpPpcpP.',
      '.PppPppP...PppPppP..',
      '..PPPPP.....PPPPP...',
    ],
    top: 9,
  },
  eggplant: {
    colors: { P: '#765b81', p: '#9b7ba7', c: '#c2a7c7' },
    plant: [
      '.......ll.......',
      '..llll.gl.llll..',
      '.llggllggllggll.',
      '...lgg.ggggl....',
      '.....gggg.......',
      '..lll..gg..lll..',
      '.llgll.gg.llgll.',
      '...gg..gg..gg...',
      '..PlpP.gg.PlpP..',
      '..PcpP.gg.PcpP..',
      '..PcpP.gg.PcpP..',
      '...PP..gg..PP...',
      '.....llggll.....',
      '.......gg.......',
    ],
    top: 7,
  },
  pea: {
    colors: { P: '#7e9b56', p: '#a9bd72', c: '#d5dfa3' },
    plant: [
      '.........ll.......',
      '...ll....g.l......',
      '..lgll..gg........',
      '...lggl.gg.lll....',
      '......gggglgll....',
      '..gg...gg.gg......',
      '.PpP...gg...PpP...',
      '.Pcp...gg...pcP...',
      '..Pp...gg...pP....',
      '...P...gg...P.....',
      '....ll.gg.ll......',
      '.....lggggl.......',
      '.....gggggg.......',
      '.....gg.gg........',
    ],
    top: 7,
  },
  cotton: {
    colors: { P: '#b4a58a', p: '#ece8da', c: '#fff9eb' },
    plant: [
      '.........ppp......',
      '........pcccp.....',
      '........pcccp.....',
      '.........PPP......',
      '..llll....g.......',
      '.llggll..gg.lll...',
      '...lggl..gglgll...',
      '..ppp.ggggg.......',
      '.pcccp...gg.ppp...',
      '.pcccp...g.pcccp..',
      '..PPPgg..g.pcccp..',
      '......gggg..PPP...',
      '.....llgggggg.....',
      '.......gg.ll......',
      '.......gg.........',
    ],
    top: 6,
  },
};

function flowerPixels(design) {
  const rows = Array.from({ length: GRID }, () => Array(GRID).fill('.'));
  const stamp = (pattern, x, y) =>
    pattern.forEach((row, dy) =>
      [...row].forEach((color, dx) => {
        if (color !== '.' && rows[y + dy] && x + dx >= 0 && x + dx < GRID)
          rows[y + dy][x + dx] = color;
      }),
    );
  // Low cushions, woolly rosettes and bract towers need their own silhouettes;
  // the shared stalk would otherwise turn every plant into the same tall flower.
  if (design.plant) {
    const width = Math.max(...design.plant.map((row) => row.length));
    stamp(design.plant, Math.floor((GRID - width) / 2), design.top);
  } else {
    stamp(['gg', 'gg', 'gg', 'gg', 'gg', 'gg', 'gg', 'gg', 'gg', 'gg', 'gg', 'gg'], 11, 9);
    if (design.leaves === 'long') {
      stamp(
        [
          'll......ll',
          'lg......gl',
          'lgg....ggl',
          '.lgg..ggl.',
          '.lgg..ggl.',
          '..lggggl..',
          '...lggl...',
        ],
        7,
        13,
      );
    } else if (design.leaves === 'slender') {
      stamp(
        [
          'll..........ll',
          '.ll........ll.',
          '..lg......gl..',
          '...lg....gl...',
          '....lg..gl....',
          '.....lggl.....',
        ],
        5,
        15,
      );
    } else {
      stamp(
        ['llll....llll', 'lggll..llggl', '.lgggllgggl.', '..llggggll..', '....lggl....'],
        6,
        15,
      );
    }
    if (design.head) {
      const width = Math.max(...design.head.map((row) => row.length));
      stamp(design.head, Math.floor((GRID - width) / 2), design.top);
    } else {
      // Three tidy lavender spikes; color blocks suggest flowers without depicting
      // the detailed mature spray used by the desktop plant.
      const spike = ['.pp.', 'pccp', 'PppP', '.pp.', 'pccp', 'PppP', '.pp.'];
      stamp(['g', 'g', 'g', 'g', 'g', 'g', 'g', 'g', 'g'], 6, 9);
      stamp(['g', 'g', 'g', 'g', 'g', 'g', 'g', 'g', 'g'], 17, 9);
      stamp(spike, 5, 5);
      stamp(spike, 10, 1);
      stamp(spike, 16, 5);
      stamp(['.g......g.', '..g....g..', '...gggg...'], 7, 17);
    }
  }
  // Every card keeps the same soil baseline, regardless of the plant's height.
  stamp(['....ssssssss....', '..ssssssssssss..', 'ssssssssssssssss'], 4, 21);
  return rows;
}

/** Paint a crisp, transparent pixel illustration into a seed-picker canvas. */
export function paintPixelFlower(canvas, kindId) {
  const design =
      plantCatalog.pixels[kindId] || plantPixels[kindId] || designs[kindId] || designs.sunflower,
    ctx = canvas.getContext('2d');
  if (!ctx) return;
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.imageSmoothingEnabled = false;
  const cell = Math.max(1, Math.floor(Math.min(canvas.width, canvas.height) / GRID));
  const x0 = Math.floor((canvas.width - GRID * cell) / 2),
    y0 = Math.floor((canvas.height - GRID * cell) / 2);
  const palette = { ...foliage, ...design.colors },
    pixels = flowerPixels(design);
  pixels.forEach((row, y) =>
    row.forEach((color, x) => {
      if (color === '.') return;
      ctx.fillStyle = palette[color];
      ctx.fillRect(x0 + x * cell, y0 + y * cell, cell, cell);
    }),
  );
  ctx.restore();
}
