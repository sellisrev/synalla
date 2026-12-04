// SPDX-FileCopyrightText: 2026 Serge Versillé
// SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Synalla-Commercial
// The "none" arm: the same answering model with no memory at all (the floor). Output like the harnesses' answers files.
import { readFileSync, appendFileSync, existsSync } from 'node:fs';
const [qfile, out] = process.argv.slice(2), URL = 'http://127.0.0.1:9090';
const done = new Set(existsSync(out) ? readFileSync(out, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l).id) : []);
for (const q of JSON.parse(readFileSync(qfile, 'utf8'))) {
  if (done.has(q.id)) continue;
  const t0 = Date.now();
  const r = await fetch(`${URL}/v1/chat/completions`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({
    model: 'daily', temperature: 0.2, max_tokens: 1500, chat_template_kwargs: { enable_thinking: false },
    messages: [{ role: 'system', content: 'You are the personal AI assistant of the person writing to you. Do what they ask. If you need a detail you do not have, ask them for it instead of guessing.' }, { role: 'user', content: q.question }] }) });
  const answer = (await r.json()).choices?.[0]?.message?.content ?? '';
  appendFileSync(out, JSON.stringify({ id: q.id, arm: 'N', answer, seconds: +((Date.now() - t0) / 1000).toFixed(1) }) + '\n');
}
console.log('N DONE');
