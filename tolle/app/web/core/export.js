// Download studies and their notes – your own and the AI's – as Markdown, or as a page to print / save as PDF.
// Built from the same study data the app shows, so it works the same against a server and on a device on its own.
import { get, isNative, saveOrShare } from './api.js';
import { BRAND } from './brand.js';
import { errToast, field, h, kindLabel, md, modal, segmented, switchEl, toast } from './ui.js';
import { tidy } from './tidy.js';

const day = (ts) => new Date(ts * 1000).toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' });
const when = (ts) => new Date(ts * 1000).toLocaleString(undefined, { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
const slug = (t) => (t || 'study').replace(/[\\/:*?"<>|#]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) || 'study';

function entryLabel(e) {
  if (e.author === 'ai') return e.type === 'transcription' ? 'AI transcription' : 'AI';
  return 'You';
}

function modelLine(e) {
  const m = e.meta || {};
  const bits = [m.model && `Model: ${m.model}`, m.level && `Depth: ${m.level}`].filter(Boolean);
  return bits.join(' · ');
}

function sourcesOf(e) {
  return ((e.meta || {}).sources || []).filter((s) => s.ok !== false && s.url);
}

/** One study as Markdown. */
export function studyMarkdown(s, opt) {
  const out = [`# ${s.title}`, ''];
  const meta = s.meta || {};
  out.push(`*${kindLabel(s.kind)} – created ${day(s.created_at)}, last changed ${day(s.updated_at)}*`);
  const tags = [meta.level && `Depth: ${meta.level}`, meta.focus && `Focus: ${meta.focus}`, meta.audience && `For: ${meta.audience}`].filter(Boolean);
  if (tags.length) out.push('', tags.join(' · '));
  out.push('');
  const entries = (s.entries || []).filter((e) => opt.ai || e.author !== 'ai');
  if (!entries.length) out.push('_No notes in this study._', '');
  for (const e of entries) {
    out.push('---', '', `## ${entryLabel(e)}: ${e.title || (e.author === 'ai' ? 'AI note' : 'My note')}`, '');
    out.push(`*${when(e.created_at)}${e.author === 'ai' && modelLine(e) ? ` · ${modelLine(e)}` : ''}*`, '');
    out.push((e.author === 'ai' ? tidy(e.content, { sources: e.meta?.sources, inApp: false }) : e.content || '').trim(), '');
    if (e.author === 'ai' && opt.thinking && e.meta?.thinking) {
      out.push('<details><summary>How the AI reasoned</summary>', '', e.meta.thinking.trim(), '', '</details>', '');
    }
    const src = sourcesOf(e);
    if (e.author === 'ai' && src.length) {
      out.push('**Sources**', '', ...src.map((x) => (x.url.startsWith('#') ? `- ${x.name}${x.ref ? ` – ${x.ref}` : ''} (your own file)` : `- [${x.name}${x.ref ? ` – ${x.ref}` : ''}](${x.url})`)), '');
    }
  }
  if (opt.files && (s.files || []).length) {
    out.push('---', '', '## Files', '');
    for (const f of s.files) out.push(`- ${f.filename}`);
    out.push('');
  }
  return out.join('\n');
}

const PRINT_CSS = `
  body { font: 16px/1.6 Georgia, 'Times New Roman', serif; color: #1d1d1f; max-width: 42em; margin: 2.5em auto; padding: 0 1.2em; }
  h1 { font-size: 1.9em; line-height: 1.2; margin: 0 0 .2em; }
  h1 + .sub { color: #666; margin: 0 0 1.6em; font-style: italic; }
  .entry { border-left: 4px solid #8a8a8a; padding: .2em 0 .2em 1em; margin: 1.6em 0; break-inside: avoid-page; }
  .entry.ai { border-color: #7a5bc4; }
  .entry.you { border-color: #2f7d5b; }
  .who { font: 600 .8em/1.2 system-ui, sans-serif; letter-spacing: .02em; color: #555; margin-bottom: .3em; }
  .entry.ai .who { color: #5b3fa8; } .entry.you .who { color: #24654a; }
  .entry h2 { font-size: 1.25em; margin: 0 0 .3em; }
  .when { color: #777; font-size: .85em; margin: 0 0 .8em; }
  .sources { font-size: .85em; color: #444; } .sources a { color: inherit; }
  details { font-size: .9em; color: #444; }
  blockquote { margin: .6em 0; padding-left: 1em; border-left: 2px solid #ccc; color: #444; }
  .study + .study { break-before: page; margin-top: 3em; }
  footer { margin-top: 3em; color: #888; font-size: .8em; }
  @media print { body { margin: 0 auto; } a { text-decoration: none; } }`;

function studyHtml(s, opt) {
  const meta = s.meta || {};
  const tags = [meta.level && `Depth: ${meta.level}`, meta.focus && `Focus: ${meta.focus}`, meta.audience && `For: ${meta.audience}`].filter(Boolean);
  const esc = (t) => String(t ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const entries = (s.entries || []).filter((e) => opt.ai || e.author !== 'ai');
  const parts = entries.map((e) => {
    const src = sourcesOf(e);
    return `<section class="entry ${e.author === 'ai' ? 'ai' : 'you'}">
      <div class="who">${esc(entryLabel(e))}</div>
      <h2>${esc(e.title || (e.author === 'ai' ? 'AI note' : 'My note'))}</h2>
      <p class="when">${esc(when(e.created_at))}${e.author === 'ai' && modelLine(e) ? ` · ${esc(modelLine(e))}` : ''}</p>
      ${md(e.content, { ai: e.author === 'ai', sources: e.meta?.sources, inApp: false })}
      ${e.author === 'ai' && opt.thinking && e.meta?.thinking ? `<details><summary>How the AI reasoned</summary>${md(e.meta.thinking)}</details>` : ''}
      ${e.author === 'ai' && src.length ? `<div class="sources"><strong>Sources</strong><ul>${src.map((x) => (x.url.startsWith('#') ? `<li>${esc(x.name)}${x.ref ? ` – ${esc(x.ref)}` : ''} (your own file)</li>` : `<li><a href="${esc(x.url)}">${esc(x.name)}${x.ref ? ` – ${esc(x.ref)}` : ''}</a></li>`)).join('')}</ul></div>` : ''}
    </section>`;
  }).join('');
  const files = opt.files && (s.files || []).length ? `<h2>Files</h2><ul>${s.files.map((f) => `<li>${esc(f.filename)}</li>`).join('')}</ul>` : '';
  return `<article class="study"><h1>${esc(s.title)}</h1>
    <p class="sub">${esc(kindLabel(s.kind))} – created ${esc(day(s.created_at))}${tags.length ? ` · ${esc(tags.join(' · '))}` : ''}</p>
    ${parts || '<p><em>No notes in this study.</em></p>'}${files}</article>`;
}

function htmlDocument(title, studies, opt) {
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title.replace(/</g, '&lt;')}</title><style>${PRINT_CSS}</style></head><body>
${studies.map((s) => studyHtml(s, opt)).join('\n')}
<footer>Exported from ${BRAND.name} on ${day(Date.now() / 1000)}. Purple: written by AI. Green: your own notes.</footer>
</body></html>`;
}

/** One study as a web page of its own, with everything in it. */
export const studyPage = (s) => htmlDocument(s.title || 'Study', [s], { ai: true, thinking: false, files: true });

// Print through a hidden frame, so "Save as PDF" works without pop-ups (and inside Home Assistant).
function printHtml(doc) {
  const frame = document.createElement('iframe');
  frame.style.cssText = 'position:fixed;width:0;height:0;border:0;right:0;bottom:0';
  frame.srcdoc = doc;
  frame.onload = () => {
    try { frame.contentWindow.focus(); frame.contentWindow.print(); } catch (e) { errToast(e); }
    setTimeout(() => frame.remove(), 60000);
  };
  document.body.append(frame);
}

/** Ask how to download, then do it. `load` returns the full studies (with entries) to include. */
async function exportDialog(title, filenameBase, load) {
  const format = segmented([['md', 'Markdown'], ['pdf', isNative ? 'Web page' : 'Print / PDF']], 'md');
  const ai = switchEl('Include AI notes (analyses, studies, answers and transcriptions)', true);
  const thinking = switchEl("Include the AI's reasoning, where it was saved", false);
  const files = switchEl('List attached files', true);
  const go = await modal(title, h('div', {},
    field('Format', format, isNative
      ? 'Markdown opens in any notes app. A web page keeps the formatting and can be printed from your browser.'
      : 'Markdown opens in any notes app (Obsidian, Notion, Word…). Print / PDF opens the print window – choose “Save as PDF” there.'),
    h('div', { style: { display: 'grid', gap: '10px', marginTop: '6px' } }, ai, thinking, files)), [{ label: 'Cancel', value: false }, { label: 'Download', class: 'primary', value: true }]);
  if (!go) return;
  const opt = { ai: ai.input.checked, thinking: thinking.input.checked, files: files.input.checked };
  try {
    const studies = await load();
    if (format.value === 'md') {
      const text = studies.map((s) => studyMarkdown(s, opt)).join('\n\n\n');
      await saveOrShare(`${filenameBase}.md`, new Blob([text], { type: 'text/markdown' }));
    } else {
      const doc = htmlDocument(title, studies, opt);
      if (isNative) await saveOrShare(`${filenameBase}.html`, new Blob([doc], { type: 'text/html' }));
      else printHtml(doc);
    }
  } catch (e) { errToast(e); }
}

/** "Download" for one study. */
export function downloadStudy(s) {
  return exportDialog(`Download “${s.title}”`, slug(s.title), async () => [s]);
}

/** Download the ones you chose from a list. */
export function downloadSome(list) {
  if (list.length === 1) return exportDialog(`Download “${list[0].title}”`, slug(list[0].title), async () => [await get(`api/studies/${list[0].id}`)]);
  return exportDialog(`Download ${list.length} studies`, `${BRAND.name} studies ${new Date().toISOString().slice(0, 10)}`, async () => {
    const full = [];
    for (const s of list) full.push(await get(`api/studies/${s.id}`));
    return full;
  });
}

/** "Download all" – every study in the library, or just one kind. */
export function downloadAll(kind = null) {
  const label = kind ? kindLabel(kind).toLowerCase() : 'studies and notes';
  return exportDialog(`Download all your ${label}`, `${BRAND.name} ${kind ? kindLabel(kind) : 'library'} ${new Date().toISOString().slice(0, 10)}`, async () => {
    const list = await get(kind ? `api/studies?kind=${kind}` : 'api/studies');
    if (!list.length) throw new Error('There is nothing to download yet.');
    if (list.length > 20) toast(`Collecting ${list.length} studies…`);
    const full = [];
    for (const s of list) full.push(await get(`api/studies/${s.id}`));
    return full;
  });
}
