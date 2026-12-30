// What changed between two texts, line by line and then word by word.

/** [[' ' | '-' | '+', value], …] from a to b (longest common subsequence). */
export function diff(a, b) {
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start += 1;
  let end = 0;
  while (end < a.length - start && end < b.length - start && a[a.length - 1 - end] === b[b.length - 1 - end]) end += 1;
  const x = a.slice(start, a.length - end);
  const y = b.slice(start, b.length - end);
  const out = a.slice(0, start).map((v) => [' ', v]);
  if (x.length * y.length > 4e6) {                       // too different to line up: old, then new
    out.push(...x.map((v) => ['-', v]), ...y.map((v) => ['+', v]));
  } else {
    const w = y.length + 1;
    const t = new Uint32Array((x.length + 1) * w);
    for (let i = x.length - 1; i >= 0; i -= 1) {
      for (let j = y.length - 1; j >= 0; j -= 1) t[i * w + j] = x[i] === y[j] ? t[(i + 1) * w + j + 1] + 1 : Math.max(t[(i + 1) * w + j], t[i * w + j + 1]);
    }
    let i = 0;
    let j = 0;
    while (i < x.length || j < y.length) {
      if (i < x.length && j < y.length && x[i] === y[j]) { out.push([' ', x[i]]); i += 1; j += 1; } else if (i < x.length && (j >= y.length || t[(i + 1) * w + j] >= t[i * w + j + 1])) { out.push(['-', x[i]]); i += 1; } else { out.push(['+', y[j]]); j += 1; }
    }
  }
  if (end) out.push(...a.slice(a.length - end).map((v) => [' ', v]));
  return out;
}

const lines = (t) => (t || '').split('\n').map((l) => l.split(/\s+/).filter(Boolean).join(' ')).filter(Boolean);

/** Groups for showing: { same: n } | { from, to } where each is a list of [changed, words] or null. */
export function compare(before, after) {
  const out = [];
  let minus = [];
  let plus = [];
  const settle = () => {
    for (let i = 0; i < Math.max(minus.length, plus.length); i += 1) {
      if (minus[i] == null) out.push({ from: null, to: [[true, plus[i]]] });
      else if (plus[i] == null) out.push({ from: [[true, minus[i]]], to: null });
      else {
        const d = diff(minus[i].split(' '), plus[i].split(' '));
        const side = (mark) => d.filter(([k]) => k === ' ' || k === mark).reduce((acc, [k, v]) => {
          const last = acc[acc.length - 1];
          if (last && last[0] === (k !== ' ')) last[1] += ` ${v}`; else acc.push([k !== ' ', v]);
          return acc;
        }, []);
        out.push({ from: side('-'), to: side('+') });
      }
    }
    minus = [];
    plus = [];
  };
  for (const [k, v] of diff(lines(before), lines(after))) {
    if (k === '-') minus.push(v);
    else if (k === '+') plus.push(v);
    else {
      settle();
      const last = out[out.length - 1];
      if (last?.same) last.same += 1; else out.push({ same: 1 });
    }
  }
  settle();
  return out;
}
