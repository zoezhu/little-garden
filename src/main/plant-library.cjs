const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const {
  encryptAsset,
  decryptAsset,
  SEALED_OVERHEAD,
} = require('../shared/plant-library-crypto.cjs');
const {
  verifyManifest,
  validateManifest,
  validatePNG,
  compareVersions,
  ASSET_BASE_URL,
  MAX_MANIFEST_BYTES,
  MAX_FILE_BYTES,
} = require('../shared/plant-library-schema.cjs');

const DAY = 86400000;
const hash = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');
const digestPattern = /^[a-f0-9]{64}$/;
const copy = (value) => structuredClone(value);
const transferBytes = (file) => file.encryption?.bytes ?? file.bytes;

function atomicWrite(file, bytes) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temporary = `${file}.${crypto.randomUUID()}.tmp`;
  try {
    fs.writeFileSync(temporary, bytes, { mode: 0o600, flag: 'wx' });
    fs.renameSync(temporary, file);
  } finally {
    if (fs.existsSync(temporary)) fs.unlinkSync(temporary);
  }
}

function readBytes(file, maximum) {
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.size > maximum) throw Error('植物库缓存文件无效。');
  return fs.readFileSync(file);
}

function createPlantLibrary({
  directory,
  manifestURL,
  publicKey,
  appVersion,
  builtin,
  fetch: fetchFile = globalThis.fetch,
  getGarden = () => null,
  onChange = () => {},
  now = Date.now,
  timers = { setTimeout, clearTimeout },
  assetBaseURL = ASSET_BASE_URL,
}) {
  if (!path.isAbsolute(directory)) throw Error('植物库目录必须是绝对路径。');
  const address = new URL(manifestURL);
  if (address.protocol !== 'https:' || address.username || address.password || address.hash)
    throw Error('植物库清单地址必须使用 HTTPS。');
  const validation = { appVersion, builtin, assetBaseURL };
  const original = validateManifest(builtin, validation);
  const builtinById = new Map(original.plants.map((plant) => [plant.id, plant]));
  const builtinFiles = new Set(
    original.plants.flatMap((plant) => plant.files.map((file) => `${file.path}:${file.sha256}`)),
  );
  const statePath = path.join(directory, 'state.json');
  let saved = {
    format: 1,
    autoCheck: true,
    lastChecked: null,
    lastAttempt: null,
    dismissedVersion: null,
    active: [],
    pending: null,
  };
  let plants = new Map(builtinById),
    assets = {},
    currentVersion = original.version,
    candidate = null,
    pendingVersion = null,
    error = '',
    warning = '',
    progress = null,
    operation = null,
    phase = null,
    timer = null,
    started = false,
    disposed = false,
    initialized = false;
  const controllers = new Set();
  const checkedFiles = new Set();
  const envelopePath = (digest) => path.join(directory, 'manifests', `${digest}.json`);
  const objectPath = (digest) => path.join(directory, 'objects', `${digest}.bin`);
  const legacyPath = (digest) => path.join(directory, 'objects', `${digest}.png`);
  const persist = (patch = {}) => {
    const next = { ...saved, ...patch };
    atomicWrite(statePath, JSON.stringify(next));
    saved = next;
  };
  const notify = () => {
    if (!disposed) onChange(snapshot());
  };

  function cachedBytes(file, source) {
    const bytes = readBytes(source, MAX_FILE_BYTES + SEALED_OVERHEAD);
    return source.endsWith('.png') ? bytes : decryptAsset(bytes, file, { verifyTransport: false });
  }

  function migrateLegacyFile(file, bytes) {
    const source = legacyPath(file.sha256),
      destination = objectPath(file.sha256);
    bytes ||= readBytes(source, MAX_FILE_BYTES);
    validatePNG(bytes, file);
    try {
      let reusable = false;
      if (fs.existsSync(destination)) {
        try {
          decryptAsset(readBytes(destination, MAX_FILE_BYTES + SEALED_OVERHEAD), file, {
            verifyTransport: false,
          });
          reusable = true;
        } catch {}
      }
      if (!reusable) {
        atomicWrite(destination, encryptAsset(bytes, file).bytes);
        decryptAsset(readBytes(destination, MAX_FILE_BYTES + SEALED_OVERHEAD), file, {
          verifyTransport: false,
        });
      }
    } catch {
      // A full or read-only disk must not take an already installed plant away.
      warning = '旧素材缓存暂时无法加密，原有植物仍可使用，下次启动会重试。';
      return source;
    }
    try {
      fs.unlinkSync(source);
    } catch {
      warning = '旧素材缓存暂时无法清理，已使用加密缓存，下次启动会重试。';
    }
    for (const [logicalPath, cached] of Object.entries(assets))
      if (cached === source) assets[logicalPath] = destination;
    return destination;
  }

  function migrateLegacyCache() {
    const cache = path.join(directory, 'objects');
    if (!fs.existsSync(cache)) return;
    let entries;
    try {
      entries = fs.readdirSync(cache, { withFileTypes: true });
    } catch {
      warning = '旧素材缓存暂时无法检查，正在使用可用内容，下次启动会重试。';
      return;
    }
    for (const item of entries) {
      const match = /^([a-f0-9]{64})\.png$/.exec(item.name);
      if (!item.isFile() || !match) continue;
      try {
        const bytes = readBytes(path.join(cache, item.name), MAX_FILE_BYTES);
        migrateLegacyFile({ sha256: match[1], bytes: bytes.length }, bytes);
      } catch {
        // Corrupt, unapproved files cannot become trusted cache entries merely
        // through migration. Leave them available for the existing recovery flow.
      }
    }
  }

  function validateFile(file, entry) {
    if (builtinFiles.has(`${file.path}:${file.sha256}`)) return null;
    try {
      let destination = objectPath(file.sha256);
      const validate = () =>
        validatePNG(cachedBytes(file, destination), {
          ...file,
          sequence: entry.definition.artwork.sequence,
        });
      try {
        validate();
      } catch (failure) {
        if (!fs.existsSync(legacyPath(file.sha256))) throw failure;
        destination = migrateLegacyFile(file);
        validate();
      }
      checkedFiles.add(file.sha256);
      return destination;
    } catch (failure) {
      checkedFiles.delete(file.sha256);
      throw failure;
    }
  }

  function readManifest(digest) {
    if (!digestPattern.test(digest)) throw Error('植物库缓存索引无效。');
    const bytes = readBytes(envelopePath(digest), MAX_MANIFEST_BYTES * 2 + 4096);
    if (hash(bytes) !== digest) throw Error('植物库清单缓存校验失败。');
    return verifyManifest(JSON.parse(bytes), publicKey, validation);
  }

  function assertCompatible(entries, previous) {
    const owners = new Map();
    for (const plant of previous.values())
      for (const file of plant.files) owners.set(file.path, plant.id);
    for (const entry of entries) {
      const prior = previous.get(entry.id);
      if (prior) {
        const stages = (definition) =>
          (
            definition.species.growthStages?.map((stage) => stage.key) || [
              'seedling',
              'bud',
              'bloom',
            ]
          ).join('/');
        if (
          prior.definition.artwork.type !== entry.definition.artwork.type ||
          stages(prior.definition) !== stages(entry.definition)
        )
          throw Error('已有植物的画稿类型或成长阶段标识不能改变。');
      }
      for (const file of entry.files)
        if (owners.has(file.path) && owners.get(file.path) !== entry.id)
          throw Error('植物库更新不能覆盖其他植物的素材路径。');
    }
  }

  function approvalPlants(approval, previous = plants) {
    if (
      !approval ||
      !digestPattern.test(approval.digest) ||
      !Array.isArray(approval.ids) ||
      !approval.ids.length ||
      new Set(approval.ids).size !== approval.ids.length
    )
      throw Error('植物库安装记录无效。');
    const manifest = readManifest(approval.digest);
    if (compareVersions(manifest.minAppVersion, appVersion) > 0)
      throw Error(`植物库需要 ${manifest.minAppVersion} 或更新的应用。`);
    const entries = approval.ids
      .map((id) => {
        const entry = manifest.plants.find((plant) => plant.id === id);
        if (!entry || compareVersions(entry.minAppVersion, appVersion) > 0)
          throw Error('植物库记录包含当前应用不支持的植物。');
        return entry;
      })
      .filter(
        (entry) =>
          !builtinById.has(entry.id) || compareVersions(manifest.version, original.version) > 0,
      );
    // A newer app may already include earlier downloaded updates. Its bundled
    // definitions win, while extra species remain available for existing saves.
    assertCompatible(entries, previous);
    const resolved = {};
    for (const entry of entries)
      for (const file of entry.files) {
        resolved[file.path] = validateFile(file, entry);
      }
    return { manifest, entries, resolved };
  }

  function requiredKindsPresent(nextPlants) {
    const garden = getGarden();
    const records = [
      ...(garden?.flowers || []),
      ...(garden?.book?.entries || []),
      ...(garden?.flower ? [{ flower: garden.flower }] : []),
    ];
    const missing = records.find(
      (record) => record.flower?.kind && !nextPlants.has(record.flower.kind),
    );
    if (missing) throw Error('已种植物的本地素材未能恢复，请保留存档和植物库文件后重试。');
  }

  function applyApproval(approval, targetPlants, targetAssets) {
    const result = approvalPlants(approval, targetPlants);
    for (const entry of result.entries) targetPlants.set(entry.id, entry);
    for (const [logicalPath, source] of Object.entries(result.resolved)) {
      if (source) targetAssets[logicalPath] = source;
      else delete targetAssets[logicalPath];
    }
    return result.manifest.version;
  }

  function initializeSync() {
    if (initialized) return bootstrap();
    if (fs.existsSync(statePath)) {
      try {
        const data = JSON.parse(readBytes(statePath, 1024 * 1024));
        if (data.format !== 1 || !Array.isArray(data.active) || data.active.length > 1000)
          throw Error('植物库安装记录无效。');
        saved = {
          ...saved,
          autoCheck: data.autoCheck !== false,
          lastChecked: Number.isFinite(data.lastChecked) ? data.lastChecked : null,
          lastAttempt: Number.isFinite(data.lastAttempt) ? data.lastAttempt : null,
          dismissedVersion:
            typeof data.dismissedVersion === 'string' ? data.dismissedVersion : null,
          active: data.active,
          pending: data.pending || null,
        };
      } catch {
        warning = '植物库记录未能读取，已保留原文件并使用可用的内置植物。';
      }
    }
    migrateLegacyCache();
    const valid = [];
    for (const approval of saved.active) {
      try {
        const version = applyApproval(approval, plants, assets);
        valid.push(approval);
        if (compareVersions(version, currentVersion) > 0) currentVersion = version;
      } catch {
        warning = '部分植物库缓存未通过校验，正在使用之前可用的内容。';
      }
    }
    if (saved.pending) {
      try {
        const nextPlants = new Map(plants),
          nextAssets = { ...assets },
          version = applyApproval(saved.pending, nextPlants, nextAssets);
        requiredKindsPresent(nextPlants);
        persist({ active: [...valid, saved.pending], pending: null, dismissedVersion: null });
        plants = nextPlants;
        assets = nextAssets;
        if (compareVersions(version, currentVersion) > 0) currentVersion = version;
      } catch {
        warning = '下载的植物库未能启用，已保留原来的内容，可重新检查和下载。';
      }
    }
    requiredKindsPresent(plants);
    error = warning;
    initialized = true;
    return bootstrap();
  }

  function bootstrap() {
    return { plants: copy([...plants.values()]), assets: { ...assets }, currentVersion, warning };
  }

  function readAsset(logicalPath) {
    const source = assets[logicalPath];
    if (!source) throw Error('植物素材尚未启用。');
    for (const plant of plants.values()) {
      const file = plant.files.find((item) => item.path === logicalPath);
      if (file) {
        const bytes = cachedBytes(file, source);
        if (source.endsWith('.png')) validatePNG(bytes, file);
        return bytes;
      }
    }
    throw Error('植物素材不存在。');
  }

  function changes() {
    if (!candidate || compareVersions(candidate.manifest.version, currentVersion) < 0) return [];
    return candidate.manifest.plants.filter(
      (plant) => plants.get(plant.id)?.revision !== plant.revision,
    );
  }

  function neededFiles(entries) {
    const files = new Map();
    for (const plant of entries)
      for (const file of plant.files)
        if (!builtinFiles.has(`${file.path}:${file.sha256}`) && !checkedFiles.has(file.sha256))
          files.set(file.sha256, file);
    return [...files.values()];
  }

  function snapshot() {
    const entries = changes(),
      ids = new Set(entries.map((plant) => plant.id)),
      garden = getGarden(),
      requiredVersion = entries.reduce(
        (version, plant) =>
          compareVersions(plant.minAppVersion, version) > 0 ? plant.minAppVersion : version,
        candidate?.manifest.minAppVersion || appVersion,
      ),
      incompatible = !!entries.length && compareVersions(requiredVersion, appVersion) > 0;
    const item = (plant) => ({ id: plant.id, name: plant.name, notes: plant.notes });
    return {
      autoCheck: saved.autoCheck,
      status:
        phase ||
        (pendingVersion
          ? 'ready'
          : incompatible
            ? 'incompatible'
            : error
              ? 'error'
              : entries.length
                ? 'available'
                : 'idle'),
      currentVersion,
      lastChecked: saved.lastChecked,
      available: entries.length
        ? {
            version: candidate.manifest.version,
            bytes: neededFiles(entries).reduce((total, file) => total + transferBytes(file), 0),
            added: entries.filter((plant) => !plants.has(plant.id)).map(item),
            updated: entries.filter((plant) => plants.has(plant.id)).map(item),
            affected: (garden?.flowers || [])
              .filter((record) => ids.has(record.flower.kind))
              .map((record) => ({
                id: record.id,
                name:
                  record.flower.name || plants.get(record.flower.kind)?.name || record.flower.kind,
                kind: record.flower.kind,
              })),
            minAppVersion: requiredVersion,
          }
        : null,
      pendingVersion,
      progress: progress && { ...progress },
      error,
      notification:
        !!entries.length &&
        !pendingVersion &&
        saved.dismissedVersion !== candidate.manifest.version,
    };
  }

  async function fetchBytes(url, maximum, expected, onChunk) {
    const controller = new AbortController();
    controllers.add(controller);
    const timeout = timers.setTimeout(() => controller.abort(), 45000);
    timeout?.unref?.();
    try {
      const response = await fetchFile(url, {
        signal: controller.signal,
        redirect: 'error',
        cache: 'no-store',
      });
      if (!response.ok) throw Error('暂时无法连接植物库，请稍后重试。');
      const length = response.headers?.get('content-length');
      if (
        length &&
        (!/^\d+$/.test(length) ||
          Number(length) > maximum ||
          (expected !== undefined && Number(length) !== expected))
      )
        throw Error('植物库下载文件大小不符。');
      const chunks = [];
      let received = 0;
      const accept = (chunk) => {
        received += chunk.length;
        if (received > maximum || (expected !== undefined && received > expected))
          throw Error('植物库下载文件超出大小限制。');
        chunks.push(Buffer.from(chunk));
        onChunk?.(chunk.length);
      };
      if (response.body?.getReader) {
        const reader = response.body.getReader();
        try {
          for (;;) {
            const part = await reader.read();
            if (part.done) break;
            accept(part.value);
          }
        } finally {
          await reader.cancel().catch(() => {});
        }
      } else accept(Buffer.from(await response.arrayBuffer()));
      if (expected !== undefined && received !== expected) throw Error('植物库下载不完整。');
      return Buffer.concat(chunks);
    } finally {
      timers.clearTimeout(timeout);
      controller.abort();
      controllers.delete(controller);
    }
  }

  function schedule() {
    if (timer) timers.clearTimeout(timer);
    timer = null;
    if (!started || disposed || !saved.autoCheck) return;
    const delay = Math.min(DAY, Math.max(5000, (saved.lastAttempt || 0) + DAY - now()));
    timer = timers.setTimeout(async () => {
      timer = null;
      try {
        if (!operation) await check();
      } catch {}
      schedule();
    }, delay);
    timer?.unref?.();
  }

  function check() {
    initializeSync();
    if (disposed) return Promise.reject(Error('植物库已关闭。'));
    if (operation)
      return phase === 'checking'
        ? operation
        : Promise.reject(Error('植物库正在下载，请稍后检查。'));
    phase = 'checking';
    error = '';
    saved.lastAttempt = now();
    notify();
    operation = Promise.resolve().then(async () => {
      try {
        const bytes = await fetchBytes(manifestURL, MAX_MANIFEST_BYTES * 2 + 4096);
        const envelope = JSON.parse(bytes),
          manifest = verifyManifest(envelope, publicKey, validation);
        assertCompatible(manifest.plants, plants);
        if (
          compareVersions(manifest.version, currentVersion) < 0 ||
          (pendingVersion && compareVersions(manifest.version, pendingVersion) < 0)
        )
          throw Error('线上植物库版本早于本地版本，已保留当前内容。');
        const serialized = Buffer.from(JSON.stringify(envelope)),
          digest = hash(serialized);
        atomicWrite(envelopePath(digest), serialized);
        persist({ lastChecked: now() });
        candidate = { manifest, digest };
      } catch (failure) {
        error =
          failure.name === 'AbortError'
            ? '检查植物库超时，请稍后重试。'
            : failure.message || '检查植物库失败，请稍后重试。';
      } finally {
        phase = null;
        operation = null;
        schedule();
        notify();
      }
      return snapshot();
    });
    return operation;
  }

  function download({ version } = {}) {
    initializeSync();
    if (disposed) return Promise.reject(Error('植物库已关闭。'));
    if (operation)
      return phase === 'downloading' && version === candidate?.manifest.version
        ? operation
        : Promise.reject(Error('植物库正在处理其他请求。'));
    const entries = changes(),
      view = snapshot();
    if (!candidate || !entries.length || version !== candidate.manifest.version)
      return Promise.reject(Error('植物库更新内容已变化，请重新查看后确认。'));
    if (compareVersions(view.available.minAppVersion, appVersion) > 0)
      return Promise.reject(Error(`请先更新到 ${view.available.minAppVersion} 或更新的应用。`));
    if (pendingVersion === version) return Promise.resolve(snapshot());
    const approved = { digest: candidate.digest, ids: entries.map((plant) => plant.id) };
    phase = 'downloading';
    error = '';
    for (const entry of entries)
      for (const file of entry.files) {
        try {
          validateFile(file, entry);
        } catch {}
      }
    const files = neededFiles(entries);
    progress = {
      received: 0,
      total: files.reduce((total, file) => total + transferBytes(file), 0),
    };
    let lastProgressNotification = now();
    notify();
    operation = Promise.resolve().then(async () => {
      try {
        for (const file of files) {
          const transferred = await fetchBytes(
            file.url,
            MAX_FILE_BYTES + SEALED_OVERHEAD,
            transferBytes(file),
            (length) => {
              progress.received += length;
              if (now() - lastProgressNotification >= 100) {
                lastProgressNotification = now();
                notify();
              }
            },
          );
          const owner = entries.find((entry) =>
            entry.files.some((item) => item.sha256 === file.sha256),
          );
          const bytes = file.encryption ? decryptAsset(transferred, file) : transferred;
          validatePNG(bytes, { ...file, sequence: owner.definition.artwork.sequence });
          const sealed = file.encryption ? transferred : encryptAsset(bytes, file).bytes;
          atomicWrite(objectPath(file.sha256), sealed);
          checkedFiles.add(file.sha256);
        }
        approvalPlants(approved);
        persist({ pending: approved, dismissedVersion: version });
        pendingVersion = version;
      } catch (failure) {
        error =
          failure.name === 'AbortError'
            ? '下载植物库超时，可稍后重试。'
            : failure.message || '下载植物库失败，可稍后重试。';
      } finally {
        phase = null;
        progress = null;
        operation = null;
        schedule();
        notify();
      }
      return snapshot();
    });
    return operation;
  }

  function setAutoCheck(value) {
    initializeSync();
    if (typeof value !== 'boolean') throw Error('无效的植物库检查设置。');
    persist({ autoCheck: value });
    schedule();
    notify();
    return snapshot();
  }

  function defer() {
    initializeSync();
    persist(candidate ? { dismissedVersion: candidate.manifest.version } : {});
    notify();
    return snapshot();
  }

  function start() {
    initializeSync();
    started = true;
    schedule();
  }

  function dispose() {
    disposed = true;
    started = false;
    if (timer) timers.clearTimeout(timer);
    timer = null;
    for (const controller of controllers) controller.abort();
  }

  return {
    initializeSync,
    bootstrap,
    readAsset,
    snapshot,
    check,
    download,
    setAutoCheck,
    defer,
    start,
    dispose,
  };
}

module.exports = { createPlantLibrary };
