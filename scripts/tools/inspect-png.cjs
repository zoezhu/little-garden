const fs = require('node:fs'),
  zlib = require('node:zlib');
const buffer = fs.readFileSync(process.argv[2]);
let pos = 8,
  w,
  h,
  channels,
  compressed = [];
while (pos < buffer.length) {
  const n = buffer.readUInt32BE(pos),
    type = buffer.toString('ascii', pos + 4, pos + 8),
    d = buffer.subarray(pos + 8, pos + 8 + n);
  if (type === 'IHDR') {
    w = d.readUInt32BE(0);
    h = d.readUInt32BE(4);
    if (d[8] !== 8 || d[9] !== 6) throw Error('Requires RGBA8');
    channels = 4;
  }
  if (type === 'IDAT') compressed.push(d);
  pos += 12 + n;
}
const raw = zlib.inflateSync(Buffer.concat(compressed)),
  stride = w * channels,
  pixels = Buffer.alloc(stride * h);
function paeth(a, b, c) {
  const p = a + b - c,
    pa = Math.abs(p - a),
    pb = Math.abs(p - b),
    pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}
for (let y = 0; y < h; y++) {
  const filter = raw[y * (stride + 1)];
  for (let x = 0; x < stride; x++) {
    const i = y * stride + x,
      a = x >= 4 ? pixels[i - 4] : 0,
      b = y ? pixels[i - stride] : 0,
      c = y && x >= 4 ? pixels[i - stride - 4] : 0;
    pixels[i] =
      (raw[y * (stride + 1) + x + 1] + [0, a, b, Math.floor((a + b) / 2), paeth(a, b, c)][filter]) &
      255;
  }
}
let transparent = 0;
const rows = [];
for (let y = 0; y < h; y++) {
  let n = 0;
  for (let x = 0; x < w; x++) {
    const a = pixels[(y * w + x) * 4 + 3];
    if (a < 10) transparent++;
    if (a > 32) n++;
  }
  if (y % 20 === 0) rows.push([y, n]);
}
console.log(JSON.stringify({ w, h, transparent: transparent / (w * h), rows }));
