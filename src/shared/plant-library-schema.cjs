const crypto = require('node:crypto');
const { inflateSync } = require('node:zlib');
const { MAX_ASSET_BYTES: MAX_FILE_BYTES, SEALED_OVERHEAD } = require('./plant-library-crypto.cjs');

const ASSET_BASE_URL =
  'https://raw.githubusercontent.com/zoezhu/little-garden/plant-library/files/';
const MAX_MANIFEST_BYTES = 4 * 1024 * 1024;
const MAX_TOTAL_BYTES = 256 * 1024 * 1024;
const MAX_PLANTS = 300;
const HASH = /^[a-f0-9]{64}$/;
const ID = /^[a-z][a-z0-9-]{0,63}$/;
const STAGE = /^[a-z][a-z0-9_-]{0,63}$/;
const BASIC_STAGES = ['seedling', 'bud', 'bloom'];
const object = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
function check(condition, message) {
  if (!condition) throw Error('植物库内容无效：' + message);
}
function keys(value, allowed, label) {
  check(object(value), label + '必须是对象');
  check(
    Object.keys(value).every((key) => allowed.includes(key)),
    label + '含不支持的字段',
  );
}
function text(value, max, label, empty = false) {
  check(
    typeof value === 'string' &&
      value.length <= max &&
      (empty || value.trim().length > 0) &&
      [...value].every((character) => {
        const code = character.charCodeAt(0);
        return code >= 32 || [9, 10, 13].includes(code);
      }),
    label + '不是有效文字',
  );
}
function number(value, min, max, label, integer = false) {
  check(
    Number.isFinite(value) && value >= min && value <= max && (!integer || Number.isInteger(value)),
    label + '超出范围',
  );
}
function list(value, min, max, label) {
  check(Array.isArray(value) && value.length >= min && value.length <= max, label + '数量无效');
}
function safeJSON(value, depth = 0, budget = { nodes: 0 }) {
  check(depth <= 18 && ++budget.nodes <= 250000, '内容过于复杂');
  if (Array.isArray(value)) return value.forEach((item) => safeJSON(item, depth + 1, budget));
  if (object(value)) {
    check(
      Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null,
      '只允许普通数据对象',
    );
    for (const [key, item] of Object.entries(value)) {
      check(!['__proto__', 'constructor', 'prototype'].includes(key), '不允许的对象字段');
      safeJSON(item, depth + 1, budget);
    }
    return;
  }
  check(
    value === null ||
      typeof value === 'string' ||
      typeof value === 'boolean' ||
      (typeof value === 'number' && Number.isFinite(value)),
    '只允许 JSON 数据',
  );
}
function stableStringify(value) {
  safeJSON(value);
  const sorted = (item) =>
    Array.isArray(item)
      ? item.map(sorted)
      : object(item)
        ? Object.fromEntries(
            Object.keys(item)
              .sort()
              .map((key) => [key, sorted(item[key])]),
          )
        : item;
  return JSON.stringify(sorted(value));
}
function versionParts(value) {
  check(
    typeof value === 'string' &&
      /^(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})$/.test(value),
    '版本号格式不受支持',
  );
  return value.split('.').map(Number);
}
function compareVersions(a, b) {
  const first = versionParts(a),
    second = versionParts(b);
  for (let index = 0; index < 3; index++) {
    if (first[index] !== second[index]) return first[index] > second[index] ? 1 : -1;
  }
  return 0;
}
function safeAssetPath(value) {
  return (
    typeof value === 'string' &&
    value.length <= 180 &&
    /^assets\/plants\/[a-zA-Z0-9_./-]+\.png$/.test(value) &&
    value.split('/').every((part) => part && part !== '.' && part !== '..')
  );
}
function point(value, label, maximum = 4096) {
  list(value, 2, 2, label);
  for (const coordinate of value) number(coordinate, 0, maximum, label);
}
function polygons(value, label, maximum = 4096) {
  list(value, 1, 32, label);
  for (const polygon of value) {
    list(polygon, 3, 64, label);
    for (const coordinate of polygon) point(coordinate, label, maximum);
  }
}
function validateSpecies(value, id) {
  keys(
    value,
    [
      'id',
      'name',
      'english',
      'personality',
      'icon',
      'days',
      'stages',
      'origin',
      'botany',
      'category',
      'rootDays',
      'growthStages',
    ],
    '品种',
  );
  check(value.id === id && ID.test(value.id), '品种标识不一致');
  for (const field of ['name', 'english', 'personality', 'origin']) text(value[field], 120, field);
  text(value.icon, 24, '植物图标');
  check(['flower', 'crop'].includes(value.category), '植物分类不受支持');
  number(value.days, 1, 3650, '成熟天数');
  list(value.stages, 2, 2, '阶段天数');
  number(value.stages[0], 0, value.days, '幼苗天数');
  number(value.stages[1], value.stages[0], value.days, '花苞天数');
  if (value.rootDays !== undefined) number(value.rootDays, 0, value.days, '扎根天数');
  keys(value.botany, ['genus', 'taxon', 'habitat', 'introductions'], '品种介绍');
  for (const field of ['genus', 'taxon', 'habitat']) text(value.botany[field], 240, field);
  list(value.botany.introductions, 1, 12, '介绍段落');
  for (const item of value.botany.introductions) text(item, 1000, '介绍段落');
  if (value.growthStages !== undefined) {
    list(value.growthStages, 2, 48, '成长阶段');
    const seen = new Set();
    value.growthStages.forEach((stage, index) => {
      keys(stage, ['key', 'label', 'day'], '成长阶段');
      check(
        typeof stage.key === 'string' && STAGE.test(stage.key) && !seen.has(stage.key),
        '成长阶段标识重复或无效',
      );
      seen.add(stage.key);
      text(stage.label, 40, '阶段名称');
      number(stage.day, 0, value.days, '阶段天数');
      if (index === 0) check(stage.day === 0, '首个阶段必须从第零天开始');
      else check(stage.day - value.growthStages[index - 1].day >= 2, '每个成长阶段至少持续两天');
    });
    check(
      value.growthStages.at(-1).key === 'bloom' && value.growthStages.at(-1).day === value.days,
      '末阶段必须是成熟阶段',
    );
  }
}
function validateProfile(value) {
  keys(value, ['heightCm', 'habit', 'spread', 'variation', 'sourceUrl', 'calibration'], '合栽配置');
  list(value.heightCm, 2, 2, '株高');
  number(value.heightCm[0], 0.1, 10000, '株高');
  number(value.heightCm[1], value.heightCm[0], 10000, '株高');
  check(['upright', 'bushy', 'cushion', 'succulent'].includes(value.habit), '株型不受支持');
  number(value.spread, 0.1, 3, '冠幅');
  number(value.variation, 0, 0.5, '株高差异');
  if (value.sourceUrl !== undefined) {
    text(value.sourceUrl, 1000, '参考链接');
    const parsed = new URL(value.sourceUrl);
    check(
      ['https:', 'http:'].includes(parsed.protocol) && !parsed.username && !parsed.password,
      '参考链接无效',
    );
  }
  if (value.calibration !== undefined) text(value.calibration, 1000, '株型说明');
}
function validateBubbleCopy(value) {
  keys(value, ['daily', 'greeting', 'recovering', 'ended', 'preview'], '互动文案');
  list(value.daily, 1, 20, '提醒文案');
  value.daily.forEach((item) => text(item, 300, '提醒文案'));
  for (const field of ['greeting', 'recovering'])
    keys(value[field], ['wave', 'nod', 'peek'], field);
  for (const action of ['wave', 'nod', 'peek']) {
    list(value.greeting[action], 1, 12, '互动文案');
    value.greeting[action].forEach((item) => text(item, 300, '互动文案'));
    text(value.recovering[action], 300, '恢复文案');
  }
  text(value.ended, 300, '结束文案');
  keys(value.preview, BASIC_STAGES, '预览文案');
  BASIC_STAGES.forEach((stage) => text(value.preview[stage], 300, '预览文案'));
}
function validateSequence(sequence, species) {
  keys(
    sequence,
    ['file', 'columns', 'rows', 'frames', 'root', 'soilCutY', 'rootPolygons', 'buryRoots'],
    '阶段图集',
  );
  check(safeAssetPath(sequence.file), '阶段图集路径无效');
  number(sequence.columns, 1, 12, '图集列数', true);
  number(sequence.rows, 1, 12, '图集行数', true);
  list(sequence.frames, 2, 48, '图集帧');
  check(sequence.frames.length === sequence.columns * sequence.rows, '图集网格与帧数不符');
  check(Array.isArray(species.growthStages), '阶段图集缺少成长时间表');
  check(
    sequence.frames.map((frame) => frame.key).join('/') ===
      species.growthStages.map((stage) => stage.key).join('/'),
    '图集与成长阶段不一致',
  );
  if (sequence.buryRoots !== undefined)
    check(typeof sequence.buryRoots === 'boolean', '埋根标记无效');
  sequence.frames.forEach((frame) => {
    keys(frame, ['key', 'rect', 'root', 'soilCutY', 'rootPolygons', 'buryRoots'], '图集帧');
    if (frame.rect !== undefined) {
      list(frame.rect, 4, 4, '图集裁切');
      frame.rect.forEach((coordinate, index) =>
        number(coordinate, index < 2 ? 0 : 1, 4096, '图集裁切', true),
      );
    }
    const root = frame.root ?? sequence.root;
    point(root, '根部位置');
    check(root[0] > 0 && root[1] > 0, '根部位置必须在画面内');
    if (frame.rect)
      check(root[0] < frame.rect[2] && root[1] < frame.rect[3], '根部位置超出裁切范围');
    number(frame.soilCutY ?? sequence.soilCutY, 0.001, root[1], '土壤边界');
    const contours = frame.rootPolygons ?? sequence.rootPolygons;
    if (contours !== undefined) polygons(contours, '根部轮廓');
    if (frame.buryRoots !== undefined) check(typeof frame.buryRoots === 'boolean', '埋根标记无效');
  });
}
function validateRigs(rigs) {
  keys(rigs, BASIC_STAGES, '动画配置');
  for (const stage of BASIC_STAGES) {
    const rig = rigs[stage];
    keys(rig, ['groundTop', 'branches'], '动画骨架');
    number(rig.groundTop, 0.1, 1, '动画地面');
    list(rig.branches, 1, 40, '动画枝叶');
    const ids = new Set();
    for (const branch of rig.branches) {
      keys(
        branch,
        ['id', 'root', 'end', 'region', 'channel', 'gain', 'delay', 'feather', 'role'],
        '动画枝叶',
      );
      check(
        typeof branch.id === 'string' && STAGE.test(branch.id) && !ids.has(branch.id),
        '动画枝叶标识无效',
      );
      ids.add(branch.id);
      point(branch.root, '枝叶起点', 1200);
      point(branch.end, '枝叶终点', 1200);
      check(
        branch.root.some((coordinate, index) => coordinate !== branch.end[index]),
        '枝叶长度为零',
      );
      polygons([branch.region], '枝叶范围', 1200);
      check(
        ['flower', 'bud'].includes(branch.channel) ||
          (Number.isInteger(branch.channel) && branch.channel >= 0 && branch.channel <= 5),
        '动画通道不受支持',
      );
      if (branch.gain !== undefined) number(branch.gain, 0, 4, '动画幅度');
      if (branch.delay !== undefined) number(branch.delay, 0, 2, '动画延迟');
      if (branch.feather !== undefined) number(branch.feather, 0.1, 200, '动画边缘');
      if (branch.role !== undefined) check(branch.role === 'body', '动画角色不受支持');
    }
  }
}
function validateAnchors(anchors) {
  keys(anchors, BASIC_STAGES, '根部配置');
  for (const stage of BASIC_STAGES) {
    const anchor = anchors[stage];
    keys(
      anchor,
      ['rootX', 'rootY', 'soilCutY', 'rootPolygon', 'rootPolygons', 'plantBottomY'],
      '根部配置',
    );
    number(anchor.rootX, 0, 1000, '根部横坐标');
    number(anchor.rootY, 1, 1000, '根部纵坐标');
    number(anchor.soilCutY, 0, anchor.rootY, '土壤边界');
    polygons([anchor.rootPolygon], '根部轮廓', 1200);
    polygons(anchor.rootPolygons, '根部轮廓', 1200);
    number(anchor.plantBottomY, anchor.rootY, 1200, '植株底部');
  }
}
function validatePixel(pixel) {
  keys(pixel, ['colors', 'head', 'plant', 'top', 'leaves'], '选择页图案');
  check(object(pixel.colors) && Object.keys(pixel.colors).length <= 30, '图案配色无效');
  for (const [key, color] of Object.entries(pixel.colors))
    check(/^[A-Za-z0-9]$/.test(key) && /^#[a-fA-F0-9]{6}$/.test(color), '图案配色无效');
  number(pixel.top, 0, 24, '图案位置', true);
  for (const field of ['head', 'plant'])
    if (pixel[field] !== undefined) {
      list(pixel[field], 1, 24, '图案点阵');
      pixel[field].forEach((row) =>
        check(
          typeof row === 'string' &&
            row.length <= 24 &&
            [...row].every(
              (letter) => '.gls'.includes(letter) || Object.hasOwn(pixel.colors, letter),
            ),
          '图案点阵无效',
        ),
      );
    }
  if (pixel.leaves !== undefined) check(['long', 'slender'].includes(pixel.leaves), '叶形不受支持');
}
function builtinEntry(builtin, id) {
  const plants = Array.isArray(builtin) ? builtin : builtin?.plants;
  return plants?.find((entry) => entry.id === id);
}
function validateDefinition(definition, { id = definition?.species?.id, builtin } = {}) {
  safeJSON(definition);
  keys(
    definition,
    ['species', 'artwork', 'profile', 'bubbleCopy', 'pixel', 'rigs', 'anchors'],
    '植物定义',
  );
  check(typeof id === 'string' && ID.test(id), '植物标识无效');
  validateSpecies(definition.species, id);
  validateProfile(definition.profile);
  validateBubbleCopy(definition.bubbleCopy);
  const artwork = definition.artwork;
  keys(artwork, ['type', 'sequence', 'stills', 'atlas', 'facing'], '植物画稿');
  check(['sequence', 'stills', 'atlas'].includes(artwork.type), '画稿类型不受支持，请更新应用');
  const original = builtinEntry(builtin, id)?.definition;
  if (original) {
    check(original.artwork.type === artwork.type, '已有植物不能更换画稿类型');
    check(
      (original.species.growthStages || BASIC_STAGES.map((key) => ({ key })))
        .map((stage) => stage.key)
        .join('/') ===
        (definition.species.growthStages || BASIC_STAGES.map((key) => ({ key })))
          .map((stage) => stage.key)
          .join('/'),
      '已有植物不能更换成长阶段标识',
    );
  }
  if (artwork.type === 'sequence') {
    check(
      !artwork.stills && !artwork.atlas && !definition.rigs && !definition.anchors,
      '阶段图集含其他渲染配置',
    );
    validateSequence(artwork.sequence, definition.species);
  } else {
    check(!artwork.sequence && !definition.species.growthStages, '三阶段植物含不兼容阶段配置');
    if (artwork.type === 'stills') {
      check(!artwork.atlas, '画稿类型不一致');
      keys(artwork.stills, BASIC_STAGES, '静态画稿');
      BASIC_STAGES.forEach((stage) =>
        check(safeAssetPath(artwork.stills[stage]), '静态画稿路径无效'),
      );
    } else {
      check(original, '新增动画图集需要更新应用以支持裁切模板');
      check(!artwork.stills && safeAssetPath(artwork.atlas), '动画图集路径无效');
    }
    if (!original)
      check(
        definition.rigs && definition.anchors,
        '新增动画植物需要内置模板或完整数据配置，请更新应用',
      );
    if (definition.rigs) {
      // Cosmos bloom has a separate native rig; generic overrides would be ignored.
      check(id !== 'cosmos', '波斯菊使用专用动画模板，修改骨架需要更新应用');
      validateRigs(definition.rigs);
    }
    if (definition.anchors) validateAnchors(definition.anchors);
  }
  if (artwork.facing !== undefined) {
    check(object(artwork.facing), '朝向配置无效');
    const stages = definition.species.growthStages?.map((stage) => stage.key) || BASIC_STAGES;
    for (const [stage, direction] of Object.entries(artwork.facing))
      check(
        stages.includes(stage) && ['front', 'left', 'right'].includes(direction),
        '朝向配置无效',
      );
  }
  if (definition.pixel !== undefined) validatePixel(definition.pixel);
  return structuredClone(definition);
}
function definitionPaths(definition) {
  const artwork = definition.artwork;
  return artwork.type === 'sequence'
    ? [artwork.sequence.file]
    : artwork.type === 'atlas'
      ? [artwork.atlas]
      : BASIC_STAGES.map((stage) => artwork.stills[stage]);
}
function contentRevision(definition, files) {
  const identity = {
    definition,
    files: files
      .map(({ path, sha256, bytes }) => ({ path, sha256, bytes }))
      .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0)),
  };
  return crypto.createHash('sha256').update(stableStringify(identity)).digest('hex');
}
function validateManifest(payload, { appVersion, builtin, assetBaseURL = ASSET_BASE_URL } = {}) {
  if (appVersion !== undefined) versionParts(appVersion);
  safeJSON(payload);
  check(Buffer.byteLength(JSON.stringify(payload)) <= MAX_MANIFEST_BYTES, '清单过大');
  keys(payload, ['format', 'version', 'publishedAt', 'minAppVersion', 'plants'], '植物库清单');
  check([1, 2].includes(payload.format), '清单格式不受支持，请更新应用');
  versionParts(payload.version);
  versionParts(payload.minAppVersion);
  check(
    typeof payload.publishedAt === 'string' &&
      /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(payload.publishedAt) &&
      Number.isFinite(Date.parse(payload.publishedAt)),
    '发布时间无效',
  );
  list(payload.plants, 1, MAX_PLANTS, '植物');
  const base = new URL(assetBaseURL);
  check(
    base.protocol === 'https:' &&
      !base.username &&
      !base.password &&
      !base.search &&
      !base.hash &&
      base.pathname.endsWith('/'),
    '下载地址配置无效',
  );
  const seen = new Set(),
    filesSeen = new Map(),
    pathOwners = new Map();
  let total = 0;
  for (const entry of payload.plants) {
    keys(
      entry,
      ['id', 'revision', 'name', 'notes', 'minAppVersion', 'definition', 'files'],
      '植物内容',
    );
    check(
      typeof entry.id === 'string' && ID.test(entry.id) && !seen.has(entry.id),
      '植物标识重复或无效',
    );
    seen.add(entry.id);
    check(HASH.test(entry.revision), '植物内容版本无效');
    text(entry.name, 120, '植物名称');
    text(entry.notes, 2000, '更新说明', true);
    versionParts(entry.minAppVersion);
    validateDefinition(entry.definition, { id: entry.id, builtin });
    check(entry.name === entry.definition.species.name, '植物名称不一致');
    const expectedPaths = definitionPaths(entry.definition);
    list(entry.files, 1, 3, '植物文件');
    check(entry.files.length === expectedPaths.length, '植物文件数量不一致');
    const paths = new Set();
    for (const file of entry.files) {
      keys(
        file,
        ['path', 'url', 'sha256', 'bytes', ...(payload.format === 2 ? ['encryption'] : [])],
        '植物文件',
      );
      check(
        safeAssetPath(file.path) && expectedPaths.includes(file.path) && !paths.has(file.path),
        '植物文件路径重复或不匹配',
      );
      paths.add(file.path);
      check(HASH.test(file.sha256), '文件校验值无效');
      number(file.bytes, 45, MAX_FILE_BYTES, '文件大小', true);
      let address = file.sha256 + '.png';
      if (payload.format === 2) {
        const encrypted = file.encryption;
        keys(encrypted, ['format', 'sha256', 'bytes', 'compression'], '素材加密信息');
        check(encrypted.format === 1, '素材加密格式不受支持，请更新应用');
        check(HASH.test(encrypted.sha256), '加密文件校验值无效');
        number(
          encrypted.bytes,
          SEALED_OVERHEAD + 1,
          file.bytes + SEALED_OVERHEAD,
          '加密文件大小',
          true,
        );
        check(
          encrypted.compression === undefined || encrypted.compression === 'gzip',
          '素材压缩格式不受支持',
        );
        check(
          encrypted.compression
            ? encrypted.bytes < file.bytes + SEALED_OVERHEAD
            : encrypted.bytes === file.bytes + SEALED_OVERHEAD,
          '加密文件大小与压缩信息不匹配',
        );
        address = encrypted.sha256 + '.bin';
      }
      check(file.url === new URL(address, base).href, '下载地址不可信');
      const prior = filesSeen.get(file.sha256);
      check(prior === undefined || prior === file.bytes, '同一文件声明的大小不一致');
      if (prior === undefined) {
        filesSeen.set(file.sha256, file.bytes);
        total += file.bytes;
      }
      const owner = pathOwners.get(file.path);
      check(owner === undefined || owner === entry.id, '不同植物不能覆盖同一素材路径');
      pathOwners.set(file.path, entry.id);
    }
    check(
      entry.revision === contentRevision(entry.definition, entry.files),
      '植物内容版本与文件不匹配',
    );
  }
  check(total <= MAX_TOTAL_BYTES, '植物库超过大小限制');
  return structuredClone(payload);
}
function verifyManifest(envelope, publicKey, options) {
  if (Buffer.isBuffer(envelope) || typeof envelope === 'string') {
    check(Buffer.byteLength(envelope) <= MAX_MANIFEST_BYTES * 2, '签名清单过大');
    try {
      envelope = JSON.parse(envelope.toString());
    } catch {
      throw Error('植物库清单无法读取。');
    }
  }
  keys(envelope, ['payload', 'signature'], '签名清单');
  check(
    typeof envelope.payload === 'string' &&
      Buffer.byteLength(envelope.payload) <= MAX_MANIFEST_BYTES,
    '签名内容过大或无效',
  );
  check(
    typeof envelope.signature === 'string' && /^[A-Za-z0-9+/]{86}==$/.test(envelope.signature),
    '清单签名格式无效',
  );
  const key = crypto.createPublicKey(publicKey);
  check(key.asymmetricKeyType === 'ed25519', '签名密钥类型不受支持');
  check(
    crypto.verify(
      null,
      Buffer.from(envelope.payload, 'utf8'),
      key,
      Buffer.from(envelope.signature, 'base64'),
    ),
    '清单签名验证失败',
  );
  let payload;
  try {
    payload = JSON.parse(envelope.payload);
  } catch {
    throw Error('植物库清单无法读取。');
  }
  return validateManifest(payload, options);
}
const crcTable = Array.from({ length: 256 }, (_, value) => {
  for (let bit = 0; bit < 8; bit++) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
  return value >>> 0;
});
function crc32(bytes) {
  let result = 0xffffffff;
  for (const byte of bytes) result = crcTable[(result ^ byte) & 255] ^ (result >>> 8);
  return (result ^ 0xffffffff) >>> 0;
}
function validateScanlines(compressed, { width, height, depth, color, interlace }) {
  const channels = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[color];
  // PNG Adam7 passes: first x/y followed by the horizontal/vertical stride.
  const passes = interlace
    ? [
        [0, 0, 8, 8],
        [4, 0, 8, 8],
        [0, 4, 4, 8],
        [2, 0, 4, 4],
        [0, 2, 2, 4],
        [1, 0, 2, 2],
        [0, 1, 1, 2],
      ]
    : [[0, 0, 1, 1]];
  const rows = passes.map(([x, y, dx, dy]) => {
    const columns = Math.max(0, Math.ceil((width - x) / dx));
    const count = columns ? Math.max(0, Math.ceil((height - y) / dy)) : 0;
    return { count, bytes: 1 + Math.ceil((columns * channels * depth) / 8) };
  });
  const expectedBytes = rows.reduce((sum, row) => sum + row.count * row.bytes, 0);
  let pixels;
  try {
    // The header bounds the allocation; a small compressed file cannot expand indefinitely.
    pixels = inflateSync(Buffer.concat(compressed), { maxOutputLength: expectedBytes });
  } catch {
    throw Error('植物库内容无效：PNG 压缩像素无法读取');
  }
  check(pixels.length === expectedBytes, 'PNG 像素数量与尺寸不符');
  let offset = 0;
  for (const row of rows)
    for (let index = 0; index < row.count; index++, offset += row.bytes)
      check(pixels[offset] <= 4, 'PNG 过滤方式无效');
}
function validatePNG(bytes, expected = {}) {
  check(
    Buffer.isBuffer(bytes) && bytes.length >= 45 && bytes.length <= MAX_FILE_BYTES,
    'PNG 文件大小无效',
  );
  check(
    bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])),
    '文件不是 PNG 图片',
  );
  let offset = 8,
    width,
    height,
    depth,
    color,
    interlace,
    palette = 0,
    data = false,
    dataEnded = false,
    ended = false;
  const compressed = [];
  while (offset + 12 <= bytes.length) {
    const length = bytes.readUInt32BE(offset),
      end = offset + 12 + length;
    check(end <= bytes.length, 'PNG 文件不完整');
    const type = bytes.toString('ascii', offset + 4, offset + 8);
    check(/^[A-Za-z]{4}$/.test(type), 'PNG 区块类型无效');
    check(
      type[0] === type[0].toLowerCase() || ['IHDR', 'PLTE', 'IDAT', 'IEND'].includes(type),
      'PNG 含不支持的关键区块',
    );
    check(
      crc32(bytes.subarray(offset + 4, end - 4)) === bytes.readUInt32BE(end - 4),
      'PNG 文件校验失败',
    );
    if (offset === 8) {
      check(type === 'IHDR' && length === 13, 'PNG 缺少图像信息');
      width = bytes.readUInt32BE(offset + 8);
      height = bytes.readUInt32BE(offset + 12);
      depth = bytes[offset + 16];
      color = bytes[offset + 17];
      interlace = bytes[offset + 20];
      check(
        width > 0 &&
          height > 0 &&
          width <= 4096 &&
          height <= 4096 &&
          width * height <= 16 * 1024 * 1024,
        'PNG 图像尺寸过大',
      );
      check(
        { 0: [1, 2, 4, 8, 16], 2: [8, 16], 3: [1, 2, 4, 8], 4: [8, 16], 6: [8, 16] }[
          color
        ]?.includes(depth) &&
          bytes[offset + 18] === 0 &&
          bytes[offset + 19] === 0 &&
          [0, 1].includes(interlace),
        'PNG 图像格式不支持',
      );
    } else check(type !== 'IHDR', 'PNG 图像信息重复');
    check(!['acTL', 'fcTL', 'fdAT'].includes(type), '只支持静态 PNG 图片');
    if (type === 'PLTE') {
      check(
        !palette &&
          !data &&
          ![0, 4].includes(color) &&
          length > 0 &&
          length <= 768 &&
          length % 3 === 0,
        'PNG 调色板无效',
      );
      palette = length / 3;
      check(color !== 3 || palette <= 2 ** depth, 'PNG 调色板超出位深');
    }
    if (type === 'IDAT') {
      check(!dataEnded, 'PNG 像素区块不连续');
      check(color !== 3 || palette, 'PNG 缺少调色板');
      data = true;
      compressed.push(bytes.subarray(offset + 8, end - 4));
    } else if (data) dataEnded = true;
    if (type === 'IEND') {
      check(length === 0 && end === bytes.length && data, 'PNG 文件结尾无效');
      ended = true;
      break;
    }
    offset = end;
  }
  check(ended, 'PNG 文件不完整');
  validateScanlines(compressed, { width, height, depth, color, interlace });
  if (expected.sequence) {
    const sequence = expected.sequence;
    for (let index = 0; index < sequence.frames.length; index++) {
      const frame = sequence.frames[index];
      const column = index % sequence.columns,
        row = Math.floor(index / sequence.columns);
      const left = Math.round((column * width) / sequence.columns),
        top = Math.round((row * height) / sequence.rows);
      const rect = frame.rect || [
        left,
        top,
        Math.round(((column + 1) * width) / sequence.columns) - left,
        Math.round(((row + 1) * height) / sequence.rows) - top,
      ];
      const [x, y, w, h] = rect,
        root = frame.root ?? sequence.root;
      check(
        x >= 0 && y >= 0 && w > 0 && h > 0 && x + w <= width && y + h <= height,
        '图集裁切超出实际图片',
      );
      check(root[0] > 0 && root[0] < w && root[1] > 0 && root[1] < h, '根部超出实际图片');
    }
  }
  if (expected.bytes !== undefined) check(expected.bytes === bytes.length, 'PNG 文件大小不匹配');
  if (expected.sha256 !== undefined)
    check(
      crypto.createHash('sha256').update(bytes).digest('hex') === expected.sha256,
      'PNG 文件内容不匹配',
    );
  return { width, height, bytes: bytes.length };
}

module.exports = {
  ASSET_BASE_URL,
  MAX_MANIFEST_BYTES,
  MAX_FILE_BYTES,
  MAX_TOTAL_BYTES,
  compareVersions,
  safeAssetPath,
  stableStringify,
  contentRevision,
  definitionPaths,
  validateDefinition,
  validateManifest,
  verifyManifest,
  validatePNG,
};
