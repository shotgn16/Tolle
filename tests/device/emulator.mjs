// The real Android app on an emulator, with real models from Hugging Face (see
// .github/workflows/android-emulator.yaml). It downloads a GGUF and a Google AI Edge model through Tolle's own
// downloader, checks they answer, and then answers again in airplane mode.
//
//   adb install app-debug.apk && adb shell am start -n io.github.shotgn16.tolle/.MainActivity
//   node tests/device/emulator.mjs [screenshot-dir]
import { createRequire } from 'node:module';
import { execSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';

const require = createRequire(import.meta.url);
const { _android } = require('playwright');
const SHOTS = process.argv[2];
if (SHOTS) mkdirSync(SHOTS, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failures = 0;
const ok = (cond, msg) => { console.log(`${cond ? '  ✓' : '  ✗'} ${msg}`); if (!cond) failures += 1; };
const adb = (cmd) => execSync(`adb ${cmd}`, { encoding: 'utf8' });

const [device] = await _android.devices();
device.setDefaultTimeout(120000);
const open = async () => (await device.webView({ pkg: 'io.github.shotgn16.tolle' }, { timeout: 120000 })).page();
let page = await open();
const shot = async (n) => { if (SHOTS) writeFileSync(`${SHOTS}/${n}.png`, await device.screenshot()); };
const inPage = (src, a) => page.evaluate(async ([s, x]) => {
  const [m, api] = await Promise.all([import('/core/local-models.js'), import('/core/api.js')]);
  return new Function('m', 'api', 'a', `return (async () => { ${s} })();`)(m, api, x);
}, [src, a]);

// Playwright can misjudge an emulator WebView's visible area right after launch, so tap through the page itself.
const tap = (text) => page.evaluate((t) => [...document.querySelectorAll('a, button')].find((e) => e.textContent.includes(t)).click(), text);

console.log('Start');
await page.waitForSelector('.choices', { timeout: 60000 });
await tap('On this device only');
await page.waitForSelector('.welcome-ai a[href="#/models"]', { timeout: 60000 });
await tap('Choose a model to download');
await page.waitForSelector('.model-card', { timeout: 30000 });
const info = await inPage('return m.deviceInfo();');
console.log('   ', JSON.stringify(info));
ok(info.gguf && info.litertlm && info.memory > 3e9 && info.free > 3e9, 'the app sees the phone’s memory, storage and both engines');
await shot('1-models');

async function fetchModel(name, kind, repo, match) {
  console.log(name);
  const id = await inPage(`
    m.setOptions({ wifiOnly: false });
    const { files } = await m.files(a.repo, a.kind, 'android');
    const f = files.find((x) => new RegExp(a.match).test(x.file)) || files.find((x) => x.best);
    return m.download({ ...f, name: a.name });`, { repo, kind, match, name });
  const start = Date.now();
  let last = '';
  for (;;) {
    const x = (await inPage('return (await m.installed()).find((i) => i.id === a);', id)) || {};
    const s = `${x.state} ${x.received ? Math.round(x.received / 1e6) : ''} ${x.error || x.detail || ''}`;
    if (s !== last && (x.state !== 'downloading' || Date.now() - start > 5000)) { last = s; }
    if (x.state === 'ready') { ok(x.size > 1e8, `${id}: downloaded and checked (${Math.round(x.size / 1e6)} MB in ${Math.round((Date.now() - start) / 1000)} s)`); return id; }
    if (x.state === 'error' || Date.now() - start > 15 * 60000) { ok(false, `${id}: ${s}`); return null; }
    await sleep(2000);
  }
}
// Questions any model can answer: this tests the app, not how much a tiny model knows about the Bible.
const ask = (id, extra = {}, question = 'What is the capital of France?') => inPage(`let pieces = 0;
  try { const r = await m.generate(a.id, [{ role: 'system', content: 'You are a helpful assistant.' }, { role: 'user', content: a.question }],
    { maxTokens: 200, temperature: 0.2, onText: () => { pieces += 1; }, ...a.extra }); return { ...r, pieces }; } catch (e) { return { error: e.message }; }`, { id, extra, question });
const says = (r) => (r.error ? `ERROR ${r.error}` : `“${r.text.replace(/\s+/g, ' ').slice(0, 160)}” [${r.reason}, ${r.tokens} tokens, ${(r.tokens / (r.writeMs / 1000)).toFixed(1)}/s, ${r.backend}]`);

const models = [];
for (const [name, kind, repo, match] of [
  ['GGUF with llama.cpp', 'gguf', 'unsloth/Qwen3.5-0.8B-GGUF', 'Q4_K_M'],
  ['Google AI Edge with LiteRT-LM', 'litertlm', 'litert-community/Qwen3-0.6B', '^Qwen3-0.6B.litertlm$'],
]) {
  const id = await fetchModel(name, kind, repo, match);
  if (!id) continue;
  models.push(id);
  const r = await ask(id);
  ok(/paris/i.test(r.text || ''), `answers: ${says(r)}`);
  ok(r.pieces >= 2, `the answer appears while it is being written (${r.pieces} updates)`);
  const t = await ask(id, { thinking: true, maxTokens: 700 });
  ok(!t.error && (t.thinking || '').length > 20 && !/<\/?think>/.test(t.text), `thinking is kept apart (${(t.thinking || '').length} characters of reasoning): ${says(t)}`);
  const s = await ask(id, { maxTokens: 12 }, 'Write the numbers from one to fifty as words, separated by commas.');
  ok(s.reason === 'length', `notices when an answer is cut off (${s.reason}, ${s.tokens} tokens)`);
}
await inPage('location.reload(); return 1;').catch(() => {});
await sleep(4000);
page = await open();
await page.waitForSelector('[data-model]', { timeout: 60000 });
await shot('2-downloaded');

console.log('Airplane mode');
adb('shell cmd connectivity airplane-mode enable');
await sleep(4000);
ok(await page.evaluate(() => fetch('https://huggingface.co/api/models?limit=1').then(() => false, () => true)), 'the phone really is offline');
for (const id of models) { const r = await ask(id); ok(/paris/i.test(r.text || ''), `${id}: ${says(r)}`); }
const chat = await inPage(`m.choose(a); await api.put('api/settings', { 'ai.provider': 'ondevice', 'ondevice.model': a, 'ai.thinking': false, 'ai.max_output_tokens': 600, 'ai.auto_continue': 0 });
  try { const t0 = Date.now(); const r = (await api.runJob('insight', { mode: 'life', query: 'worry', level: 'intro' })).result; const s = await api.get('api/studies/' + r.study_id);
    return { text: s.entries[0].content, model: s.entries[0].meta.model, secs: Math.round((Date.now() - t0) / 1000) }; } catch (e) { return { error: e.message }; }`, models[0]);
ok((chat.text || '').length > 200, `a whole insight is written offline by ${chat.model} in ${chat.secs} s: ${(chat.error || chat.text || '').replace(/\s+/g, ' ').slice(0, 200)}`);
adb('shell cmd connectivity airplane-mode disable');
await page.evaluate(() => { location.hash = '#/notes'; });
await sleep(2500);
await shot('3-offline-study');

console.log('Letting go of the model');
const memory = () => Math.round(Number((/TOTAL PSS:\s+(\d+)/.exec(adb('shell dumpsys meminfo io.github.shotgn16.tolle')) || [0, 0])[1]) / 1024);
const pid = () => adb('shell pidof io.github.shotgn16.tolle').trim();
await ask(models.at(-1));
const [held, was] = [memory(), pid()];
adb('shell input keyevent KEYCODE_HOME');
await sleep(20000);
const soon = memory();
await sleep(80000);
const later = memory();
ok(later < held * 0.75, `a model that isn’t used is released while Tolle is away (${held} MB, ${soon} MB after 20 s, ${later} MB after 100 s)`);
adb('shell am start -n io.github.shotgn16.tolle/.MainActivity');
await sleep(3000);
ok(pid() === was, 'Tolle itself is still running');
const again = await ask(models.at(-1));
ok(/paris/i.test(again.text || ''), `and the model is loaded again for the next answer: ${says(again)}`);

console.log('Removing');
const left = await inPage('for (const id of a) await m.remove(id); return (await m.installed()).length;', models);
ok(left === 0, 'models are removed');
console.log(failures ? `\n${failures} check(s) failed` : '\nAll emulator checks passed');
process.exit(failures ? 1 : 0);
