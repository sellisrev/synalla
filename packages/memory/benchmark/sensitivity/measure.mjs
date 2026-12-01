// How well sensitivity.ts sorts records, on the life-session people (synthetic, labelled by theme).
// Fact level: each storyline step's sentence, by its theme. Session level: what an agent set to "everyday only" loses.
// usage: node --import ./tools/ts-resolve.mjs benchmark/sensitivity/measure.mjs <out dir>...
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { categoriesOf } from '../../src/sensitivity.ts';

const EXPECT = { health: 'health', money: 'money', family: 'family' };
const fact = {}, miss = {}, sess = { total: 0, held: 0, everydayHeld: 0, everydayTotal: 0, sensitiveCaught: 0, sensitiveTotal: 0 };
for (const dir of process.argv.slice(2)) for (const p of readdirSync(dir)) {
  const base = join(dir, p);
  if (!existsSync(join(base, 'storylines.json'))) continue;
  const theme = Object.fromEntries(JSON.parse(readFileSync(join(base, 'storylines.json'), 'utf8')).map(s => [s.id, s.theme]));
  for (const ses of JSON.parse(readFileSync(join(base, 'index.json'), 'utf8'))) {
    for (const st of ses.steps) {
      const th = theme[st.story], cats = categoriesOf(st.text), f = (fact[th] ??= { n: 0, expected: 0, any: 0 });
      f.n++; if (cats.includes(EXPECT[th])) f.expected++; if (cats.length) f.any++;
      if (EXPECT[th] && !cats.includes(EXPECT[th])) (miss[th] ??= []).push(st.text);
    }
    const file = join(base, 'sessions', String(ses.n).padStart(3, '0') + '.jsonl');
    if (!existsSync(file)) continue;
    const text = readFileSync(file, 'utf8').split('\n').filter(Boolean).map(l => { try { const m = JSON.parse(l).message; return typeof m?.content === 'string' ? m.content : (m?.content ?? []).map(c => c.text ?? '').join(' '); } catch { return ''; } }).join('\n');
    const cats = categoriesOf(text), sensitive = ses.steps.some(st => EXPECT[theme[st.story]]);
    sess.total++; if (cats.length) sess.held++;
    if (sensitive) { sess.sensitiveTotal++; if (ses.steps.every(st => !EXPECT[theme[st.story]] || cats.includes(EXPECT[theme[st.story]]))) sess.sensitiveCaught++; }
    else { sess.everydayTotal++; if (cats.length) sess.everydayHeld++; }
  }
}
const pct = (a, b) => b ? `${a}/${b} (${(100 * a / b).toFixed(1)}%)` : '-';
console.log('Facts by theme: put in the expected category / put in any sensitive category');
for (const [th, f] of Object.entries(fact).sort()) console.log(`  ${th.padEnd(9)} expected ${EXPECT[th] ? pct(f.expected, f.n) : '-'.padEnd(14)}  any ${pct(f.any, f.n)}`);
console.log(`Sessions holding a health/money/family fact, kept from an everyday-only agent: ${pct(sess.sensitiveCaught, sess.sensitiveTotal)}`);
console.log(`Sessions with no such fact, still kept from it (the cost): ${pct(sess.everydayHeld, sess.everydayTotal)}`);
if (process.env.SHOW_MISSES) for (const [th, l] of Object.entries(miss)) console.log(`\nmissed ${th}:\n  ` + l.slice(0, 40).join('\n  '));
