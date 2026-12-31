// "AI models" – choose, download, import, try and remove the models that run on this device (#/models).
import { onScreen } from '../background.js';
import { icon } from '../icons.js';
import { mode } from '../api.js';
import { CATALOGUE } from '../models-catalogue.js';
import * as phone from '../local-models.js';
import { browserModels, ensureModel, removeBrowserModel, webgpuAvailable } from '../ondevice.js';
import { confirmDialog, currentModel, errToast, field, h, loadSettings, modal, mount, saveSettings, segmented, state, switchEl, toast } from '../ui.js';

const size = (bytes) => (bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : `${Math.max(1, Math.round(bytes / 1e6))} MB`);
const count = (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1000 ? `${Math.round(n / 1000)}k` : String(n));
const KIND = { litertlm: 'Google AI Edge', gguf: 'GGUF' };
const kindOf = (id) => (/\.gguf$/i.test(id) ? 'gguf' : 'litertlm');
const FIT = { good: null, tight: ['Heavy for this phone', 'It may be slow, or close other apps.'], big: ['Too big for this phone', 'It probably won’t start.'] };

export async function render(view) {
  await loadSettings();
  const body = h('div', { class: 'models' });
  mount(view, h('div', { class: 'page-head' }, h('div', {},
    h('h1', {}, 'AI models'),
    h('p', {}, 'Models that run on this device. After the download they work with no internet, and nothing you write leaves the device.')),
  h('a', { class: 'btn small', href: '#/settings?tab=ai' }, 'AI settings')), body);
  return phone.available() ? phoneScreen(body) : browserScreen(body);
}

/** Use a model from now on. */
async function use(id) {
  phone.choose(id);
  const values = { 'ai.provider': 'ondevice' };
  if (mode.device() || !phone.isLocal(id)) values['ondevice.model'] = id;
  await saveSettings(values, `Tolle now uses ${phone.label(id)}`);
}
const inUse = (id) => state.settings['ai.provider'] === 'ondevice' && currentModel() === id;

// ---------------------------------------------------------------- phone and tablet apps
async function phoneScreen(root) {
  const info = await phone.deviceInfo(true);
  let mine = [];
  const summary = h('p', { class: 'muted model-device' });
  const here = h('div');
  const suggested = h('div');
  const results = h('div');
  const has = (file) => mine.find((m) => m.id === phone.fileId(file));

  // ---- on this device
  async function refresh() {
    let r;
    try { r = await phone.installed(); } catch (e) { errToast(e); return; }
    const before = JSON.stringify(mine.map((m) => [m.id, m.state]));
    const finished = r.filter((m) => m.state === 'ready' && mine.some((x) => x.id === m.id && x.state !== 'ready'));
    mine = r;
    drawHere();
    if (before !== JSON.stringify(mine.map((m) => [m.id, m.state]))) { drawSuggested(); redrawResults(); }
    for (const m of finished) {
      if (!mine.some((x) => x.id !== m.id && x.state === 'ready') && !inUse(m.id)) await use(m.id);   // your first model: use it
      else toast(`${m.name} is ready`);
      drawHere();
    }
  }

  function drawHere() {
    const free = info.free;
    summary.textContent = `This device has ${Math.round(info.memory / 1024 ** 3)} GB of memory and ${size(free)} of free storage.`;
    here.replaceChildren(mine.length ? h('div', { class: 'list' }, mine.map(row)) : h('div', { class: 'card muted' }, 'No models yet. Pick one below to get started.'));
  }

  function row(m) {
    const ready = m.state === 'ready';
    const moving = ['downloading', 'waiting', 'importing'].includes(m.state);
    const pct = m.size ? Math.min(100, Math.floor(((m.received || 0) / m.size) * 100)) : 0;
    const status = ready ? size(m.size)
      : m.state === 'checking' ? 'Checking the file…'
        : m.state === 'error' ? h('span', { class: 'model-error' }, m.error)
          : `${m.state === 'waiting' ? m.detail || 'Waiting' : m.state === 'importing' ? 'Copying' : 'Downloading'} – ${size(m.received || 0)}${m.size ? ` of ${size(m.size)} (${pct}%)` : ''}`;
    return h('div', { class: 'list-item model-row', 'data-model': m.id },
      h('div', { class: 'grow' }, h('div', { class: 't' }, m.name),
        h('small', {}, `${KIND[kindOf(m.id)]} · `, status),
        moving ? h('div', { class: 'model-bar', role: 'progressbar', 'aria-valuenow': String(pct), 'aria-label': `${m.name} download` }, h('i', { style: { width: `${pct}%` } })) : null),
      h('div', { class: 'model-actions' },
        ready ? (inUse(m.id) ? h('span', { class: 'chip ok' }, 'In use')
          : h('button', { class: 'small primary', onclick: async () => { await use(m.id); drawHere(); } }, 'Use')) : null,
        ready ? h('button', { class: 'small', onclick: () => tryIt(m) }, 'Try it') : null,
        m.state === 'error' && m.url ? h('button', { class: 'small', onclick: () => again(m) }, 'Try again') : null,
        h('button', { class: 'small ghost danger', 'aria-label': moving ? `Cancel ${m.name}` : `Remove ${m.name}`, onclick: async () => {
          if (ready && !await confirmDialog(`Remove ${m.name} and free ${size(m.size)}? You can download it again later.`, 'Remove')) return;
          try { await phone.remove(m.id); if (phone.chosen() === m.id) phone.choose(null); } catch (e) { errToast(e); }
          Object.assign(info, await phone.deviceInfo(true));
          refresh();
        } }, moving ? 'Cancel' : icon('trash', 16))));
  }

  async function again(m) {
    const path = decodeURIComponent(new URL(m.url).pathname.split('/resolve/main/')[1]);
    await start(() => phone.download({ repo: m.repo, file: path, size: m.size, sha256: m.sha256, name: m.name, thinking: m.thinking }));
  }

  /** Start a download, with a warning first when the model is too big for this phone. */
  async function start(go, bytes = 0, name = '') {
    if (phone.fit(bytes, info) === 'big' && !await confirmDialog(`${name} is ${size(bytes)}. This phone has ${Math.round(info.memory / 1024 ** 3)} GB of memory, so it probably won’t start. Download it anyway?`, 'Download')) return;
    try { await go(); toast(info.platform === 'ios' ? 'Download started. You can use other apps, but don’t swipe Tolle away until it finishes.' : 'Download started. You can leave this screen or close Tolle.'); } catch (e) { errToast(e); }
    refresh();
  }

  // ---- suggestions
  let kind = 'all';
  const usable = (m) => (m.kind === 'gguf' ? info.gguf : info.litertlm);
  const fileOf = (m) => m.file || m[info.platform] || m.android;
  const best = CATALOGUE.filter((m) => usable(m) && !m.account && phone.fit(fileOf(m).size, info) === 'good')
    .sort((a, b) => b.rank - a.rank)[0];

  function drawSuggested() {
    const order = { good: 0, tight: 1, big: 2 };
    const list = CATALOGUE.filter((m) => usable(m) && (kind === 'all' || (kind === 'thinking' ? m.thinking : m.kind === kind)))
      .sort((a, b) => (b === best) - (a === best) || order[phone.fit(fileOf(a).size, info)] - order[phone.fit(fileOf(b).size, info)] || b.rank - a.rank);
    suggested.replaceChildren(...list.map((m) => {
      const f = fileOf(m);
      const got = has(f.file);
      const fit = FIT[phone.fit(f.size, info)];
      return h('div', { class: `card model-card${m === best ? ' best' : ''}` },
        h('div', { class: 'model-main' },
          h('div', { class: 'model-title' }, h('strong', {}, m.name), h('span', { class: 'chip' }, KIND[m.kind]),
            m === best ? h('span', { class: 'chip ok' }, 'Best for this phone') : null, m.thinking ? h('span', { class: 'chip ai' }, 'Thinking') : null),
          h('p', {}, m.note),
          h('small', { class: 'muted' }, `${size(f.size)} · ${m.licence} licence${m.account ? ' · needs a free Hugging Face account' : ''}`),
          m.rank <= 1 ? h('small', { class: 'model-fit' }, 'Very small models often get Bible facts wrong. Check what it tells you.') : null,
          fit ? h('small', { class: 'model-fit' }, `${fit[0]}. ${fit[1]}`) : null),
        got ? h('span', { class: 'chip' }, got.state === 'ready' ? 'On this device' : got.state === 'error' ? 'See above' : 'On its way')
          : h('button', { class: m === best ? 'primary' : '', onclick: async () => {
            if (m.account && !info.token) { tokenHelp(f.repo); return; }
            start(() => phone.downloadSuggested(m, info.platform), f.size, m.name);
          } }, 'Download'));
    }));
  }

  function tokenHelp(repo) {
    const input = h('input', { type: 'password', placeholder: 'hf_…', autocomplete: 'off', autocapitalize: 'none' });
    return modal('Hugging Face access token', h('div', {},
      h('p', {}, 'The makers of some models ask you to accept their licence with a free Hugging Face account first.'),
      h('ol', {},
        h('li', {}, 'Open ', repo ? h('a', { href: `https://huggingface.co/${repo}`, target: '_blank', rel: 'noopener' }, 'the model’s page') : 'the model’s page', ', sign in and accept the licence.'),
        h('li', {}, 'Create a “Read” token at ', h('a', { href: 'https://huggingface.co/settings/tokens', target: '_blank', rel: 'noopener' }, 'huggingface.co/settings/tokens'), ' and paste it here.')),
      field('Access token', input, 'Kept only on this device and only ever sent to Hugging Face. Leave empty to remove it.')),
    [{ label: 'Cancel' }, { label: 'Save', class: 'primary', onclick: async () => { await phone.setToken(input.value.trim()); info.token = !!input.value.trim(); toast(info.token ? 'Token saved' : 'Token removed'); } }]);
  }

  // ---- search
  let searchKind = info.litertlm ? 'litertlm' : 'gguf';
  let found = null;
  const query = h('input', { type: 'search', placeholder: 'e.g. gemma, qwen, llama', 'aria-label': 'Search for models', autocapitalize: 'none' });
  const redrawResults = () => { if (found) drawResults(); };
  async function doSearch() {
    results.replaceChildren(h('p', { class: 'muted' }, 'Searching…'));
    try { found = await phone.search(searchKind, query.value.trim()); drawResults(); } catch (e) { found = null; results.replaceChildren(h('p', { class: 'model-error' }, e.message)); }
  }
  function drawResults() {
    results.replaceChildren(found.length ? h('div', { class: 'list' }, found.map((m) => {
      const slot = h('div', { class: 'model-files' });
      const item = h('div', { class: 'list-item model-found' },
        h('div', { class: 'grow' }, h('div', { class: 't' }, m.name), h('small', {}, `by ${m.by} · ${count(m.downloads)} downloads${m.licence ? ` · ${m.licence}` : ''}`), slot),
        h('button', { class: 'small', onclick: (e) => showFiles(m, slot, e.currentTarget) }, 'Choose file'));
      return item;
    })) : h('p', { class: 'muted' }, 'Nothing found. Try a shorter name.'));
  }
  async function showFiles(m, slot, button) {
    button.disabled = true;
    slot.replaceChildren(h('small', { class: 'muted' }, 'Reading the file list…'));
    try {
      const { files, gated } = await phone.files(m.repo, searchKind, info.platform);
      button.hidden = true;
      slot.replaceChildren(...(files.length ? files.map((f) => {
        const fit = FIT[phone.fit(f.size, info)];
        return h('div', { class: 'model-file' },
          h('div', { class: 'grow' }, h('div', {}, f.quant || phone.label(f.file.split('/').pop()), f.best ? h('span', { class: 'chip ok' }, 'Best choice') : null),
            h('small', { class: fit ? 'model-fit' : 'muted' }, `${size(f.size)}${fit ? ` · ${fit[0]}` : ''}`)),
          has(f.file) ? h('span', { class: 'chip' }, 'Added') : h('button', { class: 'small', onclick: () => {
            if (gated && !info.token) { tokenHelp(m.repo); return; }
            start(() => phone.download({ ...f, name: `${m.name.replace(/-GGUF$/i, '')}${f.quant ? ` (${f.quant})` : ''}` }), f.size, m.name);
          } }, 'Download'));
      }) : [h('small', { class: 'muted' }, 'This one has no file that runs on phones.')]));
    } catch (e) { button.disabled = false; slot.replaceChildren(h('small', { class: 'model-error' }, e.message)); }
  }

  // ---- how models run
  const o = phone.options();
  const keep = (k) => (e) => { phone.setOptions({ [k]: e.target.value }); toast('Saved'); };
  const pick = (k, list) => h('select', { onchange: keep(k) }, list.map(([v, l]) => h('option', { value: v, selected: String(v) === String(o[k]) }, l)));

  root.append(summary, h('h2', {}, 'On this device'), here,
    h('div', { class: 'row model-tools' },
      h('button', { class: 'small', onclick: async () => {
        try { const r = await phone.importFile(); if (r.id) refresh(); } catch (e) { errToast(e); }
      } }, icon('upload', 15), 'Import a file'),
      switchEl('Download on Wi-Fi only', o.wifiOnly, (v) => phone.setOptions({ wifiOnly: v }))),
    h('h2', {}, 'Suggested models'),
    h('div', { class: 'row model-tools' }, segmented([['all', 'All'], ['litertlm', 'Google AI Edge'], ['gguf', 'GGUF'], ['thinking', 'Thinking']], 'all', (v) => { kind = v; drawSuggested(); })),
    suggested,
    h('h2', {}, 'Find more models'),
    h('div', { class: 'card' },
      h('p', { class: 'muted' }, 'Search every compatible model on Hugging Face, where PocketPal and Google AI Edge Gallery get theirs. Anyone can publish there, so prefer names you recognise.'),
      segmented([['litertlm', 'Google AI Edge'], ['gguf', 'GGUF (PocketPal)']].filter(([k]) => info[k]), searchKind, (v) => { searchKind = v; found = null; results.replaceChildren(); }),
      h('form', { class: 'row model-search', onsubmit: (e) => { e.preventDefault(); doSearch(); } }, h('div', { class: 'grow' }, query), h('button', { class: 'primary', type: 'submit' }, 'Search'))),
    results,
    h('details', { class: 'card model-options' }, h('summary', {}, 'How models run'),
      field('Conversation memory', pick('context', [[0, 'Automatic for this phone'], [2048, 'Very short (2,048 tokens)'], [4096, 'Short (4,096)'], [8192, 'Medium (8,192)'], [16384, 'Long (16,384)'], [32768, 'Very long (32,768)']]),
        'How much the model can hold at once: your question, the study pages and its answer. More needs more of the phone’s memory and takes longer to read.'),
      field('Run on', pick('accelerator', [['auto', 'Automatic (graphics chip, then processor)'], ['gpu', 'Graphics chip only'], ['cpu', 'Processor only']]),
        info.platform === 'android' ? 'If a Google AI Edge model closes Tolle or writes nonsense, choose Processor only. GGUF models always use the processor on Android.' : 'If a model closes Tolle or writes nonsense, choose Processor only.'),
      field('Processor cores', pick('threads', [[0, `Automatic (${info.threads})`], ...[1, 2, 3, 4, 5, 6, 7, 8].map((n) => [n, String(n)])]), 'More isn’t always faster: phones have fast and slow cores.'),
      h('button', { class: 'small', onclick: () => tokenHelp('') }, 'Hugging Face token')),
    h('p', { class: 'hint' }, 'Apps can’t see each other’s files, so models inside PocketPal or AI Edge Gallery have to be downloaded here as well – or, if you saved the file to your phone, brought in with Import a file.'));

  drawSuggested();
  await refresh();
  const timer = setInterval(() => { if (onScreen() && mine.some((m) => !['ready', 'error'].includes(m.state))) refresh(); }, 1500);
  return () => clearInterval(timer);
}

/** Ask a model one question, to see that it works and how fast it is here. */
async function tryIt(m) {
  const out = h('div', { class: 'model-try' }, h('p', { class: 'muted' }, `Starting ${m.name}… The first time can take a minute.`));
  let open = true;
  const done = modal(m.name, out, [{ label: 'Close' }]).then(() => { open = false; });
  try {
    const r = await phone.generate(m.id, [{ role: 'user', content: 'In two sentences, what is Psalm 23 about?' }], {
      maxTokens: 300, onText: (t) => { if (open) out.replaceChildren(h('p', {}, t || 'Thinking…')); return open; },
    });
    if (open) {
      const speed = r.writeMs > 0 ? r.tokens / (r.writeMs / 1000) : 0;
      out.replaceChildren(h('p', {}, r.text || 'The model started, but gave an empty answer.'),
        h('small', { class: 'muted' }, `${speed ? `${speed.toFixed(1)} tokens a second` : ''} on the ${r.backend === 'GPU' ? 'graphics chip' : 'processor'}. ${speed >= 10 ? 'That’s comfortable for studies.' : speed >= 4 ? 'Fine for chat; long studies will take a few minutes.' : 'That’s slow: a smaller model will feel better.'}`));
    }
  } catch (e) { if (open) out.replaceChildren(h('p', { class: 'model-error' }, e.message)); }
  await done;
}

// ---------------------------------------------------------------- web browsers
async function browserScreen(root) {
  root.append(h('div', { class: 'card' }, h('h3', {}, 'On phones and tablets'),
    h('p', { class: 'muted' }, 'Google AI Edge and GGUF (PocketPal) models run in the Tolle app for Android, iPhone and iPad. Open this screen there to download them. On a computer, Ollama gives the widest choice.')));
  if (!webgpuAvailable()) {
    root.append(h('div', { class: 'card' }, 'This browser can’t run AI models itself, because it has no WebGPU. A recent Chrome, Edge or Safari can.'));
    return;
  }
  const list = h('div', {}, h('p', { class: 'muted' }, 'Loading the list…'));
  const search = h('input', { type: 'search', placeholder: 'Filter, e.g. qwen', 'aria-label': 'Filter models' });
  root.append(h('h2', {}, 'In this browser'), h('div', { class: 'model-tools' }, search), list);
  let models;
  try { models = await browserModels(); } catch (e) { list.replaceChildren(h('p', { class: 'model-error' }, e.message)); return; }
  const draw = () => {
    const words = search.value.toLowerCase().split(/\s+/).filter(Boolean);
    const shown = models.filter((m) => words.every((w) => m.id.toLowerCase().includes(w)));
    list.replaceChildren(h('div', { class: 'list' }, shown.sort((a, b) => b.downloaded - a.downloaded || a.memory - b.memory).map((m) => {
      const status = h('small', {}, `needs about ${(m.memory / 1000).toFixed(1)} GB of graphics memory${m.downloaded ? ' · downloaded' : ''}`);
      return h('div', { class: 'list-item model-row' }, h('div', { class: 'grow' }, h('div', { class: 't' }, m.id.replace(/-MLC$/, '')), status),
        h('div', { class: 'model-actions' },
          m.downloaded && inUse(m.id) ? h('span', { class: 'chip ok' }, 'In use')
            : h('button', { class: `small${m.downloaded ? ' primary' : ''}`, onclick: async (e) => {
              e.currentTarget.disabled = true;
              try { await ensureModel(m.id, (t) => { status.textContent = t; }); m.downloaded = true; await use(m.id); } catch (err) { errToast(err); }
              draw();
            } }, m.downloaded ? 'Use' : 'Download and use'),
          m.downloaded ? h('button', { class: 'small ghost danger', 'aria-label': `Remove ${m.id}`, onclick: async () => {
            if (!await confirmDialog(`Remove ${m.id} from this browser?`, 'Remove')) return;
            try { await removeBrowserModel(m.id); m.downloaded = false; } catch (err) { errToast(err); }
            draw();
          } }, icon('trash', 16)) : null));
    })));
  };
  search.addEventListener('input', draw);
  draw();
}
