// robots.txt: what a site allows programs to fetch in bulk (the same rules as server/core/robots.py).
const AGENT = 'tolle';

/** The rules that apply to Tolle: { rules: [[allow, pattern]], delay: seconds }. */
export function parse(text) {
  const groups = [];
  let current = null;
  let inAgents = false;
  for (const raw of (text || '').split(/\r?\n/)) {
    const line = raw.split('#', 1)[0].trim();
    const at = line.indexOf(':');
    if (at < 0) continue;
    const key = line.slice(0, at).trim().toLowerCase();
    const value = line.slice(at + 1).trim();
    if (key === 'user-agent') {
      if (!inAgents) { current = { agents: [], rules: [], delay: 0 }; groups.push(current); }
      current.agents.push(value.toLowerCase());
      inAgents = true;
      continue;
    }
    inAgents = false;
    if (!current) continue;
    if ((key === 'allow' || key === 'disallow') && value) current.rules.push([key === 'allow', value]);
    else if (key === 'crawl-delay') current.delay = parseFloat(value) || 0;
  }
  let mine = groups.filter((g) => g.agents.includes(AGENT));
  if (!mine.length) mine = groups.filter((g) => g.agents.includes('*'));
  return { rules: mine.flatMap((g) => g.rules), delay: Math.max(0, ...mine.map((g) => g.delay)) };
}

/** The longest matching rule wins; Allow wins a tie. */
export function allowed(rules, url) {
  const u = new URL(url);
  const path = u.pathname + u.search;
  let best = -1;
  let ok = true;
  for (const [allow, pattern] of rules.rules) {
    let rx = pattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*');
    if (rx.endsWith('\\$')) rx = `${rx.slice(0, -2)}$`;
    if (new RegExp(`^${rx}`).test(path) && (pattern.length > best || (pattern.length === best && allow))) { best = pattern.length; ok = allow; }
  }
  return ok;
}
