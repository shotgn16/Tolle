// Following a topic through Scripture (mirrors server/core/trail.py, where it's explained): the words to look up in
// dictionaries and topical indexes, the passages those point to, and related ones from the cross references.
import { BOOK_BY_NAME, BOOKS, parseRefs, templateVars, withoutRefs } from './bible.js';
import { onlyVerses } from './parsers.js';
import SHARED from './shared.js';
import { pageUrl, readPage, topicVars } from './sources.js';

const THEMES = SHARED.themes;                    // [topic, other words, pattern, passages]
const STEMS = THEMES.map((t) => new RegExp(t[2]));
const COMMON = new Set(SHARED.common_words);
const CRISIS = new RegExp(SHARED.crisis);

export function themes(text) {
  const low = (text || '').toLowerCase().replace(/’/g, "'");
  if (CRISIS.test(low)) return THEMES.filter((t) => t[0] === 'depression');
  return STEMS.map((rx, n) => [low.search(rx), n]).filter(([at]) => at >= 0).sort((a, b) => a[0] - b[0] || a[1] - b[1]).map(([, n]) => THEMES[n]);
}

export function lookups(text, most = 3) {
  const plain = withoutRefs(text || '');
  if (CRISIS.test(plain.toLowerCase())) return ['hope', 'comfort'].slice(0, most);
  const found = themes(plain).slice(0, 2);
  const out = found.map((t) => t[0]);
  if (!out.length && topicVars(plain)) out.push((plain.toLowerCase().match(/[a-z]+/g) || []).join(' '));
  (plain.replace(/’/g, "'").replace(/'s/g, '').match(/[A-Za-z]+/g) || []).forEach((w, n) => {
    let low = w.toLowerCase();
    if (low.length < 4 || COMMON.has(low) || STEMS.some((rx) => rx.test(low))) return;
    const name = n > 0 && w[0] !== low[0];       // Moses keeps its s; parables doesn't
    if (!name && low.endsWith('s') && !/(ss|us|is)$/.test(low)) low = low.slice(0, -1);
    if (!out.some((o) => o.split(' ').includes(low))) out.push(low);
  });
  for (const t of found) out.push(...t[1]);
  return [...new Set(out)].slice(0, most);
}

export function rank(groups) {
  const chapters = new Map();
  for (const group of groups) {
    for (const [ref, points] of group) {
      const k = `${ref.book} ${ref.chapter}`;
      if (!chapters.has(k)) chapters.set(k, { score: 0, best: new Map() });
      const c = chapters.get(k);
      c.score += points;
      if (!c.best.has(ref.display)) c.best.set(ref.display, [0, ref]);
      c.best.get(ref.display)[0] += points;
    }
  }
  return [...chapters.values()].sort((a, b) => b.score - a.score)
    .map((c) => [...c.best.values()].reduce((a, b) => (b[0] > a[0] ? b : a))[1]);
}

const isOld = (r) => BOOKS.indexOf(BOOK_BY_NAME[r.book]) < 39;

export function chooseRelated(ranked, main, more) {
  const used = new Set(main.map((r) => `${r.book} ${r.chapter}`));
  const rest = ranked.filter((r) => r.verse_start && (r.verse_end || r.verse_start) - r.verse_start < 12 && !used.has(`${r.book} ${r.chapter}`));
  const out = rest.slice(0, more);
  for (const part of [true, false]) {
    if (out.length && ![...main, ...out].some((r) => isOld(r) === part)) {
      const other = rest.slice(more).find((r) => isOld(r) === part);
      if (other) out[out.length - 1] = other;
    }
  }
  return out;
}

export function pointedTo(texts, topics) {
  for (const text of texts) {
    const m = text.length < 1500 && !parseRefs(text, 1).length && text.match(/\b[Ss]ee\s+(?:[Aa]lso\s+)?([A-Z]{3,}(?: [A-Z]{3,})?)\b/);
    if (m && !topics.includes(m[1].toLowerCase())) return m[1].toLowerCase();
  }
  return null;
}

export function fromPage(src, text) {
  const refs = parseRefs(text, 30);
  return src.id === 'openbible_topics' ? refs.map((r, n) => [r, Math.max(1, 6 - n * 0.3)]) : refs.filter((r, i) => refs.findIndex((x) => x.book === r.book && x.chapter === r.chapter) === i).map((r) => [r, 1]);
}

/** { topics, refs: the passages to study, related: further passages to read } */
export async function explore(question, srcs, translation, progress = () => {}, { fixed = [], guesses = [], most = 4, more = 4, closed = false, about = '', carried = [] } = {}) {
  const topics = lookups(question);
  const fresh = topics.length > 0;               // it brings a subject of its own: the earlier one counts half
  const earlier = CRISIS.test((question || '').toLowerCase()) ? [] : lookups(about).filter((w) => !topics.includes(w)).slice(0, Math.max(1, 3 - topics.length));
  topics.push(...earlier);
  const on = srcs.filter((s) => s.enabled);
  const groups = [fixed.map((r) => [r, 100]), guesses.slice(0, 8).map((r, n) => [r, 6 - n * 0.5])];
  for (const t of themes(withoutRefs(question || '')).slice(0, 2)) groups.push(parseRefs(t[3]).map((r, n) => [r, 5 - n * 0.5]));
  for (const t of earlier.length ? themes(withoutRefs(about || '')).slice(0, 1) : []) groups.push(parseRefs(t[3]).map((r, n) => [r, (5 - n * 0.5) / (fresh ? 2 : 1)]));
  groups.push(carried.slice(0, 6).map((r, n) => [r, (6 - n * 0.5) / (fresh ? 2 : 1)]));

  const topicPages = (words) => {
    const out = [];
    for (const s of on) {
      if (s.scope !== 'topic') continue;
      for (const t of words) { const tv = topicVars(t); const url = tv && pageUrl(s, tv); if (url) out.push([s, url, t]); }
    }
    return Promise.all(out.map(async ([s, url, t]) => [s, await readPage(url), t]));
  };
  const nearby = new Set(themes(withoutRefs(question || '')).slice(0, 2).flatMap((t) => t[1]));   // care, for anxiety, says less than anxiety itself
  if (fresh) earlier.forEach((w) => nearby.add(w));
  if (topics.length) {
    progress(`Looking up ${topics.map((t) => `“${t}”`).join(', ')}…`);
    const pages = await topicPages(topics);
    const see = pointedTo(pages.filter(([, got]) => got.ok).map(([, got]) => got.text), topics);
    if (see) { topics.push(see); nearby.add(see); pages.push(...await topicPages([see])); }          // "Anxiety: see CARE"
    for (const [s, got, word] of pages) if (got.ok) groups.push(fromPage(s, got.text).map(([r, p]) => [r, nearby.has(word) ? p / 2 : p]));
  }
  let ranked = rank(groups);
  const main = closed || fixed.length >= 3 ? fixed.slice(0, most) : ranked.slice(0, most);

  const xref = on.find((s) => s.parser === 'verses_exact' && s.kind === 'crossrefs');
  const start = main.filter((r) => r.verse_start).slice(0, 3);
  if (xref && start.length && more) {
    progress('Following the cross references…');
    for (const ref of start) {
      const url = pageUrl(xref, templateVars(ref, translation), ref);
      const got = url ? await readPage(url) : { ok: false };
      if (got.ok) groups.push(parseRefs(onlyVerses(got.text, ref, true), 12).map((r, n) => [r, 3 - n * 0.2]));
    }
    ranked = rank(groups);
  }
  return { topics, refs: main, related: chooseRelated(ranked, main, more) };
}

/** What a note keeps about it, to show how the passages were found. */
export const trailMeta = (way) => ({ topics: way.topics, related: way.related.map((r) => r.display) });
