// Tidy the AI's Markdown for reading. Models, small ones above all, sometimes
//   * write Greek and Hebrew as maths code:  $\delta\omicron\tilde{u}\lambda o\varsigma$  →  δοῦλος
//   * paste raw (and misspelt) web addresses:  [https://bibleapi.com/Jude%201?…]  →  (Bible text, Jude 1), linked
// The saved answer isn't changed; this runs whenever one is shown or downloaded, so older notes look right too.

const GREEK = Object.fromEntries(('alpha α beta β gamma γ delta δ epsilon ε varepsilon ε zeta ζ eta η theta θ vartheta θ iota ι kappa κ lambda λ mu μ nu ν xi ξ '
  + 'omicron ο pi π rho ρ varrho ρ sigma σ varsigma ς tau τ upsilon υ phi φ varphi φ chi χ psi ψ omega ω digamma ϝ '
  + 'Alpha Α Beta Β Gamma Γ Delta Δ Epsilon Ε Zeta Ζ Eta Η Theta Θ Iota Ι Kappa Κ Lambda Λ Mu Μ Nu Ν Xi Ξ Omicron Ο Pi Π Rho Ρ Sigma Σ Tau Τ '
  + 'Upsilon Υ Phi Φ Chi Χ Psi Ψ Omega Ω aleph א beth ב gimel ג daleth ד').split(' ').reduce((a, x, i, l) => (i % 2 ? a : [...a, [x, l[i + 1]]]), []));
const SIGNS = { rightarrow: '→', to: '→', longrightarrow: '→', leftarrow: '←', Rightarrow: '⇒', Leftrightarrow: '⇔', leftrightarrow: '↔', approx: '≈', neq: '≠', ne: '≠',
  times: '×', cdot: '·', bullet: '•', ldots: '…', dots: '…', cdots: '…', pm: '±', leq: '≤', le: '≤', geq: '≥', ge: '≥', infty: '∞', quad: ' ', qquad: ' ', circ: '°', dagger: '†', sim: '~', mid: '|', equiv: '≡' };
// Accents as combining marks: [on Greek letters, on Latin letters].
const ACCENTS = { acute: ['\u0301', '\u0301'], grave: ['\u0300', '\u0300'], tilde: ['\u0342', '\u0303'], hat: ['\u0342', '\u0302'], widehat: ['\u0342', '\u0302'], widetilde: ['\u0342', '\u0303'],
  bar: ['\u0304', '\u0304'], overline: ['\u0304', '\u0304'], ddot: ['\u0308', '\u0308'], breve: ['\u0306', '\u0306'], check: ['\u030c', '\u030c'], dot: ['\u0307', '\u0307'] };
// Latin letters models slip into Greek words.
const LOOKS = Object.fromEntries([...'aαbβeεiιkκnνoοpρtτuυvνwωxχyγsσcςhηAΑBΒEΕHΗIΙKΚMΜNΝOΟPΡTΤXΧYΥZΖ'].reduce((a, x, i, l) => (i % 2 ? a : [...a, [x, l[i + 1]]]), []));
const isGreek = (s) => /\p{Script=Greek}/u.test(s);

function fromLatex(src) {
  let s = src;
  for (let i = 0; i < 3; i += 1) s = s.replace(/\\(?:text|textit|textbf|textrm|texttt|mathrm|mathit|mathbf|mathsf|mathcal|operatorname|emph|foreignlanguage\{\w+\}|textgreek|texthebrew)\s*\{([^{}]*)\}/g, '$1');
  // letters and signs; a space after a command only ends the command, except after a final sigma, which ends the word
  s = s.replace(/\\([A-Za-z]+)(\s*)/g, (whole, name, gap) => {
    if (name in ACCENTS) return whole;
    if (name in GREEK) return GREEK[name] + (name === 'varsigma' ? gap : '');
    if (name in SIGNS) return `${/\s/.test(src) && SIGNS[name].trim() ? ` ${SIGNS[name]} ` : SIGNS[name]}`;
    return name === 'left' || name === 'right' ? '' : name + gap;
  });
  s = s.replace(/\\([A-Za-z]+)\s*(?:\{([^{}]*)\}|(\S))/g, (whole, name, braced, one) => {
    if (!(name in ACCENTS)) return whole;
    const base = braced ?? one ?? '';
    const greek = isGreek(s) ? (LOOKS[base[0]] || base[0] || '') : base[0] || '';
    return greek + ACCENTS[name][isGreek(greek) ? 0 : 1] + base.slice(1);
  });
  s = s.replace(/\\[,;:! ]/g, ' ').replace(/[\^_]\{([^{}]*)\}/g, '$1').replace(/[{}]/g, '').replace(/\\/g, '');
  s = s.replace(/[\p{L}\p{M}]+/gu, (w) => {
    if (!isGreek(w)) return w;
    const all = [...w].map((c) => LOOKS[c] || c).join('');
    return all.replace(/ς(?=[\p{L}])/gu, 'σ').replace(/σ$/u, 'ς');
  });
  return s.normalize('NFC').replace(/\s+/g, ' ').trim();
}

const FOREIGN = /^[\p{Script=Greek}\p{Script=Hebrew}\p{M}\s,.;·\-–/]+$/u;
const NAMES = Object.keys(GREEK).join('|');
const LOOSE = new RegExp(`(?:\\\\(?:${NAMES})(?![A-Za-z])\\s?|\\\\(?:${Object.keys(ACCENTS).join('|')})\\s*\\{[^{}]*\\}){2,}`, 'g');

function unmath(text) {
  const fix = (whole, inner) => (/\\[A-Za-z]/.test(inner) || FOREIGN.test(inner) ? fromLatex(inner) : whole);
  return text.replace(/\$\$?([^$\n]{1,400}?)\$\$?/g, fix).replace(/\\\(([^\n]{1,400}?)\\\)/g, fix).replace(/\\\[([^\n]{1,400}?)\\\]/g, fix)
    .replace(LOOSE, (m) => fromLatex(m) + (/\s$/.test(m) ? ' ' : ''));
}

// ---------------------------------------------------------------- web addresses
const bare = (s) => s.toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/%20/g, '').replace(/[^\p{L}\p{N}]/gu, '');
function alike(a, b) {               // how much two addresses share, 0 to 1 (pairs of letters)
  if (a === b) return 1;
  const pairs = (s) => { const m = new Map(); for (let i = 0; i < s.length - 1; i += 1) m.set(s.slice(i, i + 2), (m.get(s.slice(i, i + 2)) || 0) + 1); return m; };
  const x = pairs(a);
  let same = 0;
  for (const [k, n] of pairs(b)) same += Math.min(n, x.get(k) || 0);
  return (2 * same) / Math.max(1, a.length + b.length - 2);
}
const short = (name) => name.replace(/\s*\([^)]*\)/g, '').replace(/\s+–\s+commentaries$/i, '').trim();

const digits = (s) => s.replace(/%[0-9a-f]{2}/gi, '').replace(/\D/g, '');

function findUrl(url, sources) {
  const want = bare(url);
  let best = null;
  let score = 0.88;
  for (const s of sources) {
    if (digits(url) !== digits(s.url)) continue;            // another verse is another page
    const n = alike(want, bare(s.url)); if (n > score) { best = s; score = n; }
  }
  return best;
}
function findName(text, sources) {
  const want = bare(text);
  if (want.length < 5) return null;
  return sources.find((s) => bare(s.name) === want || bare(short(s.name)) === want || bare(`${short(s.name)}${s.ref || ''}`) === want)
    || sources.find((s) => (want.length > 7 && bare(s.name).includes(want)) || (bare(short(s.name)).length > 7 && want.includes(bare(short(s.name))))) || null;
}

/** Where a source opens: Bible text in Tolle's reader, the Free Use Bible API (data, not web pages) on Tolle's own page, the rest on its site. */
export function address(s, inApp = true) {
  if (!inApp) return s.url;
  const m = /bible-api\.com/.test(s.url) && /^(.+?) (\d+)/.exec(s.ref || '');
  if (m) return `#/bible?book=${encodeURIComponent(m[1])}&chapter=${m[2]}`;
  if (s.url.startsWith('https://bible.helloao.org/')) return `#/source?url=${encodeURIComponent(s.url)}&name=${encodeURIComponent(s.name)}&ref=${encodeURIComponent(s.ref || '')}`;
  return s.url;
}
const safe = (url) => url.replace(/\(/g, '%28').replace(/\)/g, '%29').replace(/\s/g, '%20');
const label = (s) => `${short(s.name)}${s.ref ? `, ${s.ref}` : ''}`.replace(/[[\]]/g, '');

function links(text, sources, inApp) {
  const kept = [];
  const keep = (md) => { kept.push(md); return `\u0001${kept.length - 1}\u0002`; };
  const one = (raw) => {
    const url = raw.replace(/[\].,;:!?'"*_]+$/, '');
    const s = findUrl(url, sources);
    let host = url;
    try { host = new URL(url).hostname.replace(/^www\./, ''); } catch { return raw; }
    return `[${s ? label(s) : host}](${safe(s ? address(s, inApp) : url)})`;
  };
  const isUrl = /^https?:\/\/\S+$/;
  let out = text
    // [words](address): repair the address; if the words are an address too, use the source's name
    .replace(/\[([^\][\n]+)\]\(\s*<?(https?:\/\/[^\s)>]+(?:\([^\s)]*\)[^\s)>]*)?)>?(?:\s+"[^"]*")?\s*\)/g, (w, words, url) => {
      const s = findUrl(url, sources);
      if (isUrl.test(words.trim())) return keep(one(url));
      return keep(s ? `[${words}](${safe(address(s, inApp))})` : w);
    })
    // [address] or [address, address]
    .replace(/\[\s*(https?:\/\/[^\]\n]+?)\s*\](?!\()/g, (w, inner) => {
      const urls = inner.split(/[\s,;]+(?=https?:\/\/)/).map((x) => x.trim());
      return urls.every((x) => isUrl.test(x)) ? keep(`(${[...new Set(urls.map(one))].join('; ')})`) : w;
    })
    // <address> and bare addresses
    .replace(/<(https?:\/\/[^\s>]+)>/g, (w, url) => keep(one(url)))
    .replace(/https?:\/\/[^\s<>()]+(?:\([^\s()]*\)[^\s<>()]*)*/g, (url) => {
      const end = /[\].,;:!?'"*_]*$/.exec(url)[0];
      return keep(one(url)) + end;
    });
  // [Adam Clarke] or [Adam Clarke; John Gill]: the name of a source, without an address
  if (sources.length) {
    out = out.replace(/(!?)\[([^\][\n\u0001]{4,160})\](?![([:])/g, (w, bang, inner) => {
      if (bang) return w;
      const names = inner.split(/\s*;\s*/);
      const found = names.map((n) => findName(n, sources));
      return found.some(Boolean) ? keep(`(${names.map((n, i) => (found[i] ? `[${n}](${safe(address(found[i], inApp))})` : n)).join('; ')})`) : w;
    });
  }
  return out.replace(/\u0001(\d+)\u0002/g, (_, i) => kept[+i]);
}

/** tidy(markdown, { sources: [{ name, ref, url }], inApp: true }) -> markdown. Code is left alone. */
export function tidy(text, { sources = [], inApp = true } = {}) {
  const good = sources.filter((s) => s.url && s.ok !== false && (inApp || !s.url.startsWith('#')));
  return String(text || '').split(/(```[\s\S]*?(?:```|$)|`[^`\n]*`)/).map((part, i) => {
    if (i % 2) return part;
    return links(unmath(part), good, inApp);
  }).join('');
}
