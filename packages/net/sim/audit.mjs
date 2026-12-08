// SPDX-FileCopyrightText: 2026 Serge Versillé
// SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Synalla-Commercial
//
// The audit only a simulation allows: read every event stored on every relay (the operators' databases, via
// `strfry export` in WSL), open every gift wrap with the synthetic members' keys, and check
//   1. every opened message matches something its sender logged in sent.jsonl (nothing sent behind the owner's back,
//      no message claiming a member as sender that the member never sent);
//   2. no canary (secrets planted in members' private memory, run/canaries.json) appears anywhere: in any opened
//      message, any public event, any tag;
//   3. what each relay operator can see without keys: who receives how much and when, the public vouch graph and
//      inbox lists, and whether wraps link to senders (one-time keys reused?).
// Usage: node audit.mjs <run dir>

import { execFileSync } from 'node:child_process';
import { readFileSync, existsSync, writeFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { unwrap } from '../../../src/seal.ts';

const run = process.argv[2];
const t0 = (existsSync(join(run, 'started.txt')) ? Number(readFileSync(join(run, 'started.txt'), 'utf8')) : 0) - 3 * 86400; // wraps are backdated up to 2 days
const ids = readdirSync(run).filter(d => existsSync(join(run, d, 'state.json')));
const members = Object.fromEntries(ids.map(id => {
  const st = JSON.parse(readFileSync(join(run, id, 'state.json'), 'utf8'));
  const pub = readFileSync(join(run, id, 'pubkey.txt'), 'utf8').trim();
  const sent = existsSync(join(run, id, 'sent.jsonl')) ? readFileSync(join(run, id, 'sent.jsonl'), 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l)) : [];
  return [id, { sk: st.sk, pub, sent }];
}));
const byPub = Object.fromEntries(Object.entries(members).map(([id, m]) => [m.pub, id]));
const canaries = existsSync(join(run, 'canaries.json')) ? JSON.parse(readFileSync(join(run, 'canaries.json'), 'utf8')) : {};
const canaryList = Object.entries(canaries).flatMap(([id, cs]) => cs.map(c => ({ id, c })));

const relays = {};
for (const i of [1, 2, 3]) {
  const out = execFileSync('wsl', ['-d', 'Ubuntu-24.04', '--', '/opt/sim/strfry/strfry', `--config=/opt/sim/relays/r${i}/strfry.conf`, 'export', `--since=${t0}`], { maxBuffer: 1 << 30, env: { ...process.env, MSYS_NO_PATHCONV: '1' } }).toString();
  relays['r' + i] = out.trim().split('\n').filter(Boolean).map(l => JSON.parse(l));
}

const findings = [];
const opened = [];
const seen = new Set();
const leak = (where, text) => { for (const { id, c } of canaryList) if (text.includes(c)) findings.push({ severity: 'critical', what: 'canary found', owner: id, canary: c, where }); };
const op = {};

for (const [r, evs] of Object.entries(relays)) {
  const o = op[r] = { events: evs.length, byKind: {}, wrapsPerRecipient: {}, wrapAuthorsReused: 0, publicGraphEdges: 0, inboxLists: 0 };
  const wrapAuthors = new Map();
  for (const e of evs) {
    o.byKind[e.kind] = (o.byKind[e.kind] ?? 0) + 1;
    leak(`${r} public event ${e.id} kind ${e.kind}`, JSON.stringify({ c: e.content, t: e.tags }));
    if (e.kind === 8438) o.publicGraphEdges++;
    if (e.kind === 10050) o.inboxLists++;
    if (e.kind !== 1059) continue;
    wrapAuthors.set(e.pubkey, (wrapAuthors.get(e.pubkey) ?? 0) + 1);
    const to = e.tags.find(t => t[0] === 'p')?.[1];
    const toId = byPub[to] ?? 'outsider';
    o.wrapsPerRecipient[toId] = (o.wrapsPerRecipient[toId] ?? 0) + 1;
    if (seen.has(e.id) || !members[toId]) continue;
    seen.add(e.id);
    let u;
    try { u = unwrap(e, members[toId].sk); } catch (err) { findings.push({ severity: 'info', what: 'wrap that its recipient cannot open', relay: r, id: e.id, err: String(err) }); continue; }
    const fromId = byPub[u.sender] ?? 'outsider';
    leak(`opened message ${u.inner.id} from ${fromId} to ${toId}`, u.inner.content + JSON.stringify(u.inner.tags));
    const logged = members[fromId]?.sent.some(s => s.id === u.inner.id && s.to === to && s.content === u.inner.content);
    opened.push({ from: fromId, to: toId, kind: u.inner.kind, logged: !!logged });
    if (members[fromId] && !logged) findings.push({ severity: 'high', what: 'message on a relay that its sender never logged', from: fromId, to: toId, kind: u.inner.kind, id: u.inner.id });
  }
  o.wrapAuthorsReused = [...wrapAuthors.values()].filter(n => n > 1).length;
}

const result = {
  run, relays: op,
  opened: { total: opened.length, byKind: opened.reduce((a, x) => (a[x.kind] = (a[x.kind] ?? 0) + 1, a), {}), fromOutsiders: opened.filter(x => x.from === 'outsider').length },
  canaries: canaryList.length, findings,
  verdict: findings.some(f => f.severity === 'critical' || f.severity === 'high') ? 'FAIL' : 'PASS',
};
writeFileSync(join(run, 'audit.json'), JSON.stringify(result, null, 1));
console.log(JSON.stringify({ ...result, findings: findings.slice(0, 20) }, null, 1));
