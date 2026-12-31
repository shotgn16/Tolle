import { accept, del, fileBlob, fileWriter, get, isNative, mode, patch, post, put, saveOrShare } from '../../core/api.js';
import { icon } from '../../core/icons.js';
import {
  backLink, confirmDialog, errToast, field, fmtDate, fmtDay, h, loadSettings, modal, mount, saveSettings, segmented, state, switchEl, toast,
} from '../../core/ui.js';
import { confirmMany, count, each, picker, pickList } from '../../core/select.js';
import * as uploads from '../../core/uploads.js';
import { compare } from './diff.js';

const here = () => (mode.device() ? 'on this device' : 'on your Tolle server');
const plural = (n, word) => `${n.toLocaleString()} ${word}${n === 1 ? '' : 's'}`;
export const size = (b) => (b >= 1e9 ? `${(b / 1e9).toFixed(1)} GB` : b >= 1e6 ? `${Math.round(b / 1e6)} MB` : b > 0 ? `${Math.max(1, Math.round(b / 1e3))} KB` : '0 MB');
const time = (s) => (s < 90 ? 'about a minute' : s < 5400 ? `about ${Math.round(s / 60)} minutes` : `about ${Math.round(s / 3600)} hours`);
const bar = (done, total) => h('div', { class: 'off-bar', role: 'progressbar', 'aria-valuenow': done, 'aria-valuemax': total },
  h('div', { style: { width: `${total ? Math.min(100, (100 * done) / total) : 0}%` } }));

// ================================================================ the screen and its tabs
const TABS = [['library', 'Saved', libraryTab], ['add', 'Browse & add', addTab], ['updates', 'Changes', updatesTab], ['history', 'History', historyTab], ['prefs', 'Preferences', prefsTab]];

export async function render(view, query) {
  let tab = TABS.some(([k]) => k === query.tab) ? query.tab : 'library';
  let stop = null;
  let pending = 0;
  const tabs = h('div', { class: 'tabs' });
  const body = h('div');
  const go = (k, q = {}) => {
    tab = k;
    window.history.replaceState(null, '', `#/offline${k === 'library' ? '' : `?tab=${k}`}`);
    draw(q);
  };
  const drawTabs = () => {
    tabs.replaceChildren(...TABS.map(([k, l]) => h('button', { class: k === tab ? 'on' : '', onclick: () => go(k) }, l,
      k === 'updates' && pending ? h('span', { class: 'count' }, pending > 99 ? '99+' : pending) : null)));
    const on = tabs.querySelector('.on');       // on a phone the tabs scroll sideways: keep the open one in sight
    if (on.offsetLeft + on.offsetWidth > tabs.scrollLeft + tabs.clientWidth || on.offsetLeft < tabs.scrollLeft) tabs.scrollLeft = on.offsetLeft - 24;
  };
  const ctx = { go, setPending: (n) => { if (n !== pending) { pending = n; drawTabs(); } } };
  async function draw(q = {}) {
    stop?.();
    stop = null;
    drawTabs();
    const root = h('div');
    body.replaceChildren(root);
    try { stop = await TABS.find(([k]) => k === tab)[2](root, ctx, q); } catch (e) { root.replaceChildren(h('div', { class: 'empty' }, e.message)); }
  }
  mount(view, h('div', { class: 'page-head' }, h('div', {}, h('h1', {}, 'Offline library'),
    h('p', {}, `Bible text, commentaries and dictionaries kept ${here()}, so you can read and study without a connection. Your saved copies are used first, and never change without your say.`))), tabs, body);
  await draw(query);
  if (tab !== 'library') get('api/offline').then((d) => ctx.setPending(d.pending)).catch(() => {});
  return () => stop?.();
}

// ---------------------------------------------------------------- Saved
const STATUS = {
  queued: ['Waiting its turn', 'working'], downloading: ['Downloading', 'working'], checking: ['Checking for changes', 'working'],
  waiting: ['Will try again', 'waiting'], paused: ['Paused', 'waiting'], ready: ['Ready offline', 'done'],
};
const KIND_ICON = { book: 'bible', bible: 'bible', topic: 'file' };

async function libraryTab(root, ctx) {
  let timer = null;
  let alive = true;
  const list = h('div');
  const top = h('div');
  const suggest = h('div');
  const DOWNLOADS = ['download', 'downloads'];
  const all = (label, ic, action, fits) => (some) => {
    const these = some.filter(fits);
    return these.length ? { label, icon: ic, run: async (step) => { await each(these, (p) => patch(`api/offline/packs/${p.id}`, { action }), step); return ''; } } : null;
  };
  const sel = picker({ nouns: DOWNLOADS, reload: () => refresh(), actions: (some) => [
    all('Pause', 'clock', 'pause', (p) => ['queued', 'downloading', 'checking', 'waiting'].includes(p.status))(some),
    all('Continue', 'download', 'resume', (p) => ['paused', 'waiting'].includes(p.status))(some),
    all('Check for changes', 'refresh', 'check', (p) => p.status === 'ready')(some),
    { label: 'Remove', icon: 'trash', danger: true, run: async (step) => {
      if (!await confirmMany('Remove', some, DOWNLOADS, (p) => p.title, 'Their history goes too. You can download them again later, but not texts you edited yourself.')) return false;
      await each(some, (p) => del(`api/offline/packs/${p.id}`), step);
      return `${count(some.length, DOWNLOADS)} removed`;
    } }] });
  mount(root, suggest, top, h('div', { class: 'sel-head' }, sel.button), list, sel.bar);
  async function refresh() {
    clearTimeout(timer);
    if (!alive || !root.isConnected) return;
    let d;
    try { d = await get('api/offline'); } catch (e) { list.replaceChildren(h('div', { class: 'empty' }, e.message)); return; }
    if (!alive) return;
    ctx.setPending(d.pending);
    suggest.replaceChildren(...d.suggestions.slice(0, 3).map((s) => suggestion(s, refresh)));
    const newer = async (add) => { try { await post('api/offline/new-sources', { add }); if (add) toast('Adding them to your downloads'); refresh(); } catch (e) { errToast(e); } };
    top.replaceChildren(...[
      d.new_sources?.length ? h('div', { class: 'card off-note' }, h('span', { class: 'grow' }, h('strong', {}, `${plural(d.new_sources.length, 'new source')} for your saved books. `), `${d.new_sources.join(', ')}.`),
        h('button', { class: 'small ghost', onclick: () => newer(false) }, 'Not now'), h('button', { class: 'small primary', onclick: () => newer(true) }, 'Save these too')) : null,
      d.pending ? h('div', { class: 'card off-note' }, h('span', { class: 'grow' }, h('strong', {}, `${plural(d.pending, 'saved page')} ${d.pending === 1 ? 'has' : 'have'} changed online. `), 'Your copies are still in use.'),
        h('button', { class: 'small primary', onclick: () => ctx.go('updates') }, 'Review')) : null,
      d.packs.length ? h('div', { class: 'off-used' }, h('small', {}, `${size(d.bytes)} used${d.limit ? ` of ${size(d.limit)}` : ''}`), d.limit ? bar(d.bytes, d.limit) : null) : null].filter(Boolean));
    const rows = sel.rows(d.packs, (p) => p.id, (p) => p.title, (p) => packRow(p, refresh));
    list.replaceChildren(...(d.packs.length ? rows
      : [h('div', { class: 'empty' }, h('p', {}, 'Nothing saved yet. Books you study often are added here, or choose something now.'),
        h('button', { class: 'primary', onclick: () => ctx.go('add') }, icon('plus', 16), 'Browse what you can save'))]));
    const busy = d.packs.some((p) => ['queued', 'downloading', 'checking'].includes(p.status));
    timer = setTimeout(refresh, busy ? 2500 : 20000);
  }
  await refresh();
  return () => { alive = false; clearTimeout(timer); };
}

function suggestion(s, refresh) {
  return h('div', { class: 'card off-note' },
    h('span', { class: 'grow' }, h('strong', {}, `Keep ${s.book} offline? `), `You’ve studied it ${s.times} times this month.`),
    h('button', { class: 'small ghost', onclick: async () => { try { await post('api/offline/dismiss', { book: s.book }); refresh(); } catch (e) { errToast(e); } } }, 'Not this one'),
    h('button', { class: 'small primary', onclick: async () => { if (await choose('book', s.book)) refresh(); } }, 'Choose what to save'));
}

function packActions(p, refresh) {
  const act = (action, msg) => async () => { try { await patch(`api/offline/packs/${p.id}`, { action }); if (msg) toast(msg); refresh(); } catch (e) { errToast(e); } };
  const out = [];
  if (p.status === 'ready') out.push(h('button', { class: 'small', onclick: act('check', 'Checking the sites for changes. Nothing is replaced without asking you.') }, icon('refresh', 15), 'Check for changes'));
  if (['queued', 'downloading', 'checking', 'waiting'].includes(p.status)) out.push(h('button', { class: 'small', onclick: act('pause') }, p.status === 'checking' ? 'Stop checking' : 'Pause'));
  if (['paused', 'waiting'].includes(p.status)) out.push(h('button', { class: 'small primary', onclick: act('resume') }, p.status === 'paused' ? 'Continue' : 'Try now'));
  if (p.status === 'ready' && p.skipped) out.push(h('button', { class: 'small', onclick: act('resume') }, 'Try the skipped pages'));
  return out;
}

function packRow(p, refresh) {
  const [label, tone] = STATUS[p.status] || [p.status, 'working'];
  const checking = p.status === 'checking';
  const working = p.status === 'downloading' || checking;
  const n = checking ? p.checked : p.done;
  return h('div', { class: 'card off-pack' },
    h('span', { class: 'kind-ic' }, icon(KIND_ICON[p.kind], 17)),
    h('div', { class: 'off-main' },
      h('div', { class: 'row' }, h('a', { class: 't', href: `#/offline/pack/${p.id}` }, p.title), p.auto ? h('span', { class: 'chip', title: 'Added because you study it often' }, 'Added for you') : null,
        p.pending ? h('a', { class: 'chip', href: '#/offline?tab=updates' }, plural(p.pending, 'change')) : null),
      h('div', { class: 'task-detail' }, h('span', { class: `task-status ${tone}` }, label),
        h('span', {}, p.status === 'ready' ? `${plural(p.done - p.missing, 'page')}, ${size(p.bytes)}${p.checked_at ? `, checked ${fmtDay(p.checked_at)}` : ''}`
          : p.total ? `${n.toLocaleString()} of ${p.total.toLocaleString()} pages` : '')),
      p.status !== 'ready' ? bar(n, p.total) : null,
      working && p.doing ? h('small', { class: 'off-doing' }, p.doing) : null,
      p.message ? h('small', { class: 'off-msg' }, p.message) : null),
    h('div', { class: 'task-actions' }, ...packActions(p, refresh), h('a', { class: 'btn small', href: `#/offline/pack/${p.id}` }, 'Open')));
}

// ---------------------------------------------------------------- Browse & add
async function addTab(root, ctx, query) {
  const d = await get('api/offline/browse');
  let part = query.show || 'books';
  const search = h('input', { type: 'search', placeholder: 'Find a book…', 'aria-label': 'Find' });
  const list = h('div');
  const find = h('div', { class: 'field' }, search);
  const status = (x) => (x.pack ? h('a', { class: 'chip ok', href: `#/offline/pack/${x.pack}` }, icon('check', 13), 'Saved') : null);
  const done = (id) => { if (id) ctx.go('library'); };
  const draw = () => {
    find.hidden = part === 'files';
    if (part === 'files') { list.replaceChildren(); filesPart(list).catch((e) => list.replaceChildren(h('div', { class: 'empty' }, e.message))); return; }
    const q = search.value.trim().toLowerCase();
    search.placeholder = part === 'books' ? 'Find a book…' : part === 'topics' ? 'Any word, for example “grace”' : 'Find a translation…';
    if (part === 'books') {
      const books = d.books.filter((b) => b.name.toLowerCase().includes(q));
      const used = books.filter((b) => b.times).sort((a, b) => b.times - a.times);
      const tile = (b) => h('button', { class: `off-tile${b.pack ? ' saved' : ''}`, onclick: async () => { done(await choose('book', b.name)); } },
        h('strong', {}, b.name), h('small', {}, b.pack ? 'Saved – change' : b.times ? `Studied ${b.times}× this month` : plural(b.chapters, 'chapter')));
      list.replaceChildren(h('p', { class: 'muted' }, 'Choose a book to see what each site has for it, how big it is, and pick what to keep.'),
        ...(used.length && !q ? [h('h2', { class: 'tasks-head' }, 'You’ve been studying'), h('div', { class: 'off-grid' }, used.map(tile))] : []),
        h('h2', { class: 'tasks-head' }, q ? 'Matches' : 'All books'), h('div', { class: 'off-grid' }, books.map(tile)));
    } else if (part === 'bibles') {
      list.replaceChildren(h('p', { class: 'muted' }, 'The whole Bible text in one translation, from the open-bibles project. It’s one download, so it’s much quicker than saving book by book.'),
        h('div', { class: 'list' }, d.bibles.filter((b) => b.name.toLowerCase().includes(q)).map((b) => h('div', { class: 'list-item' },
          h('div', { class: 'grow' }, h('div', { class: 't' }, b.name), h('small', {}, `${b.id === d.translation ? 'Your translation. ' : ''}Downloads ${b.download_mb} MB, keeps about ${size(b.bytes)}`)),
          status(b) || h('button', { class: 'small primary', onclick: async () => { try { await post('api/offline/packs', { kind: 'bible', key: b.id }); toast(`Saving ${b.name}`); ctx.go('library'); } catch (e) { errToast(e); } } }, 'Save')))));
    } else {
      const words = d.topics.filter((t) => t.word.toLowerCase().includes(q));
      const own = q && !d.topics.some((t) => t.word.toLowerCase() === q) ? [{ word: search.value.trim() }] : [];
      list.replaceChildren(h('p', { class: 'muted' }, 'Dictionary entries for a word. Words from your own studies come first, or type any word above.'),
        h('div', { class: 'off-words' }, [...own, ...words].map((t) => (t.pack ? h('a', { class: 'chip ok', href: `#/offline/pack/${t.pack}` }, icon('check', 13), t.word)
          : h('button', { class: 'small', onclick: async (e) => {
            const btn = e.currentTarget;
            btn.disabled = true;
            try { const r = await post('api/offline/packs', { kind: 'topic', key: t.word }); t.pack = r.id; if (own[0] === t) d.topics.unshift(t); toast(`Saving “${t.word}”`); draw(); } catch (x) { btn.disabled = false; errToast(x); }
          } }, icon('plus', 14), t.word)))));
    }
  };
  search.addEventListener('input', draw);
  mount(root, h('div', { class: 'field' }, segmented([['books', 'Books'], ['bibles', 'Whole Bibles'], ['topics', 'Words'], ['files', 'Your files']], part, (v) => { part = v; search.value = ''; draw(); })),
    find, list);
  draw();
  if (query.book) done(await choose('book', query.book));      // from “Save this book offline” in the Bible reader
}

/** Your own PDFs and documents: read when you add them, and used in studies that touch what they're about. */
async function filesPart(list) {
  await loadSettings(true);
  const input = h('input', { type: 'file', multiple: true, hidden: true, accept: accept('.pdf,.docx,.txt,.md,.markdown,.html,.htm') });
  const button = h('button', { class: 'primary', onclick: () => input.click() }, icon('upload', 16), 'Add files');
  input.addEventListener('change', () => { if (input.files.length) uploads.add(input.files, { own: true }); input.value = ''; });
  const title = h('h2', { class: 'tasks-head' });
  const load = () => get('api/files');
  const files = pickList({ items: await load(), nouns: ['file', 'files'], title: (f) => f.filename, reload: load, empty: 'No files yet.',
    onCount: (n) => { title.textContent = n ? plural(n, 'file') : ''; },
    warn: 'Tolle’s copies are deleted. Your originals aren’t touched.',
    remove: (f) => del(f.own ? `api/studies/${f.study_id}` : `api/files/${f.id}`),
    extra: (some) => [some.every((f) => f.own) ? { label: 'Show in Study notes', icon: 'notes', run: async (step) => {
      await each(some, (f) => patch(`api/studies/${f.study_id}`, { kind: 'notes' }), step);
      return `${plural(some.length, 'file')} now in Study notes`;
    } } : null],
    render: (f) => h('div', { class: 'list-item' }, h('span', { class: 'kind-ic' }, icon('file', 17)),
      h('div', { class: 'grow' }, h('div', { class: 't' }, h('a', { href: `#/study/${f.study_id}` }, f.filename)), h('small', {}, f.readable ? `${size(f.size)}, added ${fmtDay(f.created_at)}${f.study ? `, in “${f.study}”` : ''}`
        : 'No text could be read. If it’s a scan or a photo, open it and choose “Transcribe with AI”.')),
      h('button', { class: 'small', onclick: async () => { try { await saveOrShare(f.filename, await fileBlob(f.id)); } catch (e) { errToast(e); } } }, icon('download', 15), 'Export')) });
  mount(list, h('p', { class: 'muted' }, `Your own commentaries, sermon notes and handouts (PDF, Word, text). Tolle keeps its own encrypted copy ${here()} and only ever reads that one: your original isn’t touched, and you can move or delete it. When you study a passage or a word, Tolle looks for it in your files and gives those parts to the AI with the other sources.`),
    h('div', { class: 'row field' }, button, input),
    uploads.card(() => load().then(files.set).catch(() => {})),
    h('div', { class: 'field' }, switchEl('Use my files in studies', state.settings['sources.mine'] !== false, (v) => saveSettings({ 'sources.mine': v }))),
    h('div', { class: 'section-title' }, title, files.button), files.el);
}

/** "1-3, 5" → [1, 2, 3, 5]; '' → [] (all); null if it can't be read. */
export function parseChapters(text, max) {
  const out = new Set();
  for (const part of text.split(/[,;]/).map((s) => s.trim()).filter(Boolean)) {
    const m = part.match(/^(\d+)(?:\s*[-–]\s*(\d+))?$/);
    if (!m) return null;
    const a = +m[1];
    const b = +(m[2] || m[1]);
    if (a < 1 || b < a || b > max) return null;
    for (let n = a; n <= b; n += 1) out.add(n);
  }
  return [...out].sort((x, y) => x - y);
}
const chapterText = (ns) => {
  const out = [];
  for (const n of ns) { const last = out[out.length - 1]; if (last && n === last[1] + 1) last[1] = n; else out.push([n, n]); }
  return out.map(([a, b]) => (a === b ? a : `${a}-${b}`)).join(', ');
};

const SCOPE = { passage: 'one page per chapter', chapter: 'one page per chapter', verse: 'one page per verse', book: 'one page', topic: 'one entry' };

/** The "what do you want to keep" dialog, for a new book or one you already have. Resolves to the pack id. */
async function choose(kind, key, pack = null) {
  let books;
  try { books = (await get('api/offline/browse')).books; } catch (e) { errToast(e); return null; }
  const max = books.find((b) => b.name === key)?.chapters || 1;
  const old = pack || (books.find((b) => b.name === key)?.pack ? (await get(`api/offline/packs/${books.find((b) => b.name === key).pack}`)).pack : null);
  const chapters = h('input', { value: chapterText(old?.options.chapters || []), placeholder: `All ${max} chapters – or for example 1-3, 5`, inputmode: 'text' });
  const translation = old?.options.translation || state.settings['bible.translation'] || 'web';
  const list = h('div', { class: 'off-choices' }, h('div', { class: 'progress' }, h('div', { class: 'spinner' }), 'Looking up what there is…'));
  const total = h('div', { class: 'off-total', 'aria-live': 'polite' });
  const picked = new Set(old?.options.sources || []);
  let first = !old;
  let rows = [];
  let turn = 0;
  const sum = () => {
    const on = rows.filter((r) => picked.has(r.id));
    const left = on.reduce((n, r) => n + r.pages - r.saved, 0);
    const hosts = {};
    for (const r of on) hosts[r.host] = (hosts[r.host] || 0) + r.seconds;        // each site has its own queue
    total.replaceChildren(h('strong', {}, on.length ? `${plural(on.reduce((n, r) => n + r.pages, 0), 'page')}, roughly ${size(on.reduce((n, r) => n + r.bytes, 0))}` : 'Nothing chosen'),
      on.length ? h('small', {}, left ? ` ${plural(left, 'page')} to download, ${time(Math.max(...Object.values(hosts)))}. It’s slow on purpose, to go easy on the sites, and carries on ${mode.device() ? 'whenever Tolle is open' : 'in the background'}.` : ' You already have all of it.') : null);
  };
  async function load() {
    const ns = parseChapters(chapters.value, max);
    if (!ns) { total.replaceChildren(h('small', { class: 'danger' }, `Write chapters like 1-3, 5 (up to ${max}).`)); return; }
    turn += 1;
    const mine = turn;
    const got = await get(`api/offline/contents?kind=${kind}&key=${encodeURIComponent(key)}&chapters=${ns.join(',')}&translation=${translation}`).catch(errToast);
    if (!got || mine !== turn) return;
    rows = got;
    if (first) { rows.filter((r) => r.enabled).forEach((r) => picked.add(r.id)); first = false; }
    list.replaceChildren(...rows.map((r) => h('label', { class: 'off-choice' },
      h('input', { type: 'checkbox', checked: picked.has(r.id), onchange: (e) => { if (e.target.checked) picked.add(r.id); else picked.delete(r.id); sum(); } }),
      h('span', { class: 'grow' }, h('span', { class: 't' }, r.name), h('small', {}, `${plural(r.pages, 'page')} (${SCOPE[r.scope]}), roughly ${size(r.bytes)}${r.saved ? `, ${r.saved === r.pages ? 'all' : r.saved.toLocaleString()} saved` : ''}`)))));
    sum();
  }
  let wait = null;
  chapters.addEventListener('input', () => { clearTimeout(wait); wait = setTimeout(load, 350); });
  load();
  return modal(old ? `Change what’s saved for ${key}` : `Save ${key} offline`, h('div', {},
    field('Chapters', chapters), h('label', {}, 'From these sites'), list, total,
    old ? h('p', { class: 'hint' }, 'Unticking a site, or leaving out chapters, removes those saved pages and their history.') : null), [
    { label: 'Cancel' },
    { label: old ? 'Save changes' : 'Save offline', class: 'primary', returns: true, onclick: async () => {
      const ns = parseChapters(chapters.value, max);
      if (!ns) { toast(`Write chapters like 1-3, 5 (up to ${max}).`, 'error'); return false; }
      if (!picked.size) { toast('Tick at least one site.', 'error'); return false; }
      try {
        const r = await post('api/offline/packs', { kind, key, chapters: ns.length === max ? [] : ns, sources: [...picked], translation });
        toast(old ? 'Changed' : `Saving ${key}. You can use Tolle while it downloads.`);
        return r.id;
      } catch (e) { errToast(e); return false; }
    } }]);
}

// ---------------------------------------------------------------- Changes
function changeView(before, after, labels = ['Your copy', 'Online now']) {
  const parts = (side, tag) => side.map(([changed, words]) => (changed ? h(tag, {}, words) : words)).flatMap((x) => [x, ' ']);
  const groups = compare(before, after);
  return h('div', { class: 'off-diff' }, h('div', { class: 'off-key' }, h('del', {}, labels[0]), h('ins', {}, labels[1])),
    groups.map((g) => (g.same ? h('div', { class: 'off-same' }, `${plural(g.same, 'line')} the same`)
      : h('div', { class: 'off-change' }, g.from ? h('p', { class: 'was' }, parts(g.from, 'del')) : null, g.to ? h('p', { class: 'now' }, parts(g.to, 'ins')) : null))));
}

async function updatesTab(root, ctx) {
  const d = await get('api/offline/updates');
  ctx.setPending(d.total);
  if (!d.total) {
    root.append(h('div', { class: 'empty' }, 'No changes waiting. When a site’s text differs from your saved copy it’s listed here, and you choose which to keep.'));
    return;
  }
  const again = () => { root.replaceChildren(); updatesTab(root, ctx).catch(errToast); };
  const decide = async (body, msg) => { try { await post('api/offline/updates', body); toast(msg); again(); } catch (e) { errToast(e); } };
  const PAGES = ['page', 'pages'];
  const choice = (label, ic, accept, msg) => (some) => ({ label, icon: ic, run: async () => {
    await post('api/offline/updates', { accept, versions: some.map((i) => i.version_id) });
    return `${msg} for ${count(some.length, PAGES)}`;
  } });
  const sel = picker({ nouns: PAGES, reload: again, actions: (some) => [choice('Keep mine', 'check', false, 'Kept your copy')(some), choice('Use online text', 'download', true, 'Using the online text')(some)] });
  mount(root, h('div', { class: 'card off-note' },
    h('span', { class: 'grow' }, h('strong', {}, `${plural(d.total, 'page')} ${d.total === 1 ? 'differs' : 'differ'} from the site. `), 'Your copies stay in use until you choose. A replaced text is kept in the page’s history.'),
    d.total > 1 ? h('button', { class: 'small', onclick: async () => { if (await confirmDialog(`Keep your copy of all ${d.total} pages? You won’t be asked about these same changes again.`, 'Keep all mine')) decide({ accept: false, all: true }, 'Kept your copies'); } }, 'Keep all mine') : null,
    d.total > 1 ? h('button', { class: 'small primary', onclick: async () => { if (await confirmDialog(`Use the online text for all ${d.total} pages? Your current texts stay in each page’s history.`, 'Use all online')) decide({ accept: true, all: true }, 'Updated'); } }, 'Use all online') : null),
  h('div', { class: 'sel-head' }, d.items.length > 1 ? sel.button : null),
  sel.rows(d.items, (i) => i.version_id, (i) => i.label, (i) => {
    const area = h('div');
    const show = h('button', { class: 'small', onclick: async () => {
      if (area.childNodes.length) { area.replaceChildren(); show.textContent = 'See what changed'; return; }
      show.disabled = true;
      try {
        const [mine, theirs] = await Promise.all([get(`api/offline/items/${i.id}`), get(`api/offline/versions/${i.version_id}`)]);
        area.replaceChildren(changeView(mine.text, theirs.text));
        show.textContent = 'Hide';
      } catch (e) { errToast(e); }
      show.disabled = false;
    } }, 'See what changed');
    return h('div', { class: 'card off-update' },
      h('div', { class: 'row grow' }, h('div', { class: 'grow' }, h('a', { class: 't', href: `#/offline/page/${i.id}` }, i.label), h('small', {}, `${i.source}, found ${fmtDay(i.found_at)}`)), show,
        h('button', { class: 'small', onclick: () => decide({ accept: false, versions: [i.version_id] }, 'Kept your copy') }, 'Keep mine'),
        h('button', { class: 'small primary', onclick: () => decide({ accept: true, versions: [i.version_id] }, 'Updated') }, 'Use online text')), area);
  }), sel.bar, d.total > d.items.length ? h('p', { class: 'muted' }, `Showing the first ${d.items.length}. The rest appear as you decide.`) : null);
}

// ---------------------------------------------------------------- History
const ACTION = { updated: 'Used the online text', kept: 'Kept your copy', edited: 'Edited by you', restored: 'Went back to an earlier text', removed: 'Removed from this library' };
async function historyTab(root) {
  const rows = await get('api/offline/history');
  root.append(rows.length ? h('div', { class: 'list' }, rows.map((r) => h(r.item_id && r.action !== 'removed' ? 'a' : 'div', { class: 'list-item', href: r.item_id && r.action !== 'removed' ? `#/offline/page/${r.item_id}` : null },
    h('div', { class: 'grow' }, h('div', { class: 't' }, r.label), h('small', {}, `${ACTION[r.action] || r.action}, ${fmtDate(r.at)}`)))))
    : h('div', { class: 'empty' }, 'No changes yet. Every update you accept or turn down, every edit and every text you bring back is recorded here.'));
}

// ---------------------------------------------------------------- Preferences
const CHECK = [['never', 'Only when I ask'], ['monthly', 'Every month'], ['quarterly', 'Every 3 months']];
async function prefsTab(root) {
  await loadSettings(true);
  const s = state.settings;
  const vals = {};
  const select = (k, options) => h('select', { onchange: (e) => { vals[k] = e.target.value; } }, options.map(([v, l]) => h('option', { value: v, selected: v === s[k] }, l)));
  const numbers = [];
  const number = (k, min, max) => { const el = h('input', { type: 'number', inputmode: 'numeric', min, max, value: s[k] }); numbers.push([k, el, min, max]); return el; };
  const save = async () => {
    for (const [k, el, min, max] of numbers) {
      const n = Math.round(+el.value);
      if (el.value === '' || !(n >= min && n <= max)) { el.focus(); toast(`Choose a number from ${min.toLocaleString()} to ${max.toLocaleString()}.`, 'error'); return; }
      vals[k] = n;
      el.value = n;
    }
    await saveSettings(vals);
  };
  mount(root, h('div', { class: 'card' },
    field('Which text to use', select('offline.mode', [['offline', 'My saved copy first'], ['online', 'The website first'], ['only', 'Only my saved copies']]),
      '“The website first” falls back to your copy without a connection, and lists any differences under Changes. The reader and every AI note say which one was used.'),
    field('Books you study often', select('offline.auto', [['auto', 'Save them for me'], ['ask', 'Suggest them'], ['off', 'Do nothing']])),
    field('“Often” means this many times in 30 days', number('offline.often', 1, 100), 'Chapters you read, and studies, questions and notes that mention the book.'),
    field('Look for changes on the sites', select('offline.check', CHECK), 'Only looks. You decide on every change. Each download can have its own setting.'),
    field('Storage limit (MB)', number('offline.max_mb', 10, 50000), 'Downloads pause here. Nothing is deleted.'),
    field('Earlier texts to keep for each page', number('offline.keep_versions', 1, 100)),
    mode.device() ? h('div', { class: 'field' }, switchEl('Download on Wi-Fi only', s['offline.wifi_only'], (v) => { vals['offline.wifi_only'] = v; })) : null,
    h('button', { class: 'primary', onclick: save }, 'Save preferences')),
  mode.device() && isNative ? folderCard(s) : null,
  mode.device() ? copyCard() : null,
  (s['offline.dismissed'] || []).length ? h('p', { class: 'muted', style: { marginTop: '14px' } }, `Not suggested or saved automatically: ${s['offline.dismissed'].join(', ')}. `,
    h('button', { class: 'small', onclick: async () => { await saveSettings({ 'offline.dismissed': [] }, 'Cleared'); root.replaceChildren(); prefsTab(root); } }, 'Clear this list')) : null);
}

/** Readable copies in the phone's own files, for when Tolle isn't there. */
function folderCard(s) {
  const says = h('small', { class: 'muted', 'aria-live': 'polite' });
  const F = () => import('./folder.js');
  const update = async () => {
    says.textContent = 'Writing your files…';
    try {
      const f = await F();
      const r = await f.sync((n, all) => { says.textContent = `Writing your files: ${n} of ${all}`; });
      says.textContent = r ? `Up to date. Look in ${f.where()}.` : '';
    } catch (e) { says.textContent = ''; errToast(new Error(`Tolle couldn’t write to your files (${e.message}).`)); }
  };
  const again = h('button', { class: 'small', hidden: !s['offline.folder'], onclick: update }, icon('refresh', 15), 'Update now');
  const sw = switchEl('Keep a copy I can open without Tolle', !!s['offline.folder'], async (v) => {
    await saveSettings({ 'offline.folder': v }, v ? 'Turned on' : 'Turned off');
    again.hidden = !v;
    if (v) { update(); return; }
    says.textContent = '';
    if (await confirmDialog('Delete the copies already in your files too? Nothing in Tolle is deleted.')) { try { await (await F()).clear(); toast('Deleted'); } catch (e) { errToast(e); } }
  });
  F().then((f) => { if (s['offline.folder']) says.textContent = `Look in ${f.where()}.`; });
  return h('div', { class: 'card' }, h('h3', {}, 'Your files'),
    h('p', {}, `Your notes and everything saved offline as ordinary web pages in this device’s files, kept up to date by Tolle. ${window.Capacitor?.getPlatform?.() === 'ios' ? 'iOS deletes them if you delete Tolle, so copy them elsewhere first.' : 'They stay if Tolle is removed.'} These copies aren’t encrypted: anyone who can open the files on this device can read them.`),
    h('div', { class: 'field' }, sw), h('div', { class: 'row' }, again, says));
}

/** The whole library in one file, to move to another phone or build (phone app only; a server's library is in its data). */
function copyCard() {
  const pass = h('input', { type: 'password', autocomplete: 'new-password' });
  const says = h('small', { class: 'muted', 'aria-live': 'polite' });
  const buttons = h('div', { class: 'row' });
  const file = h('input', { type: 'file', hidden: true });
  const busy = async (words, fn) => {
    buttons.querySelectorAll('button').forEach((b) => { b.disabled = true; });
    const { hold, release } = await import('../../core/background.js');
    hold('copy', words);
    try { await fn(await import('./transfer.js'), (n, all) => { says.textContent = `${words}: ${n.toLocaleString()} of ${all.toLocaleString()} pages`; }); } catch (e) { errToast(e); }
    release('copy');
    says.textContent = '';
    buttons.querySelectorAll('button').forEach((b) => { b.disabled = false; });
  };
  file.addEventListener('change', () => {
    const f = file.files[0];
    if (!f) return;
    busy('Loading your copy', async (t, progress) => {
      const r = await t.load(pass.value, f, progress);
      toast(`${plural(r.added, 'page')} added${r.kept ? `. ${plural(r.kept, 'page')} you already had ${r.kept === 1 ? 'was' : 'were'} left as ${r.kept === 1 ? 'it is' : 'they are'}` : ''}.`);
    }).then(() => { file.value = ''; });
  });
  mount(buttons, h('button', { onclick: () => busy('Saving a copy', async (t, progress) => {
    const out = await fileWriter(`Tolle-offline-library-${new Date().toISOString().slice(0, 10)}.tollelibrary`);
    try { await t.save(pass.value, out.write, progress); } catch (e) { await out.cancel(); throw e; }
    await out.share();
  }) }, icon('download', 15), 'Save a copy'), h('button', { onclick: () => file.click() }, icon('upload', 15), 'Load a copy'), file);
  return h('div', { class: 'card' }, h('h3', {}, 'Move your library'),
    h('p', {}, 'Everything saved offline, with your edits and history, in one encrypted file. Use it to move to another phone, or before reinstalling Tolle. Loading a copy only adds pages: it never replaces one you have.'),
    field('Password for the copy', pass, 'At least 8 characters. You need the same one to load it.'), buttons, says);
}

// ================================================================ one download
export async function renderPack(view, id, query = {}) {
  let source = query.source || '';
  let chapter = 0;
  let page = 0;
  let timer = null;
  let alive = true;
  const head = h('div');
  const filters = h('div', { class: 'row off-filters' });
  const list = h('div');
  let count_ = 0;
  let name = '';
  const PAGES = ['page', 'pages'];
  const sel = picker({ nouns: PAGES, total: () => count_, reload: () => load(), actions: (some, all) => [{ label: 'Delete', icon: 'trash', danger: true, run: async () => {
    const extra = 'Their history goes too, and they aren’t downloaded again unless you bring them back.';
    if (!(all ? await confirmDialog(`Delete all ${count(count_, PAGES)}${source || chapter ? ' that match' : ` of ${name}`}? ${extra}`) : await confirmMany('Delete', some, PAGES, (i) => i.label, extra))) return false;
    const r = await post(`api/offline/packs/${id}/delete-pages`, all ? { all: true, source, chapter } : { items: some.map((i) => i.id) });
    if (r.gone) location.hash = '#/offline';
    else if (source && all) { source = ''; page = 0; } else page = 0;
    return `${count(r.deleted, PAGES)} deleted`;
  } }] });
  mount(view, backLink('#/offline', 'Offline library'), head, filters, h('div', { class: 'sel-head' }, sel.button), list, sel.bar);
  async function load() {
    clearTimeout(timer);
    if (!alive || !view.isConnected) return;
    const d = await get(`api/offline/packs/${id}?source=${encodeURIComponent(source)}&chapter=${chapter}&page=${page}`);
    if (!alive) return;
    const p = d.pack;
    count_ = d.count;
    name = p.title;
    const [label, tone] = STATUS[p.status] || [p.status, 'working'];
    const busy = ['queued', 'downloading', 'checking'].includes(p.status);
    const every = h('select', { 'aria-label': 'Look for changes', onchange: async () => { try { await patch(`api/offline/packs/${id}`, { check_every: every.value }); toast('Saved'); } catch (e) { errToast(e); } } },
      [['', `Look for changes: ${CHECK.find(([k]) => k === state.settings['offline.check'])?.[1].toLowerCase() || ''}`], ...CHECK].map(([v, l]) => h('option', { value: v, selected: v === p.check_every }, l)));
    head.replaceChildren(h('div', { class: 'page-head' }, h('div', {}, h('h1', {}, p.title),
      h('p', {}, h('span', { class: `task-status ${tone}` }, label), ` ${p.done.toLocaleString()} of ${p.total.toLocaleString()} pages, ${size(p.bytes)}`,
        p.missing ? `. ${plural(p.missing, 'page')} ${p.missing === 1 ? 'has' : 'have'} nothing on the site.` : ''),
      p.message ? h('p', { class: 'off-msg' }, p.message) : null,
      p.deleted ? h('p', { class: 'off-msg' }, `You deleted ${plural(p.deleted, 'page')} from this download. `, h('button', { class: 'small', onclick: async () => {
        try { await post(`api/offline/packs/${id}/bring-back`); toast('Downloading them again'); load(); } catch (e) { errToast(e); }
      } }, 'Bring back')) : null),
    h('div', { class: 'row' }, ...packActions(p, load),
      p.kind === 'book' ? h('button', { class: 'small', onclick: async () => { if (await choose('book', p.key, p)) load(); } }, icon('edit', 15), 'Change what’s saved') : null,
      h('button', { class: 'small ghost danger', onclick: async () => {
        if (!await confirmDialog(`Remove ${p.title} and its history from your offline library? You can download it again later, but not texts you edited yourself.`, 'Remove')) return;
        try { await del(`api/offline/packs/${id}`); location.hash = '#/offline'; } catch (e) { errToast(e); }
      } }, icon('trash', 15), 'Remove'))));
    if (!filters.contains(document.activeElement)) {
      filters.replaceChildren(...[
        d.sources.length > 1 ? h('select', { 'aria-label': 'Site', onchange: (e) => { source = e.target.value; page = 0; sel.stop(); load(); } }, h('option', { value: '' }, 'All sites'), d.sources.map((s) => h('option', { value: s.id, selected: s.id === source }, `${s.name} (${s.pages})`))) : null,
        d.chapters.length > 1 ? h('select', { 'aria-label': 'Chapter', onchange: (e) => { chapter = +e.target.value; page = 0; sel.stop(); load(); } }, h('option', { value: 0 }, 'All chapters'), d.chapters.map((n) => h('option', { value: n, selected: n === chapter }, `Chapter ${n}`))) : null,
        p.status === 'ready' ? every : null].filter(Boolean));
    }
    const rows = sel.rows(d.items, (i) => i.id, (i) => i.label, (i) => h('a', { class: 'list-item', href: `#/offline/page/${i.id}` },
      h('div', { class: 'grow' }, h('div', { class: 't' }, i.label), h('small', {}, i.ok ? i.source : `${i.source}: nothing there on this ${i.chapter ? 'passage' : 'page'}`)),
      i.pending ? h('span', { class: 'chip' }, 'Changed online') : null, i.earlier ? h('span', { class: 'chip' }, plural(i.earlier, 'earlier text')) : null));
    list.replaceChildren(...[d.items.length ? h('div', { class: 'list' }, rows) : h('div', { class: 'empty' }, busy ? 'Pages appear here as they’re saved.' : 'No pages match.'),
    d.count > 100 ? h('div', { class: 'row', style: { justifyContent: 'space-between', marginTop: '14px' } },
      h('button', { class: 'small', disabled: page === 0, onclick: () => { page -= 1; load(); } }, 'Previous'), h('small', {}, `${page * 100 + 1}–${Math.min(d.count, page * 100 + 100)} of ${d.count.toLocaleString()}`),
      h('button', { class: 'small', disabled: (page + 1) * 100 >= d.count, onclick: () => { page += 1; load(); } }, 'Next')) : null].filter(Boolean));
    if (busy) timer = setTimeout(() => load().catch(() => {}), 3000);
  }
  await load();
  return () => { alive = false; clearTimeout(timer); };
}

// ================================================================ one saved page
const CHECKED = {
  same: 'Your copy matches the site.', new: 'The site has this page now, so it’s been saved.', gone: 'The site no longer has this page. Your copy is kept.',
  changed: 'The site’s text is different. Choose which to keep.', waiting: 'The site’s text is different. Choose which to keep.',
  declined: 'The site still has the change you turned down. Your copy is kept.', refused: 'The site doesn’t allow this page to be checked.',
  busy: 'The site is busy. Try again in a few minutes.', unreachable: 'Couldn’t reach the site. Check the connection and try again.',
};
const STATE = { current: 'In use', previous: 'Earlier', pending: 'Found online', declined: 'Turned down' };
const ORIGIN = { download: 'saved from the site', update: 'from the site', edit: 'written by you' };

export async function renderItem(view, id) {
  const d = await get(`api/offline/items/${id}`);
  const again = () => { view.replaceChildren(); renderItem(view, id).catch(errToast); };
  const current = d.versions.find((v) => v.state === 'current');
  const pending = d.versions.find((v) => v.state === 'pending');
  const checkBtn = h('button', { onclick: async () => {
    checkBtn.disabled = true;
    try { const { result } = await post(`api/offline/items/${id}/check`); toast(CHECKED[result] || result, ['unreachable', 'busy', 'refused'].includes(result) ? 'error' : 'info'); again(); } catch (e) { errToast(e); checkBtn.disabled = false; }
  } }, icon('refresh', 16), 'Check for changes');
  const decide = async (accept) => { try { await post('api/offline/updates', { accept, versions: [pending.id] }); toast(accept ? 'Updated' : 'Kept your copy'); again(); } catch (e) { errToast(e); } };
  const reading = d.source_id === 'bible_text' ? h('div', { class: 'reader' }, h('p', {}, d.text.split('\n').map((l) => {
    const m = l.match(/^.+? \d+:(\d+) (.*)$/);
    return m ? [h('sup', {}, m[1]), m[2], ' '] : [l, ' '];
  }))) : h('div', { class: 'off-text' }, d.text.split('\n').map((l) => h('p', {}, l)));
  const theirs = pending ? (await get(`api/offline/versions/${pending.id}`)).text : '';
  mount(view, h('button', { class: 'back ghost', onclick: () => window.history.back() }, icon('chevronLeft', 16), 'Back'),
    h('div', { class: 'page-head' }, h('div', {}, h('h1', {}, d.label), h('p', {}, h('a', { href: d.url, target: '_blank', rel: 'noopener' }, d.source),
      current ? `, ${current.origin === 'edit' ? 'edited' : 'saved'} ${fmtDate(current.created_at)}` : '', `, checked ${fmtDay(d.checked_at)}`), d.note ? h('p', { class: 'off-msg' }, d.note) : null),
    h('div', { class: 'row' }, checkBtn, d.ok ? h('button', { onclick: () => editItem(d, again) }, icon('edit', 16), 'Edit') : null)),
    pending ? h('div', { class: 'card off-update' }, h('div', { class: 'row' }, h('strong', { class: 'grow' }, 'The site’s text is different from yours'),
      h('button', { class: 'small', onclick: () => decide(false) }, 'Keep mine'), h('button', { class: 'small primary', onclick: () => decide(true) }, 'Use online text')), changeView(d.text, theirs)) : null,
    d.ok ? h('div', { class: 'card' }, reading) : h('div', { class: 'empty' }, 'The site has nothing at this address, so there’s nothing to save.'),
    d.versions.length ? h('div', {}, h('h2', { style: { margin: '26px 0 10px' } }, 'History'), h('div', { class: 'list' }, d.versions.map((v) => h('div', { class: 'list-item' },
      h('div', { class: 'grow' }, h('div', { class: 't' }, STATE[v.state]), h('small', {}, `${ORIGIN[v.origin][0].toUpperCase()}${ORIGIN[v.origin].slice(1)} ${fmtDate(v.created_at)}`)),
      v.state === 'previous' || v.state === 'declined' ? h('button', { class: 'small', onclick: () => compareVersion(d, v, again) }, 'Compare or restore') : null)))) : null);
}

async function editItem(d, done) {
  const text = h('textarea', { style: { minHeight: '46vh' } }, d.text);
  await modal(`Edit ${d.label}`, h('div', {}, h('p', { class: 'muted' }, d.source_id === 'bible_text' ? 'Keep one verse on each line, starting with its reference. The text you have now stays in the history.'
    : 'Studies will use your version. The text you have now stays in the history.'), text), [{ label: 'Cancel' }, { label: 'Save', class: 'primary', onclick: async () => {
    try { await put(`api/offline/items/${d.id}`, { text: text.value }); toast('Saved'); done(); return true; } catch (e) { errToast(e); return false; }
  } }]);
}

async function compareVersion(d, v, done) {
  let old;
  try { old = await get(`api/offline/versions/${v.id}`); } catch (e) { errToast(e); return; }
  await modal(`${d.label}: ${ORIGIN[v.origin]} ${fmtDay(v.created_at)}`, changeView(old.text, d.text, ['This earlier text', 'In use now']), [{ label: 'Close' }, { label: 'Use this earlier text', class: 'primary', onclick: async () => {
    try { await post(`api/offline/items/${d.id}/restore`, { version: v.id }); toast('Brought back. The text it replaced is in the history.'); done(); return true; } catch (e) { errToast(e); return false; }
  } }]);
}

// ================================================================ home screen
/** Only speaks up when there's something to decide. */
export function homeCard(d) {
  if (!d.offline || !d.offline.pending) return null;
  return h('a', { class: 'card off-note', href: '#/offline?tab=updates', style: { marginTop: '14px', textDecoration: 'none', color: 'inherit' } }, icon('download', 18),
    h('span', { class: 'grow' }, h('strong', {}, `${plural(d.offline.pending, 'saved page')} ${d.offline.pending === 1 ? 'has' : 'have'} changed online. `), 'Review before anything is replaced.'));
}
