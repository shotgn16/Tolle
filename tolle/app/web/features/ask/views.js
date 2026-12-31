// Ask screens: the question box (also on the home screen) and a question's thread of answers.
import { pickList, removeStudy, studyActions } from '../../core/select.js';
import { icon } from '../../core/icons.js';
import { get, post, runJob } from '../../core/api.js';
import { aiControls, backLink, errToast, fmtDay, h, mount, noteCard, progressBox, sectionTitle, segmented } from '../../core/ui.js';

const EXAMPLES = [
  'What does the Bible say about anxiety?',
  'Why did Jesus speak in parables?',
  'How do I know God’s will for a decision?',
  'Who was Melchizedek?',
  'Is it wrong to be angry?',
  'What does Romans 8:28 really mean?',
];

const DEPTHS = [['quick', 'Quick answer'], ['thorough', 'Thorough']];

/** "1 Corinthians 13:4-7" → a link that opens the chapter in the Bible reader. */
function passageLink(ref) {
  const m = /^(.+?)\s+(\d+)(?::.*)?$/.exec(ref);
  return m ? h('a', { class: 'chip ref', href: `#/bible?book=${encodeURIComponent(m[1])}&chapter=${m[2]}` }, icon('bible', 13), ref) : h('span', { class: 'chip' }, ref);
}

function questionBox({ placeholder = 'Ask anything about the Bible or life…', autofocus = false, studyId = null, compact = false, value = '' } = {}) {
  const input = h('textarea', { class: 'ask-input', placeholder, rows: compact ? 1 : 2, 'aria-label': 'Your question' }, value);
  let depth = 'quick';
  const depthPick = segmented(DEPTHS, depth, (v) => { depth = v; });
  const ai = aiControls();
  const btn = h('button', { class: 'primary ai-btn', type: 'submit' }, icon('ask', 17), studyId ? 'Ask' : 'Ask');
  const status = h('div');
  const grow = () => { input.style.height = 'auto'; input.style.height = `${Math.min(input.scrollHeight, 220)}px`; };
  input.addEventListener('input', grow);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && window.matchMedia('(hover: hover)').matches) { e.preventDefault(); form.requestSubmit(); }
  });
  const form = h('form', {
    class: 'ask-box',
    onsubmit: async (e) => {
      e.preventDefault();
      const question = input.value.trim();
      if (!question) { input.focus(); return; }
      btn.disabled = true;
      const box = progressBox();
      status.replaceChildren(h('div', { class: 'ask-pending' }, h('p', { class: 'ask-q' }, question), box,
        h('p', { class: 'hint' }, 'You can leave this screen – the answer will be in Tasks and your study notes when it’s ready.')));
      try {
        const job = await runJob('ask', { question, depth, ...(studyId ? { study_id: studyId } : {}), ...ai.value() }, (m) => box.set(m));
        input.value = ''; grow();
        const target = `#/ask/${job.result.study_id}`;
        if (location.hash === target) window.dispatchEvent(new HashChangeEvent('hashchange')); else location.hash = target;
      } catch (err) { errToast(err); status.replaceChildren(); }
      btn.disabled = false;
    },
  }, input, h('div', { class: 'ask-row' }, depthPick, btn), h('details', { class: 'extra' }, h('summary', {}, 'Model'), ai), status);
  form.set = (text) => { input.value = text; grow(); input.focus(); };
  if (autofocus) setTimeout(() => input.focus(), 50);
  return form;
}

/** Home screen: a compact "Ask anything" box. */
export function askBox() {
  const box = questionBox({ compact: true, placeholder: 'Ask about the Bible or life…' });
  return h('section', { class: 'card ask-hero' }, h('div', { class: 'ask-hero-head' }, icon('ask', 18), h('strong', {}, 'Ask anything')), box);
}

export async function render(view, id, query = {}) {
  if (id) return thread(view, id);
  const [recent] = await Promise.all([get('api/studies?kind=question').catch(() => [])]);
  const box = questionBox({ autofocus: true, value: query.q || '' });
  const past = pickList({ items: recent, nouns: ['question', 'questions'], remove: removeStudy, warn: 'The answers go too. This can’t be undone.',
    extra: (some) => studyActions(some).slice(0, 1), reload: () => get('api/studies?kind=question'), empty: 'No questions yet.',
    render: (s) => h('a', { class: 'list-item', href: `#/ask/${s.id}` },
      h('span', { class: 'kind-ic' }, icon('ask', 17)),
      h('div', { class: 'grow' }, h('div', { class: 't' }, s.title),
        h('small', {}, `${s.entries > 2 ? `${Math.floor(s.entries / 2)} questions, ` : ''}${fmtDay(s.updated_at)}`))) });
  mount(view,
    h('div', { class: 'ask-welcome' },
      h('span', { class: 'chat-mark' }, icon('ask', 26)),
      h('h1', {}, 'Ask anything'),
      h('p', {}, 'About the Bible – a passage, a person, a teaching – or about your own life. Tolle finds the passages that speak to it, reads the commentaries and answers with references.')),
    box,
    h('div', { class: 'starters' }, EXAMPLES.map((q) => h('button', { class: 'chip', type: 'button', onclick: () => box.set(q) }, q))),
    recent.length ? sectionTitle('Your questions', past.button) : null,
    recent.length ? past.el : null);
}

async function thread(view, id) {
  const s = await get(`api/studies/${id}`);
  const items = [];
  let lastQuestion = '';
  const refs = new Set();
  for (const e of s.entries) {
    if (e.type === 'question') { lastQuestion = e.content; items.push(h('h2', { class: 'ask-q' }, e.content)); continue; }
    if (e.type === 'answer') (e.meta?.refs || []).forEach((r) => refs.add(r));
    items.push(noteCard(e, { onChange: () => thread(view, id) }));
  }
  const unanswered = s.entries.length && s.entries[s.entries.length - 1].type === 'question';
  const follow = questionBox({ studyId: id, compact: true, placeholder: 'Ask a follow-up…' });
  const talk = h('button', {
    class: 'small', type: 'button',
    onclick: async () => {
      try {
        const r = await post('api/chat', { content: `I asked: “${lastQuestion}”. Can we talk it through?` });
        location.hash = `#/chat/${r.id}`;
      } catch (err) { errToast(err); }
    },
  }, icon('chat', 15), 'Talk it through in Bible chat');
  mount(view,
    backLink('#/ask', 'Ask'),
    ...items,
    unanswered ? h('p', { class: 'hint' }, 'This question doesn’t have an answer yet – it may still be in Tasks, or ask it again below.') : null,
    refs.size ? h('div', { class: 'ask-refs' }, h('span', { class: 'muted' }, 'Passages found:'), ...[...refs].map(passageLink)) : null,
    h('div', { class: 'row ask-more' }, talk, h('a', { class: 'btn small ghost', href: `#/study/${id}` }, icon('notes', 15), 'Open in study notes')),
    sectionTitle('Ask a follow-up'),
    follow);
}
