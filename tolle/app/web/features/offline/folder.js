// A readable copy of your library and notes, as ordinary web pages in the phone's own files (phone apps only).
//
//   Android         Documents/Tolle          stays when Tolle is removed
//   iPhone, iPad    Files → On My iPhone → Tolle   (iOS removes it together with the app)
//
// Off until you turn it on in Offline library → Preferences: these files aren't encrypted. Only what has changed is
// written again. They are copies: Tolle never reads them back.
import { hold, release } from '../../core/background.js';
import { studyPage } from '../../core/export.js';
import * as O from '../../core/local/offline.js';
import * as settings from '../../core/local/settings.js';
import { db, loadText } from '../../core/local/store.js';

const FS = () => (window.Capacitor?.isNativePlatform?.() ? window.Capacitor.Plugins?.Filesystem : null);
const ios = () => window.Capacitor?.getPlatform?.() === 'ios';
export const where = () => (ios() ? 'the Files app, under On My iPhone (or iPad) → Tolle' : `the Files app, under Documents → ${db.doc('folder').root || 'Tolle'}`);

const esc = (t) => String(t ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
export const fileName = (t) => (t || '').replace(/[^\p{L}\p{N} .,_-]+/gu, ' ').replace(/\s+/g, ' ').trim().replace(/^\.+|\.+$/g, '').slice(0, 80) || 'Untitled';
const CSS = 'body{font:17px/1.6 Georgia,serif;max-width:42em;margin:1.5em auto;padding:0 1.1em;color:#1d1d1f}h1{line-height:1.2}h2{margin-top:2em;border-top:1px solid #ddd;padding-top:.8em}h3{margin-bottom:.2em;font-size:1em}small{color:#666}@media(prefers-color-scheme:dark){body{background:#15171c;color:#e8e8ea}h2{border-color:#333}small{color:#aaa}}';
const head = (title) => `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${esc(title)}</title><style>${CSS}</style></head><body><h1>${esc(title)}</h1>\n`;

/** A saved text as web page paragraphs. "[16] …" starts the notes on verse 16. */
export function paragraphs(text) {
  return text.split('\n').filter((l) => l.trim()).map((l) => {
    const m = /^\[(\d+)\] (.*)$/.exec(l);
    return m ? `<h3>${m[1] === '0' ? 'Introduction' : `Verse ${m[1]}`}</h3><p>${esc(m[2])}</p>` : `<p>${esc(l)}</p>`;
  }).join('\n');
}

async function writer(path) {
  const at = { path, directory: 'DOCUMENTS', encoding: 'utf8' };
  await FS().writeFile({ ...at, data: '', recursive: true });
  let part = '';
  const send = async () => { if (part) await FS().appendFile({ ...at, data: part }); part = ''; };
  return { add: async (t) => { part += t; if (part.length > 250000) await send(); }, end: send };
}

/** The folder this copy lives in. Files left by an earlier install belong to that install, so start a new one beside it. */
async function root() {
  const saved = db.doc('folder').root;
  if (saved != null) return saved;
  const readme = `${head('Your Tolle library')}<p>These are copies of the study material and notes you keep in Tolle, so you can open them without the app. Changing or deleting them here changes nothing in Tolle.</p><p>They aren’t encrypted: anyone who can open the files on this device can read them. Turn the copy off in Tolle under Offline library → Preferences.</p></body></html>`;
  let last;
  for (const name of ios() ? [''] : ['Tolle', ...Array.from({ length: 8 }, (_, i) => `Tolle ${i + 2}`)]) {
    try {
      if (name) await FS().writeFile({ path: `${name}/.tolle-check`, directory: 'DOCUMENTS', encoding: 'utf8', data: '', recursive: true });
      await FS().writeFile({ path: `${name ? `${name}/` : ''}Read me.html`, directory: 'DOCUMENTS', encoding: 'utf8', data: readme, recursive: true });
      if (name) await FS().deleteFile({ path: `${name}/.tolle-check`, directory: 'DOCUMENTS' }).catch(() => {});
      db.setDoc('folder', { root: name, files: {} });
      return name;
    } catch (e) { last = e; }
  }
  throw last;
}

/** What should be there: { path: { sig, write(out) } } */
function wanted() {
  const out = new Map();
  for (const s of db.all('studies')) {
    const entries = db.all('entries', (e) => e.study_id === s.id);
    out.set(`${s.kind === 'file' ? 'My files' : 'Notes'}/${fileName(s.title)} (${s.id}).html`, { sig: `${s.updated_at}|${entries.length}|${Math.max(0, ...entries.map((e) => e.updated_at || e.created_at))}`,
      write: async (o) => { await o.add(studyPage({ ...s, entries: entries.sort((a, b) => a.id - b.id), files: db.all('files', (f) => f.study_id === s.id) })); } });
  }
  for (const p of db.all('offline_packs', (x) => ['ready', 'paused', 'waiting'].includes(x.status))) {
    const by = new Map();
    for (const i of O.items(p.id)) if (i.ok) { if (!by.has(i.source_name)) by.set(i.source_name, []); by.get(i.source_name).push(i); }
    for (const [name, items] of by) {
      const title = O.title(p);
      out.set(`Library/${fileName(title)}/${fileName(name)}.html`, { sig: `${items.length}|${items.reduce((n, i) => n + i.current, 0)}|${Math.max(...items.map((i) => i.current))}`,
        write: async (o) => {
          await o.add(head(`${title}: ${name}`));
          for (const i of items.sort((a, b) => a.chapter - b.chapter || a.id - b.id)) {
            const text = await loadText(db.get('offline_versions', i.current)?.blob);
            if (text) await o.add(`<h2>${esc(i.label)}</h2>\n<p><small>${esc(i.url)}</small></p>\n${paragraphs(text)}\n`);
          }
          await o.add('</body></html>');
        } });
    }
  }
  return out;
}

let running = null;
/** Bring the folder up to date. Resolves to { written, removed }, or null when it's turned off. */
export function sync(progress = () => {}) {
  if (!FS() || !settings.get('offline.folder')) return Promise.resolve(null);
  running = running || work(progress).finally(() => { running = null; release('folder'); });
  return running;
}

async function work(progress) {
  if (FS().requestPermissions) await FS().requestPermissions().catch(() => {});      // Android 10 and older
  const base = await root();
  const files = { ...db.doc('folder').files };
  const save = () => db.setDoc('folder', { root: base, files: { ...files } });
  const full = (path) => `${base ? `${base}/` : ''}${path}`;
  const want = wanted();
  const todo = [...want].filter(([path, w]) => files[path] !== w.sig);
  const gone = Object.keys(files).filter((path) => !want.has(path));
  if (todo.length) hold('folder', 'Updating the copy in your files');
  let n = 0;
  for (const [path, w] of todo) {
    if (!settings.get('offline.folder')) break;
    const out = await writer(full(path));
    await w.write(out);
    await out.end();
    files[path] = w.sig;
    save();
    n += 1;
    progress(n, todo.length);
  }
  for (const path of gone) {
    await FS().deleteFile({ path: full(path), directory: 'DOCUMENTS' }).catch(() => {});
    delete files[path];
    save();
  }
  if (n || gone.length) {
    const by = {};
    for (const path of want.keys()) { const at = path.lastIndexOf('/'); (by[path.slice(0, at)] = by[path.slice(0, at)] || []).push(path.slice(at + 1)); }
    const out = await writer(full('Contents.html'));
    await out.add(head('Everything in your Tolle library'));
    for (const [dir, names] of Object.entries(by).sort()) {
      await out.add(`<h2>${esc(dir.replace('Library/', ''))}</h2><ul>${names.sort().map((x) => `<li><a href="${`${dir}/${x}`.split('/').map(encodeURIComponent).join('/')}">${esc(x.replace(/\.html$/, ''))}</a></li>`).join('')}</ul>`);
    }
    await out.add('</body></html>');
    await out.end();
  }
  return { written: n, removed: gone.length };
}

/** Delete the copy (when you turn it off and ask for that). */
export async function clear() {
  const { root: base, files = {} } = db.doc('folder');
  if (base == null) return;
  for (const path of [...Object.keys(files), 'Read me.html', 'Contents.html']) await FS().deleteFile({ path: `${base ? `${base}/` : ''}${path}`, directory: 'DOCUMENTS' }).catch(() => {});
  for (const dir of ['Notes', 'My files', 'Library']) await FS().rmdir({ path: `${base ? `${base}/` : ''}${dir}`, directory: 'DOCUMENTS', recursive: true }).catch(() => {});
  if (base) await FS().rmdir({ path: base, directory: 'DOCUMENTS' }).catch(() => {});
  db.setDoc('folder', {});
}
