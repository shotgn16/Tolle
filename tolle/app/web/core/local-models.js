// AI models that run inside the Tolle phone and tablet apps, fully offline once downloaded:
//   .gguf      llama.cpp – the kind PocketPal uses
//   .litertlm  Google's LiteRT-LM – the kind Google AI Edge Gallery uses
//
// The native side is mobile/plugins/local-ai. This file finds models on Hugging Face, hands downloads to
// the phone, writes prompts in each model's own chat format, and runs them. In a web browser none of this
// is available and core/ondevice.js uses WebLLM instead.
import { request } from './local/http.js';

const plugin = () => (window.Capacitor?.isNativePlatform?.() ? window.Capacitor?.Plugins?.LocalAI : null);
const store = {
  get: (k) => { try { return localStorage.getItem(k); } catch { return null; } },
  set: (k, v) => { try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, v); } catch { /* private mode */ } },
};

export const available = () => !!plugin();
/** Models with these file names run in the phone's own engines; anything else is a WebLLM model. */
export const isLocal = (id) => /\.(gguf|litertlm)$/i.test(id || '');
export const label = (id) => (id || '').replace(/\.(gguf|litertlm)$/i, '');

// ---------------------------------------------------------------- choices kept on this device
// Which model to use, and how to run it, depend on the phone – so they aren't shared through a server.
const DEFAULTS = { context: 0, accelerator: 'auto', threads: 0, wifiOnly: true };
export function options() {
  try { return { ...DEFAULTS, ...JSON.parse(store.get('tolle.localai') || '{}') }; } catch { return { ...DEFAULTS }; }
}
export function setOptions(values) { store.set('tolle.localai', JSON.stringify({ ...options(), ...values })); }
export const chosen = () => store.get('tolle.ondevice.model') || '';
export const choose = (id) => store.set('tolle.ondevice.model', id || null);

let about = null;
export async function deviceInfo(refresh = false) {
  if (!plugin()) return null;
  if (!about || refresh) about = plugin().info();
  return about;
}
const GB = 1024 ** 3;
/** Tokens of memory for a conversation: the setting, or a size that suits this phone. */
export async function contextSize() {
  const set = parseInt(options().context, 10);
  if (set) return set;
  const info = await deviceInfo();
  return info && info.memory > 6.6 * GB ? 8192 : 4096;
}

export async function setToken(token) { await plugin().setToken({ token }); about = null; }

// ---------------------------------------------------------------- on this device
export async function installed() {
  if (!plugin()) return [];
  const { models } = await plugin().list();
  return models.sort((a, b) => a.name.localeCompare(b.name));
}
export const remove = (id) => plugin().remove({ id });
export const importFile = () => plugin().importModel();

/** Will it run here? good | tight | big. Android and iOS both need to keep some memory for themselves. */
export function fit(size, info) {
  if (!info?.memory || !size) return 'good';
  const share = size / info.memory;
  return share <= 0.41 ? 'good' : share <= 0.6 ? 'tight' : 'big';
}

// ---------------------------------------------------------------- Hugging Face
const HF = 'https://huggingface.co';
const NOT_CHAT = /embed|rerank|whisper|parakeet|kokoro|tts|asr|phonon|speech|functiongemma|diffusion|ocr|reward|guard/i;
// Builds of a .litertlm file that only work on one brand of chip, or only in a web browser.
const ONE_CHIP = /web|npu|uncompiled|qualcomm|qcs|sm\d{4}|mediatek|mt\d{4}|tensor|intel|exynos|aot/i;

async function hf(path, params) {
  const r = await request({ url: `${HF}/api/${path}`, params, timeout: 25000 });
  if (r.status === 404) throw new Error('This model is no longer on Hugging Face.');
  if (r.status !== 200) throw new Error(r.status === 429 ? 'Hugging Face is busy. Wait a minute and try again.' : `Hugging Face answered with an error (${r.status}).`);
  return r.data;
}

/** Search Hugging Face for models of one kind (gguf | litertlm). */
export async function search(kind, text) {
  const found = await hf('models', { filter: kind === 'gguf' ? 'gguf' : 'litert-lm', search: text || null, sort: 'downloads', direction: -1, limit: 40 });
  const tasks = ['text-generation', 'image-text-to-text', 'any-to-any', undefined, null, ''];
  return found.filter((m) => !NOT_CHAT.test(m.id) && tasks.includes(m.pipeline_tag) && (kind === 'gguf' || !/gguf|coreai|mlx/i.test(m.id)))
    .map((m) => ({ repo: m.id, name: m.id.split('/').pop(), by: m.id.split('/')[0], downloads: m.downloads || 0,
      licence: (m.tags || []).find((t) => t.startsWith('license:'))?.slice(8) || '' }));
}

export const quant = (file) => (file.match(/(?:^|[-_.])((?:UD-)?(?:I?Q\d+(?:_[A-Z0-9]+)*|BF16|F16|F32|TQ\d_\d))\.gguf$/i) || [])[1]?.toUpperCase() || '';

/** The files of a model that this app can run, smallest first, with the best choice marked. */
export async function files(repo, kind, platform) {
  const [tree, info] = await Promise.all([hf(`models/${repo}/tree/main`, { recursive: 'true' }), hf(`models/${repo}`).catch(() => ({}))]);
  const usable = tree.filter((f) => f.type !== 'directory' && f.path.toLowerCase().endsWith(kind === 'gguf' ? '.gguf' : '.litertlm'))
    .filter((f) => (kind === 'gguf'
      ? !/mmproj|imatrix|-of-\d{5}|(^|[/_-])(mtp|draft|dflash|eagle)[-_.]/i.test(f.path)
      : !ONE_CHIP.test(f.path.split('/').pop())))
    .map((f) => ({ repo, file: f.path, size: f.lfs?.size || f.size, sha256: f.lfs?.oid || '', quant: quant(f.path) }))
    .sort((a, b) => a.size - b.size);
  const order = kind === 'gguf' ? (platform === 'ios' ? ['Q4_K_M', 'Q4_0', 'Q4_K_S'] : ['Q4_0', 'Q4_K_M', 'Q4_K_S']) : [];
  const best = order.map((q) => usable.find((f) => f.quant === q)).find(Boolean)
    || usable.find((f) => kind !== 'gguf' && !/-gpu|-vl/i.test(f.file)) || usable.find((f) => /Q4/.test(f.quant)) || usable[0];
  if (best) best.best = true;
  return { files: usable, gated: !!info.gated, licence: info.cardData?.license || '' };
}

export const fileId = (path) => path.split('/').pop().replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^[^A-Za-z0-9]+/, '')
  .replace(/\.(gguf|litertlm)$/i, (x) => x.toLowerCase());

/** Start a download. The phone carries on with it when Tolle is closed, and checks the file at the end. */
export async function download({ repo, file, size, sha256, name, thinking }) {
  const model = { id: fileId(file), name: name || label(fileId(file)), repo, size: size || 0, sha256: sha256 || '', thinking: !!thinking,
    url: `${HF}/${repo}/resolve/main/${file.split('/').map(encodeURIComponent).join('/')}?download=true` };
  await plugin().download({ model, wifiOnly: options().wifiOnly });
  return model.id;
}

/** A suggested model: use the file's current size and checksum, or the known ones if Hugging Face can't say. */
export async function downloadSuggested(m, platform) {
  const f = m.file || m[platform] || m.android;
  let now = null;
  try { now = (await hf(`models/${f.repo}/tree/main`)).find((x) => x.path === f.file); } catch { /* use what we know */ }
  return download({ ...f, name: m.name, thinking: m.thinking, ...(now ? { size: now.lfs?.size || now.size, sha256: now.lfs?.oid || '' } : {}) });
}

// ---------------------------------------------------------------- prompts for GGUF models
/** Writes the conversation in the model's own chat format (the template inside the GGUF file). */
export async function renderPrompt(info, messages, thinking) {
  const { Template } = await import('../vendor/jinja/jinja.js');
  const template = info.template
    || "{% for m in messages %}<|im_start|>{{ m.role }}\n{{ m.content }}<|im_end|>\n{% endfor %}<|im_start|>assistant\n";
  const render = (msgs) => new Template(template).render({ messages: msgs, add_generation_prompt: true, enable_thinking: !!thinking,
    bos_token: info.bos || '', eos_token: info.eos || '' });
  try { return render(messages); } catch (first) {
    // Some models (Gemma 2, for example) have no separate instructions: put them in the first message.
    const system = messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n\n');
    const rest = messages.filter((m) => m.role !== 'system').map((m) => ({ ...m }));
    if (system && rest.length) {
      rest[0].content = `${system}\n\n${rest[0].content}`;
      try { return render(rest); } catch { /* report the first problem */ }
    }
    console.error(first);
    throw new Error('Tolle can’t read this model’s chat format. Please choose another model.');
  }
}

const THINK = [['<think>', '</think>'], ['<|channel>thought', '<channel|>'], ['[THINK]', '[/THINK]'],
  ['<|channel|>analysis<|message|>', '<|end|>']];
/** Splits what a model wrote into its reasoning and its answer. `prompt` may already have opened the reasoning. */
export function splitThinking(raw, prompt = '') {
  let text = raw;
  const thoughts = [];
  for (const [open, close] of THINK) {
    if (prompt.trimEnd().endsWith(open)) text = open + text;
    for (;;) {
      const a = text.indexOf(open);
      if (a < 0) break;
      const b = text.indexOf(close, a + open.length);
      thoughts.push(text.slice(a + open.length, b < 0 ? undefined : b).trim());
      text = text.slice(0, a) + (b < 0 ? '' : text.slice(b + close.length));
    }
  }
  text = text.replace(/<\|start\|>assistant|<\|channel\|>(final|commentary)|<\|message\|>/g, '')
    .replace(/<\|(im_end|end|eot_id|end_of_text|endoftext|return|user|assistant)\|>|<turn\|>|<end_of_turn>/g, '').trim();
  return { text, thinking: thoughts.filter(Boolean).join('\n') };
}

/** Make a request fit in `room` characters by shortening its longest part – the study sites, not the question. */
export function fitMessages(messages, room) {
  const out = messages.map((m) => ({ ...m }));
  const total = () => out.reduce((n, m) => n + m.content.length, 0);
  while (total() > room) {
    const longest = out.reduce((a, b) => (b.content.length > a.content.length ? b : a));
    const over = total() - room + 30;
    const c = longest.content;
    if (c.length < 400) break;
    const end = c.indexOf('</SOURCES>');
    const start = Math.max(0, c.indexOf('<SOURCES>'));
    if (end > start + over + 200) longest.content = `${c.slice(0, end - over)}\n[…shortened]\n${c.slice(end)}`;
    else {
      const keep = Math.max(300, c.length - over);
      longest.content = `${c.slice(0, Math.floor(keep * 0.4))}\n[…shortened]\n${c.slice(-Math.floor(keep * 0.6))}`;
    }
    if (longest.content.length >= c.length) break;
  }
  return out;
}

// ---------------------------------------------------------------- running a model
let listening = null;
let nextRequest = 1;
const watchers = new Map();
let idle = null;

async function listen() {
  if (!listening) listening = plugin().addListener('text', (e) => watchers.get(e.request)?.(e));
  return listening;
}

/** Load a model (or keep it, if it is loaded already). */
export async function load(id) {
  if (!plugin()) throw new Error(`${label(id)} is on your phone, and can only run in the Tolle app there. Choose another model for this device in Settings → AI.`);
  clearTimeout(idle);
  const o = options();
  return plugin().loadModel({ id, contextSize: await contextSize(), accelerator: o.accelerator, threads: parseInt(o.threads, 10) || 0 });
}

export const stop = () => plugin()?.stop();
export const unload = () => plugin()?.unload();

/**
 * One answer. onText(everything so far) may return false to stop it early.
 * -> { text, thinking, reason: stop | length | cancelled, tokens, promptTokens, promptMs, writeMs, backend }
 */
export async function generate(id, messages, { thinking = false, maxTokens = 2048, temperature = 0.6, repeatPenalty = 1.1, onText = () => {} } = {}) {
  const info = await load(id);
  await listen();
  const max = Math.min(maxTokens, Math.floor(info.contextSize / 2));
  let room = (info.contextSize - max - 64) * 3;     // about 3 characters to a token, allowing for names and Greek
  for (let attempt = 1; ; attempt += 1) {
    const msgs = fitMessages(messages, room);
    const prompt = /\.gguf$/i.test(id) ? await renderPrompt(info, msgs, thinking) : '';
    const number = nextRequest++;
    let raw = '';
    let thought = '';
    let stopping = false;
    watchers.set(number, (e) => {
      raw += e.text || '';
      thought += e.thinking || '';
      if (!stopping && onText(raw, thought) === false) { stopping = true; plugin().stop(); }
    });
    try {
      const r = await plugin().generate({ request: number, prompt, messages: prompt ? [] : msgs, thinking, maxTokens: max, temperature, repeatPenalty, topK: 40, topP: 0.95 });
      const split = splitThinking(r.text, prompt);
      return { ...r, text: split.text, thinking: [r.thinking, split.thinking].filter(Boolean).join('\n').trim(), backend: info.backend };
    } catch (e) {
      if (!/prompt_too_long/.test(e.message) || attempt > 3) {
        throw /prompt_too_long/.test(e.message) ? new Error('This request is too long for the model. Choose a larger conversation memory in AI models → How models run, or a lower depth.') : e;
      }
      room = Math.floor(room * 0.6);
    } finally {
      watchers.delete(number);
      clearTimeout(idle);
      idle = setTimeout(() => { if (!watchers.size) unload(); }, 5 * 60 * 1000);   // give the memory back when it's not in use
    }
  }
}
