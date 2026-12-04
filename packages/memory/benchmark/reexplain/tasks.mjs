// SPDX-FileCopyrightText: 2026 Serge Versillé
// SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Synalla-Commercial

// "You re-explain less" (DESIGN.md): the tasks.
//   node benchmark/reexplain/tasks.mjs pick            -> out/plan.json (3 storylines per test person, no model)
//   node benchmark/reexplain/tasks.mjs write [--url]   -> out/tasks.json (task texts by the local model, checked)
// A task needs the storyline's value as true at the end (truth.json "now") and must not contain it: the agent can only
// do it by using its memory or by asking the person again.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url)), OUT = join(HERE, 'out'), SET = join(HERE, '..', 'life-sessions', 'out');
mkdirSync(OUT, { recursive: true });
const argv = process.argv.slice(2), cmd = argv[0];
const opt = (k, d) => { const i = argv.indexOf(k); return i > 0 ? argv[i + 1] : d; };
const SEED = 'synalla-reexplain-2026-11-30';
const h = (...p) => parseInt(createHash('sha256').update([SEED, ...p].join('|')).digest('hex').slice(0, 8), 16);
const people = readdirSync(SET).filter(d => /^L\d\d$/.test(d)).sort();
const tokens = v => String(v).toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').split(/[^a-z0-9]+/).filter(Boolean);
// Words that give a value away: any token with a digit, or a word of 3+ letters that is not a function word or a unit
// (weekdays and times of day stay banned: in "Thursdays at 7 PM" the day is the information).
const COMMON = new Set(['the', 'and', 'for', 'del', 'des', 'der', 'die', 'das', 'von', 'van', 'les', 'euros', 'euro', 'pounds',
  'dollars', 'gbp', 'eur', 'usd', 'every', 'each', 'from', 'with', 'that', 'this', 'week', 'weeks', 'month', 'months', 'meters', 'minutes', 'hours']);
const words = v => tokens(v).filter(w => /\d/.test(w) || (w.length >= 3 && !COMMON.has(w)));

function pick() {
  const plan = [];
  for (const p of people) {
    const sl = JSON.parse(readFileSync(join(SET, p, 'storylines.json'), 'utf8'));
    const truth = Object.fromEntries(JSON.parse(readFileSync(join(SET, p, 'truth.json'), 'utf8')).map(t => [t.id, t]));
    const by = pat => sl.filter(s => s.pattern === pat && truth[s.id]?.now).sort((a, b) => h(p, a.id) - h(p, b.id));
    for (const s of [...by('plain').slice(0, 2), ...by('change').slice(0, 1)]) {
      const t = truth[s.id];
      plan.push({ id: `${p}-${s.id}`, person: p, storyline: s.id, pattern: s.pattern, theme: s.theme, thing: s.thing, now: t.now,
        earlier: t.history.length > 1 ? t.history.slice(0, -1).map(x => x[1]) : [] });
    }
  }
  writeFileSync(join(OUT, 'plan.json'), JSON.stringify(plan, null, 1));
  console.log(`${plan.length} tasks planned (${plan.filter(x => x.pattern === 'change').length} on a changed fact)`);
}

async function write() {
  const url = opt('--url', 'http://127.0.0.1:9090'), plan = JSON.parse(readFileSync(join(OUT, 'plan.json'), 'utf8'));
  const file = join(OUT, 'tasks.json'), done = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {};
  for (const t of plan) {
    if (done[t.id]) continue;
    const banned = [...new Set([...words(t.now), ...t.earlier.flatMap(words)])];
    const prompt = `A person asks their AI assistant to do a small everyday task. The task needs one fact the person told the `
      + `assistant weeks ago: their ${t.thing} is "${t.now}". Write the request as the person would say it, in one or two `
      + `sentences, in the first person, without stating that fact or any part of it (the assistant must know it or ask). `
      + `Make the task something only that fact makes possible (write a message, fill a form, plan a trip, set a reminder). `
      + `Reply as JSON {"task": "..."}.`;
    let task = null;
    for (let i = 0; i < 4 && !task; i++) {
      const r = await fetch(`${url}/v1/chat/completions`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({
        model: 'daily', temperature: 0.5, seed: h('w', t.id, i) % 100000, max_tokens: 400, chat_template_kwargs: { enable_thinking: false },
        messages: [{ role: 'user', content: prompt }],
        response_format: { type: 'json_schema', json_schema: { name: 'o', strict: true, schema: { type: 'object', additionalProperties: false, required: ['task'], properties: { task: { type: 'string' } } } } } }) });
      const x = JSON.parse((await r.json()).choices[0].message.content).task;
      if (!banned.some(w => tokens(x).includes(w))) task = x;
    }
    if (!task) { console.log(`${t.id} FAILED: every draft gave the fact away`); continue; }
    done[t.id] = { ...t, task };
    writeFileSync(file, JSON.stringify(done, null, 1));
    console.log(`${t.id} ok`);
  }
}

if (cmd === 'pick') pick();
else if (cmd === 'write') await write();
else console.log('usage: node tasks.mjs pick | write [--url http://127.0.0.1:9090]');
