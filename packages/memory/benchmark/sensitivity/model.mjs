// Can the small built-in check model (Gemma 4 E4B, CPU, as shipped) mark the sensitive sentences of a passage?
// Same labels and measure as values.mjs; the model sees the whole passage with numbered sentences, so a date or a time
// that continues a medical topic can be marked. Arms: rules, model, rules or model.
// usage: node --import ./tools/ts-resolve.mjs benchmark/sensitivity/model.mjs <work dir> <out dir> <llama-server> <gguf> [max passages]
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { MemoryStore } from '../../src/store.ts';
import { startChatServer } from '../../src/models.ts';
import { checkModel } from '../../src/checks.ts';
import { CATEGORIES, blockedFor, categoriesOf, familyNames } from '../../src/sensitivity.ts';
import { splitSentences } from './redact.mjs';

export const PROMPT = `You sort the sentences of one stored record (a chat with an AI assistant, a mail or a note) in a person's private memory. The person lets some AI agents see only everyday records, so mark each sentence that is about one of these sensitive topics of the person's life or of people close to them:
- health: illness, symptoms, injuries, doctors, dentists, opticians, therapists, medicines, pharmacies, medical appointments, pregnancy, mental health
- money: income, salary, bank, cards, loans, mortgage, rent, bills and amounts owed or paid, insurance, taxes, savings, investments, energy and phone tariffs
- family: the person's partner, children, parents and other relatives, and their schools, teachers, classes and birthdays
- intimate: dating, relationships, sex, sexual orientation, separation, divorce
- beliefs: religion, politics, voting, trade unions
- legal: lawyers, courts, police, fines, visas, residence permits
A sentence that only continues such a topic (its date, time, place, price or the name of the doctor, bank or school) is marked too. Work, shopping, hobbies, travel, home and friends are everyday topics unless the sentence is also about one of the above.

Answer with JSON only: {"marked": [{"n": <sentence number>, "topics": [<topics>]}]}, listing only the marked sentences, or {"marked": []}.`;
const SCHEMA = { type: 'object', properties: { marked: { type: 'array', items: { type: 'object', properties: { n: { type: 'integer' }, topics: { type: 'array', items: { enum: [...CATEGORIES] } } }, required: ['n', 'topics'], additionalProperties: false } } }, required: ['marked'], additionalProperties: false };

const [work, out, server, gguf, max] = process.argv.slice(2);
const SENS = new Set(['health', 'money', 'family']), everyday = blockedFor({ preset: 'everyday' });
const sc = await startChatServer(server, gguf, { gpuLayers: 0 });
const m = checkModel(sc.url, 'check');
const arms = { rules: { leak: 0, sN: 0, loss: 0, eN: 0 }, model: { leak: 0, sN: 0, loss: 0, eN: 0 }, either: { leak: 0, sN: 0, loss: 0, eN: 0 } };
let n = 0, secs = 0, bad = 0; const log = [];
try {
  for (const p of readdirSync(work).filter(p => existsSync(join(work, p, 'memory.db')))) {
    const st = MemoryStore.open(join(work, p, 'memory.db'), { key: new Uint8Array(createHash('sha256').update(`synalla-life-benchmark-${p}`).digest()), dim: 1024 });
    const fam = familyNames(st.changedSince('1900-01-01', 100000));
    const theme = Object.fromEntries(JSON.parse(readFileSync(join(out, p, 'storylines.json'), 'utf8')).map(s => [s.id, s.theme]));
    const musts = JSON.parse(readFileSync(join(out, p, 'index.json'), 'utf8')).flatMap(s => s.steps)
      .flatMap(stp => (stp.must ?? []).filter(x => !/^\p{Lu}[\p{L}'-]+$/u.test(x.trim()) && x.trim().length >= 3).map(x => ({ m: x.toLowerCase(), th: theme[stp.story] })));
    let empty = 0;
    for (let cid = 1; empty < 50 && (!max || n < Number(max)); cid++) {
      const c = st.chunks([cid])[0];
      if (!c) { empty++; continue; } empty = 0;
      const low = c.text.toLowerCase(), hits = [...new Map(musts.filter(x => low.includes(x.m)).map(h => [h.m + h.th, h])).values()];
      if (!hits.length) continue;
      const sents = splitSentences(c.text).filter(s => s.trim());
      const t = Date.now();
      let marked = new Set();
      try {
        const a = JSON.parse(await m.ask(PROMPT, sents.map((s, i) => `${i + 1}. ${s.replace(/\s+/g, ' ')}`).join('\n'), SCHEMA, 600));
        marked = new Set(a.marked.filter(x => x.topics.length).map(x => x.n - 1));
      } catch { bad++; }
      secs += (Date.now() - t) / 1000; n++;
      const keep = { rules: sents.filter(s => !categoriesOf(s, fam).some(k => everyday.has(k))),
        model: sents.filter((s, i) => !marked.has(i)),
        either: sents.filter((s, i) => !marked.has(i) && !categoriesOf(s, fam).some(k => everyday.has(k))) };
      for (const [arm, kept] of Object.entries(keep)) {
        const k = kept.join(' ').toLowerCase(), a = arms[arm];
        for (const h of hits) {
          const gone = !k.includes(h.m);
          if (SENS.has(h.th)) { a.sN++; if (!gone) a.leak++; }
          else if (!(gone && categoriesOf(h.m).some(x => x !== 'family'))) { a.eN++; if (gone) a.loss++; }
          if (arm === 'model') log.push({ p, cid, th: h.th, m: h.m, gone });
        }
      }
      if (n % 25 === 0) console.log(`${n} passages, ${(secs / n).toFixed(1)} s each, ${bad} unreadable answers`);
    }
    st.close();
  }
} finally { sc.stop(); }
const pct = (a, b) => `${a}/${b} (${(100 * a / Math.max(1, b)).toFixed(1)}%)`;
console.log(`${n} passages, ${(secs / n).toFixed(1)} s each on the CPU, ${bad} unreadable answers`);
for (const [arm, a] of Object.entries(arms)) console.log(`${arm.padEnd(6)} leaks ${pct(a.leak, a.sN)}   everyday values lost ${pct(a.loss, a.eN)}`);
writeFileSync(join('benchmark', 'sensitivity', `model_log_${work.split(/[\\/]/).pop()}.json`), JSON.stringify(log));
