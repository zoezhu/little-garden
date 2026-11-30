import artwork from '../data/artwork.json' with { type: 'json' };
import { artworkURL } from './artwork-url.js';
import { bendPoint } from './rig-geometry.js';
import {
  branches,
  branchWeights,
  flowerBoostWeight,
  FLOWER_MOTION_GAIN,
  poseAt,
  transformPoint,
} from './cosmos-bloom-rig.js';
import { organGrowth, organCoordinates, stemPoint, stemAttachedPoint } from './growth-profile.js';
import { interactionPose } from './interaction-motion.js';
import { plantSource } from './plant-cutout.js';

export const meta = {
  species: 'cosmos',
  stage: 'bloom',
  technique: 'one original painting, continuous anatomical bending',
  groundTop: 0.842,
  worldSize: 1000,
  leafCount: 3,
};
const source = new Image();
const surface = document.createElement('canvas');
surface.width = 1000;
surface.height = 1000;
const gl = surface.getContext('webgl', {
  alpha: true,
  premultipliedAlpha: true,
  antialias: false,
  preserveDrawingBuffer: true,
});
let program,
  positions,
  uvs,
  indices,
  rest,
  owners,
  positionBuffer,
  indexBuffer,
  texture,
  pottedTexture,
  lastPlantOnly = false,
  lastSeconds = NaN,
  lastFlowerGain = NaN,
  lastGrowth = '',
  lastInteraction = '';
const grid = 320;

function shader(type, code) {
  const result = gl.createShader(type);
  gl.shaderSource(result, code);
  gl.compileShader(result);
  if (!gl.getShaderParameter(result, gl.COMPILE_STATUS)) throw Error(gl.getShaderInfoLog(result));
  return result;
}
function initialize() {
  if (!gl) throw Error('Continuous plant renderer requires WebGL');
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
  const count = (grid + 1) ** 2;
  rest = new Float32Array(count * 2);
  positions = new Float32Array(count * 2);
  uvs = new Float32Array(count * 2);
  owners = new Array(count);
  for (let row = 0; row <= grid; row++)
    for (let col = 0; col <= grid; col++) {
      const index = row * (grid + 1) + col,
        x = (col / grid) * 1000,
        y = (row / grid) * 1000;
      rest[index * 2] = x;
      rest[index * 2 + 1] = y;
      uvs[index * 2] = col / grid;
      uvs[index * 2 + 1] = row / grid;
      owners[index] = [...branchWeights(x, y), flowerBoostWeight(x, y)];
    }
  // UINT indices require this widely supported WebGL 1 extension.
  if (!gl.getExtension('OES_element_index_uint')) throw Error('Missing 32-bit mesh support');
  indices = new Uint32Array(grid * grid * 6);
  let cursor = 0;
  for (let row = 0; row < grid; row++)
    for (let col = 0; col < grid; col++) {
      const a = row * (grid + 1) + col,
        b = a + 1,
        c = a + grid + 1,
        d = c + 1;
      for (const index of [a, c, b, b, c, d]) indices[cursor++] = index;
    }
  positionBuffer = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, positionBuffer);
  gl.bufferData(gl.ARRAY_BUFFER, positions.byteLength, gl.DYNAMIC_DRAW);
  const position = gl.getAttribLocation(program, 'position');
  gl.enableVertexAttribArray(position);
  gl.vertexAttribPointer(position, 2, gl.FLOAT, false, 0, 0);
  const uvBuffer = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, uvBuffer);
  gl.bufferData(gl.ARRAY_BUFFER, uvs, gl.STATIC_DRAW);
  const uv = gl.getAttribLocation(program, 'uv');
  gl.enableVertexAttribArray(uv);
  gl.vertexAttribPointer(uv, 2, gl.FLOAT, false, 0, 0);
  indexBuffer = gl.createBuffer();
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, indexBuffer);
  gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, indices, gl.STATIC_DRAW);
  texture = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  // Empty triangles must not erase a neighbouring painted twig when the
  // transparent surrounding mesh overlaps during a large leaf excursion.
  gl.enable(gl.BLEND);
  gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  gl.clearColor(0, 0, 0, 0);
  return true;
}

export const ready = new Promise((resolve, reject) => {
  source.onload = () => {
    try {
      resolve(initialize());
    } catch (error) {
      reject(error);
    }
  };
  source.onerror = () => reject(Error('Missing original cosmos painting'));
  artworkURL(artwork.stills.cosmos.bloom)
    .then((url) => {
      source.src = url;
    })
    .catch(reject);
});

function growingBendPoint(x, y, branch, angle, organ) {
  // Identity growth retains the exact approved bend calculation and pixels.
  if (organ.length === 1 && organ.width === 1) return bendPoint(x, y, branch, angle);
  const [ax, ay] = branch.root,
    dx = branch.end[0] - ax,
    dy = branch.end[1] - ay,
    length = Math.hypot(dx, dy),
    ux = dx / length,
    uy = dy / length;
  const q0 = (x - ax) * ux + (y - ay) * uy;
  if (q0 <= 0) return [x, y];
  const [q, v] = organCoordinates(q0, -(x - ax) * uy + (y - ay) * ux, length, organ);
  const phi = (angle * Math.min(q, length)) / length,
    c = Math.cos(phi),
    s = Math.sin(phi),
    radius = length / angle;
  const along = angle ? radius * s + Math.max(0, q - length) * c - v * s : q;
  const across = angle ? radius * (1 - c) + Math.max(0, q - length) * s + v * c : v;
  return [ax + ux * along - uy * across, ay + uy * along + ux * across];
}

function growingTransformPoint(x, y, angles, weights, organs, flowerGain, growth) {
  const base = stemPoint(x, y, meta.groundTop, growth);
  let dx = 0,
    dy = 0;
  for (let i = 0; i < branches.length; i++)
    if (weights[i]) {
      const branch = branches[i];
      if (
        (x - branch.root[0]) * (branch.end[0] - branch.root[0]) +
          (y - branch.root[1]) * (branch.end[1] - branch.root[1]) <=
        0
      )
        continue;
      const organ = organs[i],
        point = growingBendPoint(x, y, branches[i], angles[i] + organ.angle, organ);
      // Keep the approved narrow corolla boost envelope. Daily posture is not
      // amplified and the neighbouring bud/leaf fork does not inherit the gain.
      if (branches[i].channel === 'flower' && flowerGain !== 1 && angles[i]) {
        const boost = weights[branches.length];
        if (boost) {
          const amplified = growingBendPoint(
            x,
            y,
            branches[i],
            angles[i] * flowerGain + organ.angle,
            organ,
          );
          point[0] += (amplified[0] - point[0]) * boost;
          point[1] += (amplified[1] - point[1]) * boost;
        }
      }
      const attached = stemAttachedPoint(x, y, branch, meta.groundTop, growth);
      dx += (point[0] - base[0] + (attached[0] - x)) * weights[i];
      dy += (point[1] - base[1] + (attached[1] - y)) * weights[i];
    }
  return [base[0] + dx, base[1] + dy];
}

export function render(
  ctx,
  seconds,
  {
    width = ctx.canvas.width,
    height = ctx.canvas.height,
    flowerGain = FLOWER_MOTION_GAIN,
    growth = null,
    interaction = null,
    plantOnly = false,
  } = {},
) {
  if (!gl || gl.isContextLost()) throw Error('Continuous plant graphics context unavailable');
  if (!program) return;
  const growthKey = growth ? JSON.stringify(growth) : '',
    interactionKey = interaction ? JSON.stringify(interaction) : '';
  // Active head poses are already authored at their final amplitude.
  if (interaction) flowerGain = 1;
  if (
    lastSeconds !== seconds ||
    lastFlowerGain !== flowerGain ||
    lastGrowth !== growthKey ||
    lastInteraction !== interactionKey ||
    lastPlantOnly !== plantOnly
  ) {
    const angles = interaction
        ? interactionPose(
            { branches },
            interaction.action,
            interaction.progress,
            interaction.strength,
          )
        : poseAt(seconds),
      organs = growth ? branches.map((branch) => organGrowth(branch, growth)) : null;
    for (let index = 0; index < owners.length; index++) {
      const [x, y] = growth
        ? growingTransformPoint(
            rest[index * 2],
            rest[index * 2 + 1],
            angles,
            owners[index],
            organs,
            flowerGain,
            growth,
          )
        : transformPoint(rest[index * 2], rest[index * 2 + 1], angles, owners[index], {
            flowerGain,
          });
      positions[index * 2] = x;
      positions[index * 2 + 1] = y;
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, positionBuffer);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, positions);
    if (plantOnly && !pottedTexture) {
      pottedTexture = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, pottedTexture);
      gl.texImage2D(
        gl.TEXTURE_2D,
        0,
        gl.RGBA,
        gl.RGBA,
        gl.UNSIGNED_BYTE,
        plantSource('cosmos', 'bloom', source),
      );
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    }
    gl.bindTexture(gl.TEXTURE_2D, plantOnly ? pottedTexture : texture);
    gl.viewport(0, 0, 1000, 1000);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.drawElements(gl.TRIANGLES, indices.length, gl.UNSIGNED_INT, 0);
    gl.finish();
    lastSeconds = seconds;
    lastFlowerGain = flowerGain;
    lastGrowth = growthKey;
    lastInteraction = interactionKey;
    lastPlantOnly = plantOnly;
  }
  const size = Math.min(width, height);
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, width, height);
  ctx.drawImage(surface, (width - size) / 2, (height - size) / 2, size, size);
  ctx.restore();
}

export function renderRigOverlay(ctx) {
  render(ctx, -1);
  ctx.save();
  ctx.scale(ctx.canvas.width / 1000, ctx.canvas.height / 1000);
  branches.forEach((branch, index) => {
    ctx.strokeStyle = ['#278de0', '#c74a80', '#317c3e', '#b26b12', '#7c52ca'][index];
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
    ctx.fillStyle = ctx.strokeStyle;
    ctx.beginPath();
    ctx.arc(...branch.root, 5, 0, Math.PI * 2);
    ctx.fill();
    ctx.font = '16px sans-serif';
    ctx.fillText(branch.id, branch.root[0] + 8, branch.root[1] + 5);
  });
  ctx.restore();
}

export const inspection = { source, branches, transformPoint, poseAt };
