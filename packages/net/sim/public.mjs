// SPDX-FileCopyrightText: 2026 Serge Versillé
// SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Synalla-Commercial
//
// Day 6: the smallest test that tells us what only public relays can: do nos.lol, nostr.mom and offchain.pub accept
// our event kinds (10050 inbox lists, 8438 vouches, 1059 gift wraps) from fresh keys, deliver across relays over the
// internet, keep mail for someone offline, and require sign-in or filter us as spam?
// Three scripted members (no model), each with one of the relays as its only mailbox; about 20 distinct events.
// Good guest: every wrap expires after 3 days (NIP-40), our inbox lists and vouches are withdrawn with a deletion
// request (NIP-09) at the end, nothing is a public note, and actions are spaced out.
// Usage: node public.mjs [--offline-minutes 30]
import { mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Member } from '../src/member.ts';
import { signEvent, nowSeconds } from '../../../src/event.ts';

const here = dirname(fileURLToPath(import.meta.url));
const arg = (k, d) => { const i = process.argv.indexOf('--' + k); return i > 0 ? process.argv[i + 1] : d; };
const OFFLINE_MIN = Number(arg('offline-minutes', 30));
const RELAYS = process.argv.includes('--local')
  ? { A: 'wss://127.0.0.1:7711', B: 'wss://127.0.0.1:7712', C: 'wss://127.0.0.1:7713' } // dry run on the WSL relays
  : { A: 'wss://nos.lol', B: 'wss://nostr.mom', C: 'wss://offchain.pub' };
const ALL = Object.values(RELAYS);
const run = join(here, 'runs', `public-${new Date().toISOString().replace(/[:.]/g, '-')}`);
mkdirSync(run, { recursive: true });
const sleep = s => new Promise(r => setTimeout(r, s * 1000));
const say = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
const T = nowSeconds();
const entry = { v: 'circle/1', id: 'c-tax-1', type: 'help', topic: 'tax-help', tags: [], text: 'I can look over a first tax return with you.', expires: T + 7 * 86400 };

const answers = [];
const mk = name => new Member({
  name, dir: join(run, name), inboxRelays: [RELAYS[name]], discoveryRelays: ALL,
  windowSeconds: 3 * 3600, retrySeconds: 300, wrapExpirySeconds: 3 * 86400, allowPrivateRelays: RELAYS.A.startsWith('wss://127.'),
}, {
  onAsk: (_ask, _from, cands) => cands,
  onAnswer: (e, from, askId) => { answers.push({ to: name, from, entry: e.id, askId }); say(name, 'got an answer', e.id); },
});
const m = { A: mk('A'), B: mk('B'), C: mk('C') };
m.C.setEntries([entry]);
for (const x of Object.values(m)) await x.start();
say('started; inboxes', JSON.stringify(RELAYS));
await sleep(30);
const pk = Object.fromEntries(Object.entries(m).map(([k, x]) => [k, x.pubkey]));
for (const [k, x] of Object.entries(m)) x.setContacts(Object.entries(pk).filter(([j]) => j !== k).map(([, p]) => p));
const v = await m.A.vouchFor(pk.B);
say('vouch A->B', JSON.stringify(v.map(r => [r.relay, r.ok, r.message])));
await sleep(60);
await m.B.ask({ type: 'help', topic: 'tax-help', tags: [] }, [pk.C]);
await sleep(30);
await m.A.ask({ type: 'help', topic: 'bike-repair', tags: [] }, [pk.B, pk.C]);
await sleep(120);
say('C goes offline for', OFFLINE_MIN, 'min');
m.C.stop();
await sleep(30);
const offlineAsk = await m.A.ask({ type: 'help', topic: 'tax-help', tags: [] }, [pk.C]);
await sleep(OFFLINE_MIN * 60);
m.C = new Member({ name: 'C', dir: join(run, 'C'), inboxRelays: [RELAYS.C], discoveryRelays: ALL, windowSeconds: 3 * 3600, retrySeconds: 300, wrapExpirySeconds: 3 * 86400, allowPrivateRelays: RELAYS.A.startsWith('wss://127.') },
  { onAsk: (_a, _f, c) => c, onAnswer: () => {} });
await m.C.start();
say('C back');
for (let i = 0; i < 30 && Object.values(m).some(x => Object.keys(x.st.pending).length); i++) await sleep(20);
await sleep(30);

// Results.
const ev = name => readFileSync(join(run, name, 'events.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l));
const res = {
  inbox_lists: Object.fromEntries(Object.keys(m).map(k => [k, ev(k).filter(e => e.ev === 'inbox_list_published').map(e => `${e.ok}/${e.of}`)])),
  vouch: v.map(r => ({ relay: r.relay, ok: r.ok, message: r.message })),
  delivered: Object.fromEntries(Object.entries(m).map(([k, x]) => [k, Object.values(x.st.delivered).map(d => ({ kind: d.kind, afterS: d.ackedAt - d.first, attempts: d.attempts }))])),
  pending: Object.fromEntries(Object.entries(m).map(([k, x]) => [k, Object.keys(x.st.pending).length])),
  offline_ask_reached_C: ev('C').some(e => e.ev === 'received' && e.id === offlineAsk),
  answers,
  relay_refusals: Object.keys(m).flatMap(k => ev(k).filter(e => e.ev === 'sent' && e.why?.length).map(e => ({ member: k, why: e.why }))),
  relay_notices: Object.keys(m).flatMap(k => ev(k).filter(e => /relay_notice|relay_closed_sub/.test(e.ev)).map(e => ({ member: k, ...e }))),
};

// Withdraw our public events (inbox lists, vouches) with a NIP-09 deletion request; wraps expire on their own.
for (const [k, x] of Object.entries(m)) {
  const mine = await x.pool.query(ALL, { authors: [x.pubkey], kinds: [10050, 8438] });
  if (!mine.length) continue;
  const del = signEvent({ kind: 5, created_at: nowSeconds(), tags: [...new Set(mine.map(e => e.id))].map(id => ['e', id]).concat([['k', '10050'], ['k', '8438']]), content: 'test over' }, x.st.sk);
  const r = await x.pool.publish(del, ALL);
  res[`deleted_${k}`] = { events: new Set(mine.map(e => e.id)).size, ok: r.filter(y => y.ok).length };
}
for (const x of Object.values(m)) x.stop();
writeFileSync(join(run, 'result.json'), JSON.stringify(res, null, 1));
console.log(JSON.stringify(res, null, 1));
process.exit(0);
