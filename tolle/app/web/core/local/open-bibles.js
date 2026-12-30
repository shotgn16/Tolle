// Whole Bibles in one download, from the open-bibles project on GitHub (the same reader as
// server/core/open_bibles.py, which explains why bible-api.com isn't used for this).
import SHARED from './shared.js';

export const FILES = SHARED.offline.bibles;      // { web: [file, name, MB], … }
const BASE = SHARED.offline.bibles_url;
const NAMES = SHARED.books.map((b) => b.name);
const BY_CODE = {};
NAMES.forEach((n, i) => { BY_CODE[SHARED.offline.usfx[i]] = n; BY_CODE[SHARED.offline.osis[i]] = n; BY_CODE[String(i + 1)] = n; });

const SKIP = new Set(['f', 'x', 's', 'd', 'h', 'id', 'toc', 'cl', 'cp', 'vp', 'ref', 'note', 'title', 'NOTE', 'CAPTION', 'REMARK', 'INFORMATION']);
const INLINE = new Set(['w', 'wj', 'q', 'add', 'transChange', 'divineName', 'k', 'qs', 'seg', 'hi']);
const NAMED = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const unescape = (s) => s.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (m, e) => (e[0] === '#'
  ? String.fromCodePoint(e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)) : NAMED[e] ?? m));
const int = (s) => parseInt((s || '').match(/^\d+/)?.[0] || '0', 10);

export const bibleUrl = (translation) => (FILES[translation] ? BASE + FILES[translation][0] : null);

/** Map of "John 3" → "John 3:1 …\nJohn 3:2 …" from a USFX, OSIS or Zefania file. */
export function parse(xml) {
  const out = new Map();
  let book = null;
  let chapter = 0;
  let verse = 0;
  let buf = '';
  let skip = '';
  let depth = 0;
  let pos = 0;
  const close = () => {
    if (book && chapter && verse) {
      const text = unescape(buf).split(/\s+/).filter(Boolean).join(' ');
      const key = `${book} ${chapter}`;
      if (text) { if (!out.has(key)) out.set(key, []); out.get(key).push(`${key}:${verse} ${text}`); }
    }
    verse = 0;
    buf = '';
  };
  for (const m of xml.matchAll(/<(\/?)([A-Za-z][\w:]*)([^>]*?)(\/?)>|<[!?][^>]*>/g)) {
    if (verse && !skip) buf += xml.slice(pos, m.index);
    pos = m.index + m[0].length;
    const name = m[2];
    if (!name) continue;
    const closing = m[1] === '/';
    const single = m[4] === '/';
    if (skip) {
      if (name === skip && !single) { depth += closing ? -1 : 1; if (depth === 0) skip = ''; }
      continue;
    }
    if (SKIP.has(name)) { if (!closing && !single) { skip = name; depth = 1; } continue; }
    if (INLINE.has(name)) continue;
    const a = () => Object.fromEntries([...m[3].matchAll(/([\w:]+)="([^"]*)"/g)].map((x) => [x[1], x[2]]));
    if (name === 'book' || name === 'BIBLEBOOK') {
      close();
      const at = a();
      book = closing ? null : BY_CODE[at.id || at.bnumber || ''] || null;
      chapter = 0;
    } else if (name === 'c' || name === 'CHAPTER') {
      if (!closing) { close(); const at = a(); chapter = int(at.id || at.cnumber); }
    } else if (name === 'v' || name === 'VERS') {
      close();
      if (!closing) { const at = a(); verse = int(at.id || at.vnumber); }
    } else if (name === 've') close();
    else if (name === 'verse') {
      close();
      const at = a();
      const ref = (at.osisID || '').split(' ')[0].split('.');
      if (!closing && !('eID' in at) && ref.length >= 3) { book = BY_CODE[ref[0]] || null; chapter = int(ref[1]); verse = int(ref[2]); }
    } else if (verse) buf += ' ';      // a new line or paragraph inside a verse
  }
  close();
  return new Map([...out].map(([k, v]) => [k, v.join('\n')]));
}
