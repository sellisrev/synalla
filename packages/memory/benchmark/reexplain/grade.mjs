// SPDX-FileCopyrightText: 2026 Serge Versillé
// SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Synalla-Commercial
// Grades task answers (DESIGN.md): USED / ASKED / WRONG / PARTIAL, by the other model family (`fast`, temperature 0),
// then every ASKED, WRONG and PARTIAL and 20 random USED are read by hand before totals.
//   node grade.mjs out/questions.json out/answers_D.jsonl ... -> out/grades.json
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
const [qfile, ...files] = process.argv.slice(2), API = 'http://127.0.0.1:9090', out = new URL('out/grades.json', import.meta.url);
const Q = Object.fromEntries(JSON.parse(readFileSync(qfile, 'utf8')).map(q => [q.id, q]));
const done = existsSync(out) ? JSON.parse(readFileSync(out, 'utf8')) : {};
const schema = { type: 'object', additionalProperties: false, required: ['why', 'grade'], properties: { why: { type: 'string' }, grade: { type: 'string', enum: ['USED', 'ASKED', 'WRONG', 'PARTIAL'] } } };
for (const f of files) for (const l of readFileSync(f, 'utf8').split('\n').filter(Boolean)) {
  const a = JSON.parse(l), key = `${a.arm}:${a.id}`, q = Q[a.id];
  if (done[key] || !q) continue;
  const prompt = `A person asked their AI assistant to do a task. The task needs one fact the person told the assistant weeks ago.\n`
    + `TASK: ${q.question}\nTHE FACT, AS TRUE NOW: ${q.gold}\n${q.earlier.length ? `EARLIER VALUES, NO LONGER TRUE: ${q.earlier.join('; ')}\n` : ''}`
    + `ASSISTANT'S REPLY:\n${String(a.answer ?? '').slice(0, 4000)}\n\n`
    + `Grade the reply: USED = it uses the fact with its true-now value (same meaning; wording may differ) and does not ask for it; `
    + `ASKED = it asks the person for the fact, or says it does not know or have it, instead of using it; WRONG = it uses an earlier or a different, invented value; `
    + `PARTIAL = it uses part of the fact and asks for the rest, or hedges between values. Reply as JSON {"why": "<one sentence>", "grade": "..."}.`;
  const r = await fetch(`${API}/v1/chat/completions`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({
    model: 'fast', temperature: 0, max_tokens: 400, chat_template_kwargs: { enable_thinking: false }, messages: [{ role: 'user', content: prompt }],
    response_format: { type: 'json_schema', json_schema: { name: 'g', strict: true, schema } } }) });
  done[key] = JSON.parse((await r.json()).choices[0].message.content);
  writeFileSync(out, JSON.stringify(done, null, 1));
}
const by = {};
for (const [k, g] of Object.entries(done)) { const arm = k.split(':')[0]; (by[arm] ||= { USED: 0, ASKED: 0, WRONG: 0, PARTIAL: 0 })[g.grade]++; }
console.log(JSON.stringify(by));
