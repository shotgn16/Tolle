// Following a conversation: what a follow-up is about, and what the AI is reminded of (mirrors server/core/thread.py,
// where it's explained). A turn is { q, a, refs }; the oldest comes first.
import { parseRefs } from './bible.js';
import SHARED from './shared.js';

const BACK = new RegExp(SHARED.back);
const VERSES = new RegExp(SHARED.verses);

export function leans(question) {
  const low = (question || '').toLowerCase().replace(/’/g, "'");
  return BACK.test(low) || (low.match(/[a-z']+/g) || []).length <= 4;
}

/** { about: the earlier questions it follows on from, refs: their passages, named: verses it means, as in "verse 5" } */
export function follow(question, turns) {
  const out = { about: '', refs: [], named: [] };
  if (!turns.length) return out;
  const last = turns[turns.length - 1];
  const m = (question || '').toLowerCase().match(VERSES);
  if (m && !parseRefs(question, 1).length) {
    const at = parseRefs(last.q, 1)[0] || parseRefs(last.refs.join('; '), 1)[0];
    if (at) out.named = parseRefs(`${at.book} ${at.chapter}:${m[1]}${m[2] ? `-${m[2]}` : ''}`, 1);
  }
  if (!leans(question) && !out.named.length) return out;       // a new subject
  const asked = [];
  for (const t of [...turns].reverse()) { asked.push(t.q); if (!leans(t.q)) break; }
  out.about = asked.join(' ');
  out.refs = parseRefs(last.refs.join('; '), 6);
  return out;
}

const cut = (text, room) => (text.length <= room ? text : `${text.slice(0, room).trimEnd()}…`);

function short(answer) {
  const first = (answer || '').split(/\n\s*\n/).find((p) => p.trim() && !p.trim().startsWith('#')) || '';
  return cut(first.split(/\s+/).filter(Boolean).join(' '), 400);
}

/** The conversation so far: the last answer as fully as fits, and the gist of those before it. */
export function recall(turns, room) {
  if (!turns.length) return '';
  const last = turns[turns.length - 1];
  const older = turns.slice(-6, -1).map((t) => `QUESTION: ${cut(t.q, 300)}\nANSWER, in short: ${short(t.a)}`);
  const size = () => older.reduce((n, s) => n + s.length, 0);
  while (older.length && size() > Math.floor(room / 2)) older.shift();
  return [...older, `QUESTION: ${cut(last.q, 300)}\nANSWER: ${cut((last.a || '').trim(), room - size() - Math.min(300, last.q.length) - 40)}`].join('\n\n');
}
