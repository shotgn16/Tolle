// Makes a backup with an older version of the app, to check that newer ones can restore it.
//   git worktree add /tmp/old v0.8.0 && node tests/device/make-backup.mjs /tmp/old tests/fixtures/backup-0.8.0.tolle
import { createRequire } from 'node:module';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { extname, join } from 'node:path';

const { chromium } = createRequire(import.meta.url)('playwright');
const [root, out] = process.argv.slice(2);
const WEB = join(root, 'tolle/app/web');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json' };
const browser = await chromium.launch();
const ctx = await browser.newContext();
await ctx.route('**/*', (r) => {
  const u = new URL(r.request().url());
  const p = join(WEB, u.pathname === '/' ? '/index.html' : decodeURIComponent(u.pathname));
  if (u.origin !== 'https://tolle.test' || !existsSync(p)) return r.fulfill({ status: 404, body: '' });
  return r.fulfill({ body: readFileSync(p), headers: { 'content-type': TYPES[extname(p)] || 'application/octet-stream' } });
});
await ctx.addInitScript(() => localStorage.setItem('tolle.mode', 'device'));
const page = await ctx.newPage();
await page.goto('https://tolle.test/index.html#/');
await page.waitForSelector('.page-head');
const data = await page.evaluate(async () => {
  const api = await import('/core/api.js');
  await api.post('api/studies', { kind: 'notes', title: 'From an older Tolle', content: 'Written before the update.' });
  const fd = new FormData();
  fd.append('files', new File(['On John 3:16, a handout.'], 'Handout.txt', { type: 'text/plain' }));
  fd.append('groups', 'Handout');
  await api.post('api/notes/upload', fd);
  await api.put('api/settings', { 'device.name': 'Ruth', 'offline.max_mb': 700 });
  await api.post('api/offline/packs', { kind: 'book', key: 'Ruth', sources: ['enduring_word'], translations: ['web'] });
  await api.put('api/settings', { sources: (await api.get('api/settings')).values.sources });
  return (await api.post('api/device/export', { password: 'correct horse' })).data;
});
writeFileSync(out, data);
console.log(`${data.length} characters`);
await browser.close();
