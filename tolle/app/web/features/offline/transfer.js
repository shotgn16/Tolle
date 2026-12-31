// The whole offline library in one file, to move it to another phone or another build of Tolle.
//
// The file is text: a header line, then one encrypted line for every few pages. It is written and read a piece at a
// time, so a library of hundreds of megabytes doesn't have to fit in memory. Loading adds to what's there: a page
// you already have is never replaced.
import * as O from '../../core/local/offline.js';
import { db, flush, fromB64, loadText, saveText, toB64 } from '../../core/local/store.js';

const KIND = 'tolle-offline-library';
const BATCH = 20;
const err = (msg) => Object.assign(new Error(msg), { status: 400 });

async function key(password, salt) {
  if ((password || '').length < 8) throw err('Choose a password of at least 8 characters.');
  const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'PBKDF2', salt, iterations: 310000, hash: 'SHA-256' }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}
const through = async (bytes, stream) => new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(stream)).arrayBuffer());
async function lock(k, data) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const plain = await through(new TextEncoder().encode(JSON.stringify(data)), new CompressionStream('gzip'));
  return `${toB64(iv)}.${toB64(new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, k, plain)))}\n`;
}
async function unlock(k, line) {
  const [iv, ct] = line.split('.');
  let plain;
  try { plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromB64(iv) }, k, fromB64(ct)); } catch { throw err('Wrong password, or the file is damaged.'); }
  return JSON.parse(new TextDecoder().decode(await through(new Uint8Array(plain), new DecompressionStream('gzip'))));
}

/** Write the library through `write(text)`. */
export async function save(password, write, progress = () => {}) {
  await flush();
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const k = await key(password, salt);
  const items = O.items().sort((a, b) => a.id - b.id);
  const versions = O.versionsByItem();
  await write(`${JSON.stringify({ kind: KIND, version: 1, pages: items.length, salt: toB64(salt) })}\n`);
  await write(await lock(k, { packs: db.all('offline_packs'), log: db.all('offline_log').slice(-2000) }));
  for (let i = 0; i < items.length; i += BATCH) {
    const out = [];
    for (const r of items.slice(i, i + BATCH)) {
      const texts = [];
      for (const v of versions.get(r.id) || []) texts.push({ ...v, text: await loadText(v.blob) });
      out.push({ ...r, versions: texts.filter((v) => v.text != null) });
    }
    await write(await lock(k, { items: out }));
    progress(Math.min(items.length, i + BATCH), items.length);
  }
  return items.length;
}

/** The lines of a file, without reading it all at once. */
async function* lines(file) {
  const reader = file.stream().pipeThrough(new TextDecoderStream()).getReader();
  let rest = [];
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    const parts = value.split('\n');
    rest.push(parts[0]);
    for (const p of parts.slice(1)) { yield rest.join(''); rest = [p]; }
  }
  if (rest.join('')) yield rest.join('');
}

/** Add the library in `file` to this one. Returns { added, kept }. */
export async function load(password, file, progress = () => {}) {
  let head = null;
  let k = null;
  let packs = new Map();
  let seen = 0;
  const result = { added: 0, kept: 0 };
  for await (const line of lines(file)) {
    if (!head) {
      try { head = JSON.parse(line); } catch { head = {}; }
      if (head.kind !== KIND) throw err('That file isn’t a copy of a Tolle offline library.');
      k = await key(password, fromB64(head.salt));
      continue;
    }
    const d = await unlock(k, line);
    if (d.packs) packs = addPacks(d);
    for (const r of d.items || []) {
      seen += 1;
      const mine = r.packs.map((id) => packs.get(id)).filter(Boolean);
      const old = O.itemByUrl(r.url);
      if (old) { for (const id of mine) O.link(id, [old.id]); result.kept += 1; continue; }
      if (await addItem(r, mine)) result.added += 1;
    }
    progress(seen, head.pages);
  }
  if (!head) throw err('That file is empty.');
  await flush();
  // Finished downloads stay finished; anything incomplete carries on.
  for (const id of packs.values()) {
    const p = db.get('offline_packs', id);
    if (p?.was) O.setPack(id, { status: ['ready', 'paused'].includes(p.was) ? p.was : 'queued', was: undefined });
  }
  return result;
}

function addPacks(d) {
  const map = new Map();
  for (const p of d.packs) {
    const old = db.all('offline_packs', (x) => x.kind === p.kind && x.key === p.key)[0];
    if (old) { map.set(p.id, old.id); continue; }
    const { id, ...rest } = p;
    // Held back until its pages are in, so they aren't downloaded again meanwhile.
    map.set(id, db.insert('offline_packs', { ...rest, status: 'paused', was: p.status, message: '', check_started: null, retry_at: null }));
  }
  for (const l of d.log || []) if (!db.all('offline_log', (x) => x.at === l.at && x.label === l.label).length) db.insert('offline_log', { ...l, id: undefined, item_id: null });
  return map;
}

async function addItem(r, packs) {
  if (!packs.length) return false;
  const texts = [];
  for (const v of r.versions) {
    const blob = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}-${v.fp.slice(0, 12)}`;
    texts.push([v, blob, await saveText(blob, v.text)]);
  }
  if (r.ok && !texts.some(([v]) => v.id === r.current)) return false;
  const { id, versions, ...row } = r;
  return O.addCopy({ ...row, packs, current: null }, texts.map(([v, blob, size]) => [{ fp: v.fp, origin: v.origin, state: v.state, created_at: v.created_at, decided_at: v.decided_at, blob, size }, v.id === r.current]));
}
