// SPDX-FileCopyrightText: 2026 Serge Versillé
// SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Synalla-Commercial

// Retrieval-only check of "Raw-RAG" (Bao et al., arXiv 2610.30755) against Synalla's shipped recall, on the stores the
// published life-session and agent-session runs built. No answering model: each arm's passages are checked for the
// sessions (and, on life sessions, the exact fact strings) each question was written from.
//
// Arms
//   A25   shipped: BM25 + vectors fused by reciprocal rank, top 25 chunks (~1,600 chars), no reranker
//   A15   same, top 15
//   Arr15 fused top 50, reranked (Qwen3-Reranker-0.6B), top 15
//   R15   the paper: each session serialized with message timestamps, ~256-token windows (1,024 chars, 128 overlap),
//         dense top 128, reranked, top 15, each window expanded to the whole messages it touches
//   Rd15  R without the reranker: dense top 15 (the paper's ablation)
// The paper used Qwen3-Embedding-4B + Qwen3-Reranker-4B (or OpenAI + Cohere); this uses the 0.6B pair Synalla ships.
//
// Needs the embedder on :5941 and a llama-server --reranking on :5942 (lib.mjs has the arms).
//   node --import ./tools/ts-resolve.mjs benchmark/rawrag/retrieval.mjs life|agent [--only L01] [--limit N]
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { arms as armPassages, outDir, person } from './lib.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2), SETNAME = args[0];
const opt = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
const log = s => process.stderr.write(`${new Date().toISOString().slice(11, 19)} ${s}\n`);
if (!['life', 'agent'].includes(SETNAME)) throw new Error('usage: retrieval.mjs life|agent');
const OUT = outDir(SETNAME);
const RES = join(HERE, `retrieval_${SETNAME}.jsonl`);

// --- questions, with the sessions (by number) they were written from and, on life sessions, the fact strings ---
function loadQuestions() {
  const qs = JSON.parse(readFileSync(join(OUT, 'questions.json'), 'utf8'));
  if (SETNAME === 'agent') return qs.map(q => ({ id: q.id, person: q.persona, type: q.type, question: q.question, steps: q.sessions.map(n => ({ n, must: [] })) }));
  const idx = {};
  return qs.map(q => {
    const index = idx[q.person] ??= JSON.parse(readFileSync(join(OUT, q.person, 'index.json'), 'utf8'));
    const steps = q.storyline ? index.flatMap(s => s.steps.filter(t => t.story === q.storyline).map(t => ({ n: s.n, step: t.step, must: t.must ?? [] }))) : [];
    return { id: q.id, person: q.person, type: q.type, question: q.question, steps };
  });
}

const STOP = new Set('the and for are was were with from that this into onto than then her his its our their your a an of on in at to by is be or'.split(' '));
const words = m => (m.toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N},.'’-]*[\p{L}\p{N}]|[\p{N}]/gu) ?? []).filter(w => !STOP.has(w) && (w.length >= 3 || /\d/.test(w)));

// --- scoring: which source sessions came back, and (life) whether each step's fact strings appear in their text ---
function score(q, got, sessByItem) {
  const nums = new Set(got.map(g => sessByItem.get(g.item)));
  const src = [...new Set(q.steps.map(s => s.n))];
  const latest = src.length ? Math.max(...src) : null;
  const textBy = new Map();
  for (const g of got) { const n = sessByItem.get(g.item); textBy.set(n, (textBy.get(n) ?? '') + '\n' + g.text.toLowerCase()); }
  // sessions paraphrase the timeline ("1,450 euros on the 4th" is said as "1,450 euros ... the 4th"): every content
  // word and number of each fact string must appear in the text returned from that session
  const stepOk = s => s.must.length > 0 && s.must.every(m => { const t = textBy.get(s.n) ?? ''; return words(m).every(w => t.includes(w)); });
  const withMust = q.steps.filter(s => s.must.length);
  const last = withMust.filter(s => s.n === Math.max(...withMust.map(x => x.n)));
  return {
    any: src.length ? src.some(n => nums.has(n)) : null,
    latest: latest === null ? null : nums.has(latest),
    all: src.length ? src.every(n => nums.has(n)) : null,
    factLatest: withMust.length ? last.every(stepOk) : null,
    factAll: withMust.length ? withMust.every(stepOk) : null,
    chars: got.reduce((s, g) => s + g.text.length, 0),
  };
}

async function main() {
  const qs = loadQuestions().filter(q => q.steps.length);
  const only = opt('--only'), limit = Number(opt('--limit', '0'));
  const done = new Set(existsSync(RES) ? readFileSync(RES, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l).id) : []);
  const people = [...new Set(qs.map(q => q.person))].filter(p => !only || p === only);
  let count = 0;
  for (const p of people) {
    const todo = qs.filter(q => q.person === p && !done.has(q.id));
    if (!todo.length) continue;
    const t0 = Date.now();
    const ctx = await person(SETNAME, p);
    try {
      const st = ctx.store.stats();
      log(`${p}: store ${st.items} items / ${st.chunks} chunks; raw ${ctx.wins.length} windows embedded in ${Math.round((Date.now() - t0) / 1000)} s`);
      for (const q of todo) {
        if (limit && count >= limit) return;
        const t1 = Date.now();
        const arms = await armPassages(ctx, q.question);
        const row = { id: q.id, person: p, type: q.type, seconds: Math.round((Date.now() - t1) / 100) / 10,
          ...Object.fromEntries(Object.entries(arms).map(([k, v]) => [k, score(q, v, ctx.sessByItem)])) };
        appendFileSync(RES, JSON.stringify(row) + '\n');
        count++;
        log(`${q.id} ${row.seconds}s A25 ${row.A25.latest}/${row.A25.factLatest} Arr15 ${row.Arr15.latest}/${row.Arr15.factLatest} R15 ${row.R15.latest}/${row.R15.factLatest} Rd15 ${row.Rd15.latest}/${row.Rd15.factLatest}`);
      }
    } finally { ctx.close(); }
  }
}

function summary() {
  const rows = readFileSync(RES, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l));
  const arms = ['A25', 'A15', 'Arr15', 'R15', 'Rd15'], metrics = ['any', 'latest', 'all', 'factLatest', 'factAll'];
  const pct = (rs, a, m) => { const v = rs.map(r => r[a][m]).filter(x => x !== null); return v.length ? (100 * v.filter(Boolean).length / v.length).toFixed(1) : '-'; };
  const kchars = (rs, a) => (rs.reduce((s, r) => s + r[a].chars, 0) / rs.length / 1000).toFixed(1);
  let md = `## ${SETNAME} sessions: ${rows.length} questions\n\n| Arm | ${metrics.join(' | ')} | context (k chars) |\n|---|${metrics.map(() => '---:').join('|')}|---:|\n`;
  for (const a of arms) md += `| ${a} | ${metrics.map(m => pct(rows, a, m)).join(' | ')} | ${kchars(rows, a)} |\n`;
  md += `\nBy type, latest source session found${SETNAME === 'life' ? ' / its fact strings found' : ''}:\n\n| Type | n | ${arms.join(' | ')} |\n|---|---:|${arms.map(() => '---:').join('|')}|\n`;
  for (const t of [...new Set(rows.map(r => r.type))]) {
    const rs = rows.filter(r => r.type === t);
    md += `| ${t} | ${rs.length} | ${arms.map(a => SETNAME === 'life' ? `${pct(rs, a, 'latest')} / ${pct(rs, a, 'factLatest')}` : pct(rs, a, 'latest')).join(' | ')} |\n`;
  }
  // paired bootstrap on factLatest (life) or latest (agent): R15 and Arr15 minus A25
  const m = SETNAME === 'life' ? 'factLatest' : 'latest';
  const paired = b => rows.filter(r => r.A25[m] !== null).map(r => +r[b][m] - +r.A25[m]);
  let seed = 1; const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  md += `\nPaired bootstrap on "${m}" vs A25 (10,000 resamples):\n\n`;
  for (const b of ['A15', 'Arr15', 'R15', 'Rd15']) {
    const d = paired(b), n = d.length, means = [];
    for (let k = 0; k < 10000; k++) { let s = 0; for (let i = 0; i < n; i++) s += d[Math.floor(rnd() * n)]; means.push(s / n); }
    means.sort((x, y) => x - y);
    md += `- ${b} − A25: ${(100 * d.reduce((x, y) => x + y, 0) / n).toFixed(1)} (${(100 * means[250]).toFixed(1)} to ${(100 * means[9750]).toFixed(1)})\n`;
  }
  writeFileSync(join(HERE, `SUMMARY_${SETNAME}.md`), md);
  console.log(md);
}

(args.includes('--summary') ? Promise.resolve(summary()) : main())
  .then(() => process.exit(0), e => { log(`FAILED ${e.stack ?? e}`); process.exit(1); });
