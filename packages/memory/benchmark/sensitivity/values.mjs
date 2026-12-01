// Value-level measure of sentence redaction on the life-session stores. For each passage and each storyline value it
// holds: a health/money/family value still in the redacted text is a leak; any other value missing from it is a loss.
// Single-name key words ("Carmen") are not used as labels: they name a person, not the record's theme.
// usage: node --import ./tools/ts-resolve.mjs benchmark/sensitivity/values.mjs <work dir> <out dir>
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { MemoryStore } from '../../src/store.ts';
import { blockedFor, categoriesOf, familyNames } from '../../src/sensitivity.ts';
import { redact } from './redact.mjs';

const [work, out] = process.argv.slice(2), useNames = process.env.NAMES !== '0';
const SENS = new Set(['health', 'money', 'family']);
const everyday = blockedFor({ preset: 'everyday' });
const all = { leakN: 0, leak: 0, lossN: 0, loss: 0, otherSens: 0, byTheme: {} }, leaks = [], losses = [];
for (const p of readdirSync(work).filter(p => existsSync(join(work, p, 'memory.db')))) {
  const st = MemoryStore.open(join(work, p, 'memory.db'), { key: new Uint8Array(createHash('sha256').update(`synalla-life-benchmark-${p}`).digest()), dim: 1024 });
  const fam = useNames ? familyNames(st.changedSince('1900-01-01', 100000)) : null;
  const theme = Object.fromEntries(JSON.parse(readFileSync(join(out, p, 'storylines.json'), 'utf8')).map(s => [s.id, s.theme]));
  const musts = JSON.parse(readFileSync(join(out, p, 'index.json'), 'utf8')).flatMap(s => s.steps)
    .flatMap(stp => (stp.must ?? []).filter(m => !/^\p{Lu}[\p{L}'-]+$/u.test(m.trim()) && m.trim().length >= 3).map(m => ({ m: m.toLowerCase(), th: theme[stp.story] })));
  let empty = 0;
  for (let cid = 1; empty < 50; cid++) {
    const c = st.chunks([cid])[0];
    if (!c) { empty++; continue; } empty = 0;
    const low = c.text.toLowerCase(), hit = musts.filter(x => low.includes(x.m));
    if (!hit.length) continue;
    const kept = redact(c.text, everyday, fam).text.toLowerCase();
    for (const h of new Map(hit.map(h => [h.m + h.th, h])).values()) {
      const b = (all.byTheme[h.th] ??= { n: 0, gone: 0 }); b.n++;
      const gone = !kept.includes(h.m); if (gone) b.gone++;
      if (SENS.has(h.th)) { all.leakN++; if (!gone) { all.leak++; leaks.push(`${p} ${h.th}: ${h.m}`); } }
      else if (gone && categoriesOf(h.m).some(k => k !== 'family')) all.otherSens++; // e.g. a court date in "admin": legal, kept back on purpose
      else { all.lossN++; if (gone) { all.loss++; losses.push(`${p} ${h.th}: ${h.m}`); } }
    }
  }
  st.close();
}
const pct = (a, b) => `${a}/${b} (${(100 * a / b).toFixed(1)}%)`;
console.log(`family names from facts: ${useNames ? 'on' : 'off'}; agent set to everyday records only`);
console.log(`health/money/family values that still reach it (leaks): ${pct(all.leak, all.leakN)}`);
console.log(`other values it loses (the cost): ${pct(all.loss, all.lossN)}; plus ${all.otherSens} values that are themselves legal/health/money words, kept back on purpose`);
for (const [t, b] of Object.entries(all.byTheme).sort()) console.log(`    ${t.padEnd(9)} taken out ${pct(b.gone, b.n)}`);
if (process.env.SHOW) console.log('\nleaks:\n ' + [...new Set(leaks)].slice(0, 40).join('\n ') + '\nlosses:\n ' + [...new Set(losses)].slice(0, 40).join('\n '));
