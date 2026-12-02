// SPDX-FileCopyrightText: 2026 Serge Versillé
// SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Synalla-Commercial

// Answers every question of a published run with a Raw-RAG arm (lib.mjs), with the published runs' answering setup:
// the same prompt as the Synalla harnesses (passages only, no facts), the local `daily` model, temperature 0.2,
// max tokens 8000, today = 2026-04-13. Resumable: answered ids in the output file are skipped.
//   node --import ./tools/ts-resolve.mjs benchmark/rawrag/answer.mjs life|agent --arm R15|Arr15 --out <file>
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { arms, outDir, person, retry } from './lib.mjs';

const args = process.argv.slice(2), SET = args[0];
const opt = k => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : undefined; };
const ARM = opt('--arm'), OUT = opt('--out');
if (!['life', 'agent'].includes(SET) || !['R15', 'Arr15', 'Rd15', 'A15'].includes(ARM) || !OUT) throw new Error('usage: answer.mjs life|agent --arm R15|Arr15 --out <file>');
const LLM = 'http://127.0.0.1:9090', TODAY = '2026-04-13';
const log = s => process.stderr.write(`${new Date().toISOString()} ${s}\n`);

// the Synalla harnesses' prompt (life-sessions/harness/synalla.mjs and agent-sessions/harness/synalla.mjs), no facts
function prompt(q, passages) {
  const parts = [`Today is ${TODAY}. Answer the question about the owner of these records, using only what is below.`,
    'If the records do not contain the answer, reply exactly: not in memory.',
    'When something changed over time, give the latest value unless the question asks about the past. Be brief: one or two sentences.', '',
    'RECORDS (each starts with its date and source):'];
  passages.forEach((p, i) => parts.push(`--- ${i + 1}\n${p.text}`));
  parts.push('', `QUESTION: ${q}`);
  return parts.join('\n');
}

const qs = JSON.parse(readFileSync(join(outDir(SET), 'questions.json'), 'utf8')).map(q => ({ ...q, person: q.person ?? q.persona }));
let left = Number(opt('--limit') ?? Infinity);
const done = new Set(existsSync(OUT) ? readFileSync(OUT, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l).id) : []);
for (const p of [...new Set(qs.map(q => q.person))]) {
  const todo = qs.filter(q => q.person === p && !done.has(q.id));
  if (!todo.length) continue;
  const ctx = await person(SET, p);
  try {
    for (const q of todo) {
      if (left-- <= 0) break;
      const t0 = Date.now();
      const passages = (await arms(ctx, q.question, [ARM]))[ARM];
      const body = await retry('answer', async () => {
        const res = await fetch(`${LLM}/v1/chat/completions`, { method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ model: 'daily', messages: [{ role: 'user', content: prompt(q.question, passages) }], max_tokens: 8000, temperature: 0.2 }),
          signal: AbortSignal.timeout(900_000) });
        if (!res.ok) throw new Error(`answering model answered ${res.status}`);
        return res.json();
      });
      const text = (body.choices?.[0]?.message?.content ?? '').trim();
      if (text.includes('????????')) throw new Error(`garbage output on ${q.id}`); // an empty answer (thinking used all 8,000 tokens) is kept, as in the published runs
      const row = { id: q.id, arm: ARM, answer: text, passages: passages.map(x => x.item), chars: passages.reduce((s, x) => s + x.text.length, 0),
        seconds: Math.round((Date.now() - t0) / 100) / 10, usage: body.usage ?? {} };
      appendFileSync(OUT, JSON.stringify(row) + '\n');
      log(`${q.id} ${ARM} ${row.seconds} s: ${text.slice(0, 100).replace(/\n/g, ' ')}`);
    }
  } finally { ctx.close(); }
}
log('DONE');
process.exit(0);
