// The real Android app on an emulator, left alone: does a download keep its speed for minutes while another app is
// open, and does the notification keep counting? Nothing may stay connected to the page meanwhile, because a connected
// debugger can keep it awake; the saved files are counted from outside instead.
//
//   node tests/device/minimised.mjs [seconds]
import { createRequire } from 'node:module';
import { execSync } from 'node:child_process';

const { _android } = createRequire(import.meta.url)('playwright');
const APP = 'io.github.shotgn16.tolle';
const SECONDS = Number(process.argv[2]) || 150;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failures = 0;
const ok = (cond, msg) => { console.log(`${cond ? '  ✓' : '  ✗'} ${msg}`); if (!cond) failures += 1; };
const adb = (cmd) => { try { return execSync(`adb ${cmd}`, { encoding: 'utf8', maxBuffer: 1e8 }); } catch (e) { return `${e.stdout || ''}${e.stderr || ''}`; } };
const saved = () => Number(adb(`shell "run-as ${APP} sh -c 'ls files/tolle/offline | wc -l'"`).trim());
const counted = () => (/Saving [^:]*: ([\d,]+) of/.exec(adb('shell dumpsys notification --noredact')) || [0, '0'])[1].replace(',', '') * 1;
const processes = () => adb('shell dumpsys activity processes').split(/\n(?=\s+\*APP\*|\s+\*PERS\*)/).filter((p) => p.includes('tolle')).map((p) => {
  const get = (re) => (re.exec(p) || [0, '?'])[1];
  return `${/sandboxed/.test(p.split('\n')[0]) ? 'page' : 'app'}: adj ${get(/curAdj=(-?\d+)/)}, state ${get(/curProcState=(-?\w+)/)}, frozen ${get(/isFrozen=(\w+)/)}`;
}).join(' | ');

adb(`shell pm grant ${APP} android.permission.POST_NOTIFICATIONS`);
const [device] = await _android.devices();
device.setDefaultTimeout(120000);
const page = await (await device.webView({ pkg: APP }, { timeout: 120000 })).page();
await page.waitForSelector('.choices', { timeout: 60000 });
await page.evaluate(() => [...document.querySelectorAll('a, button')].find((e) => e.textContent.includes('On this device only')).click());
await page.waitForSelector('.welcome-ai', { timeout: 60000 });
await page.evaluate(async () => {
  // The slow sites as well as the quick one, like a real library.
  const api = await import('/core/api.js');
  await api.post('api/offline/packs', { kind: 'book', key: 'Acts', sources: ['biblehub', 'catena', 'bst_mhc', 'enduring_word', 'fub_gill', 'fub_clarke', 'fub_xref'], translations: ['web'] });
});
await sleep(45000);                    // the quick site is done by then
await device.close();
await sleep(3000);

const from = saved();
await sleep(20000);
const onScreen = (saved() - from) / 20;
console.log(`On the screen: ${onScreen.toFixed(2)} pages a second`);
adb('shell am start -a android.settings.SETTINGS');
let before = saved();
let said = counted();
let stuck = 0;
const start = before;
const slowest = { rate: Infinity };
for (let t = 15; t <= SECONDS; t += 15) {
  await sleep(15000);
  const n = saved();
  const rate = (n - before) / 15;
  const says = counted();
  if (says <= said) stuck += 1;
  said = says;
  if (rate < slowest.rate) Object.assign(slowest, { rate, t });
  console.log(`    after ${t} s: ${n} saved (${rate.toFixed(2)} a second), notification says ${says} · ${processes()}`);
  before = n;
}

console.log('Swiped away');
const task = (/Task\{[^}]*#(\d+)[^}]*shotgn16\.tolle/.exec(adb('shell dumpsys activity recents')) || [])[1];
adb(`shell am stack remove ${task}`);
await sleep(5000);
const left = saved();
await sleep(12000);
ok(task && saved() === left, 'swiping Tolle away stops it');
ok(before - start >= onScreen * SECONDS * 0.7, `it keeps its speed with another app open (${((before - start) / SECONDS).toFixed(2)} a second, ${onScreen.toFixed(2)} on the screen)`);
ok(slowest.rate >= onScreen * 0.4, `and never stalls (slowest: ${slowest.rate.toFixed(2)} a second, at ${slowest.t} s)`);
ok(!stuck, 'the notification keeps counting');
console.log(failures ? `\n${failures} check(s) failed` : '\nAll minimised checks passed');
process.exit(failures ? 1 : 0);
