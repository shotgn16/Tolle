// The offline library on this device: study material you've chosen to keep, and everything that happens
// to it. The same rules as server/core/offline.py: a saved text is only ever replaced by your own
// decision (decide, edit, restore). What is found online goes through offer(), which files it as pending.
//
//   offline_packs     what you asked to keep   { kind: book|topic|bible, key, options, status… }
//   offline_items     one page each            { url, source_id, label, chapter, ok, current, packs: [ids] }
//   offline_versions  every text it has had    { item_id, blob, size, fp, origin, state }
//   offline_log       what was changed, and when
//
// Texts are compressed, encrypted files of their own, so only the index is kept in memory.
import SHARED from './shared.js';
import { PARSERS } from './parsers.js';
import * as settings from './settings.js';
import { db, loadText, removeText, saveText } from './store.js';

export const now = () => Date.now() / 1000;
const VERSE = /^.+? (\d+:\d+) (.*)$/;
const err = (status, msg) => Object.assign(new Error(msg), { status });
export const mode = () => settings.get('offline.mode');

async function sha(text) {
  const d = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));
  return [...d].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** What counts as "the same text": the wording, not spacing, menus or how the site spells the book's name. */
export function fingerprint(text, parser = '') {
  const sections = PARSERS[parser || '']?.(text) || [];
  const body = sections.length ? sections.map((s) => `${s.label}\n${s.text}`).join('\n') : text;
  return sha(body.split('\n').map((l) => l.split(/\s+/).filter(Boolean).join(' ')).filter(Boolean)
    .map((l) => { const m = l.match(VERSE); return m ? `${m[1]} ${m[2]}` : l; }).join('\n'));
}

// ---------------------------------------------------------------- index
// Pages are looked up by address for every study, so keep a map.
let byUrl = null;
export function itemByUrl(url) {
  if (!byUrl) byUrl = new Map(db.all('offline_items').map((r) => [r.url, r.id]));
  return byUrl.has(url) ? db.get('offline_items', byUrl.get(url)) : null;
}
export const items = (packId = null) => db.all('offline_items', (r) => packId == null || r.packs.includes(packId));
export function versionsByItem() {
  const out = new Map();
  for (const v of db.all('offline_versions')) { if (!out.has(v.item_id)) out.set(v.item_id, []); out.get(v.item_id).push(v); }
  return out;
}
const versionsOf = (id) => db.all('offline_versions', (v) => v.item_id === id);

// ---------------------------------------------------------------- reading
async function saved(r) {
  if (!r.ok) return { ok: false, text: '', saved_at: r.checked_at };
  const v = db.get('offline_versions', r.current);
  const text = v ? await loadText(v.blob) : null;
  return text == null ? null : { ok: true, text, saved_at: v.created_at };
}

/** The saved copy of a page: { ok, text, saved_at }, or null. A passage is cut out of saved chapters. */
export async function find(url, ref = null, chapterUrl = null) {
  const r = itemByUrl(url);
  if (r) return saved(r);
  if (!ref || !chapterUrl) return null;
  const last = Math.max(ref.chapter_end || 0, ref.chapter);
  let lines = [];
  let oldest = null;
  for (let n = ref.chapter; n <= last; n += 1) {
    const c = itemByUrl(chapterUrl(n));
    const got = c?.ok ? await saved(c) : null;
    if (!got) return null;
    oldest = Math.min(oldest ?? got.saved_at, got.saved_at);
    lines.push(...got.text.split('\n'));
  }
  if (ref.verse_start) {
    const end = ref.verse_end || ref.verse_start;
    lines = lines.filter((l) => { const m = l.match(VERSE); const v = m && parseInt(m[1].split(':')[1], 10); return m && v >= ref.verse_start && v <= end; });
  }
  return lines.length ? { ok: true, text: lines.join('\n'), saved_at: oldest } : null;
}

// ---------------------------------------------------------------- saving and comparing
// Writing a text takes a moment; the index changes that follow are done in one go, so closing the app in
// between can't leave half a page behind.
async function prepare(text, parser) {
  const fp = await fingerprint(text, parser);
  const blob = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}-${fp.slice(0, 12)}`;
  return { fp, blob, size: await saveText(blob, text) };
}
const addVersion = (itemId, ready, origin, state, at) => db.insert('offline_versions', { item_id: itemId, ...ready, origin, state, created_at: at, decided_at: null });
const discard = (ready) => { removeText(ready.blob).catch(() => {}); };
function dropVersions(list) {
  for (const v of list) { db.remove('offline_versions', v.id); removeText(v.blob).catch(() => {}); }
}

/** Keep a page that isn't in the library yet (text null: the site has nothing there). Never overwrites. */
export async function saveNew(packId, url, src, label, chapter, text, etag = '', fetchedAt = null) {
  const ready = text == null || itemByUrl(url) ? null : await prepare(text, src.parser);
  const old = itemByUrl(url);
  if (!db.get('offline_packs', packId) || old) {       // the pack was removed meanwhile, or another one has the page
    if (ready) discard(ready);
    if (old) link(packId, [old.id]);
    return;
  }
  const at = fetchedAt || now();
  const id = db.insert('offline_items', { url, source_id: src.id || '', source_name: src.name || '', parser: src.parser || '', label, chapter,
    ok: 0, current: null, etag, fetched_at: at, checked_at: now(), note: '', packs: [packId] });
  byUrl.set(url, id);
  if (ready) db.update('offline_items', id, { ok: 1, current: addVersion(id, ready, 'download', 'current', at) });
}

/** A page from another copy of the library (transfer.js), with its history. */
export function addCopy(row, versions) {
  const old = itemByUrl(row.url);
  if (old) {                                  // downloaded while the copy was being read
    for (const p of row.packs) link(p, [old.id]);
    for (const [v] of versions) removeText(v.blob).catch(() => {});
    return false;
  }
  const id = db.insert('offline_items', row);
  byUrl.set(row.url, id);
  for (const [v, current] of versions) {
    const vid = db.insert('offline_versions', { ...v, item_id: id });
    if (current) db.update('offline_items', id, { current: vid });
  }
  return true;
}

/** Compare what the site has now with the saved copy: same | changed | waiting | declined | gone | new. */
export async function offer(itemId, text, etag = '') {
  const r = db.get('offline_items', itemId);
  if (!r) return 'same';
  const t = now();
  if (text == null) {
    db.update('offline_items', r.id, { checked_at: t, note: r.ok ? 'The site no longer has this page. Your copy is kept.' : '' });
    return r.ok ? 'gone' : 'same';
  }
  if (!r.ok) {
    const ready = await prepare(text, r.parser);
    if (!db.get('offline_items', r.id)) { discard(ready); return 'same'; }
    db.update('offline_items', r.id, { ok: 1, current: addVersion(r.id, ready, 'download', 'current', t), checked_at: t, fetched_at: t, note: '', etag });
    return 'new';
  }
  db.update('offline_items', r.id, { checked_at: t, note: '', etag });
  const fp = await fingerprint(text, r.parser);
  const all = versionsOf(r.id);
  const pending = all.filter((v) => v.state === 'pending');
  if (all.find((v) => v.state === 'current')?.fp === fp) { dropVersions(pending); return 'same'; }
  if (pending.some((v) => v.fp === fp)) return 'waiting';
  if (all.some((v) => v.state === 'declined' && v.fp === fp)) return 'declined';
  const ready = await prepare(text, r.parser);
  if (!db.get('offline_items', r.id)) { discard(ready); return 'same'; }
  dropVersions(pending);
  addVersion(r.id, ready, 'update', 'pending', t);
  return 'changed';
}

// ---------------------------------------------------------------- your decisions
export const itemName = (r) => `${r.label} – ${r.source_name}`;
export function log(action, label, itemId = null) { db.insert('offline_log', { item_id: itemId, action, label, at: now() }); }

function item_(id) {
  const r = db.get('offline_items', id);
  if (!r) throw err(404, "That page isn't in your offline library.");
  return r;
}

function makeCurrent(r, versionId) {
  const t = now();
  for (const v of versionsOf(r.id)) if (v.state === 'current') db.update('offline_versions', v.id, { state: 'previous', decided_at: t });
  db.update('offline_versions', versionId, { state: 'current', decided_at: t });
  db.update('offline_items', r.id, { current: versionId, ok: 1 });
  const keep = Math.max(1, parseInt(settings.get('offline.keep_versions'), 10) || 10);
  dropVersions(versionsOf(r.id).filter((v) => v.state === 'previous' || v.state === 'declined')
    .sort((a, b) => (b.decided_at || 0) - (a.decided_at || 0) || b.id - a.id).slice(keep));
}

/** Use the online text (accept) or keep yours. null = everything that is waiting. */
export function decide(versionIds, accept) {
  const list = db.all('offline_versions', (v) => v.state === 'pending' && (versionIds == null || versionIds.includes(v.id)));
  for (const v of list) {
    const r = item_(v.item_id);
    if (accept) makeCurrent(r, v.id);
    else db.update('offline_versions', v.id, { state: 'declined', decided_at: now() });
    log(accept ? 'updated' : 'kept', itemName(r), r.id);
  }
  return list.length;
}

export async function edit(id, text) {
  const t = (text || '').trim();
  const r = item_(id);
  if (!t) throw err(400, 'Write something first. To remove a page, change what the download includes.');
  if (r.source_id === 'bible_text' && !t.split('\n').some((l) => VERSE.test(l))) {
    throw err(400, 'Keep one verse on each line, starting with its reference (for example “John 3:16 For God so…”).');
  }
  const ready = await prepare(t, r.parser);
  makeCurrent(r, addVersion(r.id, ready, 'edit', 'previous', now()));
  log('edited', itemName(r), r.id);
}

export function restore(id, versionId) {
  const r = item_(id);
  const v = db.get('offline_versions', versionId);
  if (!v || v.item_id !== r.id || !['previous', 'declined'].includes(v.state)) throw err(404, 'That version is no longer kept.');
  makeCurrent(r, v.id);
  log('restored', itemName(r), r.id);
}

// ---------------------------------------------------------------- looking around
const versionRow = (v) => ({ id: v.id, state: v.state, origin: v.origin, created_at: v.created_at, decided_at: v.decided_at });
export const itemRow = (r) => ({ id: r.id, url: r.url, source_id: r.source_id, source: r.source_name, label: r.label, chapter: r.chapter,
  ok: !!r.ok, checked_at: r.checked_at, note: r.note });

export async function item(id) {
  const r = item_(id);
  const rank = { current: 0, pending: 1 };
  const versions = versionsOf(r.id).sort((a, b) => (rank[a.state] ?? 2) - (rank[b.state] ?? 2)
    || (b.decided_at || b.created_at) - (a.decided_at || a.created_at) || b.id - a.id);
  return { ...itemRow(r), text: (await saved(r))?.text || '', versions: versions.map(versionRow) };
}
export async function version(id) {
  const v = db.get('offline_versions', id);
  if (!v) throw err(404, 'That version is no longer kept.');
  return { ...versionRow(v), text: (await loadText(v.blob)) || '' };
}
export function updates(limit = 200) {
  const list = db.all('offline_versions', (v) => v.state === 'pending').sort((a, b) => a.item_id - b.item_id);
  return { total: list.length, items: list.slice(0, limit).map((v) => ({ ...itemRow(item_(v.item_id)), version_id: v.id, found_at: v.created_at })) };
}
export const history = (limit = 200) => db.all('offline_log').sort((a, b) => b.id - a.id).slice(0, limit);
export const usedBytes = () => db.all('offline_versions').reduce((n, v) => n + v.size, 0);

// ---------------------------------------------------------------- packs
export function pack(id) {
  const p = db.get('offline_packs', id);
  if (!p) throw err(404, "That download isn't in your offline library.");
  return p;
}
export function setPack(id, fields) { return db.update('offline_packs', id, { ...fields, updated_at: now() }); }
export function link(packId, ids) {
  for (const id of ids) {
    const r = db.get('offline_items', id);
    if (r && !r.packs.includes(packId)) db.update('offline_items', id, { packs: [...r.packs, packId] });
  }
}
/** Let go of a pack's pages (or those not in keepUrls), and delete the ones no other pack uses. */
export function unlink(packId, keepUrls = null) {
  const gone = new Set();
  for (const r of items(packId)) {
    if (keepUrls?.has(r.url)) continue;
    const packs = r.packs.filter((p) => p !== packId);
    if (packs.length) db.update('offline_items', r.id, { packs });
    else { gone.add(r.id); db.remove('offline_items', r.id); byUrl?.delete(r.url); }
  }
  dropVersions(db.all('offline_versions', (v) => gone.has(v.item_id)));
}
/**
 * Delete some of a pack's pages and remember it, so they aren't downloaded again (options.deleted: their addresses).
 * whole: a source to leave out altogether. Returns { deleted, gone: the pack had nothing left and was removed }.
 */
export function deletePages(packId, ids, whole = '') {
  const p = pack(packId);
  const pick = new Set(ids);
  const mine = items(p.id);
  const out = mine.filter((r) => pick.has(r.id));
  if (!out.length && !whole) return { deleted: 0, gone: false };
  const left = mine.filter((r) => !pick.has(r.id));
  const has = new Set(left.map((r) => r.source_id));
  const srcs = p.options.sources.filter((s) => s !== whole && (p.status !== 'ready' || has.has(s)));
  if (p.kind === 'bible' ? !left.length : !srcs.length) { removePack(p.id); return { deleted: out.length, gone: true }; }
  const urls = new Set(out.filter((r) => p.kind === 'bible' || srcs.includes(r.source_id)).map((r) => r.url));
  setPack(p.id, { options: { ...p.options, sources: srcs, deleted: [...new Set([...(p.options.deleted || []), ...urls])] }, total: Math.max(0, p.total - out.length) });
  unlink(p.id, new Set(left.map((r) => r.url)));
  log('removed', `${title(p)}: ${out.length} page${out.length === 1 ? '' : 's'}`);
  return { deleted: out.length, gone: false };
}
export function removePack(id) {
  const p = pack(id);
  db.remove('offline_packs', p.id);
  unlink(p.id);
  log('removed', title(p));
  return p;
}
export function ranges(ns) {
  const out = [];
  for (const n of [...ns].sort((a, b) => a - b)) {
    if (out.length && n === out[out.length - 1][1] + 1) out[out.length - 1][1] = n; else out.push([n, n]);
  }
  return out.map(([a, b]) => (a === b ? `${a}` : `${a}–${b}`)).join(', ');
}
export function title(p) {
  if (p.kind === 'bible') return SHARED.offline.bibles[p.key] ? `Whole Bible – ${SHARED.offline.bibles[p.key][1]}` : p.key;
  const ch = p.options.chapters || [];
  return p.key + (ch.length ? ` (chapters ${ranges(ch)})` : '');
}
