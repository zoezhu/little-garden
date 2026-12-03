import protection from '../data/asset-protection.js';
import { installedLibrary } from '../data/plant-library.js';

const root = new URL('../../', import.meta.url);
const pending = new Map();
const blobURLs = new Set();
let keyPromise;
let disposed = false;

function decryptionKey() {
  keyPromise ||= crypto.subtle.importKey(
    'raw',
    Uint8Array.from(atob(protection.key), (character) => character.charCodeAt(0)),
    { name: 'AES-GCM' },
    false,
    ['decrypt'],
  );
  return keyPromise;
}

async function loadArtwork(logicalPath) {
  if (
    typeof logicalPath !== 'string' ||
    !logicalPath.startsWith('assets/') ||
    logicalPath.split('/').some((part) => !part || part === '.' || part === '..') ||
    /[\\\0?#]/.test(logicalPath)
  )
    throw Error('Invalid artwork path');
  if (disposed) throw Error('Artwork page is closed');
  if (installedLibrary?.assets?.[logicalPath]) {
    const response = await fetch(installedLibrary.assets[logicalPath]);
    if (!response.ok) throw Error('Installed artwork is unavailable: ' + logicalPath);
    const blob = await response.blob();
    if (disposed) throw Error('Artwork page is closed');
    const url = URL.createObjectURL(blob);
    blobURLs.add(url);
    return url;
  }
  if (!protection.key) return new URL(logicalPath, root).href;
  const asset = protection.assets[logicalPath];
  if (
    protection.version !== 1 ||
    !asset ||
    !/^assets\/protected\/[a-zA-Z0-9_-]+\.bin$/.test(asset.path) ||
    !['image/png', 'video/mp4'].includes(asset.mime) ||
    (asset.compression !== undefined && asset.compression !== 'gzip')
  )
    throw Error('Protected artwork is unavailable: ' + logicalPath);
  const response = await fetch(new URL(asset.path, root));
  if (!response.ok) throw Error('Cannot load protected artwork: ' + logicalPath);
  const encrypted = new Uint8Array(await response.arrayBuffer());
  if (encrypted.byteLength <= 28) throw Error('Protected artwork is incomplete: ' + logicalPath);
  let bytes = await crypto.subtle.decrypt(
    {
      name: 'AES-GCM',
      iv: encrypted.subarray(0, 12),
      additionalData: new TextEncoder().encode(logicalPath),
      tagLength: 128,
    },
    await decryptionKey(),
    encrypted.subarray(12),
  );
  if (asset.compression === 'gzip') {
    const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
    bytes = await new Response(stream).arrayBuffer();
  }
  if (disposed) throw Error('Artwork page is closed');
  const url = URL.createObjectURL(new Blob([bytes], { type: asset.mime }));
  blobURLs.add(url);
  return url;
}

// Images shared by multiple renderers are decoded from one in-memory resource.
// Failed requests are evicted so a later attempt can recover without a reload.
export function artworkURL(logicalPath) {
  if (!pending.has(logicalPath)) {
    const request = loadArtwork(logicalPath).catch((error) => {
      pending.delete(logicalPath);
      throw error;
    });
    pending.set(logicalPath, request);
  }
  return pending.get(logicalPath);
}

window.addEventListener('pagehide', () => {
  disposed = true;
  for (const url of blobURLs) URL.revokeObjectURL(url);
  blobURLs.clear();
  pending.clear();
});
