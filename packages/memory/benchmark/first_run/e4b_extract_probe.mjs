// SPDX-FileCopyrightText: 2026 Serge Versillé
// SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Synalla-Commercial

// Probe before building the first-run page: can the built-in Gemma 4 E4B, on the processor, extract usable facts
// (extraction v2) from agent sessions in a time a person would wait? Five published sessions of one synthetic person.
// Usage: node benchmark/first_run/e4b_extract_probe.mjs <synalla home with the built-in check model> [person] [n]

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { startChatServer } from '../../src/models.ts';
import { httpChatModel, extractPending } from '../../src/facts.ts';
import { parseSession, toStoreItem } from '../../src/import_claude_code.ts';

const [home, person = 'P1', n = '5'] = process.argv.slice(2);
const models = join(home, 'models');
const server = readdirSync(models).map(d => join(models, d, 'llama-server.exe')).find(existsSync);
const gguf = join(models, 'gemma-4-E4B_q4_0-it.gguf');
const set = join(import.meta.dirname, '..', 'agent-sessions', 'set', person);
const owner = { P1: 'Maya Okafor', P2: 'Jonas Weber', P4: 'Luca Bianchi' }[person] ?? 'the owner';
const files = readdirSync(join(set, 'sessions')).sort().slice(0, Number(n));
const items = files.map(f => { const s = parseSession(readFileSync(join(set, 'sessions', f), 'utf8')); return { ...toStoreItem(s), file: f }; });
const store = { pendingExtraction: () => items, setFacts: (item, facts, _at, err) => { results.push({ item, facts, err }); return []; } };
const results = [];
const s = await startChatServer(server, gguf, {});
try {
  const model = httpChatModel({ url: s.url, model: 'check' });
  const t0 = Date.now();
  const times = [];
  let last = t0;
  await extractPending(store, model, owner, { limit: items.length, agentSessions: true, version: 2,
    onItem: (id, kept, dropped, err) => { const now = Date.now(); times.push(Math.round((now - last) / 1000)); last = now; console.log(`${id}: ${kept} kept, ${dropped} dropped${err ? ' ERROR ' + err : ''} (${times.at(-1)} s)`); } });
  console.log(`total ${Math.round((Date.now() - t0) / 1000)} s for ${items.length} sessions (${items.map(i => i.text.length).join(', ')} chars)`);
  for (const r of results) for (const f of r.facts) console.log(`  - ${f.subject} | ${f.predicate} | ${f.object}${f.valid_from ? ' | from ' + f.valid_from : ''}`);
  const tl = JSON.parse(readFileSync(join(set, 'timeline.json'), 'utf8'));
  const idx = JSON.parse(readFileSync(join(set, 'index.json'), 'utf8'));
  console.log('\nTimeline events these sessions reveal:');
  for (const f of files) for (const e of idx.find(x => x.n === Number(f.replace(/\D/g, '')))?.events ?? []) console.log(`  ${e}: ${(tl.events ?? tl).find(x => x.id === e)?.fact}`);
} finally { s.stop(); }
