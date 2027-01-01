// The real Android app on an emulator: do downloads carry on when Tolle is minimised, with the screen off, and stop
// when it is swiped away? It downloads John from the Free Use Bible API, so it also checks those pages still have the
// form Tolle expects. Run by .github/workflows/android-emulator.yaml before emulator.mjs.
//
//   node tests/device/background.mjs [screenshot-dir]
import { createRequire } from 'node:module';
import { execSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';

const require = createRequire(import.meta.url);
const { _android } = require('playwright');
const APP = 'io.github.shotgn16.tolle';
const SHOTS = process.argv[2];
if (SHOTS) mkdirSync(SHOTS, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failures = 0;
const ok = (cond, msg) => { console.log(`${cond ? '  ✓' : '  ✗'} ${msg}`); if (!cond) failures += 1; };
const adb = (cmd) => { try { return execSync(`adb ${cmd}`, { encoding: 'utf8' }); } catch (e) { return `${e.stdout || ''}${e.stderr || ''}`; } };
const working = () => /BackgroundService/.test(adb(`shell dumpsys activity services ${APP}`));

adb(`shell pm grant ${APP} android.permission.POST_NOTIFICATIONS`);
const [device] = await _android.devices();
device.setDefaultTimeout(120000);
const page = await (await device.webView({ pkg: APP }, { timeout: 120000 })).page();
const shot = async (n) => { if (SHOTS) writeFileSync(`${SHOTS}/${n}.png`, await device.screenshot()); };
await page.waitForSelector('.choices', { timeout: 60000 });
await page.evaluate(() => [...document.querySelectorAll('a, button')].find((e) => e.textContent.includes('On this device only')).click());
await page.waitForSelector('.welcome-ai', { timeout: 60000 });
const state = () => page.evaluate(async () => { const p = (await (await import('/core/api.js')).get('api/offline')).packs[0]; return { status: p.status, done: p.done, missing: p.missing, message: p.message }; });

console.log('Restoring a backup');
adb(`push ${new URL('../fixtures/backup-0.8.0.tolle', import.meta.url).pathname} /sdcard/Download/Tolle-backup.tolle`);
adb('shell content call --uri content://media --method scan_volume --arg external_primary');
await page.evaluate(() => { location.hash = '#/settings?tab=account'; });
await page.waitForSelector('input[placeholder="Password for the backup file"]');
await page.evaluate(() => {
  document.querySelector('input[placeholder="Password for the backup file"]').value = 'correct horse';
  [...document.querySelectorAll('button')].find((b) => b.textContent.includes('Restore a backup')).click();
});
const seen = () => { adb('shell uiautomator dump /sdcard/ui.xml'); return adb('shell cat /sdcard/ui.xml'); };
const tap = (xml, re) => {
  const node = [...xml.matchAll(/<node [^>]*>/g)].map((m) => m[0]).find((n) => re.test(n));
  const b = node && /bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/.exec(node);
  if (b) adb(`shell input tap ${(+b[1] + +b[3]) / 2} ${(+b[2] + +b[4]) / 2}`);
  return !!b;
};
await sleep(5000);
let ui = seen();
if (!/Tolle-backup\.tolle/.test(ui)) {              // it opened in Recent: go to Downloads
  tap(ui, /content-desc="Show roots"/); await sleep(2000);
  tap(seen(), /text="Downloads"/); await sleep(3000);
  ui = seen();
}
await shot('0-choose-backup');
ok(tap(ui, /text="Tolle-backup\.tolle"/), 'Android’s file chooser lists the backup');
await sleep(3000);
await page.evaluate(() => [...document.querySelectorAll('button')].filter((b) => b.textContent.trim() === 'Restore').at(-1)?.click());
await sleep(6000);
await page.waitForSelector('.page-head', { timeout: 60000 });
ok((await page.evaluate(async () => (await (await import('/core/api.js')).get('api/studies')).map((s) => s.title))).includes('From an older Tolle'), 'and it can be chosen and restored');
await page.evaluate(async () => { const api = await import('/core/api.js'); for (const p of (await api.get('api/offline')).packs) await api.del(`api/offline/packs/${p.id}`); });

console.log('Minimised');
await page.evaluate(async () => {
  const api = await import('/core/api.js');
  await api.post('api/offline/packs', { kind: 'book', key: 'John', sources: ['fub_jfb', 'fub_gill', 'fub_clarke', 'fub_calvin', 'fub_tyndale', 'fub_mh', 'fub_xref', 'fub_words', 'fub_people'], translations: [] });
});
await sleep(6000);
ok(working(), 'the service that keeps Tolle going has started');
ok(/Tolle is working/.test(adb('shell dumpsys notification --noredact')), 'its notification shows');
const a = await state();
adb('shell input keyevent KEYCODE_HOME');
await sleep(1500);
adb('shell cmd statusbar expand-notifications');
await sleep(2000);
await shot('0-notification');
adb('shell cmd statusbar collapse');
adb('shell input keyevent KEYCODE_SLEEP');
await sleep(40000);
const b = await state();
console.log('   ', JSON.stringify(a), JSON.stringify(b));
ok(b.done - a.done >= 30 || b.status === 'ready', `pages kept coming with the screen off (${a.done} → ${b.done} in 40 s)`);
adb('shell input keyevent KEYCODE_WAKEUP');
adb('shell wm dismiss-keyguard');

console.log('What was downloaded');
const got = await page.evaluate(async () => {
  const api = await import('/core/api.js');
  const p = (await api.get('api/offline')).packs[0];
  const out = {};
  for (const i of (await api.get(`api/offline/packs/${p.id}`)).items) {
    const k = i.url.split('/').at(-3);
    out[k] ||= { ok: 0, missing: 0 };
    if (i.ok) { out[k].ok += 1; out[k].text ||= (await api.get(`api/offline/items/${i.id}`)).text.slice(0, 160); } else out[k].missing += 1;
  }
  return out;
});
for (const [k, v] of Object.entries(got)) console.log(`    ${k}: ${v.ok} saved, ${v.missing} not there · ${(v.text || '').replace(/\s+/g, ' ')}`);
ok(Object.values(got).filter((v) => v.ok).length >= 6, 'the Free Use Bible API pages are read');

console.log('Following a topic, on the real sites');
const way = await page.evaluate(async () => {
  const S = await import('/core/local/sources.js');
  const T = await import('/core/local/trail.js');
  const SHARED = (await import('/core/local/shared.js')).default;
  const pages = {};
  for (const s of SHARED.default_sources.filter((x) => x.scope === 'topic')) {
    for (const word of ['anxiety', 'care', 'prayer']) { const r = await S.readPage(S.pageUrl(s, S.topicVars(word))); pages[`${s.id} ${word}`] = `${r.ok ? '✓' : '✗'} ${T.fromPage(s, r.ok ? r.text : '').length} passages · ${r.text.slice(0, 110).replace(/\s+/g, ' ')}`; }
  }
  const more = {};
  for (const q of ['How do I forgive someone who hurt me?', 'I’m anxious about my job', 'Who was Melchizedek?', 'Why did Jesus speak in parables?', 'What does the Bible teach about prayer?', 'How should I handle money and debt?', 'I feel so lonely']) { const x = await T.explore(q, SHARED.default_sources, 'web'); more[q] = [x.topics, x.refs.map((r) => r.display), x.related.map((r) => r.display)].map((l) => l.join('; ')).join('  →  '); }
  const w = await T.explore('What does the Bible say about anxiety in my life?', SHARED.default_sources, 'web');
  return { pages, more, topics: w.topics, refs: w.refs.map((r) => r.display), related: w.related.map((r) => r.display) };
});
for (const [k, v] of Object.entries(way.pages)) console.log(`    ${k}: ${v}`);
for (const [k, v] of Object.entries(way.more)) console.log(`    ${k}  →  ${v}`);
console.log('   ', JSON.stringify([way.topics, way.refs, way.related]));
ok(/^✓ [1-9]\d/.test(way.pages['openbible_topics anxiety']), 'OpenBible.info names passages for a topic');
ok(/^✓ [1-9]/.test(way.pages['naves prayer']), 'so does Nave’s Topical Bible');
ok(way.refs.slice(0, 2).includes('Philippians 4:6-7') && way.refs.length === 4 && way.related.length === 4, 'a question leads to passages and related ones');

console.log('Files on the phone');
for (let i = 0; i < 60 && (await state()).status !== 'ready'; i += 1) await sleep(2000);
ok((await state()).status === 'ready', `the whole book is saved (${JSON.stringify(await state())})`);
const folder = await page.evaluate(async () => {
  const api = await import('/core/api.js');
  const F = await import('/features/offline/folder.js');
  await api.post('api/studies', { kind: 'notes', title: 'A note to keep', content: 'Kept outside Tolle too.' });
  await api.put('api/settings', { 'offline.folder': true });
  try { return await F.sync(); } catch (e) { return { error: e.message }; }
});
const listed = adb('shell find /sdcard/Documents/Tolle -type f');
console.log('   ', JSON.stringify(folder), `\n${listed}`);
ok(/Notes\/A note to keep/.test(listed) && /Library\/John\//.test(listed) && /Contents\.html/.test(listed), 'the readable copy is in Documents/Tolle');
ok(/Kept outside Tolle too/.test(adb('shell "cat /sdcard/Documents/Tolle/Notes/*.html"')), 'and can be read by other apps');
await page.evaluate(async () => (await import('/core/local/store.js')).flush());
const inside = adb(`shell run-as ${APP} ls files/tolle`);
ok(/studies\.json/.test(inside) && !/\.new/.test(inside), `Tolle’s own files are saved and swapped cleanly (${inside.split(/\s+/).filter(Boolean).length} files)`);
ok(!/Kept outside/.test(adb(`shell run-as ${APP} cat files/tolle/entries.json`)), 'and are encrypted');

console.log('Swiped away');
adb(`shell am start -n ${APP}/.MainActivity`);
await sleep(1500);
await page.evaluate(async () => { await (await import('/core/api.js')).post('api/offline/packs', { kind: 'book', key: 'Psalms', sources: ['fub_xref', 'fub_clarke'], translations: [] }); });
adb(`shell am start -n ${APP}/.MainActivity`);
await sleep(5000);
ok(working(), 'working again');
const task = (adb('shell dumpsys activity recents').match(new RegExp(`Task\\{[^}]*?#(\\d+)[^}]*${APP.replaceAll('.', '\\.')}`)) || [])[1];
adb('shell input keyevent KEYCODE_APP_SWITCH');
await sleep(3000);
const [w, h] = (adb('shell wm size').match(/(\d+)x(\d+)/) || [0, 1080, 1920]).slice(1).map(Number);
adb(`shell input swipe ${w / 2} ${Math.round(h * 0.5)} ${w / 2} 10 150`);
await sleep(4000);
await shot('0-swiped-away');
if (working()) { console.log(`    (the swipe missed; removing task ${task} directly)`); console.log(adb(`shell am stack remove ${task}`)); await sleep(4000); }
ok(!working(), 'the service stops');
ok(!/Tolle is working/.test(adb('shell dumpsys notification --noredact').split('Notification List')[1]?.split('mArchive')[0] || ''), 'and its notification goes');
console.log('Opened again');
adb(`shell am start -n ${APP}/.MainActivity`);
await sleep(6000);
const back = await (await device.webView({ pkg: APP }, { timeout: 120000 })).page();
await back.waitForSelector('.page-head', { timeout: 60000 });
const after = await back.evaluate(async () => { const api = await import('/core/api.js'); const d = await api.get('api/offline'); return { packs: d.packs.map((p) => `${p.key} ${p.done}/${p.total}`), notes: (await api.get('api/studies')).map((s) => s.title) }; });
ok(after.packs.length === 2 && after.notes.includes('A note to keep'), `everything is still there (${after.packs.join(', ')})`);
console.log(failures ? `\n${failures} check(s) failed` : '\nAll background checks passed');
process.exit(failures ? 1 : 0);
