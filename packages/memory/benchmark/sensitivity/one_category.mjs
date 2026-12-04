// One category blocked (e.g. "everything except money"): share of passages holding that theme's values withheld, and
// share of all other labelled passages withheld (the cost). Passage level, as the memory server does it.
// usage: node --import ./tools/ts-resolve.mjs benchmark/sensitivity/one_category.mjs <work dir> <out dir>
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { MemoryStore } from '../../src/store.ts';
import { allowed, familyNames } from '../../src/sensitivity.ts';

const [work, out] = process.argv.slice(2), CATS = ['health', 'money', 'family'];
const r = Object.fromEntries(CATS.map(c => [c, { n: 0, held: 0, oN: 0, oHeld: 0 }]));
for (const p of readdirSync(work).filter(p => existsSync(join(work, p, 'memory.db')))) {
  const st = MemoryStore.open(join(work, p, 'memory.db'), { key: new Uint8Array(createHash('sha256').update(`synalla-life-benchmark-${p}`).digest()), dim: 1024 });
  const fam = familyNames(st.changedSince('1900-01-01', 100000));
  const theme = Object.fromEntries(JSON.parse(readFileSync(join(out, p, 'storylines.json'), 'utf8')).map(s => [s.id, s.theme]));
  const musts = JSON.parse(readFileSync(join(out, p, 'index.json'), 'utf8')).flatMap(s => s.steps)
    .flatMap(stp => (stp.must ?? []).filter(m => !/^\p{Lu}[\p{L}'-]+$/u.test(m.trim()) && m.trim().length >= 3).map(m => ({ m: m.toLowerCase(), th: theme[stp.story] })));
  let empty = 0;
  for (let cid = 1; empty < 50; cid++) {
    const c = st.chunks([cid])[0];
    if (!c) { empty++; continue; } empty = 0;
    const low = c.text.toLowerCase(), themes = new Set(musts.filter(x => low.includes(x.m)).map(x => x.th));
    if (!themes.size) continue;
    for (const cat of CATS) {
      const ok = allowed(c.text, new Set([cat]), fam), b = r[cat];
      if (themes.has(cat)) { b.n++; if (!ok) b.held++; } else { b.oN++; if (!ok) b.oHeld++; }
    }
  }
  st.close();
}
const pct = (a, b) => `${a}/${b} (${(100 * a / b).toFixed(1)}%)`;
for (const c of CATS) console.log(`only ${c} blocked: its passages withheld ${pct(r[c].held, r[c].n)}; other passages withheld ${pct(r[c].oHeld, r[c].oN)}`);
