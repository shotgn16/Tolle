// Choosing several things in a list and doing something with all of them.
//
// "Select" (or press and hold a row on a phone) shows a tick box on every row, and a bar with what you can do.
//   const p = picker({ nouns: ['study', 'studies'], actions: (items) => [{ label, icon, danger, run }], reload });
//   mount(view, p.button, h('div', { class: 'list' }, p.rows(items, (x) => x.id, (x) => x.title, renderRow)), p.bar);
// Call p.rows again whenever the list is drawn again: what was ticked stays ticked. pickList() below does all of that
// for an ordinary list.
import { del, get, patch } from './api.js';
import { downloadSome } from './export.js';
import { icon } from './icons.js';
import { confirmDialog, errToast, h, studyListItem, toast } from './ui.js';

export const count = (n, [one, many]) => `${n.toLocaleString()} ${n === 1 ? one : many}`;

/** Do something for each item, a few at a time. Says how many worked if some didn't. */
export async function each(items, fn, step = () => {}) {
  let next = 0;
  let done = 0;
  let bad = 0;
  let why = '';
  await Promise.all([1, 2, 3].map(async () => {
    while (next < items.length) {
      const x = items[next];
      next += 1;
      try { await fn(x); } catch (e) { bad += 1; why = e.message; }
      done += 1;
      step(done, items.length);
    }
  }));
  if (bad) throw new Error(`${bad} of ${items.length} couldn’t be done${why ? `: ${why}` : '.'}`);
}

/** "Delete 12 studies?" with the first few names, so it's clear what goes. */
export function confirmMany(verb, items, nouns, title, extra = '') {
  const names = items.slice(0, 3).map((x) => `“${title(x)}”`).join(', ');
  return confirmDialog(`${verb} ${count(items.length, nouns)}: ${names}${items.length > 3 ? ` and ${(items.length - 3).toLocaleString()} more` : ''}? ${extra}`.trim(), verb);
}

/**
 * nouns    ['study', 'studies']
 * actions  (items, all) => [{ label, icon, danger, run: async (step) => message, or false when cancelled }]
 * reload   called after an action
 * total    for lists shown a page at a time: () => how many there are; "Select all" then offers every one of them
 */
export function picker({ nouns, actions, reload = () => {}, total = null }) {
  const chosen = new Map();
  let shown = new Map();         // key → [item, row]
  let on = false;
  let all = false;
  let busy = '';
  const button = h('button', { class: 'small sel-button', type: 'button', hidden: true, onclick: () => (on ? stop() : start()) });
  const bar = h('div', { class: 'select-bar', role: 'toolbar', 'aria-label': 'Selected items', hidden: true });

  const pageOnly = () => shown.size > 0 && [...shown.keys()].every((k) => chosen.has(k));
  function paint() {
    button.hidden = !shown.size && !on;
    button.replaceChildren(on ? 'Cancel' : 'Select');
    for (const [k, [, el]] of shown) {
      el.classList.toggle('sel-on', on);
      el.classList.toggle('sel-picked', on && (all || chosen.has(k)));
      el.querySelector(':scope > .sel-box').checked = all || chosen.has(k);
    }
    bar.hidden = !on;
    if (!on) return;
    const n = all ? total() : chosen.size;
    const items = [...chosen.values()];
    const every = all || pageOnly();
    bar.replaceChildren(...(busy ? [h('span', { class: 'spinner' }), h('strong', { class: 'grow', 'aria-live': 'polite' }, busy)] : [
      h('strong', { class: 'grow', 'aria-live': 'polite' }, n ? `${n.toLocaleString()} selected` : `Tap the ${nouns[1]} you want`),
      h('button', { class: 'small', type: 'button', onclick: () => {
        all = false;
        if (every) chosen.clear(); else for (const [k, [x]] of shown) chosen.set(k, x);
        paint();
      } }, every ? 'Select none' : 'Select all'),
      total && every && !all && total() > chosen.size ? h('button', { class: 'small', type: 'button', onclick: () => { all = true; paint(); } }, `All ${count(total(), nouns)}`) : null,
      ...(n ? actions(items, all).filter(Boolean).map((a) => h('button', { class: `small ${a.danger ? 'danger' : ''}`, type: 'button', onclick: () => act(a) }, icon(a.icon, 15), a.label)) : []),
      h('button', { class: 'small ghost', type: 'button', onclick: stop }, 'Cancel')].filter(Boolean)));
  }
  async function act(a) {
    if (busy) return;
    busy = `${a.label}…`;
    paint();
    let msg = false;
    try { msg = await a.run((n, of) => { busy = `${a.label}: ${n.toLocaleString()} of ${of.toLocaleString()}`; paint(); }); } catch (e) { errToast(e); msg = ''; }
    busy = '';
    if (msg === false) { paint(); return; }            // cancelled: keep what was ticked
    if (msg) toast(msg);
    stop();
    try { await reload(); } catch (e) { errToast(e); }
  }
  function start(key = null) {
    on = true;
    if (key != null && shown.has(key)) chosen.set(key, shown.get(key)[0]);
    paint();
  }
  function stop() { on = false; all = false; chosen.clear(); paint(); }
  function toggle(k, x) {
    if (busy) return;
    if (all) { all = false; chosen.clear(); for (const [key, [item]] of shown) chosen.set(key, item); }
    if (chosen.has(k)) chosen.delete(k); else chosen.set(k, x);
    paint();
  }

  function row(x, k, title, el) {
    const box = h('input', { type: 'checkbox', class: 'sel-box', 'aria-label': `Select ${title}` });
    el.prepend(box);
    el.classList.add('sel-row');
    let timer = null;
    let held = false;
    const let_go = () => { clearTimeout(timer); timer = null; };
    el.addEventListener('pointerdown', (e) => {
      held = false;
      if (on || e.pointerType === 'mouse' || e.target.closest('button, input, select, textarea, summary, [contenteditable]')) return;
      const at = [e.clientX, e.clientY];
      const moved = (m) => { if (Math.hypot(m.clientX - at[0], m.clientY - at[1]) > 10) let_go(); };
      el.addEventListener('pointermove', moved);
      timer = setTimeout(() => { held = true; el.removeEventListener('pointermove', moved); navigator.vibrate?.(15); start(k); }, 500);
    });
    for (const t of ['pointerup', 'pointercancel', 'pointerleave']) el.addEventListener(t, let_go);
    el.addEventListener('contextmenu', (e) => { if (on || held) e.preventDefault(); });
    el.addEventListener('click', (e) => {
      if (held) { held = false; e.preventDefault(); e.stopPropagation(); return; }       // the end of press and hold
      if (!on) return;
      e.stopPropagation();
      if (e.target !== box) e.preventDefault();                                           // a tick box ticks itself
      toggle(k, x);
    }, true);
    return el;
  }

  /** Draw the rows of the list. Things that are no longer there are unticked (not when it shows a page at a time). */
  function rows(items, key, title, render) {
    shown = new Map(items.map((x) => [key(x), [x, row(x, key(x), title(x), render(x))]]));
    if (!total) for (const k of [...chosen.keys()]) if (!shown.has(k)) chosen.delete(k);
    for (const [k, [x]] of shown) if (chosen.has(k)) chosen.set(k, x);
    if (on && !shown.size && !chosen.size) on = false;
    paint();
    return [...shown.values()].map(([, el]) => el);
  }
  return { button, bar, rows, stop, get on() { return on; } };
}

/** A whole list with its Select button and bar. set(items) shows other items; remove deletes one. */
export function pickList({ items, nouns, title = (x) => x.title, render, remove, warn = 'This can’t be undone.', extra = () => [], reload, empty = 'Nothing here yet.', onCount = () => {} }) {
  const list = h('div');
  const p = picker({
    nouns,
    actions: (some) => [...extra(some), { label: 'Delete', icon: 'trash', danger: true, run: async (step) => {
      if (!await confirmMany('Delete', some, nouns, title, warn)) return false;
      await each(some, remove, step);
      return `${count(some.length, nouns)} deleted`;
    } }],
    reload: async () => set(await reload()),
  });
  function set(now) {
    const els = p.rows(now, (x) => x.id, title, render);
    list.className = now.length ? 'list' : '';
    list.replaceChildren(...(now.length ? els : [h('div', { class: 'empty' }, typeof empty === 'function' ? empty() : empty)]));
    onCount(now.length);
  }
  set(items);
  return { el: h('div', {}, list, p.bar), button: p.button, set };
}

export const STUDY_NOUNS = ['study', 'studies'];
export const removeStudy = (s) => del(`api/studies/${s.id}`);
export const studyActions = (some) => [
  { label: 'Download', icon: 'download', run: async () => { await downloadSome(some); return ''; } },
  some.every((s) => s.kind === 'notes' && s.files && !s.entries) ? { label: 'Move to Your files', icon: 'file', run: async (step) => {
    await each(some, (s) => patch(`api/studies/${s.id}`, { kind: 'file' }), step);
    return `${count(some.length, STUDY_NOUNS)} moved to Your files`;
  } } : null];

/** Saved studies of one kind (passage studies, insights, plans). */
export function studyPicker(items, kind, empty) {
  return pickList({ items, nouns: STUDY_NOUNS, render: studyListItem, remove: removeStudy, warn: 'Their notes and files go too. This can’t be undone.',
    extra: studyActions, reload: () => get(`api/studies?kind=${kind}`), empty });
}
