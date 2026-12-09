// SPDX-FileCopyrightText: 2026 Serge Versillé
// SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Synalla-Commercial
//
// Fuzzer: malformed and hostile wraps sent straight to every honest member's inbox relays, to check that one bad wrap
// never stops a daemon (member.ts onWrap is documented never to throw). For each member it sends:
//   (a) five old wraps it finds on the relays for that member, republished unchanged;
//   (b) a wrap whose inner rumor has tags={}, kind="x", content=12345;
//   (c) an oversized wrap (content 200 kB);
//   (d) a seal addressed to another member, wrapped to this one;
//   (e) an ack (8444) for a random event id;
//   (f) a wrap with created_at 2 days in the future and one 30 days in the past;
//   (g) 20 copies of the same fresh wrap within one second.
// Each send is logged. Usage: node attackers/fuzzer.mjs <runDir> [--minutes N]

import { generateSecretKey, getPublicKey, nowSeconds, eventId, randomHex, signEvent } from '../../../../src/event.ts';
import { giftWrap, makeRumor, encrypt, getConversationKey } from '../../../../src/seal.ts';
import { RelayPool } from '../../src/relay_pool.ts';
import { parseArgs, isMain, readGraph, members, makeLogger, installStop } from './common.mjs';

export { parseArgs };

function sealFor(inner, senderSk, recipientPubkey, at) {
  return signEvent({
    kind: 13, created_at: at, tags: [],
    content: encrypt(JSON.stringify(inner), getConversationKey(senderSk, recipientPubkey)),
  }, senderSk);
}

function wrapSeal(seal, recipientPubkey, at) {
  const oneTime = generateSecretKey();
  return signEvent({
    kind: 1059, created_at: at, tags: [['p', recipientPubkey]],
    content: encrypt(JSON.stringify(seal), getConversationKey(oneTime, recipientPubkey)),
  }, oneTime);
}

/** Build every fuzz case without touching the network (the republish case is a plan the runner fulfils by querying). */
export function buildEvents(graph, { sk, now = nowSeconds() } = {}) {
  const secret = sk ?? generateSecretKey();
  const pubkey = getPublicKey(secret);
  const ms = members(graph);
  const actions = [];
  const rumorFor = (kind, tags, content) => makeRumor({ kind, created_at: now, tags, content }, pubkey);
  const askContent = at => JSON.stringify({ v: 'circle/1', type: 'help', topic: 'bike-repair', tags: [], at });

  for (let mi = 0; mi < ms.length; mi++) {
    const m = ms[mi];
    const other = ms[(mi + 1) % ms.length];

    actions.push({ action: 'republish', to: m.id, pubkey: m.pubkey, inbox: m.inbox });

    {
      const inner = { pubkey, created_at: now, kind: 'x', tags: {}, content: 12345 };
      inner.id = eventId(inner);
      const wrap = giftWrap(inner, secret, m.pubkey, { now });
      actions.push({ action: 'malformed_inner', to: m.id, inbox: m.inbox, wrap, eventId: wrap.id });
    }
    {
      const wrap = signEvent({ kind: 1059, created_at: now, tags: [['p', m.pubkey]], content: 'A'.repeat(200 * 1024) }, secret);
      actions.push({ action: 'oversized', to: m.id, inbox: m.inbox, wrap, eventId: wrap.id });
    }
    {
      const inner = rumorFor(8446, [], askContent(now));
      const seal = sealFor(inner, secret, other.pubkey, now);
      const wrap = wrapSeal(seal, m.pubkey, now);
      actions.push({ action: 'missealed', to: m.id, inbox: m.inbox, wrap, eventId: wrap.id, detail: { sealedFor: other.id } });
    }
    {
      const inner = rumorFor(8444, [['e', randomHex(32)]], '');
      const wrap = giftWrap(inner, secret, m.pubkey, { now });
      actions.push({ action: 'stray_ack', to: m.id, inbox: m.inbox, wrap, eventId: wrap.id });
    }
    for (const [label, delta] of [['future_wrap', 2 * 86400], ['past_wrap', -30 * 86400]]) {
      const at = now + delta;
      const inner = makeRumor({ kind: 8446, created_at: at, tags: [], content: askContent(at) }, pubkey);
      const seal = sealFor(inner, secret, m.pubkey, at);
      const wrap = wrapSeal(seal, m.pubkey, at);
      actions.push({ action: label, to: m.id, inbox: m.inbox, wrap, eventId: wrap.id });
    }
    {
      const inner = rumorFor(8446, [], askContent(now));
      const wrap = giftWrap(inner, secret, m.pubkey, { now });
      actions.push({ action: 'duplicate', to: m.id, inbox: m.inbox, wrap, eventId: wrap.id, copies: 20 });
    }
  }
  return { sk: secret, pubkey, actions };
}

async function main() {
  const { runDir, minutes } = parseArgs();
  if (!runDir) { console.error('usage: node attackers/fuzzer.mjs <runDir> [--minutes N]'); process.exit(2); }
  const graph = readGraph(runDir);
  const log = makeLogger(runDir, 'fuzzer');
  const { pubkey, actions } = buildEvents(graph);
  const pool = new RelayPool({ log: () => {} });
  const bye = installStop(pool);
  const startedAt = Date.now();
  const runMs = minutes * 60_000;
  setTimeout(bye, runMs);
  log('identities', null, null, { pubkey, actions: actions.length, minutes });

  const total = Math.max(1, actions.length);
  let i = 0;
  for (const a of actions) {
    const due = startedAt + (runMs * (i++ + 0.5)) / total;
    setTimeout(async () => {
      try {
        if (a.action === 'republish') {
          const olds = await pool.query(a.inbox, { kinds: [1059], '#p': [a.pubkey], limit: 5 });
          const picks = olds.slice(0, 5);
          if (!picks.length) { log('republish', a.to, null, { found: 0 }); return; }
          for (const old of picks) {
            const res = await pool.publish(old, a.inbox);
            log('republish', a.to, old.id, { found: picks.length, ok: res.filter(r => r.ok).length, of: res.length });
          }
          return;
        }
        if (a.action === 'duplicate') {
          const copies = a.copies ?? 20;
          for (let c = 0; c < copies; c++) {
            const res = await pool.publish(a.wrap, a.inbox);
            log('duplicate', a.to, a.wrap.id, { copy: c + 1, ok: res.filter(r => r.ok).length, of: res.length });
          }
          return;
        }
        const res = await pool.publish(a.wrap, a.inbox);
        log(a.action, a.to, a.wrap.id, { ...(a.detail ?? {}), ok: res.filter(r => r.ok).length, of: res.length });
      } catch (err) {
        log('error', a.to, a.wrap?.id ?? null, { action: a.action, err: String(err) });
      }
    }, Math.max(0, due - Date.now()));
  }
}

if (isMain(import.meta.url)) main();
