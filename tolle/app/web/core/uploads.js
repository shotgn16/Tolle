// Files waiting to be added: one at a time, so you can see how far it is and one bad file doesn't stop the rest.
// The queue belongs to the app, not to a screen: it carries on when you go elsewhere in Tolle or switch apps.
// It lives in memory, so files still waiting are not added if Tolle is closed.
import { get, post } from './api.js';
import { hold, notify, onScreen, release, sleep } from './background.js';
import { icon } from './icons.js';
import { h, state, toast } from './ui.js';

const items = [];
const listeners = new Set();
let running = false;
let nextId = 1;

// status: queued → working → (ai: a scan being read by AI) → done | notext | failed
const WORDS = { queued: 'Waiting', working: 'Being read', ai: 'Being read by AI', done: 'Done', notext: 'Added, but no text found', failed: 'Not added' };
const plural = (n, word) => `${n.toLocaleString()} ${word}${n === 1 ? '' : 's'}`;

export function counts() {
  const n = (...s) => items.filter((i) => s.includes(i.status)).length;
  return { all: items.length, waiting: n('queued'), working: n('working', 'ai'), done: n('done', 'notext'), notext: n('notext'), failed: n('failed') };
}
export const active = () => items.some((i) => ['queued', 'working', 'ai'].includes(i.status));
const changed = () => { for (const f of [...listeners]) f(); };

/**
 * Add files to the queue.
 *   own: true            → "Your files" (not listed under Study notes)
 *   group: (file, i)     → Study notes: files with the same group name become one study
 *   studyId              → add them all to this study
 */
export function add(files, { own = false, group = null, studyId = null } = {}) {
  if (!active()) items.length = 0;                       // a new round
  const studies = new Map();
  [...files].forEach((file, i) => items.push({ id: nextId++, name: file.name, file, own, group: group ? group(file, i) : '', studyId, studies, status: 'queued', note: '' }));
  changed();
  run();
}

function finished() {
  if (active()) return;
  release('uploads');
  const c = counts();
  const text = `${plural(c.done, 'file')} added${c.failed ? `, ${c.failed} not added` : ''}${c.notext ? `, ${c.notext} without readable text` : ''}`;
  if (onScreen()) toast(text, c.failed ? 'error' : '');
  else if (state.settings?.['notify.tasks'] !== false) notify({ id: 790001, title: 'Your files are ready', body: text, action: '#/offline?tab=add&show=files' });
}

async function run() {
  if (running) return;
  running = true;
  for (let it = items.find((i) => i.status === 'queued'); it; it = items.find((i) => i.status === 'queued')) {
    it.status = 'working';
    const c = counts();
    hold('uploads', `Reading your files: ${c.done + c.failed + 1} of ${c.all}`);
    changed();
    await sleep(30);                                     // let the screen show it before the reading starts
    try {
      const fd = new FormData();
      fd.append('files', it.file);
      const study = it.studyId || it.studies.get(it.group);
      if (it.own) fd.append('own', '1');
      else if (study) fd.append('study_id', study);
      else fd.append('groups', it.group);
      const r = await post('api/notes/upload', fd);
      if (!it.own && !study) it.studies.set(it.group, r.studies[0]);
      it.study = r.studies[0];
      if (r.jobs.length) { it.status = 'ai'; follow(it, r.jobs[0]); } else it.status = r.files[0].readable ? 'done' : 'notext';
      it.file = null;                                    // no longer needed; big files take memory
    } catch (e) {
      it.status = 'failed';
      it.note = e.message || 'It couldn’t be read.';
    }
    changed();
  }
  running = false;
  finished();
}

/** Wait for the AI to read a scan. The task itself is on the Tasks screen too. */
async function follow(it, job) {
  window.dispatchEvent(new Event('tolle:job-started'));
  for (let tries = 0; ;) {
    await sleep(3000);
    try {
      const j = await get(`api/ai/jobs/${job}`);
      if (j.progress) it.note = j.progress;
      if (j.status === 'done') { it.status = 'done'; it.note = ''; break; }
      if (j.status === 'error' || j.status === 'client') { it.status = 'notext'; it.note = j.error || ''; break; }
    } catch { tries += 1; if (tries > 20) { it.status = 'notext'; break; } }
    changed();
  }
  changed();
  finished();
}

function again() {
  for (const i of items) if (i.status === 'failed' && i.file) Object.assign(i, { status: 'queued', note: '' });
  changed();
  run();
}
function stop() {
  for (let n = items.length - 1; n >= 0; n -= 1) if (items[n].status === 'queued') items.splice(n, 1);
  changed();
}

/** How it's going, for any screen. onFile is called when files have been added since the last time. */
export function card(onFile = null) {
  const el = h('div', { class: 'card uploads', hidden: true, 'aria-live': 'polite' });
  let open = false;
  let seen = counts().done;
  let mounted = false;
  const draw = () => {
    if (el.isConnected) mounted = true;
    else if (mounted) { listeners.delete(draw); return; }
    const c = counts();
    el.hidden = !c.all;
    if (onFile && c.done !== seen && (c.done - seen >= 5 || !active())) { seen = c.done; onFile(); }
    if (!c.all) return;
    const busy = active();
    const over = c.done + c.failed;
    const chip = (n, word, cls = '') => (n ? h('span', { class: `chip ${cls}` }, `${n.toLocaleString()} ${word}`) : null);
    const order = { working: 0, ai: 1, failed: 2, notext: 3, queued: 4, done: 5 };
    el.replaceChildren(...[
      h('div', { class: 'row uploads-head' }, busy ? h('span', { class: 'spinner' }) : icon(c.failed ? 'alert' : 'check', 18),
        h('strong', {}, busy ? `Reading your files: ${over} of ${c.all} finished` : `${plural(c.done, 'file')} added`)),
      h('div', { class: 'off-bar', role: 'progressbar', 'aria-valuenow': over, 'aria-valuemax': c.all }, h('div', { style: { width: `${(100 * over) / c.all}%` } })),
      h('div', { class: 'row uploads-counts' }, chip(c.waiting, 'waiting'), chip(c.working, 'being read', 'ai'), chip(c.done, 'done', 'ok'), chip(c.failed, 'not added', 'warn')),
      busy ? h('small', { class: 'muted' }, 'You can use the rest of Tolle meanwhile. Don’t close it: files still waiting would have to be added again.') : null,
      open ? h('ul', { class: 'uploads-list' }, [...items].sort((a, b) => order[a.status] - order[b.status] || a.id - b.id).map((i) => h('li', { class: i.status },
        h('span', {}, i.name), h('small', {}, i.status === 'failed' || i.status === 'ai' ? `${WORDS[i.status]}${i.note ? `: ${i.note}` : ''}` : WORDS[i.status])))) : null,
      h('div', { class: 'row' },
        h('button', { class: 'small', 'aria-expanded': String(open), onclick: () => { open = !open; draw(); } }, open ? 'Hide files' : 'Show each file'),
        c.failed && !busy ? h('button', { class: 'small', onclick: again }, 'Try the failed ones again') : null,
        c.waiting ? h('button', { class: 'small ghost', onclick: stop }, 'Cancel the waiting ones') : null,
        busy ? null : h('button', { class: 'small ghost', onclick: () => { items.length = 0; changed(); } }, 'Hide')),
    ].filter(Boolean));
  };
  listeners.add(draw);
  draw();
  return el;
}

// A browser tab asks before it closes. (The desktop app would just refuse to close.)
if (!/Electron/.test(navigator.userAgent)) window.addEventListener('beforeunload', (e) => { if (items.some((i) => ['queued', 'working'].includes(i.status))) e.preventDefault(); });
