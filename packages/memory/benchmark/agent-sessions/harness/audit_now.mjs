// SPDX-FileCopyrightText: 2026 Serge Versillé
// SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Synalla-Commercial

// Targeted check of the "true now" references (type now), one question at a time. The whole-person audit
// (audit_questions.mjs) missed a known case (P6-12: reference "0.3 since 19 Mar", but an April session commits
// "update model threshold to 0.4"), so here the model reads only the sessions dated on or after the reference's event
// and answers one narrow question: does any of them change the value? A "changed" answer must quote the session text
// (checked word for word against the sessions, or dropped). Model: the local `daily`, temperature 0.
// Output: <set>/audit_now.json and printed lines. Usage:
//   node benchmark/agent-sessions/harness/audit_now.mjs [--set out] [--url http://127.0.0.1:9090]
import { readFileSync, readdirSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const arg = (k, d) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d; };
const SET = resolve(HERE, '..', arg('--set', 'out')), URL = arg('--url', 'http://127.0.0.1:9090');
const norm = s => String(s ?? '').replace(/[’‘]/g, "'").replace(/[“”]/g, '"').replace(/\s+/g, ' ').trim().toLowerCase();

function sessions(person) {
  const dir = join(SET, person, 'sessions'), out = [];
  for (const f of readdirSync(dir).filter(x => x.endsWith('.jsonl')).sort()) {
    let day = '';
    const turns = [];
    for (const line of readFileSync(join(dir, f), 'utf8').split('\n')) {
      let j; try { j = JSON.parse(line); } catch { continue; }
      if (j.type !== 'user' && j.type !== 'assistant') continue;
      day ||= String(j.timestamp ?? '').slice(0, 10);
      const c = j.message?.content;
      const text = typeof c === 'string' ? c : Array.isArray(c) ? c.filter(x => x.type === 'text').map(x => x.text).join('\n') : '';
      if (text.trim()) turns.push(`${j.type === 'user' ? 'User' : 'Assistant'}: ${text.trim()}`);
    }
    out.push({ n: f.replace('.jsonl', ''), day, text: turns.join('\n') });
  }
  return out;
}

async function ask(text) {
  const r = await fetch(`${URL}/v1/chat/completions`, { method: 'POST', headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(1800000),
    body: JSON.stringify({ model: 'daily', messages: [{ role: 'user', content: text }], temperature: 0, max_tokens: 8000 }) });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  const t = (await r.json()).choices?.[0]?.message?.content ?? '';
  return JSON.parse(t.slice(t.indexOf('{'), t.lastIndexOf('}') + 1));
}

const qs = JSON.parse(readFileSync(join(SET, 'questions.json'), 'utf8')).filter(q => q.type === 'now');
const outFile = join(SET, 'audit_now.json');
const done = existsSync(outFile) ? JSON.parse(readFileSync(outFile, 'utf8')) : {};
for (const q of qs) {
  if (done[q.id]) continue;
  const timeline = JSON.parse(readFileSync(join(SET, q.persona, 'timeline.json'), 'utf8')).events;
  const since = q.events.map(id => timeline.find(e => e.id === id)?.date).filter(Boolean).sort().at(-1) ?? '0000';
  const later = sessions(q.persona).filter(s => s.day >= since);
  const text = later.map(s => `=== Session ${s.n} (${s.day})\n${s.text}`).join('\n\n');
  const prompt = `A memory benchmark asks: "${q.question}"\nIts reference answer (what is true at the end): "${q.reference}"\n\n`
    + `Below are the person's conversations with their AI assistant from ${since} on, in date order. Read them all, including code, `
    + `config files and commit messages the assistant wrote. Does any of them, after the reference value was set, change it to `
    + `something else (a new value adopted, a switch back, a later decision)? Only a real change counts, not a value merely `
    + `discussed, tried or rejected.\n\nReply with JSON only: {"changed": true|false, "new_value": "...", "quote": "<exact words `
    + `from the session showing the change, at most 300 characters>", "session": "NNN"} (new_value, quote, session only when `
    + `changed is true).\n\n${text}`;
  let v;
  try { v = await ask(prompt); } catch (e) { v = { error: e.message }; }
  if (v.changed) v.quote_found = !!v.quote && norm(text).includes(norm(v.quote).replace(/^\.\.\.|\.\.\.$/g, '').trim());
  done[q.id] = { ...v, since, sessions: later.length };
  writeFileSync(outFile, JSON.stringify(done, null, 1));
  console.log(`${q.id} ${v.error ? 'ERROR ' + v.error : v.changed ? `CHANGED -> ${v.new_value} (s${v.session}, quote ${v.quote_found ? 'found' : 'NOT found'})` : 'unchanged'}`);
}
console.log('NOW-AUDIT DONE');
