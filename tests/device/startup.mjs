// How long the real Android app takes to open with a big library, on an emulator, and whether what older versions
// saved is still there afterwards. It is run with the app as it comes from `adb install`:
//
//   node tests/device/startup.mjs
import { createRequire } from 'node:module';
import { execSync } from 'node:child_process';

const { _android } = createRequire(import.meta.url)('playwright');
const APP = 'io.github.shotgn16.tolle';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failures = 0;
const ok = (cond, msg) => { console.log(`${cond ? '  ✓' : '  ✗'} ${msg}`); if (!cond) failures += 1; };
const adb = (cmd) => { try { return execSync(`adb ${cmd}`, { encoding: 'utf8', maxBuffer: 1e8 }); } catch (e) { return `${e.stdout || ''}${e.stderr || ''}`; } };
const attach = async () => { const [d] = await _android.devices(); d.setDefaultTimeout(180000); return [d, await (await d.webView({ pkg: APP }, { timeout: 180000 })).page()]; };

let [device, page] = await attach();
await page.waitForSelector('.choices', { timeout: 60000 });
await page.evaluate(() => [...document.querySelectorAll('a, button')].find((e) => e.textContent.includes('On this device only')).click());
await page.waitForSelector('.welcome-ai', { timeout: 60000 });

const open = async (what) => {
  adb(`shell am force-stop ${APP}`);
  await sleep(4000);
  adb(`shell am start -n ${APP}/.MainActivity`);
  [device, page] = await attach();
  await page.waitForSelector('#nav a', { state: 'attached', timeout: 180000 });
  await page.waitForSelector('.page-head', { timeout: 180000 });
  await sleep(5000);
  const ms = await page.evaluate(() => new Promise((done) => {
    const mark = performance.getEntriesByName('tolle:open')[0]?.startTime;
    if (mark) { done(Math.round(mark)); return; }
    let last = 0;                                // versions before 0.9.6: when the largest part of the first screen was drawn
    new PerformanceObserver((l) => { for (const e of l.getEntries()) last = e.startTime; }).observe({ type: 'largest-contentful-paint', buffered: true });
    setTimeout(() => done(Math.round(last)), 800);
  }));
  const files = adb(`shell run-as ${APP} ls -l files/tolle`).split('\n').map((l) => l.trim().split(/\s+/)).filter((l) => /\.json$/.test(l.at(-1))).map((l) => [l.at(-1), Number(l[4])]).filter(([, n]) => n > 2e5).map(([n, b]) => `${n} ${(b / 1e6).toFixed(1)} MB`);
  console.log(`${what}: first screen after ${ms} ms   (${files.join(', ') || 'no large files'})`);
  return ms;
};
const empty = await open('Empty');

await page.evaluate(async () => {
  const { db, flush, saveText } = await import('/core/local/store.js');
  const words = 'In the beginning was the Word and the Word was with God and grace peace mercy truth light life love faith hope'.split(' ');
  const text = (n) => { let s = ''; while (s.length < n) s += `${words[Math.floor(Math.random() * words.length)]} `; return s; };
  const pack = db.insert('offline_packs', { kind: 'book', key: 'John', options: { sources: ['x'], chapters: [] }, status: 'ready', total: 18000, done: 18000, message: '' });
  const now = Date.now() / 1000;
  const study = db.insert('studies', { kind: 'notes', title: 'Kept from before', meta: {}, created_at: now, updated_at: now });
  db.insert('entries', { study_id: study, author: 'user', type: 'note', title: 'n', content: 'still here', meta: {}, created_at: now, updated_at: now });
  await saveText('one', 'The saved words of page one.');
  for (let i = 0; i < 18000; i += 1) {
    const url = `https://example.org/commentaries/a-commentary/john/${i}.html`;
    const id = db.insert('offline_items', { url, source_id: 'x', source_name: 'A commentary on the whole Bible', parser: '', label: `John ${i}`, chapter: i % 21, ok: 1, current: i + 1, etag: '"abcdef0123456789"', fetched_at: now, checked_at: now, note: '', packs: [pack] });
    db.insert('offline_versions', { item_id: id, fp: crypto.randomUUID().repeat(2), blob: i ? `${i}-abcdefgh-0123456789ab` : 'one', size: 4000, origin: 'download', state: 'current', created_at: now, decided_at: null });
  }
  for (let i = 0; i < 300; i += 1) db.insert('source_cache', { url: `https://example.org/recent/${i}`, fetched_at: Date.now() - i * 1000, ok: 1, text: `Page ${i}. ${text(120000)}` });
  await flush();
});
const first = await open('Big library, first time');
await sleep(45000);
const second = await open('Big library, after that');
const third = await open('And again');

const kept = await page.evaluate(async () => {
  const api = await import('/core/api.js');
  const S = await import('/core/local/sources.js');
  const studies = await api.get('api/studies');
  const s = await api.get(`api/studies/${studies.find((x) => x.title === 'Kept from before').id}`);
  const packs = (await api.get('api/offline')).packs;
  const item = await api.get('api/offline/items/1');
  const recent = await S.fetchPage('https://example.org/recent/7');
  return { note: s.entries[0].content, pages: (await api.get(`api/offline/packs/${packs[0].id}`)).count, text: item.text, recent: recent.text.slice(0, 7), from: recent.origin };
});
console.log('   ', JSON.stringify(kept));
ok(kept.note === 'still here' && kept.pages === 18000 && kept.text === 'The saved words of page one.', 'notes and the offline library are all there');
ok(kept.recent === 'Page 7.' && kept.from === 'cache', 'and so are the recent pages');
ok(first < 30000, 'it opens');
if (await page.evaluate(() => !!performance.getEntriesByName('tolle:open').length)) ok(Math.min(second, third) < empty * 1.6 + 500, `a big library doesn’t make it slow to open (${second} and ${third} ms, empty ${empty} ms)`);
console.log(failures ? `\n${failures} check(s) failed` : '\nAll startup checks passed');
process.exit(failures ? 1 : 0);
