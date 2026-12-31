// One page of a source that has no web page of its own (the Free Use Bible API), as readable text.
import { get } from '../api.js';
import { icon } from '../icons.js';
import { fmtDay, h, mount } from '../ui.js';

const FROM = { offline: 'your saved copy', cache: 'a recent copy', online: 'read just now' };

/** "[16] For God so loved…" → a heading for the verse and its paragraphs. */
export function verseBlocks(text) {
  const out = [];
  for (const line of (text || '').split('\n')) {
    const m = line.match(/^\[(\d+)\] /);
    if (m) out.push(h('h3', { id: `v${m[1]}` }, m[1] === '0' ? 'Introduction' : `Verse ${m[1]}`));
    out.push(h('p', {}, m ? line.slice(m[0].length) : line));
  }
  return out;
}

export async function render(view, query) {
  const d = await get(`api/sources/page?url=${encodeURIComponent(query.url || '')}`);
  const verse = /:(\d+)/.exec(query.ref || '')?.[1];
  mount(view, h('button', { class: 'back ghost', onclick: () => window.history.back() }, icon('chevronLeft', 16), 'Back'),
    h('div', { class: 'page-head' }, h('div', {}, h('h1', {}, query.name || 'Source'),
      h('p', {}, `${query.ref ? `${query.ref}. ` : ''}From the `, h('a', { href: 'https://bible.helloao.org/', target: '_blank', rel: 'noopener' }, 'Free Use Bible API'), ` (${FROM[d.origin] || ''}${d.at && d.origin !== 'online' ? `, ${fmtDay(d.at)}` : ''}).`))),
    h('div', { class: 'card prose source-page' }, verseBlocks(d.text)));
  if (verse) requestAnimationFrame(() => document.getElementById(`v${verse}`)?.scrollIntoView({ block: 'center' }));
}
