import { ready as sourcesReady, assets, species, stages } from './plant-sources.js';
import { rigs, weightFor, poseFor, GESTURE_DURATION } from './plant-rig.js';
import * as approved from './cosmos-bloom-renderer.js';
import { branches as approvedBranches } from './cosmos-bloom-rig.js';
import { organGrowth, organCoordinates, stemPoint, stemAttachedPoint } from './growth-profile.js';
import { interactionPose, interactionShape } from './interaction-motion.js';
import { plantSource } from './plant-cutout.js';
export { assets, species, stages };
export const size = 1000;
const grid = 256,
  surface = document.createElement('canvas');
surface.width = surface.height = size;
const gl = surface.getContext('webgl', {
  alpha: true,
  premultipliedAlpha: true,
  antialias: false,
  preserveDrawingBuffer: true,
});
const preserved = document.createElement('canvas');
preserved.width = preserved.height = size;
const pc = preserved.getContext('2d');
const rest = new Float32Array((grid + 1) ** 2 * 2),
  basePositions = new Float32Array(rest.length),
  positions = new Float32Array(rest.length),
  uv = new Float32Array(rest.length);
let program,
  positionBuffer,
  indexBuffer,
  indices,
  lastKey = '',
  lastSeconds = NaN,
  lastGrowth = '',
  lastInteraction = '';

function shader(type, code) {
  const s = gl.createShader(type);
  gl.shaderSource(s, code);
  gl.compileShader(s);
  if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw Error(gl.getShaderInfoLog(s));
  return s;
}
function initialize() {
  if (!gl) throw Error('The original-painting animation requires WebGL');
  program = gl.createProgram();
  gl.attachShader(
    program,
    shader(
      gl.VERTEX_SHADER,
      'attribute vec2 position;attribute vec2 uv;varying vec2 tex;void main(){tex=uv;gl_Position=vec4(position.x/500.0-1.0,1.0-position.y/500.0,0.,1.);}',
    ),
  );
  gl.attachShader(
    program,
    shader(
      gl.FRAGMENT_SHADER,
      'precision mediump float;uniform sampler2D painting;varying vec2 tex;void main(){gl_FragColor=texture2D(painting,tex);}',
    ),
  );
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw Error(gl.getProgramInfoLog(program));
  gl.useProgram(program);
  for (let y = 0; y <= grid; y++)
    for (let x = 0; x <= grid; x++) {
      const i = y * (grid + 1) + x;
      rest[2 * i] = (x / grid) * 1000;
      rest[2 * i + 1] = (y / grid) * 1000;
      uv[2 * i] = x / grid;
      uv[2 * i + 1] = y / grid;
    }
  if (!gl.getExtension('OES_element_index_uint')) throw Error('Missing 32-bit mesh indices');
  indices = new Uint32Array(grid * grid * 6);
  let cursor = 0;
  for (let y = 0; y < grid; y++)
    for (let x = 0; x < grid; x++) {
      const a = y * (grid + 1) + x,
        b = a + 1,
        c = a + grid + 1,
        d = c + 1;
      for (const n of [a, c, b, b, c, d]) indices[cursor++] = n;
    }
  positionBuffer = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, positionBuffer);
  gl.bufferData(gl.ARRAY_BUFFER, positions.byteLength, gl.DYNAMIC_DRAW);
  const p = gl.getAttribLocation(program, 'position');
  gl.enableVertexAttribArray(p);
  gl.vertexAttribPointer(p, 2, gl.FLOAT, false, 0, 0);
  const ub = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, ub);
  gl.bufferData(gl.ARRAY_BUFFER, uv, gl.STATIC_DRAW);
  const u = gl.getAttribLocation(program, 'uv');
  gl.enableVertexAttribArray(u);
  gl.vertexAttribPointer(u, 2, gl.FLOAT, false, 0, 0);
  indexBuffer = gl.createBuffer();
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, indexBuffer);
  gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, indices, gl.STATIC_DRAW);
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
  gl.enable(gl.BLEND);
  gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  gl.clearColor(0, 0, 0, 0);
  gl.viewport(0, 0, 1000, 1000);
}

function prepare(asset) {
  if (asset.texture) return;
  asset.texture = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, asset.texture);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, asset.source);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  asset.influences = asset.rig.branches.map((branch) => {
    const dx = branch.end[0] - branch.root[0],
      dy = branch.end[1] - branch.root[1],
      length = Math.hypot(dx, dy),
      ux = dx / length,
      uy = dy / length;
    const points = [],
      weights = [],
      along = [],
      across = [];
    for (let i = 0; i < rest.length / 2; i++) {
      const x = rest[i * 2],
        y = rest[i * 2 + 1],
        q = (x - branch.root[0]) * ux + (y - branch.root[1]) * uy;
      if (q <= 0) continue;
      const weight = weightFor(branch, asset.rig, x, y);
      if (!weight) continue;
      points.push(i);
      weights.push(weight);
      along.push(q);
      across.push(-(x - branch.root[0]) * uy + (y - branch.root[1]) * ux);
    }
    return {
      branch,
      length,
      ux,
      uy,
      points: Uint32Array.from(points),
      weights: Float32Array.from(weights),
      along: Float32Array.from(along),
      across: Float32Array.from(across),
    };
  });
}

export const ready = Promise.all([sourcesReady, approved.ready]).then(() => {
  initialize();
  for (const { id } of species)
    for (const [stage, asset] of Object.entries(assets[id])) {
      if (asset.static) continue;
      const config =
        id === 'cosmos' && stage === 'bloom'
          ? { groundTop: 0.842, branches: approvedBranches }
          : rigs[`${id}/${stage}`];
      if (!config) throw Error(`Missing authored anatomy: ${id}/${stage}`);
      asset.rig = config;
      asset.rootY = config.groundTop * 1000;
      asset.joints = config.branches.map((branch) => ({
        name: branch.id,
        x: branch.root[0],
        y: branch.root[1],
      }));
    }
  return true;
});

/** Shared output: copy/draw immediately before requesting another asset. */
export function frame(
  kind,
  stage,
  seconds = 0,
  growth = null,
  interaction = null,
  plantOnly = false,
) {
  const asset = assets[kind]?.[stage];
  if (asset?.static) return plantOnly ? plantSource(kind, stage) : asset.source;
  if (!gl || gl.isContextLost()) throw Error('Plant graphics context unavailable');
  if (!program || !asset?.rig) throw Error(`Unready organic flower ${kind}/${stage}`);
  if (kind === 'cosmos' && stage === 'bloom') {
    approved.render(pc, seconds, { width: 1000, height: 1000, growth, interaction, plantOnly });
    return preserved;
  }
  const key = `${kind}/${stage}/${plantOnly}`,
    growthKey = growth ? JSON.stringify(growth) : '',
    interactionKey = interaction ? JSON.stringify(interaction) : '';
  if (
    lastKey === key &&
    lastSeconds === seconds &&
    lastGrowth === growthKey &&
    lastInteraction === interactionKey
  )
    return surface;
  prepare(asset);
  const angles = interaction
      ? interactionPose(asset.rig, interaction.action, interaction.progress, interaction.strength)
      : poseFor(asset.rig, seconds),
    stemmed = !!growth && growth.stemScale !== 1;
  basePositions.set(rest);
  if (stemmed)
    for (let i = 0; i < rest.length; i += 2) {
      const point = stemPoint(rest[i], rest[i + 1], asset.rig.groundTop, growth);
      basePositions[i] = point[0];
      basePositions[i + 1] = point[1];
    }
  positions.set(basePositions);
  for (let bi = 0; bi < asset.influences.length; bi++) {
    const shape = interactionShape(
        asset.rig,
        interaction?.action || 'reminder',
        interaction?.progress ?? seconds / GESTURE_DURATION,
        bi,
        interaction?.strength ?? 1,
      ),
      growing = organGrowth(asset.rig.branches[bi], growth),
      organ =
        shape.width === 1 && shape.length === 1
          ? growing
          : {
              ...growing,
              length: growing.length * shape.length,
              width: growing.width * shape.width,
            },
      angle = angles[bi] + organ.angle;
    if (!angle && organ.length === 1 && organ.width === 1 && !stemmed) continue;
    const { branch, length, ux, uy, points, weights, along, across } = asset.influences[bi];
    const radius = length / angle,
      ce = Math.cos(angle),
      se = Math.sin(angle);
    for (let n = 0; n < points.length; n++) {
      const index = points[n] * 2,
        [q, v] = organCoordinates(along[n], across[n], length, organ),
        phi = (angle * Math.min(q, length)) / length;
      const c = q >= length ? ce : Math.cos(phi),
        s = q >= length ? se : Math.sin(phi);
      const a = angle ? radius * s + Math.max(0, q - length) * c - v * s : q,
        b = angle ? radius * (1 - c) + Math.max(0, q - length) * s + v * c : v;
      const x = branch.root[0] + ux * a - uy * b,
        y = branch.root[1] + uy * a + ux * b;
      const attached = stemmed
        ? stemAttachedPoint(rest[index], rest[index + 1], branch, asset.rig.groundTop, growth)
        : [rest[index], rest[index + 1]];
      positions[index] += (x - basePositions[index] + (attached[0] - rest[index])) * weights[n];
      positions[index + 1] +=
        (y - basePositions[index + 1] + (attached[1] - rest[index + 1])) * weights[n];
    }
  }
  if (plantOnly && !asset.pottedTexture) {
    asset.pottedTexture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, asset.pottedTexture);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, plantSource(kind, stage));
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  }
  gl.bindTexture(gl.TEXTURE_2D, plantOnly ? asset.pottedTexture : asset.texture);
  gl.bindBuffer(gl.ARRAY_BUFFER, positionBuffer);
  gl.bufferSubData(gl.ARRAY_BUFFER, 0, positions);
  gl.clear(gl.COLOR_BUFFER_BIT);
  gl.drawElements(gl.TRIANGLES, indices.length, gl.UNSIGNED_INT, 0);
  gl.finish();
  lastKey = key;
  lastSeconds = seconds;
  lastGrowth = growthKey;
  lastInteraction = interactionKey;
  return surface;
}

export function renderOverlay(ctx, kind, stage) {
  ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);
  ctx.drawImage(frame(kind, stage, 0), 0, 0, ctx.canvas.width, ctx.canvas.height);
  ctx.save();
  ctx.scale(ctx.canvas.width / 1000, ctx.canvas.height / 1000);
  (assets[kind][stage].rig?.branches || []).forEach((branch, index) => {
    ctx.strokeStyle = ['#d35579', '#31824d', '#458dcb', '#af8731', '#7c58b0'][index % 5];
    ctx.fillStyle = ctx.strokeStyle;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    branch.region.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
    ctx.closePath();
    ctx.stroke();
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.moveTo(...branch.root);
    ctx.lineTo(...branch.end);
    ctx.stroke();
    ctx.font = '14px sans-serif';
    ctx.fillText(branch.id, branch.root[0] + 7, branch.root[1]);
  });
  ctx.restore();
}

/** Diagnostic only: find painted pixels pulled materially by two organ masks. */
export function auditInfluences(kind, stage) {
  if (kind === 'cosmos' && stage === 'bloom') return { kind, stage, preserved: true, pairs: [] };
  const asset = assets[kind][stage];
  if (asset.static) return { kind, stage, preserved: true, pairs: [] };
  prepare(asset);
  const rgba = asset.source.getContext('2d').getImageData(0, 0, 1000, 1000).data;
  const angles = poseFor(asset.rig, 2.1),
    perVertex = new Map(),
    pairs = new Map();
  for (let bi = 0; bi < asset.influences.length; bi++) {
    const angle = angles[bi];
    if (!angle) continue;
    const { branch, length, ux, uy, points, weights, along, across } = asset.influences[bi],
      radius = length / angle;
    for (let n = 0; n < points.length; n++) {
      const index = points[n],
        x = rest[index * 2],
        y = rest[index * 2 + 1];
      if (rgba[(Math.min(999, Math.round(y)) * 1000 + Math.min(999, Math.round(x))) * 4 + 3] < 180)
        continue;
      const q = along[n],
        v = across[n],
        phi = (angle * Math.min(q, length)) / length,
        c = Math.cos(phi),
        s = Math.sin(phi);
      const a = radius * s + Math.max(0, q - length) * c - v * s,
        b = radius * (1 - c) + Math.max(0, q - length) * s + v * c;
      const movement =
        Math.hypot(branch.root[0] + ux * a - uy * b - x, branch.root[1] + uy * a + ux * b - y) *
        weights[n];
      if (movement < 2) continue;
      const previous = perVertex.get(index) || [];
      for (const other of previous) {
        const key = other.id + ' + ' + branch.id,
          hit = pairs.get(key) || {
            branches: [other.id, branch.id],
            pixels: 0,
            largestSharedPull: 0,
            sample: null,
          };
        hit.pixels++;
        const shared = Math.min(other.movement, movement);
        if (shared > hit.largestSharedPull) {
          hit.largestSharedPull = shared;
          hit.sample = [x, y];
        }
        pairs.set(key, hit);
      }
      previous.push({ id: branch.id, movement });
      perVertex.set(index, previous);
    }
  }
  return {
    kind,
    stage,
    pairs: [...pairs.values()].sort((a, b) => b.largestSharedPull - a.largestSharedPull),
  };
}
