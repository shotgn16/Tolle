// The offline library on a phone with no server, end to end, in headless Chromium.
//
//   python3 tests/device/expected.py > /tmp/expected.json
//   node tests/device/offline.mjs /tmp/expected.json [screenshot-dir]
//
// Every site is a fake inside the test. It checks that the phone app agrees with the server about what to
// download, what the Bible files say and what counts as a change; that downloads are used without a
// connection; and that nothing saved is ever replaced without a decision.
import { createRequire } from 'node:module';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const { chromium, devices } = createRequire(import.meta.url)('playwright');
const WEB = resolve(dirname(fileURLToPath(import.meta.url)), '../../tolle/app/web');
const E = JSON.parse(readFileSync(process.argv[2], 'utf8')).offline;
const SHOTS = process.argv[3];
if (SHOTS) mkdirSync(SHOTS, { recursive: true });
const ORIGIN = 'https://tolle.test';
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2' };
const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-expose-headers': '*' };

let failures = 0;
const ok = (cond, msg) => { console.log(`${cond ? '  ✓' : '  ✗'} ${msg}`); if (!cond) failures += 1; };
const net = { down: false, wording: 'first text', asked: [], prompts: [], missing: new Set() };
const VERSES = { Ruth: [22, 23, 18, 22] };

const browser = await chromium.launch();
const ctx = await browser.newContext({ ...devices['Pixel 7'] });
await ctx.route('**/*', async (route) => {
  const req = route.request();
  const u = new URL(req.url());
  if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
  if (u.origin === ORIGIN) {
    const p = join(WEB, decodeURIComponent(u.pathname === '/' ? '/index.html' : u.pathname));
    if (!existsSync(p)) return route.fulfill({ status: 404, body: '' });
    return route.fulfill({ body: readFileSync(p), headers: { 'content-type': TYPES[extname(p)] || 'application/octet-stream' } });
  }
  if (u.hostname === 'ollama.test') {
    if (u.pathname === '/api/chat') net.prompts.push(JSON.parse(req.postData()).messages.at(-1).content);
    return route.fulfill({ headers: cors, json: { message: { role: 'assistant', content: 'An answer.' }, done: true, done_reason: 'stop', models: [] } });
  }
  net.asked.push(u.href);
  if (net.down) return route.abort('internetdisconnected');
  if (u.pathname === '/robots.txt') return route.fulfill({ status: 200, headers: cors, body: u.hostname === 'enduringword.com' ? 'User-agent: *\nDisallow: /bible-commentary/ruth-4' : '' });
  if (net.missing.has(u.href)) return route.fulfill({ status: 404, headers: cors, body: '' });
  if (u.hostname === 'raw.githubusercontent.com') {
    if (req.headers()['if-none-match'] === 'v1') return route.fulfill({ status: 304, headers: cors });
    return route.fulfill({ status: 200, headers: { ...cors, etag: 'v1', 'content-type': 'text/plain' }, body: E.xml.usfx });
  }
  if (u.hostname === 'bible-api.com') {
    const [book, ch] = decodeURIComponent(u.pathname.slice(1)).split(/ (?=\d+$)/);
    const n = VERSES[book]?.[ch - 1] || 3;
    return route.fulfill({ headers: cors, json: { verses: Array.from({ length: n }, (_, i) => ({ book_name: book, chapter: +ch, verse: i + 1, text: `Verse ${i + 1} is the ${net.wording} of the fake Bible.\n` })) } });
  }
  return route.fulfill({ status: 200, headers: { ...cors, 'content-type': 'text/html' }, body: `<article><p>A careful commentary on this passage from ${u.pathname}, long enough to keep.</p></article>` });
});
await ctx.addInitScript(() => { localStorage.setItem('tolle.mode', 'device'); });
const page = await ctx.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(m.text()); });
const shot = (name) => (SHOTS ? page.screenshot({ path: `${SHOTS}/${name}.png` }) : null);
const call = (src, a) => page.evaluate(async ([code, arg]) => {
  const api = await import('/core/api.js');
  return new Function('api', 'a', `return (async () => { ${code} })();`)(api, arg);
}, [src, a]);
const open = async (hash, sel = '.page-head') => { await page.goto(`${ORIGIN}/index.html${hash}`); await page.waitForSelector(sel, { timeout: 15000 }); };
const settled = async () => { for (let i = 0; i < 200; i += 1) { const d = await call(`return api.get('api/offline');`); if (d.packs.every((p) => !['queued', 'downloading', 'checking'].includes(p.status))) return d; await page.waitForTimeout(100); } throw new Error('still downloading'); };
const fast = () => page.evaluate(async () => { (await import('/features/offline/local.js')).speed.factor = 0; });

await open('#/');
await fast();
console.log('The same as the server');
const same = await page.evaluate(async (X) => {
  await (await import('/core/api.js')).get('api/health');
  const [L, B, R, O] = await Promise.all(['/features/offline/local.js', '/core/local/open-bibles.js', '/core/local/robots.js', '/core/local/offline.js'].map((m) => import(m)));
  const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  return {
    bibles: Object.entries(X.chapters).map(([k, want]) => [k, eq([...B.parse(X.xml[k])], want.map(([b, n, t]) => [`${b} ${n}`, t]))]),
    robots: X.robots.every(([t, u], i) => R.allowed(R.parse(t), u) === X.robot_answers[i]),
    plans: X.plans.map(([k, key, o, f, want]) => [`${k} ${key}`, eq(L.plan(k, key, o, f).map(([s, u, l, n]) => [s.id, u, l, n]), want)]),
    prints: (await Promise.all(X.fingerprints.map(async ([t, p, want]) => await O.fingerprint(t, p) === want))).every(Boolean),
  };
}, E);
for (const [k, v] of same.bibles) ok(v, `a ${k} Bible file gives the same chapters`);
ok(same.robots, 'robots.txt is read the same way');
for (const [k, v] of same.plans) ok(v, `“${k}” downloads the same pages in the same order`);
ok(same.prints, 'a change in the text is recognised the same way');

console.log('Choosing and downloading');
await call(`await api.put('api/settings', { 'ai.provider': 'ollama', 'ollama.url': 'https://ollama.test', 'ai.model': 'm', 'offline.auto': 'ask' });`);
await open('#/offline?tab=add', '.off-tile');
ok(await page.locator('.off-tile').count() === 66, 'all 66 books are offered');
await shot('01-browse');
await page.fill('input[type=search]', 'ruth');
await page.click('.off-tile:has-text("Ruth")');
await page.waitForSelector('.off-choice');
ok(await page.locator('.off-choice').count() === 8, 'every site with something for the book is listed, with sizes');
for (const name of ['StudyLight', 'Bible Hub – comm', 'Catena', 'interlinear', 'Matthew Henry']) await page.uncheck(`.off-choice:has-text("${name}") input`);
ok(/9 pages/.test(await page.textContent('.off-total')), `the total follows your choices (${(await page.textContent('.off-total')).slice(0, 40)})`);
await page.fill('.modal .field input', '1-9');
await page.waitForSelector('.off-total .danger');
await page.fill('.modal .field input', '');
await page.waitForFunction(() => /9 pages/.test(document.querySelector('.off-total').textContent));
await shot('02-choose');
await page.click('.modal button:has-text("Save offline")');
await page.waitForSelector('.off-pack');
let d = await settled();
let ruth = d.packs[0];
ok(ruth.status === 'ready' && ruth.done === 8 && ruth.skipped === 1 && /enduringword\.com/.test(ruth.message), 'saved; the page the site asks not to have downloaded was left out, and it says so');
ok(!net.asked.some((u) => u.includes('ruth-4')), 'that page was never requested');
await open('#/offline', '.off-pack');
await shot('03-library');
const raw = await page.evaluate(() => new Promise((res) => { const r = indexedDB.open('tolle-device'); r.onsuccess = () => { const q = r.result.transaction('blobs').objectStore('blobs'); const k = q.getAllKeys(); const v = q.getAll(); v.onsuccess = () => res(k.result.map((n, i) => [n, new TextDecoder('latin1').decode(v.result[i])])); }; }));
ok(raw.some(([k]) => k.startsWith('offline/')) && !raw.some(([, v]) => /first text|careful commentary/.test(v)), 'saved pages are encrypted');

console.log('Without a connection');
net.down = true;
await open('#/bible?book=Ruth&chapter=2', '.reader sup');
ok(await page.locator('.reader sup').count() === 23 && /Your saved copy/.test(await page.textContent('.reader')), 'the reader opens the saved chapter and says it’s your copy');
await shot('04-reader');
await page.selectOption('[aria-label=Translation]', 'kjv');
await page.waitForSelector('.reader .empty button');
ok(/World English Bible/.test(await page.textContent('.reader .empty')), 'a translation you haven’t saved: it offers the one you have');
await page.selectOption('[aria-label=Translation]', 'web');
const study = await call(`return (await api.runJob('passage_study', { passages: 'Ruth 1:16-17' })).result;`);
ok(/Ruth 1:16 Verse 16/.test(net.prompts.at(-1)) && !/Ruth 1:18/.test(net.prompts.at(-1)) && /careful commentary/.test(net.prompts.at(-1)), 'a study reads the passage and commentary from the library');
await open(`#/study/${study.study_id}`, '.note.ai');
ok(/3 from your offline library/.test(await page.textContent('.note.ai .extra summary')), 'the note says how many sources were your saved copies');
net.down = false;

console.log('Changes need your say');
net.wording = 'SECOND text';
net.missing.add('https://enduringword.com/bible-commentary/ruth-1/');
await fast();
await call(`await api.patch('api/offline/packs/' + a, { action: 'check' });`, ruth.id);
d = await settled();
ok(d.pending === 4, `differences are found (${d.pending})`);
const first = (n) => call(`return (await api.get('api/bible/chapter?book=Ruth&chapter=' + a)).verses[0].text;`, n);
ok(/first/.test(await first(1)), 'and the saved copy is still the one in use');
await open('#/', '.off-note');
ok(/4 saved pages have changed online/.test(await page.textContent('.off-note')), 'the home screen says there’s something to decide');
await open('#/offline?tab=updates', '.off-update');
await page.click('.off-update:has-text("Ruth 1") button:has-text("See what changed")');
await page.waitForSelector('.off-diff ins');
ok(await page.locator('.off-change ins').first().textContent() === 'SECOND' && await page.locator('.off-change del').first().textContent() === 'first', 'the words that changed are marked');
await shot('05-changes');
await page.click('.off-update:has-text("Ruth 1") button:has-text("Use online text")');
await page.waitForFunction(() => document.querySelectorAll('.off-update').length === 3);
await page.click('.off-update:has-text("Ruth 2") button:has-text("Keep mine")');
await page.waitForFunction(() => document.querySelectorAll('.off-update').length === 2);
ok(/SECOND/.test(await first(1)) && /first/.test(await first(2)) && /first/.test(await first(3)), 'approved: updated. Kept: unchanged. Undecided: unchanged');
await fast();
await call(`await api.patch('api/offline/packs/' + a, { action: 'check' });`, ruth.id);
d = await settled();
ok(d.pending === 2, 'a change you turned down isn’t raised again');
const items = await call(`return (await api.get('api/offline/packs/' + a)).items;`, ruth.id);
ok(items.find((i) => /ruth-1\/$/.test(i.url)).note.includes('no longer') && items.find((i) => /ruth-1\/$/.test(i.url)).ok, 'a page the site has taken down is kept');

console.log('History');
const one = items.find((i) => i.label === 'Ruth 1' && i.source_id === 'bible_text');
await open(`#/offline/page/${one.id}`, '.list-item');
await shot('06-page');
await page.click('button:has-text("Compare or restore")');
await page.waitForSelector('.modal .off-diff ins');
await page.click('.modal button:has-text("Use this earlier text")');
await page.waitForFunction(() => /first/.test(document.querySelector('.reader')?.textContent || ''));
ok(/first/.test(await first(1)), 'an earlier text can be brought back');
await page.click('button:has-text("Edit")');
await page.fill('.modal textarea', 'Ruth 1:1 In my own words');
await page.click('.modal button:has-text("Save")');
await page.waitForFunction(() => /own words/.test(document.querySelector('.reader')?.textContent || ''));
ok(await first(1) === 'In my own words', 'you can edit a saved text');
await open('#/offline?tab=history', '.list-item');
ok(/Edited by you[\s\S]*Went back[\s\S]*Kept your copy[\s\S]*Used the online text/.test(await page.textContent('.list')), 'the history lists every decision');
await shot('07-history');

console.log('Whole Bibles and what you study often');
net.asked = [];
await call(`await api.post('api/offline/packs', { kind: 'bible', key: 'web' });`);
d = await settled();
ok(net.asked.filter((u) => u.includes('githubusercontent')).length === 1 && !net.asked.some((u) => u.includes('bible-api')), 'a whole Bible is one file, not 1,189 requests to bible-api.com');
ok(await first(1) === 'In my own words', 'and it doesn’t replace a chapter you already had');
await call(`for (const n of [1, 2, 3]) await api.post('api/tracker/reading/manual', { book: 'Mark', chapter: n, minutes: 5 });`);
await open('#/offline', '.off-note');
ok(/Keep Mark offline\?/.test(await page.textContent('.view')), '“ask”: a book you study often is suggested');
await shot('08-suggestion');
await page.evaluate(async () => { const api = await import('/core/api.js'); await api.put('api/settings', { 'offline.auto': 'auto' }); (await import('/features/offline/local.js')).housekeeping(); });
d = await call(`return api.get('api/offline');`);
const mark = d.packs.find((p) => p.key === 'Mark');
ok(mark?.auto && mark.options.sources.length === 8, '“save them for me”: it’s downloaded without asking');
await call(`await api.patch('api/offline/packs/' + a, { action: 'pause' });`, mark.id);
await page.waitForTimeout(300);
const paused = await call(`return (await api.get('api/offline')).packs.find((p) => p.key === 'Mark');`);
await page.waitForTimeout(400);
const later = await call(`return (await api.get('api/offline')).packs.find((p) => p.key === 'Mark');`);
ok(paused.status === 'paused' && later.done === paused.done, 'a download can be paused');

console.log('Restarting, backups and removal');
await page.evaluate(async () => (await import('/core/local/engine.js')).flush());
await page.reload();
await page.waitForSelector('.page-head');
ok(await first(1) === 'In my own words', 'the library is still there after restarting');
const back = await call(`
  const { data } = await api.post('api/device/export', { password: 'correct horse' });
  await api.del('api/offline/packs/' + a);
  await api.post('api/device/import', { data, password: 'correct horse' });
  const o = await api.get('api/offline');
  return { size: data.length, ruth: o.packs.filter((p) => p.key === 'Ruth').length, bible: o.packs.filter((p) => p.kind === 'bible').length };`, ruth.id);
ok(back.ruth === 1 && back.bible === 1, 'a backup brings back the list of what you keep, once');
for (const p of (await call(`return (await api.get('api/offline')).packs;`))) await call(`await api.del('api/offline/packs/' + a);`, p.id);
await page.waitForTimeout(300);
const left = await page.evaluate(() => new Promise((res) => { const r = indexedDB.open('tolle-device'); r.onsuccess = () => { const k = r.result.transaction('blobs').objectStore('blobs').getAllKeys(); k.onsuccess = () => res(k.result.filter((n) => n.startsWith('offline/')).length); }; }));
ok(left === 0, `removing everything leaves no files behind (${left})`);
await open('#/offline?tab=prefs', '.card');
await shot('09-preferences');
ok(!errors.length, `no script errors${errors.length ? `: ${errors.slice(0, 3).join(' | ')}` : ''}`);

await browser.close();
console.log(failures ? `\n${failures} check(s) failed` : '\nAll offline checks passed');
process.exit(failures ? 1 : 0);
