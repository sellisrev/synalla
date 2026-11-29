// SPDX-FileCopyrightText: 2026 Serge Versillé
// SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Synalla-Commercial

// Second probe: a prompt about the person only (decisions, people, plans, purchases, preferences, life events), not the
// code, on the same sessions, with the built-in Gemma 4 E4B on the processor. Compared by eye with the timeline.
// Usage: node benchmark/first_run/e4b_profile_probe.mjs <synalla home with the built-in check model> [person] [n]

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { startChatServer } from '../../src/models.ts';
import { httpChatModel } from '../../src/facts.ts';
import { parseSession, toStoreItem } from '../../src/import_claude_code.ts';

export const PROFILE_PROMPT = (owner) => `Below is one conversation between ${owner} and an AI assistant. List what it tells about ${owner}'s life
and work that a good personal assistant should remember: decisions taken, people and how they relate to ${owner}, plans
and appointments with their dates, purchases, preferences, places, and changes of mind. Skip code, file names, error
messages and technical details unless they are a decision ${owner} took (for example "chose Rust over Go").
Write one line per item, at most 8, each a short complete sentence with the concrete value (names, dates, amounts),
then " | " and the exact words from the conversation that show it. Write nothing else. If there is nothing, write NONE.

Conversation:
`;

const [home, person = 'P1', n = '5'] = process.argv.slice(2);
const models = join(home, 'models');
const server = readdirSync(models).map(d => join(models, d, 'llama-server.exe')).find(existsSync);
const set = join(import.meta.dirname, '..', 'agent-sessions', 'set', person);
const owner = { P1: 'Maya Okafor', P2: 'Jonas Weber', P4: 'Luca Bianchi' }[person] ?? 'the owner';
const files = readdirSync(join(set, 'sessions')).sort().slice(0, Number(n));
const s = await startChatServer(server, join(models, 'gemma-4-E4B_q4_0-it.gguf'), {});
try {
  const model = httpChatModel({ url: s.url, model: 'check' });
  const tl = JSON.parse(readFileSync(join(set, 'timeline.json'), 'utf8')), idx = JSON.parse(readFileSync(join(set, 'index.json'), 'utf8'));
  let total = 0;
  for (const f of files) {
    const it = toStoreItem(parseSession(readFileSync(join(set, 'sessions', f), 'utf8')));
    const t0 = Date.now();
    const out = await model.complete(PROFILE_PROMPT(owner) + it.text.slice(0, 12000));
    const secs = Math.round((Date.now() - t0) / 1000); total += secs;
    console.log(`\n## ${f} (${secs} s)`);
    for (const e of idx.find(x => x.n === Number(f.replace(/\D/g, '')))?.events ?? []) console.log(`  TRUTH ${e}: ${(tl.events ?? tl).find(x => x.id === e)?.fact}`);
    let facts = [];
    try { facts = JSON.parse(out).facts ?? []; } catch { console.log('  (not JSON) ' + out.slice(0, 300)); }
    for (const x of facts) console.log(`  - ${x.subject} | ${String(x.predicate).split(' | ')[0]} | ${x.object}`.slice(0, 220));
  }
  console.log(`\ntotal ${total} s`);
} finally { s.stop(); }
