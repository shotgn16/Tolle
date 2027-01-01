// The offline library on this device (mirrors server/features/offline: catalogue.py, worker.py, __init__.py).
// Downloads run while the app is open, one page at a time per site with a pause in between, and pick up
// where they left off the next time you open it.
import { hold, onScreen, release, sleep } from '../../core/background.js';
import { BOOKS, BOOK_BY_NAME, normaliseBook, templateVars } from '../../core/local/bible.js';
import { request } from '../../core/local/http.js';
import { LS } from '../../core/api.js';
import * as O from '../../core/local/offline.js';
import * as openBibles from '../../core/local/open-bibles.js';
import { PARSERS } from '../../core/local/parsers.js';
import * as robots from '../../core/local/robots.js';
import * as settings from '../../core/local/settings.js';
import SHARED from '../../core/local/shared.js';
import { BIBLE_TEXT, cached, chapterRef, FREE_USE, HEADERS, pageText, pageUrl, topicVars } from '../../core/local/sources.js';
import { db, loaded, whenLoaded } from '../../core/local/store.js';

const X = SHARED.offline;
const VERSES = Object.fromEntries(Object.entries(X.verses).map(([b, v]) => [b, v.split(' ').map(Number)]));
const err = (status, msg) => Object.assign(new Error(msg), { status });
export const speed = { factor: 1 };       // the tests set this to 0
let engine = null;

// ================================================================ what can be downloaded (catalogue.py)
const host = (url) => new URL(url).hostname;
const delay = (name) => (name === 'bible-api.com' ? X.api_delay : name === FREE_USE ? X.free_use_delay : X.delay);
const sources = () => settings.all().sources;

/** Every page of a pack as [source, url, label, chapter], most useful first. */
export function plan(kind, key, options, first = []) {
  const translation = options.translation || 'web';
  const out = [];
  const seen = new Set();
  const add = (src, tv, label, chapter, ref = null) => {
    const url = pageUrl(src, tv, ref);
    if (url && !seen.has(url)) { seen.add(url); out.push([src, url, label, chapter]); }
  };
  if (kind === 'bible') {
    for (const b of BOOKS) {
      for (let n = 1; n <= b.chapters; n += 1) { const ref = chapterRef(b.name, n); add(BIBLE_TEXT, templateVars(ref, key), ref.display, n, ref); }
    }
    return out;
  }
  const wanted = new Set(options.sources || []);
  const mine = sources().filter((s) => wanted.has(s.id));
  if (kind === 'topic') {
    for (const src of mine) if (src.scope === 'topic') add(src, topicVars(key) || {}, key, 0);
    return out;
  }
  const counts = VERSES[key];
  let chapters = (options.chapters?.length ? options.chapters : counts.map((_, i) => i + 1)).filter((n) => n >= 1 && n <= counts.length);
  chapters = [...first.filter((n) => chapters.includes(n)), ...chapters.filter((n) => !first.includes(n))];
  for (const scopes of [['passage', 'book'], ['chapter'], ['verse']]) {
    for (const n of chapters) {
      for (const src of mine) {
        const scope = src.scope || 'passage';
        if (!scopes.includes(scope)) continue;
        const ref = chapterRef(key, n);
        if (scope === 'verse') {
          for (let v = 1; v <= counts[n - 1]; v += 1) {
            const at = { ...ref, verse_start: v, display: `${key} ${n}:${v}` };
            add(src, templateVars(at, translation), at.display, n, at);
          }
        } else add(src, templateVars(ref, translation), scope === 'book' ? key : ref.display, scope === 'book' ? 0 : n, ref);
      }
    }
  }
  return out;
}

function measured() {
  const sums = {};
  for (const r of O.items()) {
    const v = r.current && db.get('offline_versions', r.current);
    if (v) { const s = (sums[r.source_id] = sums[r.source_id] || [0, 0]); s[0] += v.size; s[1] += 1; }
  }
  return Object.fromEntries(Object.entries(sums).filter(([, [, n]]) => n >= 5).map(([k, [b, n]]) => [k, b / n]));
}
const sizeOf = (src, m) => m[src.id] || 1024 * (X.page_kb[src.parser || ''] || X.page_kb[src.scope || 'passage'] || 8);

function contents(kind, key, chapters, translation) {
  const m = measured();
  const out = [];
  for (const src of sources()) {
    if ((src.scope === 'topic') !== (kind === 'topic')) continue;
    const pages = plan(kind, key, { sources: [src.id], chapters: chapters || [], translation });
    if (!pages.length) continue;
    const name = host(pages[0][1]);
    const left = pages.filter((p) => !O.itemByUrl(p[1]));
    out.push({ id: src.id, name: src.name, kind: src.kind || '', scope: src.scope || 'passage', enabled: !!src.enabled, host: name,
      pages: pages.length, saved: pages.length - left.length, bytes: Math.round(sizeOf(src, m) * pages.length), seconds: Math.round(delay(name) * left.length) });
  }
  return out;
}

/** { book: { times, chapters: [most used first] } } */
function activity() {
  const seen = {};
  const chapters = {};
  for (const e of engine.used(O.now() - X.days * 86400)) {
    const day = new Date(e.at * 1000).toISOString().slice(0, 10);
    (seen[e.book] = seen[e.book] || new Set()).add(`${e.feature}|${e.key || `${e.chapter}:${day}`}`);
    if (e.chapter) { const c = (chapters[e.book] = chapters[e.book] || {}); c[e.chapter] = (c[e.chapter] || 0) + 1; }
  }
  return Object.fromEntries(Object.entries(seen).sort((a, b) => b[1].size - a[1].size || (a[0] < b[0] ? -1 : 1)).map(([b, s]) => [b, {
    times: s.size, chapters: Object.keys(chapters[b] || {}).map(Number).sort((x, y) => chapters[b][y] - chapters[b][x] || x - y) }]));
}

function often() {
  const need = Math.max(1, parseInt(settings.get('offline.often'), 10) || 3);
  const skip = new Set([...(settings.get('offline.dismissed') || []), ...db.all('offline_packs', (p) => p.kind === 'book').map((p) => p.key)]);
  return Object.entries(activity()).filter(([b, a]) => a.times >= need && !skip.has(b)).map(([book, a]) => ({ book, ...a }));
}

const defaultSources = (kind) => sources().filter((s) => s.enabled && (s.scope === 'topic') === (kind === 'topic')).map((s) => s.id);

/** Sources you use that were added after this download was set up. */
function newSources(p) {
  if (p.kind === 'bible') return [];
  const known = p.options.known || X.first_known;
  return sources().filter((s) => s.enabled && !known.includes(s.id) && (s.scope === 'topic') === (p.kind === 'topic')
    && plan(p.kind, p.key, { ...p.options, sources: [s.id] }).length);
}

function topics() {
  const mine = [];
  for (const s of db.all('studies').sort((a, b) => b.id - a.id).slice(0, 200)) {
    for (const k of ['focus', 'query', 'theme']) {
      const word = String(s.meta?.[k] || '');
      const tv = /\d/.test(word) ? null : topicVars(word);
      const name = tv && tv.topic[0].toUpperCase() + tv.topic.slice(1);
      if (name && !mine.includes(name)) mine.push(name);
    }
  }
  return [...new Set([...mine.slice(0, 12), ...X.topics])];
}

// ================================================================ downloads and checks (worker.py)
const doing = {};               // pack id -> what's happening
const rulesFor = {};            // site -> [when, rules]
const last = {};
let working = false;
let again = false;

export async function wake() {
  if (working) { again = true; return; }
  working = true;
  try {
    do { again = false; while (engine.enabled('offline') && await workOnce()) { /* next pack */ } } while (again);
  } finally { working = false; release('offline'); }
}

/** Why downloads are on hold on this phone right now, or ''. */
async function onHold() {
  const net = window.Capacitor?.Plugins?.Network;
  let status = null;
  try { status = await net?.getStatus?.(); } catch { /* not available */ }
  if (status ? !status.connected : navigator.onLine === false) return 'Waiting for an internet connection.';
  const type = status?.connectionType || navigator.connection?.type;
  return settings.get('offline.wifi_only') && type === 'cellular' ? 'Waiting for Wi-Fi. You can allow mobile data in Preferences.' : '';
}

async function workOnce() {
  const t = O.now();
  const due = db.all('offline_packs', (p) => p.status === 'queued' || p.status === 'downloading' || (p.status === 'waiting' && (p.retry_at || 0) <= t)
    || (p.status === 'ready' && p.check_started && (p.retry_at || 0) <= t))
    .sort((a, b) => (a.status === 'ready') - (b.status === 'ready') || !!a.auto - !!b.auto || a.created_at - b.created_at);
  if (!due.length) return false;
  const hold = await onHold();
  if (hold) { for (const p of due) if (p.status !== 'ready' && p.message !== hold) O.setPack(p.id, { message: hold }); return false; }
  const p = { ...due[0] };
  tell(p, 0);
  try {
    await (p.status === 'ready' ? check(p) : download(p));
  } catch (e) {
    console.error('offline pack', e);
    wait(p, `Something went wrong (${e.message}). Tolle will try again.`);
  } finally { delete doing[p.id]; }
  return true;
}

/** The words in the phone's "Tolle is working" notification. */
function tell(p, n) {
  hold('offline', `${p.status === 'ready' ? 'Checking' : 'Saving'} ${O.title(p)}${n && p.total ? `: ${n.toLocaleString()} of ${p.total.toLocaleString()} pages` : ''}`);
}

function wait(p, message) {
  O.setPack(p.id, { message, retry_at: O.now() + X.retry, ...(p.status === 'ready' ? {} : { status: 'waiting' }) });
}

async function siteRules(url, name) {
  if (X.api_hosts.includes(name)) return { rules: [], delay: 0 };      // published for apps to call, see catalogue.py
  const known = rulesFor[name];
  if (known && O.now() - known[0] < 86400) return known[1];
  let rules;
  try {
    const r = await request({ url: new URL('/robots.txt', url).href, timeout: 25000, headers: HEADERS });
    if (r.status >= 500 || r.status === 429) return null;
    rules = robots.parse(r.status === 200 ? r.text : '');
  } catch { return null; }
  rulesFor[name] = [O.now(), rules];
  return rules;
}

/** { is: page | same | nothing | refused | busy | unreachable, text, etag, wait } */
async function ask(url, etag = '') {
  let r;
  try { r = await request({ url, timeout: 60000, headers: { ...HEADERS, ...(etag ? { 'If-None-Match': etag } : {}) } }); } catch { return { is: 'unreachable' }; }
  if (r.status === 304) return { is: 'same' };
  if (r.status === 404 || r.status === 410 || (r.status === 403 && url.includes(FREE_USE))) return { is: 'nothing' };
  if ([401, 403, 451].includes(r.status)) return { is: 'refused' };
  if (r.status === 429 || r.status === 503) { const s = parseInt(r.headers['retry-after'], 10); return { is: 'busy', wait: Number.isNaN(s) ? 60 : Math.min(300, s) }; }
  if (r.status !== 200) return { is: 'unreachable' };
  const [ok, text] = pageText(r, url);
  return { is: ok ? 'page' : 'nothing', text, etag: r.headers.etag || '' };
}

const usable = (parser, text) => !['catena', 'interlinear'].includes(parser || '') || PARSERS[parser](text).length > 0;

function stopper(p) {
  const options = JSON.stringify(p.options);
  const want = p.status === 'ready' ? 'ready' : 'downloading';
  const limit = (parseFloat(settings.get('offline.max_mb')) || 0) * 1e6;
  let n = 0;
  const s = () => {
    if (s.halted) return true;
    const cur = db.get('offline_packs', p.id);
    if (!cur || cur.status !== want || JSON.stringify(cur.options) !== options || (want === 'ready' && !cur.check_started) || !engine.enabled('offline')) s.halted = true;
    else if (want === 'downloading' && limit && n % 20 === 0 && O.usedBytes() >= limit) { s.full = true; s.halted = true; }
    n += 1;
    return s.halted;
  };
  return s;
}

async function pause(name, seconds, stop) {
  const until = (last[name] || 0) + seconds * 1000 * speed.factor;
  while (Date.now() < until && !stop.halted) await sleep(Math.min(1000, until - Date.now()));
  last[name] = Date.now();
}

async function runHosts(pages, stop, urlOf, etagOf, handle) {
  const hosts = {};
  for (const x of pages) (hosts[host(urlOf(x))] = hosts[host(urlOf(x))] || []).push(x);
  const trouble = {};
  const site = async (name, all) => {
    const rules = await siteRules(urlOf(all[0]), name);
    if (!rules) { trouble[name] = ['unreachable', all.length]; return; }
    const gap = Math.max(delay(name), rules.delay);
    const todo = all.filter((x) => robots.allowed(rules, urlOf(x)));
    const barred = all.length - todo.length;
    let failed = 0;
    let refused = 0;
    let i = 0;
    while (i < todo.length) {
      if (stop()) return;
      await pause(name, gap, stop);
      const got = await ask(urlOf(todo[i]), etagOf(todo[i]));
      if (got.is === 'unreachable' || got.is === 'busy') {
        failed += 1;
        if (failed >= X.give_up) { trouble[name] = ['unreachable', todo.length - i]; return; }
        await pause(name, got.wait || gap * 4, stop);
        continue;                                 // the same page again
      }
      if (got.is === 'refused') {
        refused += 1;
        if (refused >= X.give_up) { trouble[name] = ['refused', todo.length - i + refused - 1 + barred]; return; }
      } else { failed = 0; refused = 0; await handle(todo[i], got); }
      i += 1;
    }
    if (barred) trouble[name] = ['barred', barred];
  };
  await Promise.all(Object.entries(hosts).map(([n, all]) => site(n, all).catch((e) => { console.error('offline', n, e); trouble[n] = ['unreachable', all.length]; })));
  return trouble;
}

function explain(trouble) {
  const words = {
    refused: (h, n) => `${h} doesn't allow downloads, so ${n} pages were left out.`,
    barred: (h, n) => `${h} asks not to have ${n} of these pages downloaded, so they were left out.`,
    unreachable: (h, n) => `Couldn't reach ${h} (${n} pages to go). Tolle will try again.`,
  };
  return Object.entries(trouble).sort().map(([h, [why, n]]) => words[why](h, n)).join(' ');
}
const unreachable = (trouble) => Object.values(trouble).some(([why]) => why === 'unreachable');

async function download(p) {
  const first = p.kind === 'book' ? activity()[p.key]?.chapters || [] : [];
  const without = new Set(p.options.deleted || []);          // pages you deleted from this download
  const pages = plan(p.kind, p.key, p.options, first).filter((x) => !without.has(x[1]));
  O.setPack(p.id, { status: 'downloading', total: pages.length, skipped: 0, message: '', retry_at: null });
  p.status = 'downloading';
  p.total = pages.length;
  O.link(p.id, pages.map((x) => O.itemByUrl(x[1])?.id).filter(Boolean));
  const todo = pages.filter((x) => !O.itemByUrl(x[1]));
  let done = pages.length - todo.length;
  const stop = stopper(p);
  let trouble = {};
  if (p.kind === 'bible') {
    if (todo.length) {
      doing[p.id] = 'Downloading the whole translation in one file…';
      const got = await bibleFile(p.key);
      if (got.is !== 'page') trouble = { 'github.com': ['unreachable', todo.length] };
      else {
        for (const [src, url, label, chapter] of todo) {
          if (stop()) break;
          doing[p.id] = `Saving ${label}`;
          await O.saveNew(p.id, url, src, label, chapter, got.chapters.get(label) ?? null, got.etag);
        }
      }
    }
  } else {
    const rest = [];
    for (const x of todo) {                       // anything read in the last few weeks needn't be fetched again
      const hit = await cached(x[1]);
      if (hit && usable(x[0].parser, hit.text)) await O.saveNew(p.id, x[1], x[0], x[2], x[3], hit.text, '', hit.at);
      else rest.push(x);
    }
    trouble = await runHosts(rest, stop, (x) => x[1], () => '', async ([src, url, label, chapter], got) => {
      doing[p.id] = `${src.name}: ${label}`;
      const good = got.is === 'page' && usable(src.parser, got.text);
      await O.saveNew(p.id, url, src, label, chapter, good ? got.text : null, got.etag || '');
      done += 1;
      tell(p, done);
    });
  }
  if (stop.full) { O.setPack(p.id, { status: 'paused', message: 'Your storage limit is reached. Raise it in Preferences, or remove something, then continue.' }); return; }
  if (stop.halted) return;
  const skipped = Object.values(trouble).filter(([why]) => why !== 'unreachable').reduce((n, [, x]) => n + x, 0);
  if (unreachable(trouble)) { O.setPack(p.id, { skipped }); wait(p, explain(trouble)); return; }
  O.setPack(p.id, { status: 'ready', skipped, message: explain(trouble), checked_at: O.now() });
  copyToFolder();
  if (!onScreen() && settings.get('notify.tasks')) engine.notify(`${O.title(p)} is saved`, 'You can read and study it without a connection.', '#/offline');
}

async function bibleFile(translation, etag = '') {
  let r;
  try { r = await request({ url: openBibles.bibleUrl(translation), timeout: 180000, headers: etag ? { 'If-None-Match': etag } : {} }); } catch { return { is: 'unreachable' }; }
  if (r.status === 304) return { is: 'same' };
  if (r.status !== 200) return { is: 'unreachable' };
  return { is: 'page', chapters: openBibles.parse(r.text), etag: r.headers.etag || '' };
}

/** Compare every saved page with the site. Nothing is replaced: differences wait for your decision. */
async function check(p) {
  const rows = O.items(p.id).filter((r) => r.checked_at < p.check_started);
  const stop = stopper(p);
  let found = 0;
  let trouble = {};
  const compare = async (r, got) => {
    doing[p.id] = `Checking ${r.source_name}: ${r.label}`;
    if (got.is === 'same') { db.update('offline_items', r.id, { checked_at: O.now() }); return; }
    const good = got.is === 'page' && usable(r.parser, got.text);
    if (await O.offer(r.id, good ? got.text : null, got.etag || '') === 'changed') found += 1;
  };
  if (p.kind === 'bible' && rows.length) {
    doing[p.id] = 'Checking the whole translation…';
    const got = await bibleFile(p.key, rows[0].etag);
    if (got.is === 'unreachable') trouble = { 'github.com': ['unreachable', rows.length] };
    else {
      for (const r of rows) {
        if (stop()) return;
        const text = got.is === 'same' ? null : got.chapters.get(r.label);
        await compare(r, got.is === 'same' ? got : { is: text ? 'page' : 'nothing', text, etag: got.etag });
      }
    }
  } else if (rows.length) {
    // Chapters that belong to a whole Bible as well are checked with it, against the same file.
    const whole = new Set(db.all('offline_packs', (x) => x.kind === 'bible').map((x) => x.id));
    trouble = await runHosts(rows.filter((r) => !r.packs.some((id) => whole.has(id))), stop, (r) => r.url, (r) => (r.ok ? r.etag : ''), compare);
  }
  if (stop.halted) return;
  if (unreachable(trouble)) wait(p, explain(trouble));
  else O.setPack(p.id, { check_started: null, checked_at: O.now(), retry_at: null, message: '' });
  if (found) {
    engine.notify('Saved pages have changed online', `${found} page${found > 1 ? 's' : ''} of ${O.title(p)} ${found > 1 ? 'differ' : 'differs'} from your saved copy. Your copy stays until you decide.`, '#/offline?tab=updates');
  }
}

async function checkItem(id) {
  await O.item(id);                               // 404 if it isn't there
  const r = db.get('offline_items', id);
  const rules = await siteRules(r.url, host(r.url));
  if (!rules) return 'unreachable';
  if (!robots.allowed(rules, r.url)) return 'refused';
  const got = await ask(r.url, r.ok ? r.etag : '');
  if (['unreachable', 'busy', 'refused'].includes(got.is)) return got.is;
  if (got.is === 'same') { db.update('offline_items', r.id, { checked_at: O.now() }); return 'same'; }
  return O.offer(r.id, got.is === 'page' && usable(r.parser, got.text) ? got.text : null, got.etag || '');
}

/** The readable copy in the phone's own files, if that's turned on. */
const copyToFolder = () => import('./folder.js').then((f) => f.sync()).catch((e) => console.error('offline folder', e));

/** Start the checks that are due, and keep a book you've been studying often. */
export function housekeeping() {
  copyToFolder();
  const general = settings.get('offline.check');
  for (const p of db.all('offline_packs', (x) => x.status === 'ready' && !x.check_started)) {
    const every = X.every[p.check_every || general];
    if (every && O.now() - (p.checked_at || p.created_at) > every) O.setPack(p.id, { check_started: O.now(), retry_at: null });
  }
  if (settings.get('offline.auto') !== 'auto' || db.all('offline_packs', (p) => p.status !== 'ready').length) return;
  const [s] = often();
  if (!s) return;
  let room = (parseFloat(settings.get('offline.max_mb')) || 0) * 1e6 - O.usedBytes();
  const translation = settings.get('bible.translation');
  const chosen = [];
  for (const c of contents('book', s.book, null, translation).sort((a, b) => a.bytes - b.bytes)) {
    if (c.enabled && c.bytes <= room) { chosen.push(c.id); room -= c.bytes; }
  }
  if (!chosen.length) return;
  addPack('book', s.book, { chapters: [], sources: chosen, translation, known: sources().map((x) => x.id) }, true);
  engine.notify(`Saving ${s.book} for offline use`, `You've studied it ${s.times} times this month, so Tolle is keeping it. Tap to see or change what's downloaded.`, '#/offline');
}

function addPack(kind, key, options, auto = false) {
  const old = db.all('offline_packs', (p) => p.kind === kind && p.key === key)[0];
  let id;
  if (old) {
    id = old.id;
    // What you deleted stays deleted, except from a site you've only just ticked.
    const fresh = new Set(plan(kind, key, { ...options, sources: options.sources.filter((s) => !old.options.sources.includes(s)) }).map((x) => x[1]));
    if (kind !== 'bible') options.deleted = (old.options.deleted || []).filter((u) => !fresh.has(u));
    O.setPack(id, { options, status: 'queued', message: '', retry_at: null, check_started: null });
    O.unlink(id, new Set(plan(kind, key, options).map((x) => x[1])));
  } else {
    id = db.insert('offline_packs', { kind, key, options, auto, status: 'queued', message: '', total: 0, skipped: 0, check_every: '',
      check_started: null, checked_at: null, retry_at: null, created_at: O.now(), updated_at: O.now() });
  }
  setTimeout(() => wake(), 0);
  return id;
}

// ================================================================ endpoints (__init__.py)
function packsOut(only = null) {
  const versions = O.versionsByItem();
  const counts = {};
  for (const r of O.items()) {
    const vs = versions.get(r.id) || [];
    const size = vs.find((v) => v.id === r.current)?.size || 0;
    const pending = vs.some((v) => v.state === 'pending');
    for (const id of r.packs) {
      const c = (counts[id] = counts[id] || { done: 0, missing: 0, bytes: 0, pending: 0, checked: 0 });
      const started = db.get('offline_packs', id)?.check_started;
      c.done += 1; c.missing += r.ok ? 0 : 1; c.bytes += size; c.pending += pending ? 1 : 0; c.checked += started && r.checked_at >= started ? 1 : 0;
    }
  }
  return db.all('offline_packs', (p) => only == null || p.id === Number(only)).sort((a, b) => b.created_at - a.created_at || b.id - a.id).map((p) => {
    const n = counts[p.id] || { done: 0, missing: 0, bytes: 0, pending: 0, checked: 0 };
    return { id: p.id, kind: p.kind, key: p.key, title: O.title(p), options: { ...p.options, deleted: undefined }, deleted: (p.options.deleted || []).length, auto: !!p.auto,
      status: p.status === 'ready' && p.check_started ? 'checking' : p.status, message: p.message, doing: doing[p.id] || '',
      total: Math.max(p.total, n.done), skipped: p.skipped, check_every: p.check_every, checked_at: p.checked_at, created_at: p.created_at, ...n };
  });
}

function cleanKey(kind, raw) {
  const key = String(raw || '').trim();
  if (kind === 'book' && normaliseBook(key)) return normaliseBook(key);
  if (kind === 'bible' && X.bibles[key]) return key;
  if (kind === 'topic') {
    const tv = topicVars(key);
    if (tv) return tv.topic;
    throw err(400, 'Dictionaries are looked up by one or two words, such as “grace”.');
  }
  throw err(400, 'Choose a book of the Bible, a word or a translation.');
}
const chaptersOf = (values) => {
  const ns = (values || []).map(Number);
  if (ns.some((n) => !Number.isInteger(n))) throw err(400, 'Chapters must be numbers.');
  return [...new Set(ns.filter((n) => n > 0))].sort((a, b) => a - b);
};
const dismiss = (book, yes = true) => {
  const old = (settings.get('offline.dismissed') || []).filter((b) => b !== book);
  settings.setMany({ 'offline.dismissed': yes ? [...old, book].sort() : old });
};

export function register(e) {
  engine = e;
  const r = e.route;
  // The home screen doesn't wait for the library to be read: it starts with the number from last time.
  const PENDING = 'tolle.pending';
  e.summary(() => {
    if (!loaded()) return { offline: { pending: Number(LS.get(PENDING)) || 0 } };
    const { total } = O.updates(0);
    LS.set(PENDING, total ? String(total) : null);
    return { offline: { pending: total } };
  });
  r('GET', 'offline', () => ({ packs: packsOut(),
    new_sources: [...new Map(db.all('offline_packs').flatMap(newSources).map((s) => [s.id, s.name])).values()], suggestions: settings.get('offline.auto') !== 'off' ? often() : [], pending: O.updates(0).total,
    bytes: O.usedBytes(), limit: (parseFloat(settings.get('offline.max_mb')) || 0) * 1e6 }));
  r('GET', 'offline/browse', () => {
    const used = activity();
    const id = (kind, key) => db.all('offline_packs', (p) => p.kind === kind && p.key === key)[0]?.id ?? null;
    return { books: BOOKS.map((b) => ({ name: b.name, chapters: b.chapters, times: used[b.name]?.times || 0, pack: id('book', b.name) })),
      bibles: Object.entries(X.bibles).map(([k, [, name, mb]]) => ({ id: k, name, download_mb: mb, bytes: X.bible_kb * 1024, pack: id('bible', k) })),
      topics: topics().map((word) => ({ word, pack: id('topic', word.toLowerCase()) })), translation: settings.get('bible.translation') };
  });
  r('GET', 'offline/contents', ({ query }) => contents(query.kind, cleanKey(query.kind, query.key),
    chaptersOf((query.chapters || '').split(',').filter(Boolean)), query.translation || settings.get('bible.translation')));
  r('POST', 'offline/packs', ({ body }) => {
    const kind = body.kind || 'book';
    const key = cleanKey(kind, body.key);
    const options = { chapters: kind === 'book' ? chaptersOf(body.chapters) : [],
      sources: kind === 'bible' ? [] : (body.sources?.length ? body.sources : defaultSources(kind)).map(String),
      translation: body.translation || settings.get('bible.translation'), known: sources().map((s) => s.id) };
    if (!plan(kind, key, options).length) throw err(400, 'Nothing to download with those choices. Tick at least one source.');
    if (kind === 'book') dismiss(key, false);
    return { id: addPack(kind, key, options) };
  });
  r('POST', 'offline/new-sources', ({ body }) => {
    for (const p of db.all('offline_packs')) {
      const add = newSources(p).map((s) => s.id);
      if (!add.length) continue;
      const options = { ...p.options, known: sources().map((s) => s.id) };
      if (body.add === true) addPack(p.kind, p.key, { ...options, sources: [...options.sources, ...add] });
      else O.setPack(p.id, { options });
    }
    return { ok: true };
  });
  r('PATCH', 'offline/packs/:id', ({ params, body }) => {
    const p = O.pack(params.id);
    if (body.action === 'pause') O.setPack(p.id, { message: '', ...(p.status === 'ready' ? { check_started: null } : { status: 'paused' }) });
    else if (body.action === 'resume') O.setPack(p.id, { status: 'queued', message: '', retry_at: null });
    else if (body.action === 'check') {
      if (p.status !== 'ready') throw err(409, 'Wait for the download to finish first.');
      O.setPack(p.id, { check_started: O.now(), retry_at: null });
    }
    if (['', 'never', 'monthly', 'quarterly'].includes(body.check_every)) O.setPack(p.id, { check_every: body.check_every });
    setTimeout(() => wake(), 0);
    return { ok: true };
  });
  r('DELETE', 'offline/packs/:id', ({ params }) => {
    const p = O.removePack(params.id);
    if (p.kind === 'book') dismiss(p.key);        // removed on purpose: don't bring it back by itself
    return { ok: true };
  });
  r('POST', 'offline/packs/:id/delete-pages', ({ params, body }) => {
    const p = O.pack(params.id);
    const ids = body.all ? O.items(p.id).filter((i) => (!body.source || i.source_id === body.source) && (!Number(body.chapter) || i.chapter === Number(body.chapter))).map((i) => i.id)
      : (body.items || []).map(Number);
    if (!ids.length) throw err(400, 'Choose which pages to delete.');
    const out = O.deletePages(p.id, ids, body.all && !Number(body.chapter) ? body.source : '');
    if (out.gone && p.kind === 'book') dismiss(p.key);
    setTimeout(() => wake(), 0);
    return out;
  });
  r('POST', 'offline/packs/:id/bring-back', ({ params }) => {
    const p = O.pack(params.id);
    O.setPack(p.id, { options: { ...p.options, deleted: [] }, status: 'queued', message: '', retry_at: null, check_started: null });
    setTimeout(() => wake(), 0);
    return { ok: true };
  });
  r('POST', 'offline/dismiss', ({ body }) => { if (BOOK_BY_NAME[body.book]) dismiss(body.book); return { ok: true }; });
  r('GET', 'offline/packs/:id', ({ params, query }) => {
    const p = O.pack(params.id);
    const all = O.items(p.id).sort((a, b) => a.id - b.id);
    const versions = O.versionsByItem();
    const list = all.filter((i) => (!query.source || i.source_id === query.source) && (!Number(query.chapter) || i.chapter === Number(query.chapter)));
    const bySource = new Map();
    for (const i of all) { const s = bySource.get(i.source_id) || { id: i.source_id, name: i.source_name, pages: 0, missing: 0 }; s.pages += 1; s.missing += i.ok ? 0 : 1; bySource.set(i.source_id, s); }
    const page = parseInt(query.page, 10) || 0;
    return { pack: packsOut(p.id)[0], count: list.length, sources: [...bySource.values()],
      chapters: p.kind === 'book' ? [...new Set(all.map((i) => i.chapter).filter(Boolean))].sort((a, b) => a - b) : [],
      items: list.slice(page * 100, page * 100 + 100).map((i) => ({ ...O.itemRow(i), pending: (versions.get(i.id) || []).some((v) => v.state === 'pending'),
        earlier: (versions.get(i.id) || []).filter((v) => v.state === 'previous').length })) };
  });
  r('GET', 'offline/items/:id', ({ params }) => O.item(params.id));
  r('PUT', 'offline/items/:id', async ({ params, body }) => { await O.edit(params.id, body.text); return { ok: true }; });
  r('POST', 'offline/items/:id/check', async ({ params }) => ({ result: await checkItem(params.id) }));
  r('POST', 'offline/items/:id/restore', ({ params, body }) => { O.restore(params.id, Number(body.version)); return { ok: true }; });
  r('GET', 'offline/versions/:id', ({ params }) => O.version(params.id));
  r('GET', 'offline/updates', () => O.updates());
  r('POST', 'offline/updates', ({ body }) => {
    if (!('accept' in body) || !(body.all || body.versions?.length)) throw err(400, 'Choose which changes, and whether to use them.');
    return { decided: O.decide(body.all ? null : body.versions.map(Number), body.accept === true) };
  });
  r('GET', 'offline/history', () => O.history());

  // Look for work when the app opens and every minute after; the hourly jobs once an hour.
  let ticked = 0;
  const tick = () => {
    if (e.enabled('offline') && Date.now() - ticked > 3600e3) { ticked = Date.now(); housekeeping(); }
    wake();
  };
  whenLoaded().then(() => {
    setTimeout(tick, 4000);
    setInterval(tick, 60000);
    window.addEventListener('online', () => wake());
  });
}
