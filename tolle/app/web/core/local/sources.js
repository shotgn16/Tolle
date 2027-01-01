// Study sites for the on-device engine (mirrors server/core/sources.py): fetch a page, keep its main
// text, cache it for 30 days, and share a character budget between the pages sent to the AI.
// Pages saved in the offline library come first (unless you chose otherwise); readPage says where each
// text came from:  offline (your saved copy) | cache (a recent copy) | online | none
import { BOOK_BY_NAME, fill, parseRefs, templateVars } from './bible.js';
import { request } from './http.js';
import { gatherMine } from './my-files.js';
import * as offline from './offline.js';
import { FILES } from './open-bibles.js';
import SHARED from './shared.js';
import { BY_VERSE, onlyVerses, PARSERS, pick } from './parsers.js';
import { db, loadText, removeText, saveText } from './store.js';

const CACHE_TTL = 30 * 86400 * 1000;
const CACHE_MAX = 300;              // pages kept on the device
export const HEADERS = { 'User-Agent': 'Mozilla/5.0 (compatible; Tolle; personal Bible study)' };
const VERSE_LINE = /^(.+?) (\d+):(\d+) (.*)$/;

export function extractHtml(html) {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  doc.querySelectorAll('script,style,noscript,nav,header,footer,aside,form,svg,iframe').forEach((n) => n.remove());
  const main = doc.querySelector('article') || doc.querySelector('main') || doc.getElementById('content') || doc.body || doc.documentElement;
  // Block elements become line breaks, like BeautifulSoup's get_text("\n").
  main.querySelectorAll('p,div,li,h1,h2,h3,h4,h5,h6,br,tr,section,blockquote,dd,dt').forEach((n) => n.append('\n'));
  // Short lines are mostly menu clutter – but keep numbers (Strong's) and Greek/Hebrew words.
  return (main.textContent || '').split('\n').map((l) => l.replace(/\s+/g, ' ').trim())
    .filter((l) => l.length > 2 || /^\d+$/.test(l) || /[^\x00-\x7F]/.test(l) && /\p{L}/u.test(l)).join('\n');
}

function extractBibleApi(data) {
  if (data && Array.isArray(data.verses)) {
    return data.verses.map((v) => `${v.book_name} ${v.chapter}:${v.verse} ${v.text.split(/\s+/).filter(Boolean).join(' ')}`).join('\n');
  }
  return (data && data.text) || '';
}

export const FREE_USE = 'bible.helloao.org';
const NAME_OF = Object.fromEntries(SHARED.offline.usfx.map((code, i) => [code, SHARED.books[i].name]));

/** A verse's content: strings, formatted text, line breaks and footnote marks. */
function plain(content) {
  const parts = (Array.isArray(content) ? content : [content]).map((x) => (typeof x === 'string' ? x : x?.lineBreak ? '\n' : String(x?.text || '')));
  return parts.join(' ').split('\n').map((l) => l.split(/\s+/).filter(Boolean).join(' ')).filter(Boolean).join('\n');
}

/** A chapter from the Free Use Bible API: a commentary, cross references, original words, or people and places. */
export function extractFreeUse(data) {
  const chapter = data?.chapter || {};
  const out = [];
  const intro = plain(chapter.introduction || '');
  if (intro) out.push(`[0] ${intro}`);
  for (const v of chapter.content || []) {
    if (v.references?.length) {
      out.push(`[${v.verse}] ${v.references.slice(0, 12).map((r) => `${NAME_OF[r.book] || r.book} ${r.chapter}:${r.verse}${r.endVerse ? `-${r.endVerse}` : ''}`).join('; ')}`);
    } else if (v.words?.length) {
      out.push(`[${v.verse}] ${v.words.map((w) => {
        const grammar = w.parsingFull || w.parsing;
        return `${w.text || ''} (${[w.transliteration, w.strongs].filter(Boolean).join(', ')}) – ${w.gloss || '–'}${grammar ? ` [${grammar}]` : ''}`;
      }).join('\n')}`);
    } else if (v.type === 'verse') {
      const text = plain(v.content);
      if (text) out.push(`[${v.number}] ${text}`);
    }
  }
  for (const [key, title] of [['people', 'People'], ['places', 'Places'], ['events', 'Events']]) {
    const found = (chapter[key] || []).filter((x) => x.verses?.length)
      .map((x) => `${x.name} (verse${x.verses.length > 1 ? 's' : ''} ${x.verses.slice(0, 8).join(', ')})`);
    if (found.length) out.push(`${title}: ${found.join('; ')}`);
  }
  return out.join('\n');
}

const TOPICS_SITE = 'openbible.info/topics/';
const VOTED = /^(?:[1-3] )?[A-Z][A-Za-z]+(?: [A-Za-z]+){0,2} \d+:\d+(?:-\d+)?$/;

/** OpenBible.info's page on a topic: its references with their votes, best first. The verses' words are left out. */
export function extractTopics(html) {
  const lines = (html || '').replace(/<(script|style)\b.*?<\/\1>/gis, '').replace(/<[^>]*>/g, '\n').split('\n').map((l) => l.trim()).filter(Boolean);
  const out = [];
  lines.forEach((ln, n) => {
    const votes = VOTED.test(ln) && lines.slice(n + 1, n + 6).join(' ').match(/([\d,]+) helpful vote/);
    if (votes) out.push(`${ln} (${votes[1]} votes)`);
  });
  return out.length ? `Passages readers found most helpful on this:\n${out.slice(0, 40).join('\n')}` : '';
}

/** The site answered that it doesn't have the page (as opposed to: couldn't be reached, or was busy). */
const settled = (text) => !/^(HTTP (5\d\d|429|408)$|Couldn't connect|This device is offline)/.test(text || '');

/** The readable text of an answer from a site: [found, text]. */
export function pageText(r, url) {
  if (r.status !== 200) return [false, `HTTP ${r.status}`];
  if (url.includes(FREE_USE)) { const t = extractFreeUse(r.data); return [t.length > 40, t]; }
  if (url.includes(TOPICS_SITE)) { const t = extractTopics(r.text); return [!!t, t]; }
  const text = (url.includes('bible-api.com') || typeof r.data === 'object') ? extractBibleApi(r.data) : extractHtml(r.text);
  return [text.length > 40, text];
}

/** The recent copy of a page, if there is one that's still fresh. */
// Each page's text is a file of its own (cache/…), like in the offline library; the list only says which there are.
const textOf = async (hit) => hit.text ?? await loadText(hit.blob, 'cache').catch(() => null);
const forget = (row) => { db.remove('source_cache', row.id); if (row.blob) removeText(row.blob, 'cache').catch(() => {}); };
async function keep(url, ok, text, at) {
  const blob = ok ? `${at.toString(36)}-${Math.random().toString(36).slice(2, 10)}` : null;
  if (blob) await saveText(blob, text, 'cache');
  db.all('source_cache', (r) => r.url === url).forEach(forget);
  db.insert('source_cache', { url, fetched_at: at, ok: ok ? 1 : 0, blob });
  const all = db.all('source_cache');
  if (all.length > CACHE_MAX) all.sort((a, b) => a.fetched_at - b.fetched_at).slice(0, all.length - CACHE_MAX).forEach(forget);
}
/** Up to 0.9.5 the texts were in the list itself, which made Tolle slow to open. Move them out, a few at a time. */
export async function tidyCache() {
  for (const r of db.all('source_cache', (x) => x.text !== undefined)) {
    if (r.ok && r.text) {
      const blob = `${r.fetched_at.toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
      await saveText(blob, r.text, 'cache');
      if (!db.get('source_cache', r.id)) { removeText(blob, 'cache').catch(() => {}); continue; }      // replaced meanwhile
      r.blob = blob;
    }
    if (!r.ok && !settled(r.text)) { forget(r); continue; }
    delete r.text;
    db.update('source_cache', r.id, {});
  }
}

export async function cached(url) {
  const hit = db.all('source_cache', (r) => r.url === url)[0];
  if (!hit?.ok || Date.now() - hit.fetched_at >= CACHE_TTL) return null;
  const text = await textOf(hit);
  return text ? { text, at: hit.fetched_at / 1000 } : null;
}

/** { ok, text, origin: online | cache | none, at } */
export async function fetchPage(url, force = false) {
  const out = (ok, text, origin, ms) => ({ ok, text, origin: ok ? origin : 'none', at: ms ? ms / 1000 : null });
  const hit = db.all('source_cache', (r) => r.url === url)[0];
  const text0 = hit?.ok ? await textOf(hit) : null;
  // Only good pages and "not found" answers are kept; a page that couldn't be reached is tried again next time.
  if (hit && !force && Date.now() - hit.fetched_at < CACHE_TTL && (hit.ok ? text0 : hit.text === undefined || settled(hit.text))) return out(!!hit.ok, text0 || '', 'cache', hit.fetched_at);
  const older = text0 ? out(true, text0, 'cache', hit.fetched_at) : null;     // offline: an older copy is better than none
  if (navigator.onLine === false) return older || out(false, 'This device is offline.');
  let ok = false;
  let text = '';
  try {
    const r = await request({ url, timeout: 25000, headers: HEADERS });
    [ok, text] = pageText(r, url);
    if (!ok && r.status !== 200 && !settled(text)) return older || out(false, text);
  } catch (e) { return older || out(false, e.message); }
  const t = Date.now();
  await keep(url, ok, text, t).catch((e) => console.error('Tolle: recent pages', e));      // no room, say: the page is still used
  return out(ok, text, 'online', t);
}

/** One page: your saved copy first, unless you chose the sites first (Offline library → Preferences). */
export async function readPage(url, ref = null, chapterUrl = null) {
  const mode = offline.mode();
  let saved = await offline.find(url, ref, chapterUrl);
  // "The site has nothing here" is worth asking again after a while.
  if (saved && !saved.ok && mode !== 'only' && Date.now() - saved.saved_at * 1000 > CACHE_TTL) saved = null;
  const mine = saved && { ok: saved.ok, text: saved.text, origin: saved.ok ? 'offline' : 'none', at: saved.saved_at };
  if (mine && mode !== 'online') return mine;
  if (mode === 'only') return { ok: false, text: 'Not in your offline library.', origin: 'none', at: null };
  const got = await fetchPage(url);
  if (mine && !got.ok) return mine;
  if (got.origin === 'online') {
    const item = offline.itemByUrl(url);      // compared with the saved copy; a difference waits for a decision
    if (item) await offline.offer(item.id, got.text);
  }
  return got;
}

export const BIBLE_TEXT = { id: 'bible_text', name: 'Bible text (bible-api.com)', scope: 'passage', url: 'https://bible-api.com/{ref_q}?translation={translation}' };

export const chapterRef = (book, n) => ({ book, slug: BOOK_BY_NAME[book].slug, chapter: n, verse_start: null, verse_end: null, chapter_end: null, display: `${book} ${n}` });

/** A source's address for a reference (or topic); null if the template doesn't fit it. */
export function pageUrl(src, tv, ref = null) {
  if (ref && src.only === 'ot' && SHARED.books.findIndex((b) => b.name === ref.book) >= 39) return null;   // Old Testament only
  let url = fill(src.url, tv);
  if (url && ref && url.includes('bible-api.com') && !ref.verse_start && BOOK_BY_NAME[ref.book].chapters === 1) {
    url += '&single_chapter_book_matching=indifferent';      // otherwise "Jude 1" means only verse 1
  }
  return url;
}
const chapterUrl = (src, book, n, translation) => { const r = chapterRef(book, n); return pageUrl(src, templateVars(r, translation), r) || ''; };

export async function chapter(book, chapterNo, translation) {
  const url = chapterUrl(BIBLE_TEXT, book, chapterNo, translation);
  const got = await readPage(url);
  const verses = [];
  if (got.ok) {
    for (const line of got.text.split('\n')) {
      const m = line.match(VERSE_LINE);
      if (m) verses.push({ verse: parseInt(m[3], 10), text: m[4] });
    }
  }
  return { ok: got.ok, book, chapter: chapterNo, translation, verses, source: url, origin: got.origin, saved_at: got.at,
    item_id: got.origin === 'offline' ? offline.itemByUrl(url).id : null,
    saved_in: verses.length ? [] : Object.keys(FILES).filter((t) => offline.itemByUrl(chapterUrl(BIBLE_TEXT, book, chapterNo, t))?.ok) };
}

/** URL parts for a dictionary look-up of a topic word (e.g. "love" → l/love). Short topics only. */
export function topicVars(topic) {
  const words = (topic || '').toLowerCase().match(/[a-z]+/g) || [];
  if (!words.length || words.length > 2) return null;
  const slug = words.join('-');
  return { topic: words.join(' '), topic_slug: slug, topic_under: words.join('_'), topic_letter: slug[0] };
}

/** Which pages to read: [source, url, label] for every enabled source and reference (or topic). */
export function plan(refs, sources, translation, topics = null) {
  const urls = [];
  const seen = new Set();
  const add = (src, tv, label, ref = null) => {
    const url = pageUrl(src, tv, ref);
    if (url && !seen.has(url)) { seen.add(url); urls.push([src, url, label]); }
  };
  for (const src of sources) {
    if (!src.enabled) continue;
    if (src.scope === 'topic') {
      for (const t of (topics || []).slice(0, 3)) { const tv = topicVars(t); if (tv) add(src, tv, t); }
      continue;
    }
    for (const ref of refs.slice(0, 8)) add(src, templateVars(ref, translation), ref.display, ref);
  }
  return urls;
}

/** Share the character budget between the pages, by each source's weight (in place). */
const MIN_ROOM = 1200;      // less of a page than this isn't worth sending
const BIBLE = ['text', 'related'];
const PICK_ORDER = ['text', 'mine', 'commentaries', 'language', 'crossrefs', 'commentary', 'historical', 'pastoral', 'dictionary', 'context', 'overview'];
const pickRank = (k) => (PICK_ORDER.includes(k) ? PICK_ORDER.indexOf(k) : 99);

/** When there isn't room for every page (small models), take turns between the kinds of source, heaviest first. */
function mostVaried(good, room) {
  if (good.length <= room) return good;
  const kinds = new Map();
  for (const r of good) { if (!kinds.has(r.kind)) kinds.set(r.kind, []); kinds.get(r.kind).push(r); }
  const turns = [...kinds.keys()].sort((a, b) => pickRank(a) - pickRank(b)).map((k) => kinds.get(k).sort((a, b) => b.weight - a.weight));
  const chosen = [];
  for (let n = 0; n < good.length; n += 1) for (const t of turns) if (t[n]) chosen.push(t[n]);
  const picked = new Set(chosen.slice(0, room));
  return good.filter((r) => picked.has(r));
}

export function share(all, budget) {
  // The Bible's own words first: up to a third of the room, short passages whole.
  const texts = all.filter((r) => r.ok && BIBLE.includes(r.kind)).sort((a, b) => a.text.length - b.text.length);
  let left = Math.floor(budget / 3);
  texts.forEach((r, n) => {
    const room = Math.max(300, Math.floor(left / (texts.length - n)));
    if (r.text.length > room) r.text = `${r.text.slice(0, room)}\n[…trimmed]`;
    left -= Math.min(room, r.text.length);
    budget -= Math.min(room, r.text.length);
  });
  const results = all.filter((r) => !BIBLE.includes(r.kind));
  const good = mostVaried(results.filter((r) => r.ok), Math.max(3, Math.floor(budget / MIN_ROOM)));
  for (const r of results) if (r.ok && !good.includes(r)) Object.assign(r, { text: '', sections: [], used: false });   // read, but no room for it
  if (!good.length) return;
  const total = good.reduce((n, r) => n + r.weight, 0);
  for (const r of good) {
    const room = Math.max(MIN_ROOM, Math.floor(budget * r.weight / total));
    if (r.sections?.length) { r.sections = pick(r.sections, room); r.text = ''; } else if (r.text.length > room) r.text = `${r.text.slice(0, room)}\n[…trimmed]`;
  }
}

/** Read every enabled source for the references (and topic words), add your own files (own: false for none), split big pages into their works, fit the budget. */
export async function gather(refs, sources, translation, budget, progress = () => {}, topics = null, { own = true, skipStudy = null, related = [] } = {}) {
  const urls = plan(refs, sources, translation, topics);
  const mine = own ? gatherMine(refs, topics, skipStudy) : [];
  if (!urls.length && !mine.length) return [];
  progress(`Reading ${urls.length} study pages…`);
  let done = 0;
  const read = async ([src, url, label]) => {
    const ref = src.scope === 'passage' ? parseRefs(label, 1)[0] || null : null;
    const got = await readPage(url, ref, ref && ((n) => chapterUrl(src, ref.book, n, translation)));
    let { ok } = got;
    let { text } = got;
    done += 1;
    progress(`Read ${src.name} for ${label} (${done}/${urls.length})`);
    let sections = [];
    const parser = PARSERS[src.parser || ''];
    if (ok && parser) {
      sections = parser(text);
      if (!sections.length && ['catena', 'interlinear'].includes(src.parser)) ok = false;   // the page didn't have what we came for
    }
    if (ok && BY_VERSE.has(src.parser)) {
      text = onlyVerses(text, parseRefs(label, 1)[0] || null, src.parser === 'verses_exact');
      ok = !!text;
    }
    return { name: src.name, kind: src.kind || '', ref: label, url, ok, text: ok ? text : '', sections,
      origin: ok ? got.origin : 'none', saved_at: ok ? got.at : null, used: ok, weight: parseFloat(src.weight) || 1 };
  };
  // Six at a time, like the server.
  const results = new Array(urls.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(6, urls.length) }, async () => {
    while (next < urls.length) { const i = next; next += 1; results[i] = await read(urls[i]); }
  }));
  results.unshift(...mine);
  if (related.length) {                          // further passages (trail.js): only their Bible text
    progress('Reading the related passages…');
    const bible = sources.find((s) => s.enabled && s.kind === 'text' && s.scope === 'passage') || BIBLE_TEXT;
    results.push(...together(await Promise.all(related.map((r) => read([bible, pageUrl(bible, templateVars(r, translation), r), r.display])))));
  }
  share(results, budget);
  const saved = results.filter((r) => r.origin === 'offline').length;
  if (saved) progress(`Using ${saved} saved page${saved > 1 ? 's' : ''} and ${results.filter((r) => r.origin === 'online' || r.origin === 'cache').length} from the sites`);
  return results;
}

/** Several short passages as one block. */
function together(found) {
  const good = found.filter((r) => r.ok);
  return good.length ? [{ ...good[0], kind: 'related', ref: good.map((r) => r.ref).join('; '), text: good.map((r) => r.text).join('\n') }] : [];
}

/** What a source found, for the Test button in Settings → Sources. */
export function preview(r) {
  if (r.sections?.length) {
    const names = r.sections.slice(0, 12).map((s) => s.label).join(', ');
    const more = r.sections.length > 12 ? ` and ${r.sections.length - 12} more` : '';
    return `${r.sections.length} works used: ${names}${more}\n\n${r.sections[0].text.slice(0, 300)}`;
  }
  return r.text.slice(0, 500);
}

const KIND_ORDER = ['text', 'related', 'mine', 'commentaries', 'commentary', 'historical', 'language', 'crossrefs', 'pastoral', 'dictionary', 'context', 'overview', 'other'];
const kindRank = (k) => (KIND_ORDER.includes(k) ? KIND_ORDER.indexOf(k) : 99);

export function formatForPrompt(results) {
  const good = results.filter((r) => r.ok).map((r, i) => [r, i]).sort((a, b) => kindRank(a[0].kind) - kindRank(b[0].kind) || a[1] - b[1]).map(([r]) => r);
  const blocks = [];
  for (const r of good) {
    const head = `### SOURCE: ${r.name} — ${r.kind === 'related' ? 'related passages: ' : ''}${r.ref}\n${r.url.startsWith('#') ? "The user's own file" : `URL: ${r.url}`}`;
    if (r.sections?.length) blocks.push(`${head}\n${r.sections.map((s) => `#### ${s.label} · ${s.group}\n${s.text}`).join('\n\n')}`);
    else if (r.text) blocks.push(`${head}\n${r.text}`);
  }
  return blocks.length ? blocks.join('\n\n') : '(No external sources could be retrieved.)';
}

export const sourceMeta = (results) => results.map((r) => ({ name: r.name, ref: r.ref, url: r.url, ok: r.ok, used: r.used ?? r.ok, origin: r.origin, saved_at: r.saved_at }));
