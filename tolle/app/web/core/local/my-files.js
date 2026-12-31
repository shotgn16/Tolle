// Your own files as study material: the parts of your uploads that are about a passage or a word.
// The same rules as server/core/my_files.py.
import { BOOK_BY_NAME, parseRefs } from './bible.js';
import * as settings from './settings.js';
import { db } from './store.js';

const PIECE = 700;            // characters in a piece, before the line that ends it
const MOST = 6000;            // characters from one file

export function pieces(text) {
  const out = [];
  let cur = [];
  let size = 0;
  for (const raw of text.split('\n')) {
    const ln = raw.split(/\s+/).filter(Boolean).join(' ');
    if (!ln) continue;
    cur.push(ln);
    size += [...ln].length;
    if (size >= PIECE) { out.push(cur.join('\n')); cur = []; size = 0; }
  }
  if (cur.length) out.push(cur.join('\n'));
  return out;
}

/** 0: another passage | 1: the same chapter, other verses | 2: the chapter | 3: the same verses */
function near(a, b) {
  if (a.book !== b.book || a.chapter > (b.chapter_end || b.chapter) || b.chapter > (a.chapter_end || a.chapter)) return 0;
  if (!a.verse_start || !b.verse_start || a.chapter_end || b.chapter_end) return 2;
  return a.verse_start <= (b.verse_end || b.verse_start) && b.verse_start <= (a.verse_end || a.verse_start) ? 3 : 1;
}

/** The parts of a text about these passages or words, in the order of the file, and which of them it mentions. */
export function find(text, refs, topics = null) {
  const all = pieces(text);
  const words = (topics || []).filter((t) => t.trim()).map((t) => [t, new RegExp(`(?<![a-z])${t.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![a-z])`)]);
  const hits = [];
  const about = new Set();
  all.forEach((p, i) => {
    let score = 0;
    if (refs.some((r) => p.includes(String(r.chapter)) || BOOK_BY_NAME[r.book].chapters === 1)) {
      for (const found of parseRefs(p, 60)) {
        for (const r of refs) { const n = near(r, found); if (n) about.add(r.display); score = Math.max(score, n); }
      }
    }
    for (const [t, rx] of words) if (rx.test(p.toLowerCase())) { about.add(t); score = Math.max(score, 2); }
    if (score) hits.push([-score, i]);
  });
  const keep = new Set();
  let size = 0;
  for (const [score, i] of hits.sort((a, b) => a[0] - b[0] || a[1] - b[1])) {
    for (const n of score <= -2 ? [i, i + 1] : [i]) {        // what follows usually explains it
      const len = n < all.length ? [...all[n]].length : 0;
      if (len && !keep.has(n) && size + len <= MOST) { keep.add(n); size += len; }
    }
  }
  return [[...keep].sort((a, b) => a - b).map((n) => all[n]).join('\n[…]\n'), [...about]];
}

/** The same shape as the results of gather() in sources.js. */
export function gatherMine(refs, topics = null, skipStudy = null) {
  if (!settings.get('sources.mine') || !(refs.length || topics?.length)) return [];
  const out = [];
  for (const f of db.all('files').sort((a, b) => a.id - b.id)) {
    if (f.study_id === skipStudy) continue;
    const [text, about] = find(f.extracted || '', refs.slice(0, 8), topics);
    if (text) {
      out.push({ name: f.filename, kind: 'mine', ref: about.join(', '), url: `#/study/${f.study_id}`, ok: true, text, sections: [],
        origin: 'mine', saved_at: f.created_at, used: true, weight: 1.5 });
    }
  }
  return out.sort((a, b) => b.text.length - a.text.length).slice(0, 4);
}
