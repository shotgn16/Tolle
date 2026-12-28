// On-device AI: runs a job's messages on the device you are using and returns the answer.
//
//   phone and tablet apps   GGUF and Google AI Edge models, in the app's own engines (core/local-models.js)
//   web browsers            WebLLM (WebGPU). The model downloads once and is cached by the browser.
//                           The library ships with the app (vendor/web-llm), so nothing loads from a CDN.
import * as local from './local-models.js';

let engine = null;
let loaded = null;
let webllm = null;

export function webgpuAvailable() { return !!navigator.gpu; }

async function lib() {
  if (!webllm) webllm = await import('../vendor/web-llm/web-llm.js');
  return webllm;
}

// Inside the phone/tablet apps the browser Cache API isn't always kept, so models go in IndexedDB.
function appConfig(w) {
  const native = !!window.Capacitor?.isNativePlatform?.();
  const backend = native || !('caches' in window) ? 'indexeddb' : 'cache';
  return { ...w.prebuiltAppConfig, cacheBackend: backend, useIndexedDBCache: backend === 'indexeddb' };
}

/** Every chat model the browser engine can run, smallest first: { id, memory (MB), downloaded } */
export async function browserModels() {
  const w = await lib();
  const cfg = appConfig(w);
  const chat = cfg.model_list.filter((m) => m.model_type === undefined || m.model_type === w.ModelType?.LLM)
    .filter((m) => /-(q4f16|q4f32)_1-MLC(-1k)?$/.test(m.model_id) && !/embed|coder|math|vision|-1k$/i.test(m.model_id));
  const out = await Promise.all(chat.map(async (m) => ({ id: m.model_id, memory: Math.round(m.vram_required_MB || 0),
    downloaded: await w.hasModelInCache(m.model_id, cfg).catch(() => false) })));
  return out.sort((a, b) => a.memory - b.memory);
}

export async function removeBrowserModel(id) {
  const w = await lib();
  if (loaded === id && engine) { await engine.unload(); loaded = null; }
  await w.deleteModelAllInfoInCache(id, appConfig(w));
}

/** Get a model ready to use on this device (downloads browser models; the phone's own must be there already). */
export async function ensureModel(model, onProgress = () => {}) {
  if (local.isLocal(model)) {
    onProgress(`Starting ${local.label(model)}…`);
    return local.load(model);
  }
  if (!webgpuAvailable()) {
    throw new Error(local.available()
      ? 'No AI model is ready on this device yet. Download one in Settings → AI → AI models.'
      : 'On-device AI needs WebGPU (Chrome/Edge 113+, Safari 18+) or the Tolle app on your phone. '
        + 'Choose another AI provider in Settings, or open Tolle in a supported browser.');
  }
  const w = await lib();
  const progress = (r) => onProgress(`Loading ${model}: ${r.text || ''}`);
  if (!engine) {
    engine = await w.CreateMLCEngine(model, { initProgressCallback: progress, appConfig: appConfig(w) });
  } else if (loaded !== model) {
    engine.setInitProgressCallback(progress);
    await engine.reload(model);
  }
  loaded = model;
  return engine;
}

// ---------------------------------------------------------------- one answer from either engine
async function generateLocal(model, messages, thinking, maxTokens, job, onProgress) {
  let looped = false;
  let checked = 0;
  onProgress(`Reading your request on this device with ${local.label(model)}…`);
  const r = await local.generate(model, messages, {
    thinking, maxTokens, temperature: job.temperature ?? 0.6, repeatPenalty: job.repeat_penalty ?? 1.1,
    onText: (text, thought) => {
      const n = text.length + (thought || '').length;
      onProgress(text.length || !thought ? `Writing on this device… ${n} characters` : `Thinking on this device… ${n} characters`);
      if (text.length - checked < 200) return true;
      checked = text.length;
      if (looping(text)) { looped = true; return false; }   // stuck repeating a phrase
      return true;
    },
  });
  if (r.reason === 'cancelled' && !looped && !r.text) throw new Error('The model was stopped before it finished.');
  return { text: r.text, thinking: r.thinking, truncated: r.reason === 'length', looped };
}

async function generateBrowser(e, model, messages, thinking, maxTokens, job, onProgress) {
  const req = { messages, temperature: job.temperature ?? 0.6, stream: true, frequency_penalty: 0.4, presence_penalty: 0.2, max_tokens: maxTokens };
  if (/qwen3/i.test(model)) req.extra_body = { enable_thinking: !!thinking };
  const stream = await e.chat.completions.create(req);
  let text = '';
  let n = 0;
  let reason = '';
  let looped = false;
  for await (const chunk of stream) {
    text += chunk.choices?.[0]?.delta?.content || '';
    reason = chunk.choices?.[0]?.finish_reason || reason;
    if (++n % 40 === 0) {
      onProgress(`Writing on this device… ${text.length} characters`);
      if (looping(text)) { e.interruptGenerate(); looped = true; break; } // stuck repeating a phrase
    }
  }
  const split = local.splitThinking(text);
  return { ...split, truncated: reason === 'length', looped };
}

/** The model for this device: the one a job names, unless that is only the shared default and this device has its own. */
export function modelFor(job) {
  const mine = local.chosen();
  if (!mine) return job.model;
  if (local.isLocal(mine) && !local.available()) return job.model;
  const named = job.model || '';
  // A phone model named by another device can't run here either.
  return !named || job.default_model || (local.isLocal(named) && !local.available()) ? mine : named;
}

export async function runOnDevice(job, onProgress = () => {}) {
  const { messages, thinking } = job;
  const model = modelFor(job);
  const maxTokens = Math.min(4096, Math.max(256, parseInt(job.max_tokens, 10) || 3000));   // small models: a few thousand tokens of memory
  const rounds = Number.isInteger(job.auto_continue) ? job.auto_continue : 2;
  const e = await ensureModel(model, onProgress);
  const generate = (msgs, think) => (local.isLocal(model)
    ? generateLocal(model, msgs, think, maxTokens, job, onProgress)
    : generateBrowser(e, model, msgs, think, maxTokens, job, onProgress));
  if (!local.isLocal(model)) onProgress(`Writing on this device with ${model}…`);
  let first = await generate(messages, thinking);
  // Small models sometimes think until they run out of room and never answer: ask again without thinking.
  if (!first.text && thinking) first = { ...await generate(messages, false), thinking: first.thinking };
  let { text } = first;
  let truncated = first.truncated && !first.looped;
  if (truncated && rounds > 0) {
    // Small on-device models have little memory, so continuing sends only the end of the answer so far.
    const { CONTINUE_PROMPT, joinContinuation } = await import('./local/ai.js');
    const system = messages.find((m) => m.role === 'system');
    for (let n = 1; truncated && n <= rounds; n += 1) {
      onProgress(`The answer is long – continuing (${n})…`);
      const ask = [...(system ? [system] : []), { role: 'user', content:
        `This is the end of an answer you were writing:\n<ANSWER_SO_FAR>\n${text.slice(-2000)}\n</ANSWER_SO_FAR>\n\n${CONTINUE_PROMPT}` }];
      const more = await generate(ask, false);
      const before = text;
      text = joinContinuation(text, more.text);
      truncated = more.truncated && !more.looped && text !== before;
    }
  }
  if (truncated) text += '\n\n*This answer reached the length limit. Raise “Longest answer” in Settings → AI, choose a lower depth, or ask for less at once.*';
  return { text, thinking: first.thinking, model: local.isLocal(model) ? local.label(model) : model };
}

// Same idea as the server's check: the end of the text is one phrase repeated over and over.
function looping(text) {
  const tail = text.slice(-1500);
  const m = tail.match(/(.{12,200}?)(?:[\s—–\-,;.:*]*\1){4,}[\s\S]{0,300}$/s);
  return !!m && (m[1].match(/[A-Za-z]/g) || []).length >= 8;
}
