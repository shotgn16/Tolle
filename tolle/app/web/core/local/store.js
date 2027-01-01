// Encrypted storage for Tolle when it runs on this device only.
//
// Data is kept as "collections" (studies, entries, settings…) of records with numeric ids, the same
// shape as the server's tables. Each collection is saved as one file, and each uploaded file as its
// own file. Everything is encrypted with AES-GCM (256-bit) before it is written.
//
//   In the phone/tablet apps: files in the app's private folder (Capacitor Filesystem), key in the
//   app's private preferences. Both are also protected by the phone's own encryption.
//   In a browser (development, testing): IndexedDB.
import { onScreen } from '../background.js';
const ENC = new TextEncoder();
const DEC = new TextDecoder();

const FS = () => window.Capacitor?.Plugins?.Filesystem;
const PREFS = () => window.Capacitor?.Plugins?.Preferences;
const NATIVE = () => !!(window.Capacitor?.isNativePlatform?.() && FS() && PREFS());

// ---------------------------------------------------------------- byte helpers
export function toB64(bytes) {
  let s = '';
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
  return btoa(s);
}
export function fromB64(b64) {
  const s = atob(b64);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i += 1) out[i] = s.charCodeAt(i);
  return out;
}

// ---------------------------------------------------------------- where bytes are kept
const idb = {
  db: null,
  async open() {
    if (this.db) return this.db;
    this.db = await new Promise((resolve, reject) => {
      const r = indexedDB.open('tolle-device', 1);
      r.onupgradeneeded = () => r.result.createObjectStore('blobs');
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
    return this.db;
  },
  async op(mode, fn) {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('blobs', mode);
      const req = fn(tx.objectStore('blobs'));
      tx.oncomplete = () => resolve(req?.result);
      tx.onerror = () => reject(tx.error);
    });
  },
  read(name) { return this.op('readonly', (s) => s.get(name)).then((v) => (v ? new Uint8Array(v) : null)); },
  write(name, bytes) { return this.op('readwrite', (s) => s.put(bytes, name)); },
  replace(name, bytes) { return this.write(name, bytes); },       // IndexedDB does this by itself
  remove(name) { return this.op('readwrite', (s) => s.delete(name)); },
};

const BIG = 3 * 1024 * 1024;      // bytes sent to the phone's side at a time (a multiple of 3, so the pieces join up)
const nativeFiles = {
  dir: 'DATA',
  path: (name) => `tolle/${name}`,
  async read(name) {
    // Passing a large file through the bridge as text needs many times its size in memory, and Android closes an app that
    // asks for too much. So those are read straight from the app's folder instead.
    try {
      const { size, uri } = await FS().stat({ path: this.path(name), directory: this.dir });
      if (size > BIG) {
        const r = await fetch(window.Capacitor.convertFileSrc(uri));
        const bytes = r.ok ? new Uint8Array(await r.arrayBuffer()) : null;
        if (bytes?.length === Number(size)) return bytes;
      }
    } catch { /* the usual way, then */ }
    try {
      const r = await FS().readFile({ path: this.path(name), directory: this.dir });
      return fromB64(r.data);
    } catch { return null; }
  },
  async write(name, bytes) {
    const where = { path: this.path(name), directory: this.dir };
    await FS().writeFile({ ...where, data: toB64(bytes.subarray(0, BIG)), recursive: true });
    for (let i = BIG; i < bytes.length; i += BIG) await FS().appendFile({ ...where, data: toB64(bytes.subarray(i, i + BIG)) });
  },
  /** Write beside the old file, then swap: closing the app half-way can't damage what was there. */
  async replace(name, bytes) {
    await this.write(`${name}.new`, bytes);
    const swap = () => FS().rename({ from: this.path(`${name}.new`), to: this.path(name), directory: this.dir, toDirectory: this.dir });
    try { await swap(); } catch { await this.remove(name); await swap(); }       // in case the old file has to go first
  },
  async remove(name) {
    try { await FS().deleteFile({ path: this.path(name), directory: this.dir }); } catch { /* already gone */ }
  },
};

const backend = () => (NATIVE() ? nativeFiles : idb);

// ---------------------------------------------------------------- encryption
let key = null;

async function loadKey() {
  if (key) return key;
  let raw = null;
  if (NATIVE()) {
    const { value } = await PREFS().get({ key: 'tolle.device.key' });
    if (value) raw = fromB64(value);
  } else {
    raw = await idb.read('__key__');
  }
  if (!raw) {
    raw = crypto.getRandomValues(new Uint8Array(32));
    if (NATIVE()) await PREFS().set({ key: 'tolle.device.key', value: toB64(raw) });
    else await idb.write('__key__', raw);
  }
  key = await crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
  return key;
}

async function seal(bytes) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await loadKey(), bytes));
  const out = new Uint8Array(12 + ct.length);
  out.set(iv); out.set(ct, 12);
  return out;
}

async function open(bytes) {
  return new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: bytes.subarray(0, 12) },
    await loadKey(), bytes.subarray(12)));
}

// ---------------------------------------------------------------- collections
const cols = new Map();       // name -> { next, rows: Map(id -> record) }
const dirty = new Set();
let timer = null;
// The offline library's index changes with every page downloaded, so it is saved every few seconds instead.
const LAZY = new Set(['offline_items', 'offline_versions', 'files', 'source_cache']);
let lazyTimer = null;

// Index files are compressed before they're encrypted. Older ones aren't; gzip's first two bytes tell them apart.
const pack = async (json) => seal(await through(ENC.encode(json), new CompressionStream('gzip')));
async function unpack(bytes) {
  const plain = await open(bytes);
  return JSON.parse(DEC.decode(plain[0] === 0x1f && plain[1] === 0x8b ? await through(plain, new DecompressionStream('gzip')) : plain));
}

const waiting = new Set();    // collections still being read
let everything = Promise.resolve();
/** Resolves when every collection is open. The large ones are read after the first screen, see init(). */
export const whenLoaded = () => everything;
export const loaded = () => !waiting.size;

/** Read the collections in `names`, then the ones in `later` without waiting for them. */
export async function init(names, later = []) {
  if (!globalThis.crypto?.subtle) {
    throw new Error('Tolle can only run on its own from a secure page (the phone and tablet apps, or https). Connect to a Tolle server instead.');
  }
  await loadKey();
  later.forEach((name) => waiting.add(name));
  const read = async (name) => {
    let bytes = await backend().read(`${name}.json`);
    // Closed between the two steps of replace(): the new copy is complete, the old one is gone.
    if (!bytes && NATIVE()) bytes = await backend().read(`${name}.json.new`);
    let data = { next: 1, rows: [] };
    if (bytes) {
      try { data = await unpack(bytes); } catch (e) {
        // Keep the unreadable copy rather than overwrite it with an empty one.
        console.error(`Tolle: couldn't read ${name}`, e);
        await backend().write(`${name}.unreadable-${Date.now()}.json`, bytes).catch(() => {});
      }
    }
    cols.set(name, { next: data.next || 1, rows: new Map(data.rows.map((r) => [r.id, r])) });
    waiting.delete(name);
  };
  await Promise.all(names.map(read));
  // One at a time and after a pause, so the first screen is drawn first.
  everything = new Promise((r) => { setTimeout(r, 50); }).then(async () => { for (const name of later) await read(name); });
  everything.catch(() => {});
  document.addEventListener('visibilitychange', () => { if (!onScreen()) flush(); });
  window.addEventListener('pagehide', () => flush());
}

function col(name) {
  // Never answer from, or save over, a collection that hasn't been read yet.
  if (waiting.has(name)) throw Object.assign(new Error('Tolle is still opening your library. Try again in a moment.'), { status: 503 });
  if (!cols.has(name)) cols.set(name, { next: 1, rows: new Map() });
  return cols.get(name);
}

function changed(name) {
  dirty.add(name);
  if (LAZY.has(name)) { lazyTimer = lazyTimer || setTimeout(() => flush(), 5000); return; }
  clearTimeout(timer);
  timer = setTimeout(() => flush(false), 300);
}

let last = Promise.resolve();
/** Save what has changed. One save at a time, so two can't write the same file at once. */
export function flush(lazyToo = true) {
  clearTimeout(timer);
  if (lazyToo) { clearTimeout(lazyTimer); lazyTimer = null; }
  const run = async () => {
    const names = [...dirty].filter((n) => lazyToo || !LAZY.has(n));
    names.forEach((n) => dirty.delete(n));
    await Promise.all(names.map(async (name) => {
      const c = col(name);
      const json = JSON.stringify({ next: c.next, rows: [...c.rows.values()] });
      try { await backend().replace(`${name}.json`, await pack(json)); } catch (e) { dirty.add(name); throw e; }
    }));
  };
  last = last.catch(() => {}).then(run);
  return last;
}

export const db = {
  all(name, filter = () => true) { return [...col(name).rows.values()].filter(filter); },
  get(name, id) { return col(name).rows.get(Number(id)) || null; },
  insert(name, record) {
    const c = col(name);
    const row = { ...record, id: c.next };
    c.next += 1;
    c.rows.set(row.id, row);
    changed(name);
    return row.id;
  },
  update(name, id, fields) {
    const row = col(name).rows.get(Number(id));
    if (!row) return null;
    Object.assign(row, fields);
    changed(name);
    return row;
  },
  remove(name, idOrFilter) {
    const c = col(name);
    if (typeof idOrFilter === 'function') {
      for (const [id, r] of c.rows) if (idOrFilter(r)) c.rows.delete(id);
    } else c.rows.delete(Number(idOrFilter));
    changed(name);
  },
  // A single record holding settings-like values (id 1).
  doc(name) { return col(name).rows.get(1)?.value || {}; },
  setDoc(name, value) {
    const c = col(name);
    c.rows.set(1, { id: 1, value });
    c.next = Math.max(c.next, 2);
    changed(name);
  },
};

// ---------------------------------------------------------------- uploaded files
export async function saveBlob(name, bytes) { await backend().write(`files/${name}`, await seal(bytes)); }
export async function loadBlob(name) {
  const b = await backend().read(`files/${name}`);
  return b ? open(b) : null;
}
export async function removeBlob(name) { await backend().remove(`files/${name}`); }

// ---------------------------------------------------------------- saved pages (compressed, one file each)
const through = async (bytes, stream) => new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(stream)).arrayBuffer());
/** Returns the size it takes up. folder: offline (kept until you remove it) | cache (recent pages) */
export async function saveText(name, text, folder = 'offline') {
  const bytes = await seal(await through(ENC.encode(text), new CompressionStream('gzip')));
  await backend().write(`${folder}/${name}`, bytes);
  return bytes.length;
}
export async function loadText(name, folder = 'offline') {
  const b = await backend().read(`${folder}/${name}`);
  return b ? DEC.decode(await through(await open(b), new DecompressionStream('gzip'))) : null;
}
export async function removeText(name, folder = 'offline') { await backend().remove(`${folder}/${name}`); }

export const isNativeStorage = NATIVE;

// ---------------------------------------------------------------- backup (see engine: device/export, device/import)
// The offline library isn't put in backups: it can be large, and can be downloaded again. The list of what
// you keep is, so after a restore on a new phone the same downloads start by themselves.
const NOT_IN_BACKUP = new Set(['offline_items', 'offline_versions', 'offline_log', 'source_cache', 'folder']);

/** Everything on this device as plain data: { collections: {name: {next, rows}}, blobs: {name: base64} }. */
export async function exportAll() {
  await flush();
  const collections = {};
  for (const [name, c] of cols) if (!NOT_IN_BACKUP.has(name)) collections[name] = { next: c.next, rows: [...c.rows.values()] };
  const blobs = {};
  for (const f of collections.files?.rows || []) {
    if (!f.blob) continue;
    const bytes = await loadBlob(f.blob);
    if (bytes) blobs[f.blob] = toB64(bytes);
  }
  return { collections, blobs };
}

/** Replace everything on this device with a backup made by exportAll(). */
export async function importAll(data) {
  for (const f of col('files').rows.values()) if (f.blob) await removeBlob(f.blob).catch(() => {});
  for (const [name, blob] of Object.entries(data.blobs || {})) await saveBlob(name, fromB64(blob));
  const mine = [...col('offline_packs').rows.values()];
  for (const name of new Set([...cols.keys(), ...Object.keys(data.collections || {})])) {
    if (NOT_IN_BACKUP.has(name)) continue;
    const c = data.collections[name] || { next: 1, rows: [] };
    cols.set(name, { next: c.next || 1, rows: new Map((c.rows || []).map((r) => [r.id, r])) });
    dirty.add(name);
  }
  // Saved pages stay on this device; packs from the backup are added to the ones already here and downloaded.
  const packs = col('offline_packs');
  const wanted = [...packs.rows.values()].filter((p) => !mine.some((m) => m.kind === p.kind && m.key === p.key));
  let next = Math.max(0, ...mine.map((m) => m.id)) + 1;
  const back = wanted.map((p) => ({ ...p, id: next++, status: p.status === 'paused' ? 'paused' : 'queued', message: '', check_started: null, retry_at: null }));
  cols.set('offline_packs', { next, rows: new Map([...mine, ...back].map((p) => [p.id, p])) });
  dirty.add('offline_packs');
  await flush();
}
