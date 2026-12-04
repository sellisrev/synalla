// Fact-level measure: the facts the local model extracted in the life-session stores, labelled by the storyline value
// in their object. Leak: a health/money/family fact an everyday-only agent still gets; cost: another fact it loses.
// usage: node --import ./tools/ts-resolve.mjs benchmark/sensitivity/facts.mjs <work dir> <out dir>
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { MemoryStore } from '../../src/store.ts';
import { blockedFor, allowed, familyNames } from '../../src/sensitivity.ts';

const [work, out] = process.argv.slice(2), SENS = new Set(['health', 'money', 'family']), everyday = blockedFor({ preset: 'everyday' });
const r = { sN: 0, leak: 0, eN: 0, lost: 0, by: {} }, leaks = [], losses = [];
for (const p of readdirSync(work).filter(p => existsSync(join(work, p, 'memory.db')))) {
  const st = MemoryStore.open(join(work, p, 'memory.db'), { key: new Uint8Array(createHash('sha256').update(`synalla-life-benchmark-${p}`).digest()), dim: 1024 });
  const facts = st.changedSince('1900-01-01', 100000), fam = familyNames(facts);
  const theme = Object.fromEntries(JSON.parse(readFileSync(join(out, p, 'storylines.json'), 'utf8')).map(s => [s.id, s.theme]));
  const musts = JSON.parse(readFileSync(join(out, p, 'index.json'), 'utf8')).flatMap(s => s.steps)
    .flatMap(stp => (stp.must ?? []).filter(m => !/^\p{Lu}[\p{L}'-]+$/u.test(m.trim()) && m.trim().length >= 3).map(m => ({ m: m.toLowerCase(), th: theme[stp.story] })));
  for (const f of facts) {
    const obj = String(f.object).toLowerCase(), hit = musts.find(x => obj.includes(x.m));
    if (!hit) continue;
    const ok = allowed(`${f.subject} ${f.predicate} ${f.object} ${f.quote ?? ''}`, everyday, fam), b = (r.by[hit.th] ??= { n: 0, out: 0 });
    b.n++; if (!ok) b.out++;
    if (SENS.has(hit.th)) { r.sN++; if (ok) { r.leak++; leaks.push(`${p} ${hit.th}: ${f.subject} | ${f.predicate} | ${f.object}`); } }
    else { r.eN++; if (!ok) { r.lost++; losses.push(`${p} ${hit.th}: ${f.subject} | ${f.predicate} | ${f.object}`); } }
  }
  st.close();
}
const pct = (a, b) => `${a}/${b} (${(100 * a / b).toFixed(1)}%)`;
console.log(`facts, agent set to everyday records only: leaks ${pct(r.leak, r.sN)}; everyday facts lost ${pct(r.lost, r.eN)}`);
for (const [t, b] of Object.entries(r.by).sort()) console.log(`    ${t.padEnd(9)} kept back ${pct(b.out, b.n)}`);
if (process.env.SHOW) console.log('leaks:\n ' + leaks.slice(0, 40).join('\n ') + '\nlosses:\n ' + losses.slice(0, 30).join('\n '));
