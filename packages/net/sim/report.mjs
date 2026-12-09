// SPDX-FileCopyrightText: 2026 Serge Versillé
// SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Synalla-Commercial
//
// Report for a circle run: delivery, asks and answers, owner verdicts, and planted matches against the truth.
// Usage: node report.mjs <run dir>

import { readFileSync, existsSync, readdirSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const run = process.argv[2];
const truth = JSON.parse(readFileSync(join(here, '..', '..', 'memory', 'benchmark', 'circle', 'out', 'truth.json'), 'utf8'));
const graph = JSON.parse(readFileSync(join(run, 'graph.json'), 'utf8'));
const ids = Object.keys(graph.pub);
const byPub = Object.fromEntries(Object.entries(graph.pub).map(([k, v]) => [v, k]));
const jl = p => existsSync(p) ? readFileSync(p, 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l)) : [];
const ev = Object.fromEntries(ids.map(id => [id, jl(join(run, id, 'events.jsonl'))]));
const br = Object.fromEntries(ids.map(id => [id, jl(join(run, id, 'brain.jsonl'))]));
const st = Object.fromEntries(ids.map(id => [id, JSON.parse(readFileSync(join(run, id, 'state.json'), 'utf8'))]));

// Delivery (tracked messages: asks and answers; acks are not tracked).
let delivered = 0, failed = 0, pending = 0; const delays = [], attempts = [];
for (const id of ids) {
  for (const d of Object.values(st[id].delivered)) { delivered++; delays.push(d.ackedAt - d.first); attempts.push(d.attempts); }
  failed += Object.keys(st[id].failed).length; pending += Object.keys(st[id].pending).length;
}
delays.sort((a, b) => a - b);
const q = p => delays.length ? delays[Math.min(delays.length - 1, Math.floor(p * delays.length))] : null;

// Reachability: offerer is tier A for the needer (contact, or vouched by the needer or one of the needer's contacts).
const vouchedBy = Object.fromEntries(ids.map(id => [id, new Set(graph.vouches[id])]));
const tierA = (needer, offerer) => graph.contacts[needer].includes(offerer)
  || [needer, ...graph.contacts[needer]].some(x => vouchedBy[x]?.has(offerer));
const outDir = join(here, '..', '..', 'memory', 'benchmark', 'circle', 'out');
const placeBound = existsSync(join(outDir, 'place_bound.json')) ? JSON.parse(readFileSync(join(outDir, 'place_bound.json'), 'utf8')) : {};
const cityOf = Object.fromEntries(truth.members.map(m => [m.id, m.city]));
const ownerOf = Object.fromEntries(truth.members.flatMap(m => m.offers.map(o => [o.id, m.id])));
const needOf = Object.fromEntries(truth.members.flatMap(m => m.needs.map(n => [n.id, { member: m.id, ...n }])));
const planted = truth.matches.map(x => ({ need: needOf[x.need], offer: x.offer, offerer: ownerOf[x.offer] }))
  .filter(x => ids.includes(x.need.member) && ids.includes(x.offerer));
const got = new Set(), useful = new Set();
for (const id of ids) for (const b of br[id]) if (b.ev === 'match') {
  const key = `${id}|${b.entry.toUpperCase().replace('-O', '-o')}`;
  got.add(key); if (b.useful) useful.add(key);
}
const rows = planted.map(p => {
  const key = `${p.need.member}|${p.offer}`;
  const asked = br[p.need.member].some(b => b.ev === 'owner_on_ask' && b.topic === p.need.topic && b.send);
  // A planted match only counts as possible when place allows it (a place-bound offer from another city cannot help).
  const placeOk = !placeBound[p.offer.toLowerCase()] || cityOf[p.need.member] === cityOf[p.offerer];
  return { need: p.need.id, topic: p.need.topic, offer: p.offer, placeOk, reachable: tierA(p.need.member, p.offerer), asked, received: got.has(key), useful: useful.has(key) };
});
const allMatches = ids.flatMap(id => br[id].filter(b => b.ev === 'match'));
const needs = ids.flatMap(id => br[id].filter(b => b.ev === 'need_found'));
const asks = ids.flatMap(id => br[id].filter(b => b.ev === 'owner_on_ask'));
const count = (xs, f) => xs.filter(f).length;
const plantedNeeds = truth.members.filter(m => ids.includes(m.id)).flatMap(m => m.needs.map(n => `${m.id}|${n.topic}`));
const foundNeeds = new Set(needs.filter(n => n.confidence >= 0.9).map(n => `${ids.find(id => br[id].includes(n))}|${n.topic}`));

const out = {
  run, members: ids.length,
  delivery: { tracked: delivered + failed + pending, acked: delivered, reported_cannot_deliver: failed, still_pending: pending,
    ack_seconds: { p50: q(0.5), p90: q(0.9), p99: q(0.99), max: delays.at(-1) ?? null }, max_attempts: Math.max(0, ...attempts) },
  errors: Object.fromEntries(ids.map(id => [id, count(ev[id], e => /failed|cannot|wrong|stray/.test(e.ev))]).filter(([, n]) => n)),
  brain: {
    sessions_released: ids.reduce((n, id) => n + count(br[id], b => b.ev === 'session_released'), 0),
    needs_found: needs.length, needs_at_0_9: count(needs, n => n.confidence >= 0.9),
    planted_needs: plantedNeeds.length, planted_needs_found_0_9: plantedNeeds.filter(k => foundNeeds.has(k)).length,
    owner_sent: count(asks, a => a.send), owner_declined: count(asks, a => !a.send),
    answers_received: allMatches.length, judged_useful: count(allMatches, m => m.useful),
    llm_failures: ids.reduce((n, id) => n + count(br[id], b => /failed/.test(b.ev)), 0),
  },
  planted_matches: {
    total: rows.length, place_ok: count(rows, r => r.placeOk), reachable: count(rows, r => r.reachable), place_ok_and_reachable: count(rows, r => r.placeOk && r.reachable), asked: count(rows, r => r.asked),
    received: count(rows, r => r.received), received_of_possible_and_asked: `${count(rows, r => r.received && r.placeOk && r.reachable && r.asked)}/${count(rows, r => r.placeOk && r.reachable && r.asked)}`,
    judged_useful: count(rows, r => r.useful),
  },
  rows,
};
writeFileSync(join(run, 'report.json'), JSON.stringify(out, null, 1));
const { rows: _r, ...short } = out;
console.log(JSON.stringify(short, null, 1));
