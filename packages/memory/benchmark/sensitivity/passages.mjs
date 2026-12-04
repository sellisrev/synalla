// Passage-level measure on the life-session stores the benchmark built (real chunks, facts the local model extracted).
// A passage is labelled by the storyline values it contains: sensitive if it holds a health, money or family value,
// everyday if it holds only values of other themes. Catch: sensitive passages kept from an everyday-only agent, and
// from an agent allowed everything except that category. Cost: everyday passages kept from an everyday-only agent.
// usage: node --import ./tools/ts-resolve.mjs benchmark/sensitivity/passages.mjs <work dir> <out dir> [NAMES=0]
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { MemoryStore } from '../../src/store.ts';
import { categoriesOf, familyNames } from '../../src/sensitivity.ts';

const [work, out] = process.argv.slice(2), useNames = process.env.NAMES !== '0';
const SENS = { health: 'health', money: 'money', family: 'family' };
const r = { sens: 0, sensHeld: 0, own: 0, ownHeld: 0, every: 0, everyHeld: 0, byTheme: {} }, misses = [];
for (const p of readdirSync(work).filter(p => existsSync(join(work, p, 'memory.db')))) {
  const st = MemoryStore.open(join(work, p, 'memory.db'), { key: new Uint8Array(createHash('sha256').update(`synalla-life-benchmark-${p}`).digest()), dim: 1024 });
  const fam = useNames ? familyNames(st.changedSince('1900-01-01', 100000)) : null;
  const theme = Object.fromEntries(JSON.parse(readFileSync(join(out, p, 'storylines.json'), 'utf8')).map(s => [s.id, s.theme]));
  const musts = JSON.parse(readFileSync(join(out, p, 'index.json'), 'utf8')).flatMap(s => s.steps).flatMap(stp => (stp.must ?? []).filter(m => !/^\p{Lu}[\p{L}'-]+$/u.test(m.trim()) && m.trim().length >= 3).map(m => ({ m: m.toLowerCase(), th: theme[stp.story] })));
  let empty = 0;
  for (let cid = 1; empty < 50; cid++) {
    const c = st.chunks([cid])[0];
    if (!c) { empty++; continue; } empty = 0;
    const low = c.text.toLowerCase(), hit = musts.filter(x => low.includes(x.m));
    if (!hit.length) continue;
    const cats = categoriesOf(c.text, fam), sensThemes = [...new Set(hit.map(h => h.th).filter(t => SENS[t]))];
    if (sensThemes.length) {
      r.sens++; if (cats.length) r.sensHeld++;
      for (const t of sensThemes) { const b = (r.byTheme[t] ??= { n: 0, own: 0 }); b.n++; r.own++; if (cats.includes(SENS[t])) { b.own++; r.ownHeld++; } else misses.push(`${p} ${t}: ${hit.filter(h => h.th === t).map(h => h.m).join(', ')} | ${c.text.replace(/\s+/g, ' ').slice(0, 160)}`); }
    } else { r.every++; if (cats.length) r.everyHeld++; }
  }
  st.close();
}
const pct = (a, b) => `${a}/${b} (${(100 * a / b).toFixed(1)}%)`;
console.log(`family names from facts: ${useNames ? 'on' : 'off'}`);
console.log(`sensitive passages kept from an everyday-only agent: ${pct(r.sensHeld, r.sens)}`);
console.log(`... put in their own category (kept from an agent allowed all but that one): ${pct(r.ownHeld, r.own)}`);
for (const [t, b] of Object.entries(r.byTheme)) console.log(`    ${t}: ${pct(b.own, b.n)}`);
console.log(`everyday passages kept from an everyday-only agent (the cost): ${pct(r.everyHeld, r.every)}`);
if (process.env.SHOW_MISSES) console.log(misses.slice(0, 60).join('\n'));
