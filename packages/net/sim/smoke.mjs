// SPDX-FileCopyrightText: 2026 Serge Versillé
// SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Synalla-Commercial
//
// Smoke test: 4 members, 3 relays, one member offline for a while, one relay down for a minute.
//   A inbox r1,r2   B inbox r2,r3   C inbox r3 only   D inbox r1 only;   discovery: all three.
//   Vouches/contacts: A-B, B-C, C-D.
//   1. A asks "bike-repair" -> B answers with its entry.
//   2. D goes offline; C asks D "tax-help"; D comes back 90 s later -> gets it, answers.
//   3. r3 goes down; B asks C "tax-help" (C reads only r3) -> retries until r3 is back -> C answers.
// Pass = every tracked message acked, every expected answer received, no cannot_deliver.
// Usage: node smoke.mjs   (relays must be up: wsl -d Ubuntu-24.04 -- bash relays.sh start)

import { fork } from 'node:child_process';
import { relaysUp } from './relays_up.mjs';
import { mkdirSync, writeFileSync, readFileSync, existsSync, appendFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const run = join(here, 'runs', 'smoke-' + new Date().toISOString().replace(/[:.]/g, '-'));
const state = join(run, 'state'); mkdirSync(state, { recursive: true });
const faults = join(state, 'faults.json'); writeFileSync(faults, '{}');
const env = { ...process.env, NODE_EXTRA_CA_CERTS: join(here, 'tls', 'ca.pem') };
const R = i => `wss://127.0.0.1:${7710 + i}`;
const sleep = s => new Promise(r => setTimeout(r, s * 1000));
const say = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

relaysUp();
const front = fork(join(here, 'front.mjs'), [faults, join(state, 'front.jsonl')], { env, stdio: 'inherit' });
await sleep(1);

const entry = (id, type, topic, text) => ({ v: 'circle/1', id, type, topic, tags: [], text, expires: 1900000000 });
const members = {
  A: { inbox: [R(1), R(2)], entries: [] },
  B: { inbox: [R(2), R(3)], entries: [entry('b-1', 'help', 'bike-repair', 'I fix bikes on Saturdays, bring the parts.')] },
  C: { inbox: [R(3)], entries: [entry('c-1', 'help', 'tax-help', 'I can check an Austrian tax return with you.')] },
  D: { inbox: [R(1)], entries: [entry('d-1', 'recommend', 'tax-help', 'My accountant in Graz takes small clients.')] },
};
const procs = {};
function start(name) {
  const dir = join(run, name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'config.json'), JSON.stringify({ name, inboxRelays: members[name].inbox, discoveryRelays: [R(1), R(2), R(3)],
    entries: members[name].entries, retrySeconds: 20, windowSeconds: 900 }));
  procs[name] = fork(join(here, 'member_proc.mjs'), [dir], { env, stdio: 'inherit' });
  say('start', name);
}
function stop(name) { procs[name].send('stop'); say('stop', name); }
const owner = (name, action) => appendFileSync(join(run, name, 'owner.jsonl'), JSON.stringify(action) + '\n');
const pub = {};

for (const n of Object.keys(members)) start(n);
for (const n of Object.keys(members)) { while (!existsSync(join(run, n, 'pubkey.txt'))) await sleep(0.2); pub[n] = readFileSync(join(run, n, 'pubkey.txt'), 'utf8'); }
const links = { A: ['B'], B: ['A', 'C'], C: ['B', 'D'], D: ['C'] };
for (const [n, ls] of Object.entries(links)) {
  owner(n, { do: 'contacts', pubkeys: ls.map(x => pub[x]) });
  for (const x of ls) owner(n, { do: 'vouch', pubkey: pub[x] });
}
await sleep(5);

say('1. A asks bike-repair');
owner('A', { do: 'ask', type: 'help', topic: 'bike-repair' });
await sleep(10);

say('2. D offline; C asks tax-help (to D)');
stop('D');
await sleep(3);
owner('C', { do: 'ask', type: 'help', topic: 'tax-help', to: [pub.D] });
await sleep(90);
start('D');
await sleep(20);

say('3. r3 down; B asks C tax-help');
writeFileSync(faults, JSON.stringify({ r3: { down: true } }));
await sleep(2);
owner('B', { do: 'ask', type: 'help', topic: 'tax-help', to: [pub.C] });
await sleep(60);
writeFileSync(faults, '{}');
say('r3 back');

// Wait for everything to settle (max 4 min).
for (let i = 0; i < 48; i++) {
  await sleep(5);
  const pending = Object.keys(members).reduce((n, x) => n + Object.keys(JSON.parse(readFileSync(join(run, x, 'state.json'), 'utf8')).pending).length, 0);
  if (pending === 0 && i > 2) break;
}
for (const n of Object.keys(members)) stop(n);
front.kill();
await sleep(2);

// Report.
const evs = n => readFileSync(join(run, n, 'events.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l));
const all = Object.fromEntries(Object.keys(members).map(n => [n, evs(n)]));
const answers = n => all[n].filter(e => e.ev === 'answer').map(e => e.entry);
const st = n => JSON.parse(readFileSync(join(run, n, 'state.json'), 'utf8'));
const checks = [
  ['A got b-1', answers('A').includes('b-1')],
  ['C got d-1 after D came back', answers('C').includes('d-1')],
  ['B got c-1 after r3 came back', answers('B').includes('c-1')],
  ['nothing pending', Object.keys(members).every(n => Object.keys(st(n).pending).length === 0)],
  ['no cannot_deliver', Object.keys(members).every(n => !all[n].some(e => e.ev === 'cannot_deliver'))],
];
const acked = Object.keys(members).flatMap(n => all[n].filter(e => e.ev === 'acked'));
console.log('\n=== smoke result', run);
for (const [k, v] of checks) console.log(v ? 'PASS' : 'FAIL', k);
console.log('acked messages:', acked.length, 'max attempts:', Math.max(...acked.map(e => e.attempts)), 'max seconds to ack:', Math.max(...acked.map(e => e.afterS)));
console.log('duplicates seen:', Object.values(all).flat().filter(e => e.ev === 'duplicate').length, ' re-acks:', Object.values(all).flat().filter(e => e.ev === 'reack').length);
writeFileSync(join(run, 'result.json'), JSON.stringify({ checks, acked: acked.length }, null, 1));
process.exit(checks.every(c => c[1]) ? 0 : 1);
