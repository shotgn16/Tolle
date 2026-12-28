// The "AI models" screen and on-device answers, in headless Chromium with a stand-in for the phone's native
// plugin (mobile/plugins/local-ai) and for Hugging Face. No network and no real model needed.
//
//   node tests/device/models.mjs [screenshot-dir]
import { createRequire } from 'node:module';
import { readFileSync, existsSync, mkdirSync } from 'node:fs';
import { extname, join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const WEB = resolve(dirname(fileURLToPath(import.meta.url)), '../../tolle/app/web');
const SHOTS = process.argv[2];
if (SHOTS) mkdirSync(SHOTS, { recursive: true });
const ORIGIN = 'https://tolle.test';
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.webmanifest': 'application/manifest+json' };
let failures = 0;
const ok = (cond, msg) => { console.log(`${cond ? '  ✓' : '  ✗'} ${msg}`); if (!cond) failures += 1; };

// Runs in the page before the app: pretends to be the Android app with the native plugin.
function fakePhone() {
  const GB = 1024 ** 3;
  const T = (window.__phone = { downloads: [], loads: [], prompts: [], models: JSON.parse(localStorage.getItem('fake.models') || '[]'), http: [], online: true, token: false, listeners: [], stopped: 0 });
  const save = () => localStorage.setItem('fake.models', JSON.stringify(T.models));
  const lfs = (path, size) => ({ type: 'file', path, size, lfs: { oid: 'live-' + path, size } });
  const QWEN = "{% for m in messages %}<|im_start|>{{ m.role }}\n{{ m.content }}<|im_end|>\n{% endfor %}<|im_start|>assistant\n{% if enable_thinking %}<think>\n{% else %}<think>\n\n</think>\n\n{% endif %}";
  const LocalAI = {
    info: async () => ({ platform: 'android', memory: 8 * GB, free: 60e9, gguf: true, litertlm: true, threads: 4, token: T.token }),
    setToken: async ({ token }) => { T.token = !!token; },
    list: async () => {
      for (const m of T.models) if (m.state === 'downloading') { m.received = Math.min(m.size, m.received + m.size * 0.4); if (m.received >= m.size) m.state = 'checking'; } else if (m.state === 'checking') m.state = 'ready';
      save();
      return { models: structuredClone(T.models), free: 60e9 };
    },
    download: async ({ model, wifiOnly }) => { T.downloads.push({ ...model, wifiOnly }); T.models = T.models.filter((m) => m.id !== model.id); T.models.push({ ...model, state: 'downloading', received: 0 }); save(); },
    remove: async ({ id }) => { T.models = T.models.filter((m) => m.id !== id); save(); },
    importModel: async () => { T.models.push({ id: 'my-model.gguf', name: 'my-model', size: 9e8, state: 'ready', imported: true }); save(); return { id: 'my-model.gguf' }; },
    loadModel: async (o) => { T.loads.push(o); if (!T.models.some((m) => m.id === o.id && m.state === 'ready')) throw new Error("This model isn't on this device."); return { backend: 'CPU', contextSize: o.contextSize, template: /gguf$/.test(o.id) ? QWEN : '', bos: '', eos: '<|im_end|>' }; },
    generate: async (o) => {
      T.prompts.push(o);
      const all = o.prompt || JSON.stringify(o.messages);
      const say = (text, thinking = '') => T.listeners.forEach((l) => l({ request: o.request, text, thinking }));
      const done = (text, reason = 'stop', thinking = '') => ({ text, thinking, reason, tokens: 40, promptTokens: 10, promptMs: 100, writeMs: 2000 });
      if (T.tooLong > 0) { T.tooLong -= 1; throw new Error('prompt_too_long'); }
      if (all.includes('LOOPTASK')) {
        const before = T.stopped; let t = '## Overview\nGood start.\n';
        say(t);
        for (let i = 0; i < 400 && T.stopped === before; i += 1) { const s = 'the first verse of the first Gospel, '; t += s; say(s); await new Promise((r) => setTimeout(r, 1)); }
        return done(t, T.stopped > before ? 'cancelled' : 'length');
      }
      if (all.includes('ANSWER_SO_FAR')) return done('</think>and it finishes here.'.replace('</think>', ''), 'stop');
      if (all.includes('LONGTASK')) return done('## Overview\nThis part stops', 'length');
      if (/<think>\n$/.test(o.prompt)) { say('Let me consider'); return done('Let me consider the psalm.\n</think>\n\nThe Lord is a shepherd.'); }
      if (o.thinking) return done('An answer.', 'stop', 'A thought.');
      say('Psalm 23 '); say('is about trust.');
      return done('Psalm 23 is about trust.<|im_end|>');
    },
    stop: async () => { T.stopped += 1; },
    unload: async () => {},
    addListener: (name, fn) => { if (name === 'text') T.listeners.push(fn); return { remove: async () => {} }; },
  };
  const CapacitorHttp = {
    request: async ({ url }) => {
      T.http.push(url);
      if (!T.online) throw new Error('Unable to resolve host');
      const u = new URL(url);
      const json = (d) => ({ status: 200, data: JSON.stringify(d), headers: {} });
      if (u.hostname === 'huggingface.co') {
        if (u.pathname === '/api/models') {
          return json(u.searchParams.get('filter') === 'gguf'
            ? [{ id: 'unsloth/Qwen3.5-2B-GGUF', downloads: 1577049, pipeline_tag: 'image-text-to-text', tags: ['gguf', 'license:apache-2.0'] }, { id: 'x/bge-reranker-GGUF', downloads: 9, tags: [] }]
            : [{ id: 'litert-community/gemma-4-E2B-it-litert-lm', downloads: 2270432, tags: ['license:apache-2.0'] }, { id: 'litert-community/embeddinggemma-2-740m-litert-lm', downloads: 5, tags: [] }, { id: 'litert-community/Kokoro-82M', downloads: 5, tags: [] }]);
        }
        if (/gemma-4-E2B-it-litert-lm\/tree/.test(u.pathname)) {
          return json([{ type: 'file', path: 'README.md', size: 9 }, lfs('gemma-4-E2B-it-gpu.litertlm', 2340870772), lfs('gemma-4-E2B-it-web.litertlm', 2008432640), lfs('gemma-4-E2B-it-web.task', 2003697664),
            lfs('gemma-4-E2B-it.litertlm', 2588147712), lfs('gemma-4-E2B-it_Google_Tensor_G5.litertlm', 3206299658), lfs('gemma-4-E2B-it_NPU_Uncompiled.litertlm', 2614578293), lfs('gemma-4-E2B-it_Qualcomm_QCS8275.litertlm', 2722352245), lfs('gemma-4-E2B-it_intel_LNL.litertlm', 2960506880)]);
        }
        if (/Qwen3.5-2B-GGUF\/tree/.test(u.pathname)) {
          return json([lfs('Qwen3.5-2B-BF16.gguf', 3775709216), lfs('Qwen3.5-2B-IQ4_XS.gguf', 1172996352), lfs('Qwen3.5-2B-Q3_K_M.gguf', 1107149056), lfs('Qwen3.5-2B-Q4_0.gguf', 1214873856), lfs('Qwen3.5-2B-Q4_K_M.gguf', 1280835840),
            lfs('mmproj-F16.gguf', 668227000), lfs('big-Q8_0-00001-of-00002.gguf', 9e9), lfs('Qwen3.5-2B-BF16-x.imatrix.gguf', 1)]);
        }
        return json(/google\//.test(u.pathname) ? { gated: 'manual' } : { gated: false });
      }
      if (u.hostname === 'bible-api.com') return json({ verses: [1, 2, 3].map((v) => ({ book_name: 'John', chapter: 3, verse: v, text: `Verse ${v} text of the fake Bible, long enough to count.` })) });
      return { status: 200, data: `<article><p>A long and careful commentary paragraph from ${u.hostname} about this passage and its meaning. ${'More words about it. '.repeat(400)}</p></article>`, headers: {} };
    },
  };
  window.Capacitor = { isNativePlatform: () => true, Plugins: { LocalAI, CapacitorHttp } };
  if (!localStorage.getItem('tolle.mode')) localStorage.setItem('tolle.mode', 'device');
  Object.defineProperty(navigator, 'gpu', { value: undefined, configurable: true });
}

const browser = await chromium.launch();
const errors = [];
async function phonePage(script = fakePhone, options = {}) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, ...options });
  await ctx.route('**/*', async (route) => {
    const u = new URL(route.request().url());
    const p = join(WEB, decodeURIComponent(u.pathname === '/' ? '/index.html' : u.pathname));
    if (u.origin !== ORIGIN || !p.startsWith(WEB) || !existsSync(p)) return route.fulfill({ status: 404, body: '' });
    return route.fulfill({ body: readFileSync(p), headers: { 'content-type': TYPES[extname(p)] || 'application/octet-stream' } });
  });
  if (script) await ctx.addInitScript(script);
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(e.message));
  return page;
}
const page = await phonePage();
const call = (src, a) => page.evaluate(async ([s, x]) => { const api = await import('/core/api.js'); return new Function('api', 'a', `return (async () => { ${s} })();`)(api, x); }, [src, a]);
const phone = (src) => page.evaluate((s) => new Function('T', s)(window.__phone), src);
const shot = async (name) => { if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true }); };

console.log('Choosing a model');
await page.goto(`${ORIGIN}/index.html#/settings?tab=ai&welcome=1`);
await page.waitForSelector('.welcome-ai a[href="#/models"]', { timeout: 20000 });
ok(true, 'the first-launch welcome links to AI models');
await page.click('.welcome-ai a[href="#/models"]');
await page.waitForSelector('.model-card', { timeout: 15000 });
ok(/8 GB of memory and 60.0 GB/.test(await page.textContent('.model-device')), 'shows this device’s memory and storage');
const first = await page.textContent('.model-card.best');
ok(/Gemma 4 E2B/.test(first) && /Google AI Edge/.test(first), 'suggests Google’s Gemma 4 E2B for an 8 GB phone');
const cards = await page.$$eval('.model-card', (els) => els.map((e) => e.textContent));
ok(cards.length >= 15 && cards.some((c) => /Gemma 4 E4B/.test(c) && /Heavy for this phone|Too big/.test(c)), `${cards.length} suggestions, with a warning on ones too heavy for this phone`);
await shot('models-1-start');
await page.click('.seg >> text="GGUF"');
ok((await page.$$eval('.model-card .chip:first-of-type', (e) => e.map((x) => x.textContent))).every((t) => t === 'GGUF'), 'can show only GGUF (PocketPal) models');
await page.click('.seg >> text="All"');

console.log('Downloading');
await page.click('.model-card.best button');
await page.waitForSelector('.model-row .model-bar', { timeout: 5000 });
const d = await phone('return T.downloads[0];');
ok(d.url === 'https://huggingface.co/litert-community/gemma-4-E2B-it-litert-lm/resolve/main/gemma-4-E2B-it.litertlm?download=true', 'downloads the Gallery’s own file');
ok(d.sha256 === 'live-gemma-4-E2B-it.litertlm' && d.size === 2588147712 && d.wifiOnly === true, 'with today’s checksum and size, on Wi-Fi only');
await shot('models-2-downloading');
await page.waitForSelector('.model-row .chip.ok', { timeout: 15000 });
const s1 = await call(`return (await api.get('api/settings')).values;`);
ok(s1['ai.provider'] === 'ondevice' && s1['ondevice.model'] === 'gemma-4-E2B-it.litertlm', 'the first model is put to use when it is ready');
ok(/On this device/.test(await page.textContent('.model-card.best')), 'the suggestion shows it is on this device');
ok(/gemma-4-E2B-it$/.test(await page.textContent('#ai-chip')), 'the top bar names the model');

console.log('Search');
await page.fill('.model-search input', 'gemma');
await page.click('.model-search button');
await page.waitForSelector('.model-found');
ok((await page.$$('.model-found')).length === 1, 'speech and search-only models are left out');
await page.click('.model-found button');
await page.waitForSelector('.model-file');
const edge = await page.$$eval('.model-file', (e) => e.map((x) => x.textContent));
ok(edge.length === 2 && edge.some((t) => /gemma-4-E2B-it(?!-gpu)/.test(t) && /Best choice/.test(t)), `files for one brand of chip or for browsers are left out (${edge.length} shown)`);
await page.click('.card .seg >> text="GGUF (PocketPal)"');
await page.fill('.model-search input', 'qwen');
await page.click('.model-search button');
await page.waitForSelector('.model-found >> text=Qwen3.5-2B-GGUF');
await page.click('.model-found button');
await page.waitForSelector('.model-file');
const gg = await page.$$eval('.model-file', (e) => e.map((x) => x.textContent));
ok(gg.length === 5 && gg.find((t) => /Best choice/.test(t)).startsWith('Q4_0'), `GGUF files are listed by size, with the best for Android marked (${gg.length})`);
await shot('models-3-search');
await page.click('.model-file:has(.chip.ok) button');
await page.waitForFunction(() => window.__phone.models.some((m) => m.id === 'Qwen3.5-2B-Q4_0.gguf' && m.state === 'ready'), null, { timeout: 15000 });
await page.waitForSelector('[data-model="Qwen3.5-2B-Q4_0.gguf"] >> text="Use"');
ok((await call(`return (await api.get('api/settings')).values['ondevice.model'];`)) === 'gemma-4-E2B-it.litertlm', 'a second model doesn’t take over by itself');
await page.click('.model-card:has-text("Gemma 3n E2B") button');
await page.waitForSelector('.modal >> text=Hugging Face access token');
ok(true, 'models that need an account explain how to get access');
await page.click('.modal >> text="Cancel"');

console.log('Trying and using a model');
await page.click('[data-model="Qwen3.5-2B-Q4_0.gguf"] >> text="Try it"');
await page.waitForSelector('.model-try >> text=tokens a second', { timeout: 10000 });
ok(/Psalm 23 is about trust\./.test(await page.textContent('.model-try')) && !/im_end/.test(await page.textContent('.model-try')), 'Try it shows an answer and the speed');
await shot('models-4-try');
await page.click('.modal >> text="Close"');
await page.click('[data-model="Qwen3.5-2B-Q4_0.gguf"] >> text="Use"');
await page.waitForFunction(() => /Qwen3.5-2B-Q4_0$/.test(document.getElementById('ai-chip').textContent));
ok(true, 'Use switches Tolle to it');

const study = async (extra) => { const r = await call(`return (await api.runJob('passage_study', { passages: 'John 3:16', level: 'study', ...a })).result;`, extra); return (await call(`return api.get('api/studies/' + a);`, r.study_id)).entries[0]; };
let e = await study({ thinking: true });
ok(e.content === 'The Lord is a shepherd.' && e.meta.thinking === 'Let me consider the psalm.', 'a GGUF model’s reasoning is kept apart from its answer');
ok(e.meta.model === 'Qwen3.5-2B-Q4_0', 'the note names the model');
let p = await phone('return T.prompts.at(-1);');
ok(p.prompt.startsWith('<|im_start|>system') && /<SOURCES>[\s\S]*fake Bible[\s\S]*Write the answer now\.<\|im_end\|>\n<\|im_start\|>assistant\n<think>\n$/.test(p.prompt) && p.repeatPenalty === 1.12 && p.temperature === 0.6, 'the prompt is in the model’s own chat format, with your settings');
e = await study({ focus: 'LONGTASK', thinking: false });
ok(/This part stops and it finishes here\./.test(e.content), 'an answer cut off at the limit is continued');
e = await study({ focus: 'LOOPTASK', thinking: false });
const loops = (e.content.match(/first verse of the first Gospel/g) || []).length;
ok(loops <= 2 && (await phone('return T.stopped;')) >= 1, `a model stuck in a loop is stopped, and the repeats removed (${loops} left)`);
await phone('T.tooLong = 1;');
await study({ thinking: false });
const [a1, a2] = (await phone('return T.prompts.slice(-2).map((x) => x.prompt);'));
ok(a2.length < a1.length && /shortened/.test(a2) && /Write the answer now/.test(a2) && /John 3:16/.test(a2), 'a request too long for the model is shortened, keeping the question');
e = await study({ model: 'gemma-4-E2B-it.litertlm', thinking: true });
p = await phone('return T.prompts.at(-1);');
ok(!p.prompt && p.messages[0].role === 'system' && p.thinking === true && e.meta.thinking === 'A thought.' && e.content === 'An answer.', 'Google AI Edge models get the messages, and their reasoning is kept apart');

console.log('Completely offline');
await phone('T.online = false;');
await page.context().setOffline(true);
const n = await phone('return T.http.length;');
e = await study({ thinking: false });
ok(e.content === 'Psalm 23 is about trust.', 'a study still works in airplane mode');
ok(/fake Bible/.test((await phone('return T.prompts.at(-1).prompt;'))), 'using the Bible text and pages read earlier');
e = (await call(`const r = (await api.runJob('passage_study', { passages: 'Ruth 2', thinking: false })).result; return (await api.get('api/studies/' + r.study_id)).entries[0];`));
ok(e.content === 'Psalm 23 is about trust.' && (await phone('return T.http.length;')) === n, 'and for a passage never opened before, without trying the network');
await phone('T.online = true;');
await page.context().setOffline(false);
e = (await call(`const r = (await api.runJob('passage_study', { passages: 'Ruth 2', thinking: false })).result; return (await api.get('api/studies/' + r.study_id)).entries[0];`));
ok(e.meta.sources.filter((x) => x.ok).length > 3, 'back online, those pages are read again');

console.log('Picker, import and removal');
await page.goto(`${ORIGIN}/index.html#/research`);
await page.waitForSelector('.ai-controls');
await page.waitForFunction(() => document.querySelectorAll('.ai-controls select')[1].options.length === 2);
ok((await page.$$eval('.ai-controls select >> nth=1', () => 1).catch(() => 1)) && (await page.evaluate(() => [...document.querySelectorAll('.ai-controls select')[1].options].map((o) => o.textContent))).join() === 'gemma-4-E2B-it  · thinking,Qwen3.5-2B-Q4_0', 'every request can pick from the models on this phone');
await page.goto(`${ORIGIN}/index.html#/settings?tab=ai`);
await page.waitForSelector('a.btn[href="#/models"]');
await shot('models-5-settings');
await page.click('a.btn[href="#/models"]');
await page.click('text="Import a file"');
await page.waitForSelector('[data-model="my-model.gguf"]');
ok(true, 'a model file can be imported');
await page.reload();
await page.waitForSelector('[data-model="my-model.gguf"]', { timeout: 20000 });
ok(/Qwen3.5-2B-Q4_0$/.test(await page.textContent('#ai-chip')), 'models and your choice are still there after restarting');
await page.click('[data-model="my-model.gguf"] .danger');
await page.click('.modal >> text="Remove"');
await page.waitForSelector('[data-model="my-model.gguf"]', { state: 'detached' });
ok(true, 'models can be removed');
await page.click('.model-options summary');
await page.selectOption('.model-options select >> nth=0', '16384');
await page.click('[data-model="gemma-4-E2B-it.litertlm"] >> text="Try it"');
await page.waitForSelector('.model-try >> text=tokens a second');
ok((await phone('return T.loads.at(-1).contextSize;')) === 16384, 'conversation memory can be changed');

console.log('Fits the screen');
for (const [w, hgt, scheme] of [[320, 568, 'light'], [412, 915, 'dark'], [820, 1180, 'light']]) {
  const q = await phonePage(() => localStorage.setItem('fake.models', JSON.stringify([
    { id: 'a.gguf', name: 'A model with quite a long name (Q4_K_M)', size: 2e9, state: 'waiting', detail: 'Waiting for Wi-Fi', received: 9e8, url: 'https://x' },
    { id: 'b.gguf', name: 'Broken', size: 2e9, state: 'error', error: 'The file was damaged on the way. Please download it again.', url: 'https://huggingface.co/a/b/resolve/main/b.gguf' },
    { id: 'c.litertlm', name: 'Gemma 4 E2B', size: 2e9, state: 'ready' }])), { viewport: { width: w, height: hgt }, colorScheme: scheme });
  await q.addInitScript(fakePhone);
  await q.goto(`${ORIGIN}/index.html#/models`);
  await q.waitForSelector('.model-card', { timeout: 20000 });
  await q.waitForSelector('[data-model="b.gguf"] >> text="Try again"');
  const over = await q.evaluate(() => [document.documentElement.scrollWidth - innerWidth, [...document.querySelectorAll('.models *')].filter((x) => x.getBoundingClientRect().right > innerWidth + 1).slice(0, 4).map((x) => x.className || x.tagName)]);
  ok(over[0] <= 0 && !over[1].length, `${w}px wide${over[1].length ? `: ${over[1].join(', ')}` : ''}`);
  if (SHOTS) await q.screenshot({ path: `${SHOTS}/models-fit-${w}.png` });
  await q.context().close();
}

console.log('In a web browser');
const web = await phonePage(() => localStorage.setItem('tolle.mode', 'device'), { viewport: { width: 1200, height: 800 }, isMobile: false });
await web.goto(`${ORIGIN}/index.html#/models`);
await web.waitForSelector('.models .card', { timeout: 20000 });
ok(/run in the Tolle app for Android, iPhone and iPad/.test(await web.textContent('.models')), 'explains that these models run in the phone app');
const many = await web.evaluate(async () => { const c = (await (await import('/core/ondevice.js')).browserModels()); return [c.length, c.slice(0, 3).map((m) => m.id)]; });
ok(many[0] >= 25, `${many[0]} browser models to choose from (there were 5)`);

ok(errors.length === 0, `no script errors${errors.length ? `: ${errors.slice(0, 4).join(' | ')}` : ''}`);
await browser.close();
console.log(failures ? `\n${failures} check(s) failed` : '\nAll AI model checks passed');
process.exit(failures ? 1 : 0);
