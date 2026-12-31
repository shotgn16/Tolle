// The offline library on a phone with no server, end to end, in headless Chromium.
//
//   python3 tests/device/expected.py > /tmp/expected.json
//   node tests/device/offline.mjs /tmp/expected.json [screenshot-dir]
//
// Every site is a fake inside the test. It checks that the phone app agrees with the server about what to
// download, what the Bible files say and what counts as a change; that downloads are used without a
// connection; and that nothing saved is ever replaced without a decision.
import { createRequire } from 'node:module';
import { existsSync, mkdirSync, readFileSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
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
  if (u.hostname === 'bible.helloao.org') {
    if (u.pathname.includes('keil')) return route.fulfill({ status: 403, headers: cors, body: '' });
    return route.fulfill({ headers: cors, json: { chapter: { number: 1, content: Array.from({ length: 22 }, (_, i) => ({ type: 'verse', number: i + 1, content: [`Clarke on verse ${i + 1}, a note of some length.`] })) } } });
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
ok(await page.locator('.off-choice').count() === 18, 'every site with something for the book is listed, with sizes');
for (const c of await page.locator('.off-choice').all()) await c.locator('input').setChecked(/Bible text|Enduring|BibleProject/.test(await c.textContent()));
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

console.log('Sources that came later');
net.down = false;
await page.evaluate(async () => {          // as if this download was set up before they existed
  const { db } = await import('/core/local/store.js');
  for (const p of db.all('offline_packs')) { const { known, ...options } = p.options; db.update('offline_packs', p.id, { options }); }
});
d = await call(`return api.get('api/offline');`);
ok(d.new_sources.length === 9 && d.new_sources.some((n) => /Adam Clarke/.test(n)), `they are offered for books you already saved (${d.new_sources.length})`);
await fast();
await call(`await api.put('api/settings', { sources: (await api.get('api/settings')).values.sources.map((s) => ({ ...s, enabled: s.enabled && !/^fub_(?!clarke|kd)/.test(s.id) })) }); await api.post('api/offline/new-sources', { add: true });`);
d = await settled();
ok(d.packs[0].done === 16 && d.packs[0].missing === 4 && !d.new_sources.length, `added to it (${d.packs[0].done} pages, ${d.packs[0].missing} not there)`);
ruth = d.packs[0];
net.down = true;
await call(`return (await api.runJob('passage_study', { passages: 'Ruth 1:16-17' })).result;`);
ok(/Clarke on verse 16/.test(net.prompts.at(-1)) && !/Clarke on verse 18/.test(net.prompts.at(-1)), 'a study gets the notes on its own verses, offline');
await open('#/source?url=' + encodeURIComponent('https://bible.helloao.org/api/c/adam-clarke/RUT/1.json') + '&name=Clarke&ref=Ruth%201:16', '.source-page h3');
ok(await page.locator('.source-page h3').count() === 22, 'and its page opens in Tolle');
await shot('10-source');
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

console.log('Moving the library');
const moved = await page.evaluate(async () => {
  const [T, O, api] = await Promise.all(['/features/offline/transfer.js', '/core/local/offline.js', '/core/api.js'].map((m) => import(m)));
  const before = await api.get('api/offline');
  const parts = [];
  const n = await T.save('correct horse', async (t) => { parts.push(t); });
  const file = new Blob(parts);
  const wrong = await T.load('wrong password', file).catch((e) => e.message);
  const again = await T.load('correct horse', file);
  for (const p of before.packs) await api.del(`api/offline/packs/${p.id}`);
  const gone = (await api.get('api/offline')).packs.length;
  const r = await T.load('correct horse', file);
  const after = await api.get('api/offline');
  const it = O.itemByUrl('https://bible-api.com/Ruth%201?translation=web');
  return { n, wrong, again, gone, r, same: after.packs[0].done === before.packs[0].done && after.pending === before.pending && after.packs[0].status === 'ready',
    text: (await api.get(`api/offline/items/${it.id}`)), plain: /first text|SECOND/.test(parts.join('')) };
});
ok(/Wrong password/.test(moved.wrong) && !moved.plain, 'the file is encrypted');
ok(moved.again.added === 0 && moved.again.kept === moved.n, 'loading it where the pages already are changes nothing');
ok(moved.gone === 0 && moved.r.added === moved.n && moved.same, `a new install gets all ${moved.n} pages, ready to use, with waiting changes`);
ok(/own words/.test(moved.text.text) && moved.text.versions.filter((v) => v.state === 'previous').length >= 2, 'with your edits and their history');

ruth = (await call(`return (await api.get('api/offline')).packs;`))[0];

console.log('Your own files');
net.down = true;
const words = 'Naomi said to her daughters. '.repeat(30);
const own = await page.evaluate(async (fill) => {
  const api = await import('/core/api.js');
  const fd = new FormData();
  fd.append('files', new File([`${fill}\nRuth 1:16 is my grandfather’s favourite verse.\n${fill}\nNotes on Mark 4 as well.\n${fill}`], 'Family notes.txt', { type: 'text/plain' }));
  fd.append('files', new File([new Uint8Array([1, 2, 3])], 'Scan.pdf', { type: 'application/pdf' }));
  fd.append('groups', 'Family notes'); fd.append('groups', 'Scan');
  await api.post('api/notes/upload', fd);
  const files = await api.get('api/files');
  return { files, back: await (await api.fileBlob(files.find((f) => f.readable).id)).text() };
}, words);
ok(own.files.length === 2 && own.files.find((f) => f.filename === 'Scan.pdf').readable === false && own.files.find((f) => f.filename === 'Family notes.txt').readable, 'files are listed, and one without readable text says so');
ok(own.back.includes('favourite verse') && own.back.startsWith('Naomi'), 'and can be exported exactly as they were');
const withMine = (await call(`const r = (await api.runJob('passage_study', { passages: 'Ruth 1:16-17' })).result; return (await api.get('api/studies/' + r.study_id)).entries[0].meta.sources;`));
ok(/SOURCE: Family notes\.txt — Ruth 1:16-17\nThe user's own file/.test(net.prompts.at(-1)) && /favourite verse/.test(net.prompts.at(-1)), 'a study uses the part of your file about its passage');
ok(withMine.some((s) => s.origin === 'mine' && s.url.startsWith('#/study/')), 'and the note lists it');
await call(`await api.put('api/settings', { 'sources.mine': false }); await api.runJob('passage_study', { passages: 'Ruth 1:16-17' });`);
ok(!/favourite verse/.test(net.prompts.at(-1)), 'unless you turned that off');
await call(`await api.put('api/settings', { 'sources.mine': true });`);
await open('#/offline?tab=add', '.off-tile');
await page.click('button:has-text("Your files")');
await page.waitForSelector('.list-item:has-text("Family notes.txt")');
ok(await page.locator('.list-item button:has-text("Export")').count() === 2, 'they have their own list in the library');
await shot('11-your-files');
ok(!(await call(`return (await api.get('api/studies?kind=notes')).some((s) => /Browser file/.test(s.title));`)), 'nothing there yet');
const dir = mkdtempSync(join(tmpdir(), 'tolle-files-'));
const made = { 'Too big.pdf': Buffer.alloc(51 * 1024 * 1024), 'Photo of a page.pdf': 'not a pdf' };
for (const n of [1, 2, 3, 4]) made[`Browser file ${n}.txt`] = `Notes on Ruth ${n}:1, long enough to be read.`;
for (const [name, data] of Object.entries(made)) writeFileSync(join(dir, name), data);
await page.locator('input[type=file][multiple]').setInputFiles(Object.keys(made).sort().map((name) => join(dir, name)));
await page.waitForSelector('.uploads:not([hidden]) .chip:has-text("waiting")');
const during = await page.locator('.uploads').innerText();
ok(/Reading your files: \d of 6 finished/.test(during) && /\d waiting/.test(during) && /1 being read/i.test(during), `you see how far it is (${during.split('\n').slice(0, 4).join(' | ')})`);
await page.click('.uploads button:has-text("Show each file")');
await page.evaluate(() => { document.getElementById('toasts').replaceChildren(); document.querySelector('.uploads').scrollIntoView({ block: 'start' }); window.scrollBy(0, -90); });
await shot('12-uploading');
await open('#/notes', '.page-head');
await page.waitForSelector('.uploads strong:has-text("5 files added")', { timeout: 20000 });
ok(await page.locator('.uploads .chip:has-text("1 not added")').count() === 1, 'it carries on on another screen, and says what went wrong');
ok(await page.locator('.list-item:has-text("Browser file")').count() === 0, 'your files aren’t listed as study notes');
await open('#/offline?tab=add&show=files', '.list-item:has-text("Browser file 4.txt")');
await page.click('.uploads button:has-text("Show each file")');
ok(/Too big\.pdf\s*Not added: .*50 MB/.test(await page.locator('.uploads').innerText()) && /Photo of a page\.pdf\s*Added, but no text found/.test(await page.locator('.uploads').innerText()), 'each file has its own result');
await page.evaluate(() => { document.getElementById('toasts').replaceChildren(); document.querySelector('.uploads').scrollIntoView({ block: 'start' }); window.scrollBy(0, -90); });
await shot('13-uploaded');
await page.click('.uploads button:has-text("Hide"):not(:has-text("files"))');
const life = await page.evaluate(async () => {
  const api = await import('/core/api.js');
  const kinds = async () => (await api.get('api/studies?kind=notes')).map((s) => s.title);
  const f = (await api.get('api/files')).find((x) => x.filename === 'Browser file 1.txt');
  const own = await api.get(`api/studies/${f.study_id}`);
  await api.post(`api/studies/${f.study_id}/entries`, { content: 'My thoughts' });
  return { own: own.kind, after: (await kinds()).includes('Browser file 1'), recent: (await api.get('api/dashboard')).recent.map((s) => s.title) };
});
ok(life.own === 'file' && life.after && !life.recent.includes('Browser file 2'), 'one you add a note to becomes a study note');
await page.evaluate(async () => {            // as 0.9.0 to 0.9.2 left them
  const { db, flush } = await import('/core/local/store.js');
  for (const s of db.all('studies', (x) => x.title === 'Browser file 2' || x.title === 'Browser file 3')) db.update('studies', s.id, { kind: 'notes', title: s.title.replace('file 3', 'renamed'), meta: { source: 'upload' } });
  await flush();
});
await page.reload();
await open('#/notes', '.list-item');
ok(await page.locator('.list-item:has-text("Browser file 2")').count() === 0 && await page.locator('.list-item:has-text("Browser renamed")').count() === 1, 'files listed as study notes by an earlier version move by themselves; ones you named stay');
await page.locator('.list-item:has-text("Browser renamed")').click();
await page.click('button:has-text("Move to Your files")');
await page.waitForSelector('button:has-text("Show in Study notes")');
ok(true, 'and you can move one yourself, both ways');
await open('#/notes/upload', 'input[type=file]');
await page.locator('input[type=file]').setInputFiles(['Browser file 3.txt', 'Browser file 4.txt'].map((n) => join(dir, n)));
await page.fill('input[placeholder^="Study title"]', 'Two in one');
await page.click('button.primary:has-text("Upload")');
await page.waitForSelector('.list-item:has-text("Two in one")', { timeout: 10000 });
ok((await call(`const s = (await api.get('api/studies?kind=notes')).filter((x) => x.title === 'Two in one'); return s.length + '/' + s[0].files;`)) === '1/2', 'uploading to Study notes still groups files into one study');
net.down = false;

console.log('The copy you can open without Tolle');
const folder = await page.evaluate(async () => {
  const [F, api, { db }] = await Promise.all(['/features/offline/folder.js', '/core/api.js', '/core/local/store.js'].map((m) => import(m)));
  const disk = { 'Tolle/Read me.html': 'from an earlier install' };
  const gone = [];
  let writes = 0;
  const fs = {
    writeFile: async ({ path, data }) => { if (path.startsWith('Tolle/')) throw new Error('EACCES'); writes += 1; disk[path] = data; },
    appendFile: async ({ path, data }) => { disk[path] += data; },
    deleteFile: async ({ path }) => { gone.push(path); delete disk[path]; }, rmdir: async () => {},
  };
  const off = await F.sync();
  await api.put('api/settings', { 'offline.folder': true });
  window.Capacitor = { isNativePlatform: () => true, getPlatform: () => 'android', Plugins: { Filesystem: fs } };
  const first = await F.sync();
  const before = writes;
  const second = await F.sync();
  const quiet = writes === before;
  const st = db.all('studies', (s) => s.kind !== 'file').at(-1);
  await api.patch(`api/studies/${st.id}`, { title: 'Renamed: a/b?' });
  const third = await F.sync();
  const kept = { ...disk };
  await F.clear();
  delete window.Capacitor;
  await api.put('api/settings', { 'offline.folder': false });
  return { off, first, second, quiet, third, kept, gone, left: Object.keys(disk) };
});
const paths = Object.keys(folder.kept);
ok(folder.off === null && folder.first.written > 3 && paths.every((p) => p.startsWith('Tolle')) && folder.kept['Tolle/Read me.html'] === 'from an earlier install', `it is written beside one from an earlier install (${folder.first.written} files)`);
ok(paths.some((p) => /^Tolle 2\/Library\/Ruth\/.*Clarke.*\.html$/.test(p) && /<h3>Verse 16<\/h3>/.test(folder.kept[p])) && /In my own words/.test(JSON.stringify(folder.kept)), 'as web pages, by book and source');
ok(paths.includes('Tolle 2/Contents.html') && /Clarke/.test(folder.kept['Tolle 2/Contents.html']), 'with a list of everything in it');
ok(folder.quiet && folder.second.written === 0, 'only what changed is written again');
ok(folder.third.written === 1 && folder.third.removed === 1 && paths.some((p) => /Notes\/Renamed a b/.test(p)), 'a renamed note replaces its old copy');
ok(folder.left.length === 1, 'and it can be removed');

console.log('In the background');
const bg = await page.evaluate(async () => {
  const calls = [];
  const P = { start: async (o) => { calls.push(o.text); }, stop: async () => { calls.push('stop'); }, sleep: ({ ms }) => { calls.push('sleep'); return new Promise((r) => { setTimeout(r, ms); }); } };
  window.Capacitor = { isNativePlatform: () => true, Plugins: { TolleBackground: P } };
  const b = await import('/core/background.js');
  b.hold('offline', 'Saving John');
  await b.sleep(50);
  b.hold('tasks', 'Passage study');
  await new Promise((r) => { setTimeout(r, 2200); });
  b.release('offline'); b.release('tasks');
  delete window.Capacitor;
  return calls;
});
ok(JSON.stringify(bg.filter((c) => c !== 'sleep')) === JSON.stringify(['Saving John', 'Saving John · Passage study', 'Passage study', 'stop']), `the phone is told to keep going, and when to stop (${bg.join(' | ')})`);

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
ok(mark?.auto && mark.options.sources.length >= 5 && mark.options.sources.includes('fub_clarke'), '“save them for me”: it’s downloaded without asking');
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
ok(await page.locator('button:has-text("Save a copy")').count() === 1 && await page.locator('button:has-text("Load a copy")').count() === 1, 'the library can be saved to a file and loaded');
await shot('09-preferences');
const limit = page.locator('.field:has-text("Storage limit") input');
await limit.fill('1024');
await page.click('button:has-text("Save preferences")');
await page.waitForTimeout(300);
await open('#/offline', '.page-head');
await open('#/offline?tab=prefs', '.card');
ok(await limit.inputValue() === '1024' && (await call(`return (await api.get('api/offline')).limit;`)) === 1024e6, 'the storage limit you type is the one used');
await limit.fill('5');
await page.click('button:has-text("Save preferences")');
ok(/Choose a number from 10/.test(await page.locator('.toast.error').last().textContent()) && (await call(`return (await api.get('api/settings')).values['offline.max_mb'];`)) === 1024, 'and one that can’t be used says so instead of “Saved”');

ok(await call(`await api.put('api/settings', { 'device.name': 'Naomi' }); return (await api.get('api/settings')).values['device.name'];`) === 'Naomi', 'your name is kept');

console.log('Choosing several at once');
net.down = false;
const bar = page.locator('.select-bar:not([hidden])');
const pick = async (text) => page.locator('.sel-row', { hasText: text }).first().click();
await call(`for (const n of [1, 2, 3, 4]) await api.post('api/studies', { kind: 'notes', title: 'Bulk ' + n, content: 'x' });
  for (const n of [1, 2]) await api.post('api/studies', { kind: 'insight', title: 'Insight ' + n, content: 'x' });
  await api.put('api/settings', { 'offline.max_mb': 500 });`);
await open('#/notes', '.list-item:has-text("Bulk 1")');
await page.click('.sel-head button:has-text("Select")');
await pick('Bulk 1');
await pick('Bulk 3');
ok(/^2 selected/.test(await bar.innerText()) && page.url().endsWith('#/notes'), 'tapping ticks a study instead of opening it');
await page.evaluate(() => document.getElementById('toasts').replaceChildren());
await shot('14-select');
await pick('Bulk 3');
ok(/^1 selected/.test(await bar.innerText()), 'and tapping again unticks it');
await pick('Bulk 2');
await bar.locator('button:has-text("Delete")').click();
ok(/Delete 2 studies: “Bulk 1”, “Bulk 2”|Delete 2 studies: “Bulk 2”, “Bulk 1”/.test(await page.locator('.modal').innerText()), 'it says what will be deleted');
await page.click('.modal button:has-text("Cancel")');
ok(/^2 selected/.test(await bar.innerText()), 'cancelling keeps what was ticked');
await bar.locator('button:has-text("Delete")').click();
await page.click('.modal button:has-text("Delete")');
await page.waitForFunction(() => !document.querySelector('.select-bar:not([hidden])'));
const titles = () => call(`return (await api.get('api/studies')).map((s) => s.title);`);
let now = await titles();
ok(!now.includes('Bulk 1') && !now.includes('Bulk 2') && now.includes('Bulk 3') && now.includes('Bulk 4'), 'only those are deleted');
await page.fill('input[type=search]', 'Bulk');
// press and hold, as with a finger
const row4 = page.locator('.sel-row:has-text("Bulk 4")');
await row4.dispatchEvent('pointerdown', { pointerType: 'touch', clientX: 100, clientY: 100 });
await page.waitForTimeout(650);
await row4.dispatchEvent('pointerup', { pointerType: 'touch' });
await row4.dispatchEvent('click');                   // some phones send one after a long press
ok(/^1 selected/.test(await bar.innerText()) && page.url().endsWith('#/notes'), 'press and hold starts it with that row ticked');
await bar.locator('button:has-text("Select all")').click();
ok(/^2 selected/.test(await bar.innerText()), '“Select all” takes what the search shows');
await bar.locator('button:has-text("Cancel")').click();
await page.locator('.sel-row:has-text("Bulk 4")').click();
await page.waitForSelector('.note');
ok(/#\/study\//.test(page.url()), 'afterwards a tap opens it as usual');
await call(`const id = Number(location.hash.split('/').pop()); await api.post('api/studies/' + id + '/entries', { title: 'Second', content: 'y' }); await api.post('api/studies/' + id + '/entries', { title: 'Third', content: 'z' }); await (await import('/core/local/store.js')).flush();`);
await page.reload();
await page.waitForSelector('.note:has-text("Third")');
await page.click('.sel-head button:has-text("Select")');
await pick('Second');
await pick('Third');
await bar.locator('button:has-text("Delete")').click();
await page.click('.modal button:has-text("Delete")');
await page.waitForFunction(() => document.querySelectorAll('.note').length === 1);
ok(true, 'several notes inside one study');
await open('#/insights', '.list-item:has-text("Insight 1")');
await page.click('.section-title button:has-text("Select")');
await bar.locator('button:has-text("Select all")').click();
await bar.locator('button:has-text("Delete")').click();
await page.click('.modal button:has-text("Delete")');
await page.waitForSelector('.empty:has-text("Insights you ask for")');
ok(true, 'insights, and other lists of studies');

await call(`for (const p of (await api.get('api/offline')).packs) await api.del('api/offline/packs/' + p.id);
  await api.post('api/offline/packs', { kind: 'book', key: 'Ruth', sources: ['bible_text', 'enduring_word'] }); await api.post('api/offline/packs', { kind: 'book', key: 'Jonah', sources: ['bible_text'] });
  await api.post('api/offline/packs', { kind: 'book', key: 'Jude', sources: ['bible_text'] });`);
await fast();
d = await settled();
const rp = d.packs.find((p) => p.key === 'Ruth');
await open(`#/offline/pack/${rp.id}`, '.list-item');
await page.click('.sel-head button:has-text("Select")');
await pick('Ruth 2');
await pick('Ruth 3');
await shot('15-select-pages');
await bar.locator('button:has-text("Delete")').click();
await page.click('.modal button:has-text("Delete")');
await page.waitForSelector('.off-msg:has-text("You deleted 2 pages")');
net.asked.length = 0;
await call(`await api.patch('api/offline/packs/' + a, { action: 'resume' });`, rp.id);
await fast();
d = await settled();
ok(d.packs.find((p) => p.key === 'Ruth').done === rp.done - 2 && !net.asked.length, 'deleted pages aren’t downloaded again');
await page.click('button:has-text("Bring back")');
await fast();
d = await settled();
ok(d.packs.find((p) => p.key === 'Ruth').done === rp.done && !d.packs.find((p) => p.key === 'Ruth').deleted, 'unless you bring them back');
await page.selectOption('[aria-label=Site]', 'bible_text');
await page.waitForFunction(() => document.querySelectorAll('.list-item').length === 4);
await call(`return (await api.post('api/offline/packs/' + a + '/delete-pages', { all: true, source: 'bible_text' })).deleted;`, rp.id);
d = await call(`return api.get('api/offline');`);
ok(d.packs.find((p) => p.key === 'Ruth').done === rp.done - 4 && !d.packs.find((p) => p.key === 'Ruth').options.sources.includes('bible_text'), 'all the pages of one site');
await open('#/offline', '.off-pack');
await page.click('.sel-head button:has-text("Select")');
await pick('Jonah');
await pick('Jude');
ok(/Check for changes/.test(await bar.innerText()) && !/Pause/.test(await bar.innerText()), 'downloads offer what fits what you ticked');
await page.evaluate(() => document.getElementById('toasts').replaceChildren());
await shot('16-select-downloads');
await bar.locator('button:has-text("Remove")').click();
await page.click('.modal button:has-text("Remove")');
await page.waitForFunction(() => document.querySelectorAll('.off-pack').length === 1);
ok(true, 'and several are removed at once');
await open('#/offline?tab=add&show=files', '.list-item');
await page.click('.section-title button:has-text("Select")');
await bar.locator('button:has-text("Select all")').click();
await bar.locator('button:has-text("Delete")').click();
await page.click('.modal button:has-text("Delete")');
await page.waitForSelector('.empty:has-text("No files yet")');
ok(!(await call(`return api.get('api/files');`)).length, 'your files');

console.log('A backup from 0.8.0');
await open('#/settings?tab=account', 'button:has-text("Restore a backup")');
const backup = page.locator('input[type=file]');
ok(await backup.getAttribute('accept') === null, 'phones may offer every file (they don’t know the type .tolle)');
await page.click('button:has-text("Restore a backup")');
ok(/First enter the password/.test(await page.locator('.toast.error').last().textContent()), 'it asks for the password first');
await page.fill('input[placeholder="Password for the backup file"]', 'correct horse');
const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.click('button:has-text("Restore a backup")')]);
await chooser.setFiles(resolve(WEB, '../../../tests/fixtures/backup-0.8.0.tolle'));
await Promise.all([page.waitForEvent('load'), page.locator('.modal button:has-text("Restore"), dialog button:has-text("Restore"), .dialog button:has-text("Restore")').last().click()]);
await page.waitForSelector('.page-head');
const old = await call(`const v = (await api.get('api/settings')).values; const f = await api.get('api/files');
  return { titles: (await api.get('api/studies')).map((s) => s.title), name: v['device.name'], mb: v['offline.max_mb'], sources: v.sources.map((s) => s.id), file: await (await api.fileBlob(f[0].id)).text(), packs: (await api.get('api/offline')).packs.map((p) => p.key) };`);
ok(old.titles.includes('From an older Tolle') && old.mb === 700 && old.file.includes('a handout'), 'notes, files and settings are back');
ok(old.packs.includes('Ruth') && old.sources.includes('fub_clarke'), 'saved books download again, and the new sources are there');
ok(!errors.length, `no script errors${errors.length ? `: ${errors.slice(0, 3).join(' | ')}` : ''}`);

await browser.close();
console.log(failures ? `\n${failures} check(s) failed` : '\nAll offline checks passed');
process.exit(failures ? 1 : 0);
