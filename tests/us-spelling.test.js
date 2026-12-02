import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';

/* House style is US spelling in everything an owner reads (DESIGN.md, Voice).
 * Code keys keep their old names (`labour`, `labour.view`), so only words
 * inside sentences are checked: string literals with a space, and JSX text. */
const UK = /\b(labour|modelled|modelling|colour|favour|behaviour|centre|organis\w*|analyse[ds]?|catalogue|licence|cheque)\b/i;

function files(dir, re) {
  return readdirSync(dir, { recursive: true }).filter((f) => re.test(f)).map((f) => join(dir, f));
}

function sentences(src) {
  const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/[^\n]*/g, '$1');
  const out = [];
  for (const m of code.matchAll(/'(?:[^'\\\n]|\\.)*'|"(?:[^"\\\n]|\\.)*"|`(?:[^`\\]|\\.)*`/g)) {
    let s = m[0];
    while (/\$\{[^{}]*\}/.test(s)) s = s.replace(/\$\{[^{}]*\}/g, ' ');
    if (/[A-Za-z]+ [A-Za-z]+/.test(s)) out.push(s);
  }
  for (const m of code.matchAll(/>([^<>{}=?;&|()]*[A-Za-z] [A-Za-z][^<>{}=?;&|()]*)</g)) out.push(m[1]);
  return out;
}

test('owner-facing copy uses US spelling', () => {
  const all = [
    ...files('components', /\.jsx?$/),
    ...files('lib/data/page', /\.js$/),
    ...files('lib/ai', /\.js$/),
  ];
  const hits = [];
  for (const f of all) for (const s of sentences(readFileSync(f, 'utf8'))) {
    const m = s.match(UK);
    if (m && /[._$\w]/.test(s[m.index - 1] || '') ) continue;
    if (m && /^[.\w(]/.test(s[m.index + m[0].length] || '') && s[m.index + m[0].length] !== '.') continue;
    if (m && s[m.index + m[0].length] === '.' && /\w/.test(s[m.index + m[0].length + 1] || '')) continue;
    if (m) hits.push(`${f}: "${m[0]}" in ${s.slice(0, 80)}`);
  }
  expect(hits).toEqual([]);
});
