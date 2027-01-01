import { icon } from '../icons.js';
import { del, get, isNative, mode, patch, post, put, saveOrShare, serverUrl, setServerUrl, token } from '../api.js';
import * as THEME from '../theme.js';
import { ensureModel, webgpuAvailable } from '../ondevice.js';
import * as phone from '../local-models.js';
import {
  confirmDialog, currentModel, errToast, fetchModels, field, fmtDate, fmtDay, h, loadSettings, modal, saveSettings, segmented, state, switchEl, toast, mount,
} from '../ui.js';
import { activeFeatures } from '../registry.js';
import { downloadAll } from '../export.js';

// Core tabs. Features add their own tabs (see web/features/<id>/index.js → settingsTabs).
const CORE_TABS = [
  ['ai', 'AI', aiTab], ['sources', 'Sources', sourcesTab], ['notify', 'Devices & notifications', notifyTab],
  ['study', 'Bible & study', studyTab], ['appearance', 'Appearance', appearanceTab], ['account', 'Account', accountTab],
  ['about', 'About & security', aboutTab],
];

// Only administrators see these.
const ADMIN_TABS = [['people', 'People', peopleTab], ['features', 'Features', featuresTab], ['instructions', 'AI instructions', instructionsTab]];

export async function render(view, query) {
  await loadSettings(true);
  const body = h('div');
  let tab = query.tab || 'ai';
  const tabs = h('div', { class: 'tabs' });
  const all = [...CORE_TABS];
  if (state.me?.is_admin) all.splice(all.length - 2, 0, ...ADMIN_TABS.filter(([id]) => id !== 'people' || !mode.device()));
  for (const f of activeFeatures()) for (const t of f.settingsTabs || []) all.splice(3, 0, [t.id, t.label, t.render]);
  const drawTabs = () => tabs.replaceChildren(...all.map(([k, l]) => h('button', {
    class: k === tab ? 'on' : '', onclick: () => { tab = k; drawTabs(); drawBody(); },
  }, l)));
  const drawBody = () => {
    body.replaceChildren();
    (all.find(([k]) => k === tab) || all[0])[2](body);
  };
  const intro = mode.device()
    ? 'Tolle is running on this device on its own. Everything is stored here, encrypted.'
    : 'Everything is configured here and stored encrypted on your server. The only setting outside the app is the network port.';
  const welcome = query.welcome && mode.device() ? h('div', { class: 'card welcome-ai' },
    h('h3', {}, 'Choose your AI'),
    h('p', {}, 'Tolle needs an AI model to write studies. Pick one below and press “Save AI settings”:'),
    h('ul', {},
      h('li', {}, h('strong', {}, 'On-device'), ' – runs on this phone or tablet and works with no internet after one download. ',
        h('a', { href: '#/models' }, 'Choose a model to download'), '.'),
      h('li', {}, h('strong', {}, 'Ollama'), ' – a free AI on your own computer. Enter its address, e.g. http://192.168.1.20:11434.'),
      h('li', {}, h('strong', {}, 'ChatGPT, Gemini or Claude'), ' – paste an API key from the provider. The key is stored encrypted on this device.')),
    h('p', { class: 'hint' }, 'Everything else is ready to use. You can change this at any time.')) : null;
  mount(view, h('div', { class: 'page-head' }, h('div', {}, h('h1', {}, 'Settings'), h('p', {}, intro))), welcome, tabs, body);
  drawTabs(); drawBody();
}

const save = saveSettings;

// ---------------------------------------------------------------- features (admin)
async function featuresTab(root) {
  const list = await get('api/features');
  const off = new Set(list.filter((f) => f.enabled === false).map((f) => f.id));
  root.append(h('div', { class: 'card' },
    h('h3', {}, 'Features'),
    h('p', { class: 'muted' }, `Choose which parts of Tolle ${mode.device() ? 'this app shows' : 'everyone on this server sees'}. Switching a feature off hides it and pauses its reminders; nothing is deleted, and switching it back on brings everything back.`),
    h('div', { class: 'list', style: { marginTop: '12px' } }, list.map((f) => h('div', { class: 'list-item' },
      h('div', { class: 'grow' }, h('div', { class: 't' }, f.name), f.description ? h('small', {}, f.description) : null),
      f.essential ? h('span', { class: 'chip' }, 'Always on')
        : switchEl('', !off.has(f.id), (v) => { if (v) off.delete(f.id); else off.add(f.id); })))),
    h('div', { class: 'row', style: { marginTop: '16px' } },
      h('button', {
        class: 'primary',
        onclick: async () => {
          try { await put('api/admin/features', { disabled: [...off] }); toast('Saved. Reloading…'); setTimeout(() => location.reload(), 600); } catch (e) { errToast(e); }
        },
      }, 'Save and reload')),
    h('p', { class: 'hint', style: { marginTop: '12px' } }, 'Developers can add new features too – see docs/developer/customising.md in the project.')));
}

// ---------------------------------------------------------------- AI instructions (admin)
async function instructionsTab(root) {
  const items = await get('api/admin/instructions');
  const edits = {};
  const groups = [...new Set(items.map((i) => i.group))];
  root.append(h('div', { class: 'card' },
    h('h3', {}, 'AI instructions'),
    h('p', { class: 'muted' }, `This is the wording Tolle gives the AI. Change it to suit your church or group – for example the tone, the tradition, or how long each depth should be. ${mode.device() ? 'Your changes are' : 'Your changes apply to everyone on this server and are'} kept when Tolle is updated. “Reset” brings back the original.`)));
  for (const g of groups) {
    root.append(h('h2', { style: { margin: '26px 0 10px' } }, g));
    for (const it of items.filter((i) => i.group === g)) {
      const ta = h('textarea', { style: { minHeight: it.value.length > 600 ? '320px' : '150px', fontSize: '.9rem' } }, it.value);
      ta.addEventListener('input', () => { edits[it.key] = ta.value; });
      root.append(h('div', { class: 'card' },
        h('div', { class: 'row' }, h('h3', { class: 'grow', style: { margin: 0 } }, it.label),
          it.customised ? h('span', { class: 'chip ok' }, 'Customised') : null,
          h('button', { class: 'small ghost', onclick: () => { ta.value = it.default; edits[it.key] = ''; } }, icon('refresh', 14), 'Reset')),
        it.help ? h('p', { class: 'hint', style: { margin: '6px 0 10px' } }, it.help) : null, ta));
    }
  }
  root.append(h('button', {
    class: 'primary', style: { marginTop: '8px' },
    onclick: async () => {
      try { await put('api/admin/instructions', edits); toast('Saved'); root.replaceChildren(); instructionsTab(root); } catch (e) { errToast(e); }
    },
  }, 'Save instructions'));
}

// ---------------------------------------------------------------- AI
function aiTab(root) {
  const s = state.settings;
  const vals = {};
  const els = {};   // inputs by setting, so a preset can fill them in
  const set = (k) => (v) => { vals[k] = v; };
  const inp = (k, type = 'text', ph = '', extra = {}) => {
    const el = h('input', { type, value: vals[k] ?? s[k] ?? '', placeholder: ph, autocomplete: 'off', ...extra });
    el.addEventListener('input', () => { vals[k] = type === 'number' ? +el.value : el.value; });
    els[k] = el;
    return el;
  };

  const provider = h('select', {}, Object.entries(state.providers).map(([k, v]) => h('option', { value: k, selected: k === s['ai.provider'] }, v)));
  const providerFields = h('div');
  const modelSel = h('select');
  const modelManual = h('input', { placeholder: 'or type a model name' });
  const modelStatus = h('div', { class: 'hint' });

  const PFIELDS = {
    ollama: () => [field('Ollama URL', inp('ollama.url', 'url', 'http://homeassistant.local:11434'),
      'Ollama must listen on the network (OLLAMA_HOST=0.0.0.0). Thinking works with models such as qwen3, deepseek-r1, gpt-oss.'),
    h('div', { class: 'grid two' },
      field('Context window (tokens)', inp('ollama.num_ctx', 'number'),
        'How much the model can hold at once. 16384 suits most studies; lower it to 8192 on an 8 GB machine, raise it for In-depth studies on bigger ones.'),
      field('Repetition penalty', inp('ai.repeat_penalty', 'number', '1.12', { step: '0.01', min: '1', max: '2' }),
        'Higher stops a model repeating itself; 1.10–1.20 suits most. Too high makes writing odd.'))],
    openai: () => [field('OpenAI API key', inp('openai.key', 'password', 'sk-…')),
      field('API base URL', inp('openai.base_url', 'url'), 'Leave as default unless you use Azure or a proxy.')],
    gemini: () => [field('Gemini API key', inp('gemini.key', 'password'), 'Create one at aistudio.google.com.')],
    anthropic: () => [field('Anthropic API key', inp('anthropic.key', 'password', 'sk-ant-…'))],
    openai_compat: () => [field('Base URL', inp('compat.base_url', 'url', 'http://localhost:1234/v1'), 'LM Studio, LocalAI, vLLM, llama.cpp server, OpenRouter, Groq…'),
      field('API key (if needed)', inp('compat.key', 'password')),
      mode.device() && phone.available() ? pocketPal() : null],
    ondevice: () => {
      const sel = h('select', {});
      const cur = currentModel({ ...s, 'ai.provider': 'ondevice' });
      fetchModels('ondevice').then((ms) => {
        const list = ms.some((m) => m.id === cur) ? ms : [{ id: cur }, ...ms];
        sel.replaceChildren(...list.map((m) => h('option', { value: m.id, selected: m.id === cur },
          `${m.label || phone.label(m.id)}${m.note ? ` – ${m.note}` : ''}${m.thinking ? ' · thinking' : ''}`)));
      }).catch(errToast);
      // The model depends on the device, so it is remembered here as well as in your settings.
      sel.addEventListener('change', () => { phone.choose(sel.value); if (!phone.isLocal(sel.value)) vals['ondevice.model'] = sel.value; });
      const st = h('div', { class: 'hint' });
      const test = h('button', {
        class: 'small ghost',
        onclick: async () => {
          test.disabled = true;
          try { await ensureModel(sel.value, (m) => { st.textContent = m; }); st.textContent = 'Model ready on this device ✓'; } catch (e) { st.textContent = e.message; }
          test.disabled = false;
        },
      }, 'Check it starts');
      return [
        phone.available() || webgpuAvailable() ? null : h('p', {}, '✗ This browser can’t run AI models itself (it has no WebGPU). Use the Tolle phone app, a recent Chrome, Edge or Safari, or another provider.'),
        field('On-device model', sel, 'Runs entirely on the device you are using, with no internet. Image transcription needs another provider.'),
        h('div', { class: 'row' }, h('a', { class: 'btn small primary', href: '#/models' }, icon('external', 15), 'AI models – download or remove'), test), st];
    },
  };

  // PocketPal (Android) can lend its loaded model to other apps on the same phone.
  function pocketPal() {
    return h('details', { class: 'extra' }, h('summary', {}, 'Use a model that is already in PocketPal'),
      h('ol', {}, h('li', {}, 'In PocketPal, load a model, then turn on Settings → Local API server and turn off Auto Offload/Load.'),
        h('li', {}, 'Press the button below, then Save AI settings and choose the model.')),
      h('button', { class: 'small', onclick: () => {
        vals['compat.base_url'] = 'http://127.0.0.1:8080/v1';
        els['compat.base_url'].value = vals['compat.base_url'];
        apply('Small model', PRESETS.small);
      } }, 'Fill in PocketPal’s address'),
      h('p', { class: 'hint' }, 'Android only: iPhones pause PocketPal as soon as you leave it. PocketPal’s store version sells this feature as “Plus”; the version on its GitHub page includes it. Works offline. Or download the same model straight into Tolle in Settings → AI → On-device.'));
  }

  async function loadModels() {
    const p = provider.value;
    providerFields.replaceChildren(...PFIELDS[p]().filter(Boolean));
    modelBlock.hidden = p === 'ondevice';
    if (p === 'ondevice') return;
    modelStatus.textContent = 'Loading models…';
    try {
      const models = await fetchModels(p, true);
      const cur = vals['ai.model'] ?? s['ai.model'];
      modelSel.replaceChildren(h('option', { value: '' }, '— choose a model —'),
        ...models.map((m) => h('option', { value: m.id, selected: m.id === cur },
          `${m.id}${m.thinking ? '  · thinking' : ''}${m.vision ? '  · vision' : ''}`)));
      if (cur && !models.some((m) => m.id === cur)) modelManual.value = cur;
      modelStatus.textContent = `${models.length} models found.`;
    } catch (e) {
      modelSel.replaceChildren(h('option', { value: s['ai.model'] }, s['ai.model'] || '—'));
      modelStatus.textContent = `Couldn't list models: ${e.message}. Save your key/URL first, then refresh – or type the model name.`;
    }
  }
  provider.addEventListener('change', () => { vals['ai.provider'] = provider.value; loadModels(); });
  modelSel.addEventListener('change', () => { vals['ai.model'] = modelSel.value; modelManual.value = ''; });
  modelManual.addEventListener('input', () => { vals['ai.model'] = modelManual.value.trim(); });

  const modelBlock = h('div', {}, field('Default model', h('div', { class: 'row' }, h('div', { class: 'grow' }, modelSel),
      h('button', { class: 'small', onclick: async () => { await save(vals, 'Saved – refreshing models'); loadModels(); } }, icon('refresh', 15), 'Save and refresh')),
    h('div', {}, modelManual, modelStatus)));
  let thinkOn = !!s['ai.thinking'];
  const thinkWrap = h('div');
  const drawThink = () => thinkWrap.replaceChildren(switchEl('Thinking mode on by default', thinkOn, (v) => { thinkOn = v; vals['ai.thinking'] = v; }));
  drawThink();
  const think = thinkWrap;
  const vision = switchEl('Transcribe uploaded images & scanned PDFs with AI automatically', s['ai.vision_transcribe'], set('ai.vision_transcribe'));

  root.append(h('div', { class: 'card' },
    h('h3', {}, 'AI provider'),
    field('Provider', provider),
    providerFields,
    modelBlock,
    field('Thinking', think, 'Models that support it (qwen3, deepseek-r1, gpt-oss, o-series/GPT-5, Gemini 2.5+, Claude) reason before answering – slower but often deeper. You can also toggle it per request.'),
    field('Image notes', vision, 'Needs a vision-capable model (e.g. gemma3, llava, qwen2.5-vl in Ollama; GPT-4o/5; Gemini; Claude).'),
    h('button', { class: 'primary', onclick: () => save(vals) }, 'Save AI settings')));

  // ---- answers and model size
  const style = h('select', {}, [['auto', 'Automatic – compact for on-device models'], ['full', 'Detailed – for larger models'],
    ['compact', 'Compact – for small instruct models (1–8B)']].map(([v, l]) => h('option', { value: v, selected: v === (s['ai.prompt_style'] || 'auto') }, l)));
  style.addEventListener('change', () => { vals['ai.prompt_style'] = style.value; });
  const applied = h('div', { class: 'hint' });
  const apply = (name, values) => {
    for (const [k, v] of Object.entries(values)) {
      vals[k] = v;
      if (els[k]) els[k].value = v;
    }
    style.value = values['ai.prompt_style'];
    if ('ai.thinking' in values) { thinkOn = values['ai.thinking']; drawThink(); }
    applied.textContent = `${name} settings filled in below – change anything you like, then press Save.`;
  };
  root.append(h('div', { class: 'card' },
    h('h3', {}, 'Answers and model size'),
    h('p', { class: 'muted' }, 'Small models (for example Llama 3.2 3B, Qwen 3 4B or Gemma 3 4B on a modest computer, or any model on a phone) do best with short, clear prompts and less text at once. Pick the size that matches your model to fill in good values, then adjust anything.'),
    h('div', { class: 'row' },
      h('button', { class: 'small', onclick: () => apply('Larger model', PRESETS.large) }, 'Larger model (cloud, or 14B+)'),
      h('button', { class: 'small', onclick: () => apply('Small model', PRESETS.small) }, 'Small model (1–8B, low-end computer)')),
    applied,
    field('Prompt style', style, 'Compact sends shorter instructions, puts the study sites before the task, and asks for focused sections. Detailed gives larger models more guidance.'),
    h('div', { class: 'grid two' },
      field('Longest answer (tokens)', inp('ai.max_output_tokens', 'number', '8000', { min: '256', step: '256' }),
        'About ¾ of a word per token. If an answer reaches this, Tolle asks the model to carry on.'),
      field('Keep going (times)', inp('ai.auto_continue', 'number', '3', { min: '0', max: '8' }),
        'How many times Tolle continues an answer that was cut off. 0 turns it off.'),
      field('Source text budget (characters)', inp('ai.context_chars', 'number', '40000', { min: '1000', step: '1000' }),
        'How much study-site and Bible text is sent with each request. With Ollama, Tolle also keeps it within the context window.'),
      field('Creativity (temperature)', inp('ai.temperature', 'number', '0.6', { step: '0.05', min: '0', max: '1.5' }), '0.2 = focused, 1.0 = creative. Small models do better a little lower.')),
    h('button', { class: 'primary', onclick: () => save(vals) }, 'Save')));
  loadModels();
}

// Recommended values for each model size (Settings → AI → Answers and model size). All can be changed.
const PRESETS = {
  large: { 'ai.prompt_style': 'full', 'ai.max_output_tokens': 8000, 'ai.auto_continue': 3, 'ai.context_chars': 40000,
    'ai.temperature': 0.6, 'ai.repeat_penalty': 1.12, 'ollama.num_ctx': 16384 },
  small: { 'ai.prompt_style': 'compact', 'ai.max_output_tokens': 3000, 'ai.auto_continue': 2, 'ai.context_chars': 6000,
    'ai.temperature': 0.4, 'ai.repeat_penalty': 1.15, 'ollama.num_ctx': 8192, 'ai.thinking': false },
};

// ---------------------------------------------------------------- sources
const SOURCE_KINDS = [['text', 'Bible text'], ['commentaries', 'Many commentaries'], ['commentary', 'Commentary'], ['historical', 'Historical writings'],
  ['language', 'Original languages'], ['crossrefs', 'Cross references'], ['pastoral', 'Sermons & pastoral'], ['dictionary', 'Dictionary'], ['context', 'People & places'], ['overview', 'Book overview'], ['other', 'Other']];
const SOURCE_SCOPES = [['passage', 'the passage'], ['verse', 'the first verse'], ['chapter', 'the chapter'], ['book', 'the book'], ['topic', 'a topic word']];

function sourcesTab(root) {
  let list = JSON.parse(JSON.stringify(state.settings.sources || []));
  const wrap = h('div');
  const testRef = h('input', { value: 'John 3:16', style: { maxWidth: '200px' } });
  const draw = () => wrap.replaceChildren(...list.map((src, i) => {
    const name = h('input', { value: src.name, oninput: (e) => { src.name = e.target.value; } });
    const url = h('input', { value: src.url, oninput: (e) => { src.url = e.target.value; } });
    const kind = h('select', { 'aria-label': 'Kind of source', onchange: (e) => { src.kind = e.target.value; } },
      SOURCE_KINDS.map(([k, label]) => h('option', { value: k, selected: k === src.kind }, label)));
    const scope = h('select', { 'aria-label': 'What it looks up', onchange: (e) => { src.scope = e.target.value; } },
      SOURCE_SCOPES.map(([k, label]) => h('option', { value: k, selected: k === (src.scope || 'passage') }, label)));
    const out = h('div', { class: 'hint', style: { whiteSpace: 'pre-wrap' } });
    return h('div', { class: 'card' },
      h('div', { class: 'row' }, switchEl('', src.enabled, (v) => { src.enabled = v; }), h('div', { class: 'grow' }, name), kind),
      h('div', { style: { marginTop: '10px' } }, url),
      h('div', { class: 'row', style: { marginTop: '10px' } }, h('span', { class: 'muted' }, 'Looks up'), scope,
        src.parser ? h('span', { class: 'muted', title: 'Tolle splits this page into the separate works on it, so each is used.' }, '· split into separate works') : null),
      h('div', { class: 'row', style: { marginTop: '10px' } },
        h('button', {
          class: 'small',
          onclick: async (e) => {
            e.target.disabled = true; out.textContent = 'Testing…';
            try {
              const r = await post('api/sources/test', { source: src, ref: testRef.value });
              out.textContent = r.length ? `${r[0].ok ? '✓ Works' : '✗ Nothing useful found'} – ${r[0].url}\n${r[0].preview.slice(0, 600)}` : 'No URL produced – check the placeholders.';
            } catch (err) { out.textContent = err.message; }
            e.target.disabled = false;
          },
        }, 'Test'),
        h('button', { class: 'small ghost danger', onclick: () => { list.splice(i, 1); draw(); } }, 'Remove')),
      out);
  }));
  draw();
  root.append(
    h('div', { class: 'card kbd-help' },
      h('h3', {}, 'Research sources'),
      h('p', {}, 'The AI reads all of these for each passage it studies – commentaries from the early Church to today, historical writings, original languages, sermons and dictionaries – weighs them against each other and links back to them. Pages that hold many works are split up so every commentator is heard, not just the first.'),
      h('p', {}, h('strong', {}, 'You don’t have to choose between them: '), 'every source that is switched on is used. The menu on each card only says what kind of source it is, so Tolle can give the AI a good mix.'),
      h('p', {}, 'Ask a question such as “I’m anxious about work” and Tolle looks the topic up in the dictionaries and topical indexes, studies the passages they point to, and follows the cross references to related ones.'),
      h('p', {}, 'If a site changes its address layout, fix the template here. Placeholders: ',
        ...['{book}', '{book_slug}', '{book_bh}', '{book_nab}', '{chapter}', '{verse}', '{ref}', '{ref_q}', '{translation}', '{topic_slug}', '{topic_under}', '{topic_letter}'].map((p) => [h('code', {}, p), ' '])),
      h('p', { class: 'muted' }, 'Pages are kept for 30 days so the sites aren’t hit repeatedly. To keep them for good, use the ', h('a', { href: '#/offline' }, 'Offline library'), '. Please respect each site’s terms – this is for personal study.'),
      field('Reference used by the Test buttons', testRef)),
    wrap,
    h('div', { class: 'row', style: { marginTop: '14px' } },
      h('button', { onclick: () => { list.push({ id: `custom_${Date.now()}`, name: 'New source', kind: 'commentary', enabled: true, url: 'https://example.com/{book_slug}/{chapter}' }); draw(); } }, icon('plus', 15), 'Add source'),
      h('button', { class: 'ghost', onclick: () => {
        const missing = (state.defaultSources || []).filter((d) => !list.some((x) => x.id === d.id));
        if (!missing.length) { toast('All the built-in sources are already here.'); return; }
        list.push(...JSON.parse(JSON.stringify(missing))); draw(); toast(`Added ${missing.length} – press Save sources to keep them.`);
      } }, 'Add back built-in sources'),
      h('button', { class: 'ghost', onclick: async () => { if (await confirmDialog('Reset all sources to the defaults?', 'Reset')) { list = JSON.parse(JSON.stringify(state.defaultSources)); draw(); } } }, 'Reset to defaults'),
      h('span', { class: 'grow' }),
      h('button', { class: 'primary', onclick: () => save({ sources: list }) }, 'Save sources')));
}

// ---------------------------------------------------------------- devices & notifications
async function phoneCard() {
  const card = h('div', { class: 'card' }, h('h3', {}, 'Connect a phone or tablet'));
  if (isNative) return null;
  if (window.tolleDesktop?.connectPhone) {
    card.append(h('p', { class: 'muted' }, 'Show a code your phone can scan to connect the Tolle app.'),
      h('button', { onclick: () => window.tolleDesktop.connectPhone() }, icon('external', 15), 'Show the code'));
    return card;
  }
  try {
    const r = await get('api/server/pairing');
    if (!r.addresses.length) {
      card.append(h('p', { class: 'muted' }, r.mode === 'personal'
        ? 'Tolle is set up for this computer only, so phones can’t connect. Run setup again and choose “this computer and my phone”.'
        : 'Use this server’s network address in the Tolle app on your phone.'));
      return card;
    }
    card.append(h('p', { class: 'muted' }, 'Install the Tolle app, then scan a code with the phone camera – or type the address into the app or any browser.'),
      h('div', { class: 'grid two' }, r.addresses.map((a) => h('div', { class: 'row', style: { gap: '14px', alignItems: 'center' } },
        h('div', { class: 'qr', html: a.svg }), h('code', {}, a.url)))));
  } catch { return null; }
  return card;
}

function deviceNotifyTab(root) {
  root.append(h('div', { class: 'card' },
    h('h3', {}, 'Notifications'),
    h('p', {}, 'Tolle shows reading reminders and “What did you read?” prompts as notifications on this device. Turn the daily reminder on in the Reading tab.'),
    h('div', { class: 'field' }, switchEl('Tell me when an AI task or a download finishes while Tolle isn’t on the screen', state.settings['notify.tasks'], (v) => save({ 'notify.tasks': v }))),
    h('button', {
      class: 'small',
      onclick: async () => {
        const LN = window.Capacitor?.Plugins?.LocalNotifications;
        try {
          if (LN) { const r = await LN.requestPermissions(); toast(r.display === 'granted' ? 'Notifications allowed' : 'Notifications are off – allow them in the phone’s settings'); return; }
          if ('Notification' in window) toast(`Notifications: ${await Notification.requestPermission()}`);
        } catch (e) { errToast(e); }
      },
    }, 'Allow notifications'),
    h('p', { class: 'hint', style: { marginTop: '12px' } }, 'Choosing which devices get notifications needs a Tolle server, because a single device only notifies itself.')));
}

async function notifyTab(root) {
  if (mode.device()) return deviceNotifyTab(root);
  const pc = await phoneCard();
  if (pc) root.append(pc);
  const s = state.settings;
  const devWrap = h('div');
  const drawDevices = async () => {
    const devs = await get('api/devices');
    devWrap.replaceChildren(h('table', { class: 'simple' },
      h('tr', {}, h('th', {}, 'Device'), h('th', {}, 'Last seen'), h('th', {}, 'Notify'), h('th', {})),
      devs.map((d) => {
        const name = h('input', { value: d.name || d.platform, style: { maxWidth: '240px' } });
        name.addEventListener('change', () => patch(`api/devices/${d.id}`, { name: name.value }).then(() => toast('Renamed')));
        return h('tr', {},
          h('td', {}, name, h('div', { class: 'hint' }, `${d.platform}${d.ip ? ' · ' + d.ip : ''}${d.this_device ? ' · this device' : ''}`)),
          h('td', {}, h('small', {}, fmtDate(d.last_seen))),
          h('td', {}, switchEl('', d.notify, (v) => patch(`api/devices/${d.id}`, { notify: v }))),
          h('td', { style: { textAlign: 'right', whiteSpace: 'nowrap' } },
            h('button', { class: 'small', onclick: () => post(`api/devices/${d.id}/test`).then(() => toast('Test sent – it appears within a minute while Tolle is open on that device.')) }, 'Test'),
            h('button', {
              class: 'small ghost danger',
              onclick: async () => { if (await confirmDialog(`Forget ${d.name}? It will be signed out.`, 'Forget')) { await del(`api/devices/${d.id}`); drawDevices(); } },
            }, icon('trash', 15))));
      })));
  };

  const perm = 'Notification' in window ? Notification.permission : 'unsupported';
  const permBtn = h('button', {
    class: 'small',
    onclick: async () => {
      const LN = window.Capacitor?.Plugins?.LocalNotifications;
      if (LN) { await LN.requestPermissions(); toast('Permission requested'); return; }
      const r = await Notification.requestPermission(); toast(`Notifications: ${r}`);
    },
  }, 'Allow notifications on this device');

  // Home Assistant
  const vals = {};
  const haUrl = h('input', { value: s['notify.ha_url'], placeholder: 'http://homeassistant.local:8123' });
  const haToken = h('input', { type: 'password', value: s['notify.ha_token'], placeholder: 'Long-lived access token' });
  haUrl.addEventListener('input', () => { vals['notify.ha_url'] = haUrl.value.trim(); });
  haToken.addEventListener('input', () => { vals['notify.ha_token'] = haToken.value.trim(); });
  const svcWrap = h('div', { class: 'grid two' });
  let chosen = new Set(s['notify.ha_services'] || []);
  const loadServices = async () => {
    svcWrap.replaceChildren(h('small', {}, 'Loading…'));
    try {
      const r = await get('api/notifications/ha-services');
      if (!r.services.length) { svcWrap.replaceChildren(h('small', { class: 'muted' }, state.addon ? 'No notify services found in Home Assistant.' : 'Enter your Home Assistant URL and token, save, then refresh.')); return; }
      svcWrap.replaceChildren(...r.services.map((svc) => h('label', { class: 'switch' },
        h('input', { type: 'checkbox', checked: chosen.has(svc), onchange: (e) => { e.target.checked ? chosen.add(svc) : chosen.delete(svc); } }), svc)));
    } catch (e) { svcWrap.replaceChildren(h('small', { class: 'muted' }, e.message)); }
  };

  root.append(
    h('div', { class: 'card' },
      h('h3', {}, 'Devices'),
      h('p', {}, 'Every phone, tablet or browser that signs in is detected automatically. Choose which ones receive notifications. ',
        'Browsers show notifications while Tolle is open (or installed as an app); the mobile apps use native notifications.'),
      h('p', {}, `This device: ${perm === 'granted' ? '✓ notifications allowed' : perm === 'denied' ? '✗ notifications blocked in browser settings' : 'not yet allowed'} `, permBtn),
      h('div', { class: 'field' }, switchEl('Tell me when an AI task finishes while Tolle isn’t on the screen', s['notify.tasks'], (v) => save({ 'notify.tasks': v }))),
      window.tolleDesktop ? h('p', {}, h('button', { class: 'small primary', onclick: () => window.tolleDesktop.connectPhone() }, 'Connect a phone or tablet…')) : null,
      devWrap),
    h('div', { class: 'card' },
      h('h3', {}, 'Home Assistant notifications'),
      h('p', {}, state.addon
        ? 'Running as a Home Assistant add-on – Tolle can use your notify services (e.g. the Companion app on your phone) with no extra setup. Pick which to use:'
        : 'Optional: send notifications through Home Assistant (e.g. the Companion app). Create a long-lived access token in your HA profile.'),
      state.addon ? null : h('div', { class: 'grid two' }, field('Home Assistant URL', haUrl), field('Access token', haToken)),
      svcWrap,
      h('div', { class: 'field', style: { marginTop: '10px' } }, switchEl('Also tell me here when an AI task finishes', s['notify.tasks_ha'], (v) => save({ 'notify.tasks_ha': v }))),
      h('div', { class: 'row', style: { marginTop: '10px' } },
        h('button', { class: 'small', onclick: async () => { await save(vals, 'Saved'); loadServices(); } }, icon('refresh', 15), 'Refresh services'),
        h('button', { class: 'small', onclick: async () => { await save({ ...vals, 'notify.ha_services': [...chosen] }); const r = await post('api/notifications/test'); toast(r.ok ? 'Test sent to all selected devices and services' : r.errors.join('; '), r.ok ? 'info' : 'error'); } }, 'Send test to all'))),
    h('button', { class: 'primary', onclick: () => save({ ...vals, 'notify.ha_services': [...chosen] }) }, 'Save'));
  drawDevices();
  loadServices();
}

// ---------------------------------------------------------------- bible & study
function studyTab(root) {
  const s = state.settings;
  const vals = {};
  const tr = h('select', { onchange: (e) => { vals['bible.translation'] = e.target.value; } },
    [['web', 'World English Bible'], ['webbe', 'WEB British Edition'], ['kjv', 'King James Version'], ['asv', 'ASV'], ['bbe', 'Bible in Basic English'],
      ['bsb', 'Berean Standard Bible'], ['darby', 'Darby'], ['dra', 'Douay-Rheims'], ['oeb-us', 'Open English Bible (US)'], ['oeb-cw', 'Open English Bible (UK)']]
      .map(([k, v]) => h('option', { value: k, selected: k === s['bible.translation'] }, v)));
  const persp = h('input', { value: s['study.perspective'], placeholder: 'e.g. Evangelical Anglican, Baptist, Reformed, Catholic, Pentecostal' });
  persp.addEventListener('input', () => { vals['study.perspective'] = persp.value; });
  const level = segmented(Object.entries(state.levels), s['study.default_level'], (v) => { vals['study.default_level'] = v; });
  root.append(h('div', { class: 'card' },
    field('Bible translation (for reading and for the AI)', tr, 'Public-domain translations from bible-api.com.'),
    field('Your tradition (optional)', persp, 'Helps the AI use familiar language. It will still show other faithful views.'),
    field('Default study depth', level),
    h('button', { class: 'primary', onclick: () => save(vals) }, 'Save')));
}

// ---------------------------------------------------------------- appearance
// Changes show straight away and are saved as you make them.
function appearanceTab(root) {
  const s = state.settings;
  let cur = { mode: s['ui.theme'] || 'auto', accent: s['ui.accent'] || THEME.DEFAULTS.accent, ai: s['ui.ai_colour'] || THEME.DEFAULTS.ai };
  const warn = h('p', { class: 'hint warn', hidden: true }, 'Your main colour and the AI colour look alike, so AI notes are harder to tell apart from your own. Choose colours further apart.');
  let timer = null;
  const pending = {};
  const commit = (key, value) => {
    THEME.applyTheme(cur);
    warn.hidden = !THEME.tooClose(cur.accent, cur.ai);
    pending[key] = value;
    clearTimeout(timer);
    timer = setTimeout(() => {
      const changes = { ...pending };
      for (const k of Object.keys(pending)) delete pending[k];
      put('api/settings', changes).then(() => Object.assign(s, changes)).catch(errToast);
    }, 350);
  };

  const swatches = (list, current, onPick, label) => {
    const wrap = h('div', { class: 'swatches', role: 'radiogroup', 'aria-label': label });
    const custom = h('input', { type: 'color', value: current, 'aria-label': `${label}: your own colour`, title: 'Your own colour' });
    const draw = (value) => {
      const known = list.some(([, , c]) => c === value.toLowerCase());
      wrap.replaceChildren(...list.map(([id, name, c]) => h('button', {
        type: 'button', class: `swatch${c === value.toLowerCase() ? ' on' : ''}`, role: 'radio', 'aria-checked': String(c === value.toLowerCase()),
        title: name, 'aria-label': name, style: { '--c': c }, onclick: () => { onPick(c); draw(c); custom.value = c; },
      })), h('label', { class: `swatch custom${known ? '' : ' on'}`, title: 'Your own colour', style: { '--c': value } }, custom, icon('plus', 14)));
    };
    custom.addEventListener('input', () => { onPick(custom.value); draw(custom.value); });
    draw(current);
    return wrap;
  };

  const mode = segmented([['auto', 'Match device'], ['light', 'Light'], ['dark', 'Dark']], cur.mode, (v) => { cur.mode = v; commit('ui.theme', v); });
  const accent = swatches(THEME.ACCENTS, cur.accent, (c) => { cur.accent = c; commit('ui.accent', c); }, 'Main colour');
  const ai = swatches(THEME.AI_COLOURS, cur.ai, (c) => { cur.ai = c; commit('ui.ai_colour', c); }, 'AI colour');
  warn.hidden = !THEME.tooClose(cur.accent, cur.ai);

  const preview = h('div', { class: 'theme-preview' },
    h('div', { class: 'row' }, h('button', { class: 'primary', type: 'button', tabindex: -1 }, 'Save'), h('span', { class: 'chip' }, 'A chip'),
      h('a', { href: '#/settings?tab=appearance', onclick: (e) => e.preventDefault() }, 'A link')),
    h('div', { class: 'bubble user' }, 'Something you wrote'),
    h('article', { class: 'note ai' }, h('div', { class: 'note-head' }, h('span', { class: 'badge-ai' }, icon('insights', 13), 'AI'), h('span', { class: 'title' }, 'An AI note')),
      h('div', { class: 'prose' }, h('p', {}, 'Anything the AI writes is shown in this colour, so it’s always clear what came from you and what came from the AI.'))));

  root.append(h('div', { class: 'card' },
    field('Light or dark', mode),
    field('Main colour', accent, 'Buttons, links and highlights.'),
    field('AI colour', ai, 'Everything the AI writes. Keep it different from the main colour.'),
    warn,
    h('div', { class: 'row', style: { marginTop: '6px' } },
      h('button', { class: 'small ghost', onclick: () => {
        cur = { ...THEME.DEFAULTS };
        THEME.applyTheme(cur);
        put('api/settings', { 'ui.theme': 'auto', 'ui.accent': THEME.DEFAULTS.accent, 'ui.ai_colour': THEME.DEFAULTS.ai })
          .then(() => { Object.assign(s, { 'ui.theme': 'auto', 'ui.accent': THEME.DEFAULTS.accent, 'ui.ai_colour': THEME.DEFAULTS.ai }); root.replaceChildren(); appearanceTab(root); })
          .catch(errToast);
      } }, 'Back to the original colours'))),
  h('div', { class: 'card' }, h('h3', {}, 'Preview'), preview));
}

// ---------------------------------------------------------------- account
const download = (name, text, type = 'application/json') => saveOrShare(name, new Blob([text], { type }));

async function deviceAccountTab(root) {
  const s = state.settings;
  const name = h('input', { value: s['device.name'] || '', placeholder: 'Your name (optional)' });
  const pass = h('input', { type: 'password', autocomplete: 'new-password', placeholder: 'Password for the backup file' });
  const fileIn = h('input', { type: 'file', hidden: true });        // no "accept": phones block types they don't know, such as .tolle
  fileIn.addEventListener('change', async () => {
    const f = fileIn.files[0];
    if (!f) return;
    try {
      if (!(await confirmDialog('Restore this backup? It replaces everything on this device.', 'Restore'))) return;
      await post('api/device/import', { data: await f.text(), password: pass.value });
      toast('Backup restored. Reloading…');
      setTimeout(() => location.reload(), 700);
    } catch (e) { errToast(e); }
    fileIn.value = '';
  });
  root.append(
    h('div', { class: 'card' },
      h('h3', {}, 'This device'),
      field('Your name', name, 'Shown in the app. Nothing leaves this device.'),
      h('button', { class: 'primary', onclick: () => save({ 'device.name': name.value.trim() }).then(() => { state.me.username = name.value.trim(); }) }, 'Save')),
    h('div', { class: 'card' },
      h('h3', {}, 'Back up and restore'),
      h('p', {}, 'Your studies only exist on this device. Make a backup now and then, and keep it somewhere safe (Files, iCloud Drive, Google Drive…). It is encrypted with the password you choose here.'),
      field('Backup password', pass, 'You need the same password to restore. At least 8 characters.'),
      h('div', { class: 'row' },
        h('button', {
          onclick: async () => {
            try {
              const r = await post('api/device/export', { password: pass.value });
              download(`Tolle-backup-${new Date().toISOString().slice(0, 10)}.tolle`, r.data);
            } catch (e) { errToast(e); }
          },
        }, icon('download', 15), 'Make a backup'),
        h('button', { onclick: () => {
          if (pass.value) { fileIn.click(); return; }
          pass.focus();
          toast('First enter the password you chose for the backup, then tap Restore a backup.', 'error');
        } }, icon('upload', 15), 'Restore a backup'), fileIn)),
    h('div', { class: 'card' },
      h('h3', {}, 'Use a Tolle server instead'),
      h('p', {}, 'Connect this app to Tolle on your computer, Home Assistant or Docker to share your studies across devices. What is stored on this device stays here – make a backup first if you want to keep it.'),
      h('button', { onclick: async () => { if (await confirmDialog('Switch this app to a Tolle server?', 'Switch')) { mode.set('server'); location.hash = '#/'; location.reload(); } } }, 'Connect to a server')));
}

function downloadCard() {
  return h('div', { class: 'card' }, h('h3', {}, 'Download your studies and notes'),
    h('p', { class: 'muted' }, 'Everything in your library – your own notes and the AI notes, with their sources – as Markdown, or ready to print or save as PDF.'),
    h('button', { onclick: () => downloadAll() }, icon('download', 15), 'Download all'));
}

async function accountTab(root) {
  if (mode.device()) { await deviceAccountTab(root); root.append(downloadCard()); return; }
  const me = state.me;
  const old = h('input', { type: 'password', autocomplete: 'current-password' });
  const nw = h('input', { type: 'password', autocomplete: 'new-password' });
  root.append(h('div', { class: 'card' },
    h('h3', {}, `Signed in as ${me.display_name || me.username}${me.is_admin ? ' (administrator)' : ''}`),
    h('p', { class: 'muted' }, `Username: ${me.username}`,
      me.home_assistant ? ' · Opens automatically from Home Assistant' : ''),
    h('h4', {}, me.has_password ? 'Change password' : 'Set a password'),
    me.has_password ? null : h('p', { class: 'hint' },
      'Your account was made through Home Assistant, so it has no password yet. Set one to sign in from the phone apps or another browser.'),
    h('div', { class: 'grid two' }, me.has_password ? field('Current password', old) : null, field('New password', nw, 'At least 8 characters.')),
    h('div', { class: 'row' },
      h('button', {
        class: 'primary',
        onclick: async () => {
          try {
            await post('api/me/password', { old: old.value, new: nw.value });
            toast(me.has_password ? 'Password changed.' : 'Password set.');
            old.value = nw.value = ''; me.has_password = true;
          } catch (e) { errToast(e); }
        },
      }, me.has_password ? 'Change password' : 'Set password'),
      h('button', { onclick: async () => { await post('api/auth/logout').catch(() => {}); token.set(null); location.hash = '#/'; location.reload(); } }, 'Sign out')),
    me.home_assistant ? h('p', { class: 'hint' }, 'Signing out here also stops Home Assistant opening this account automatically, until you sign in again.') : null));
  if (isNative) {
    root.append(h('div', { class: 'card' }, h('h3', {}, 'Server'), h('p', {}, serverUrl()),
      h('div', { class: 'row' },
        h('button', { onclick: () => { setServerUrl(null); token.set(null); location.reload(); } }, 'Change server'),
        h('button', { onclick: async () => { if (await confirmDialog('Use Tolle on this device on its own, without the server?', 'Switch')) { mode.set('device'); location.hash = '#/'; location.reload(); } } }, 'Use this device on its own'))));
  }
  root.append(downloadCard());
}

// ---------------------------------------------------------------- people (administrators)
const ago = (ts) => {
  if (!ts) return 'Never';
  const m = Math.round((Date.now() / 1000 - ts) / 60);
  if (m < 2) return 'Just now';
  if (m < 60) return `${m} min ago`;
  if (m < 1440) return `${Math.round(m / 60)} h ago`;
  if (m < 1440 * 30) return `${Math.round(m / 1440)} days ago`;
  return fmtDay(ts);
};

// Shows a password once, with a copy button – it can't be seen again afterwards.
async function showPassword(title, username, password) {
  const box = h('code', { class: 'temp-password' }, password);
  await modal(title, h('div', {},
    h('p', {}, `Give these details to ${username}. They'll be asked to choose their own password the first time they sign in.`),
    h('p', {}, 'Username: ', h('strong', {}, username)),
    h('p', {}, 'Temporary password: ', box),
    h('p', { class: 'hint' }, 'This password is shown only now.')), [
    { label: 'Copy', onclick: () => { navigator.clipboard?.writeText(`Username: ${username}\nPassword: ${password}`).then(() => toast('Copied.'), () => {}); return false; } },
    { label: 'Done', class: 'primary' },
  ]);
}

async function peopleTab(root) {
  const list = h('div', { class: 'people' });
  const auto = h('div');
  const draw = async () => {
    let data;
    try { data = await get('api/users'); } catch (e) { list.replaceChildren(h('p', {}, e.message)); return; }
    auto.replaceChildren(...(data.addon ? [h('div', { class: 'card' },
      h('h3', {}, 'Home Assistant'),
      switchEl('Give everyone in Home Assistant their own account automatically', data.ha_auto_accounts, async (on) => {
        try { await put('api/users/settings', { ha_auto_accounts: on }); toast(on ? 'New Home Assistant users will get their own account.' : 'Only people you add can use Tolle.'); } catch (e) { errToast(e); }
      }),
      h('p', { class: 'hint' }, 'When this is on, anyone who opens Tolle from the Home Assistant sidebar gets a private account and is signed in straight away. When it is off, they need an account you have made for them.'))] : []));
    list.replaceChildren(...data.users.map((u) => personRow(u, draw)));
  };
  root.append(
    auto,
    h('div', { class: 'card' },
      h('div', { class: 'row', style: { justifyContent: 'space-between', alignItems: 'center' } },
        h('h3', { style: { margin: 0 } }, 'People'),
        h('button', { class: 'primary', onclick: () => addPerson(draw) }, icon('plus', 15), 'Add person')),
      h('p', { class: 'muted' }, 'Everyone has their own private, encrypted studies, notes, settings and reading history. Add people here to give them access from outside Home Assistant – on the phone apps or in a browser.'),
      list));
  draw();
}

function personRow(u, redraw) {
  const badges = [
    u.you ? 'You' : null,
    u.is_admin ? 'Administrator' : null,
    u.home_assistant ? 'Home Assistant' : null,
    u.disabled ? 'Switched off' : null,
    u.must_change_password ? 'Temporary password' : null,
    !u.has_password ? 'No password' : null,
  ].filter(Boolean);
  const act = async (fn, ok) => { try { await fn(); if (ok) toast(ok); redraw(); } catch (e) { errToast(e); } };
  const menu = h('div', { class: 'row person-actions' },
    h('button', {
      class: 'small',
      onclick: async () => {
        const n = h('input', { value: u.display_name || '' , placeholder: u.username });
        const r = await modal(`Rename ${u.username}`, field('Display name', n, 'Shown in the app. The username stays the same.'),
          [{ label: 'Cancel' }, { label: 'Save', class: 'primary', returns: true, onclick: () => ({ v: n.value }) }]);
        if (r) act(() => patch(`api/users/${u.id}`, { display_name: r.v }), 'Saved.');
      },
    }, 'Rename'),
    h('button', {
      class: 'small',
      onclick: async () => {
        if (!(await confirmDialog(`Make a new temporary password for ${u.username}? They will be signed out everywhere.`, 'Reset password'))) return;
        try { const r = await post(`api/users/${u.id}/password`, {}); await showPassword('New temporary password', u.username, r.password); redraw(); } catch (e) { errToast(e); }
      },
    }, 'Reset password'),
    u.you ? null : h('button', {
      class: 'small',
      onclick: () => act(() => patch(`api/users/${u.id}`, { is_admin: !u.is_admin }), u.is_admin ? `${u.username} is no longer an administrator.` : `${u.username} is now an administrator.`),
    }, u.is_admin ? 'Remove administrator' : 'Make administrator'),
    u.you ? null : h('button', {
      class: 'small',
      onclick: async () => {
        if (!u.disabled && !(await confirmDialog(`Switch off ${u.username}'s account? They'll be signed out and can't sign in until you switch it back on. Nothing is deleted.`, 'Switch off'))) return;
        act(() => patch(`api/users/${u.id}`, { disabled: !u.disabled }), u.disabled ? 'Switched on.' : 'Switched off.');
      },
    }, u.disabled ? 'Switch on' : 'Switch off'),
    u.home_assistant ? h('button', {
      class: 'small',
      onclick: async () => {
        if (await confirmDialog(`Stop Home Assistant opening ${u.username}'s account automatically? They can still sign in with a password.`, 'Disconnect'))
          act(() => del(`api/users/${u.id}/home-assistant`), 'Disconnected from Home Assistant.');
      },
    }, 'Disconnect Home Assistant') : null,
    u.you ? null : h('button', {
      class: 'small ghost danger',
      onclick: async () => {
        if (await confirmDialog(`Delete ${u.username} and ALL their studies, notes and settings? This can't be undone.`, 'Delete'))
          act(() => del(`api/users/${u.id}`), `${u.username} deleted.`);
      },
    }, 'Delete'));
  return h('div', { class: `person${u.disabled ? ' off' : ''}` },
    h('div', { class: 'person-head' },
      h('div', {},
        h('strong', {}, u.display_name || u.username),
        u.display_name ? h('small', { class: 'muted' }, ` @${u.username}`) : null),
      h('div', { class: 'person-badges' }, badges.map((b) => h('span', { class: 'chip' }, b)))),
    h('p', { class: 'muted person-meta' },
      `Last active: ${ago(u.last_seen)}. Signed in on ${u.devices} ${u.devices === 1 ? 'device' : 'devices'}. Joined ${fmtDay(u.created_at)}.`),
    menu);
}

async function addPerson(done) {
  const u = h('input', { autocapitalize: 'none', autocomplete: 'off' });
  const n = h('input');
  const p = h('input', { type: 'password', autocomplete: 'new-password' });
  const admin = switchEl('Administrator – can manage people and server settings', false);
  const r = await modal('Add person', h('div', {},
    field('Username', u, 'What they type to sign in.'), field('Display name', n, 'Optional.'),
    field('Password', p, 'Optional. Leave empty and Tolle makes a temporary one for you to pass on.'), admin), [
    { label: 'Cancel' },
    {
      label: 'Add person', class: 'primary', returns: true,
      onclick: async () => {
        try {
          return await post('api/users', { username: u.value.trim(), display_name: n.value.trim(), password: p.value || null, is_admin: admin.input.checked });
        } catch (e) { errToast(e); return false; }
      },
    },
  ]);
  if (!r) return;
  if (r.password) await showPassword('Account created', r.username, r.password);
  else toast(`${r.username} can now sign in.`);
  done();
}

// ---------------------------------------------------------------- about
async function aboutTab(root) {
  const st = await get('api/auth/status');
  if (mode.device()) {
    root.append(h('div', { class: 'card' },
      h('h3', {}, `Tolle ${st.version}`),
      h('p', {}, 'Running on this device on its own – no server.'),
      h('h3', { style: { marginTop: '16px' } }, 'How your data is protected'),
      h('ul', {},
        h('li', {}, 'Notes, uploads, AI output, reflections, reading history, settings and API keys are encrypted on this device (AES-256-GCM).'),
        h('li', {}, 'The key is kept in the app’s private storage, and the operating system encrypts the device itself when it has a passcode.'),
        h('li', {}, 'Nothing is sent anywhere except: Bible text and study sites the AI reads, and your prompt to the AI you chose (none at all with an on-device model).'),
        h('li', {}, 'Backups (Settings → Account) are encrypted with a password you choose.'))));
    return;
  }
  root.append(h('div', { class: 'card' },
    h('h3', {}, `Tolle ${st.version}`),
    h('p', {}, st.addon ? 'Running as a Home Assistant add-on.' : isNative ? `Mobile app connected to ${serverUrl()}.` : 'Running as a standalone server (Docker).'),
    state.me.data_dir ? h('p', {}, `Everything is stored in ${state.me.data_dir}`,
      st.addon ? (state.me.data_persistent ? ' – kept through restarts and updates, and included in Home Assistant backups.' : ' – WARNING: this is inside the container and will be lost when the add-on updates.') : '.') : null,
    h('h3', { style: { marginTop: '16px' } }, 'How your data is protected'),
    h('ul', {},
      h('li', {}, 'All notes, uploads, AI output, reflections, reading history, settings and API keys are encrypted at rest (AES with HMAC, Fernet).'),
      h('li', {}, 'Passwords are hashed with scrypt; only a hash of each sign-in token is stored.'),
      h('li', {}, 'Use HTTPS (Home Assistant Ingress, a reverse proxy, or the built-in TLS option) so data is also encrypted in transit.'),
      h('li', {}, 'Back up the data folder including secret.key – without that key the data cannot be read.')),
    h('p', { class: 'muted' }, `OCR: ${state.ocr.tesseract ? 'available' : 'not installed'} · PDF page rendering: ${state.ocr.pdf_render ? 'available' : 'not installed'}`)));
}
