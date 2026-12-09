// SPDX-FileCopyrightText: 2026 Serge Versillé
// SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Synalla-Commercial
//
// Member daemon: behaviour fixed after the adversarial review of 8 Dec 2026 (no relays needed: wraps are fed in
// directly, and with no discovery relays every send stops after logging its plaintext to sent.jsonl).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Member } from '../src/member.ts';
import { generateSecretKey, getPublicKey, nowSeconds } from '../../../src/event.ts';
import { giftWrap, makeRumor } from '../../../src/seal.ts';
import { askRumor } from '../../../src/entries.ts';

const mk = () => {
  const dir = mkdtempSync(join(tmpdir(), 'member-'));
  const m = new Member({ name: 't', dir, inboxRelays: ['wss://127.0.0.1:1'], discoveryRelays: [] });
  return { m, dir, sent: () => existsSync(join(dir, 'sent.jsonl')) ? readFileSync(join(dir, 'sent.jsonl'), 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l)) : [] };
};
const ask = () => ({ v: 'circle/1', type: 'help', topic: 'bike-repair', tags: [], at: nowSeconds() });

test('a malformed message from a stranger neither crashes the member nor is retried after a restart', async () => {
  const { m, dir } = mk();
  const sk = generateSecretKey();
  const bad = makeRumor({ kind: 8444, created_at: nowSeconds(), tags: [], content: '' }, getPublicKey(sk));
  bad.tags = {}; // not an array: used to throw inside onAck
  const { eventId } = await import('../../../src/event.ts');
  bad.id = eventId(bad);
  const wrap = giftWrap(bad, sk, m.pubkey);
  await m.onWrap(wrap, 'r');
  const again = new Member({ name: 't', dir, inboxRelays: ['wss://127.0.0.1:1'], discoveryRelays: [] });
  assert.ok(again.st.seenWraps[wrap.id] !== undefined, 'seen wrap persisted before handling');
  m.pool.close(); again.pool.close();
});

test('a stranger gets no ack, first time or on a replay', async () => {
  const { m, sent } = mk();
  const sk = generateSecretKey();
  const r = askRumor(ask(), getPublicKey(sk));
  await m.onWrap(giftWrap(r, sk, m.pubkey), 'r');
  await m.onWrap(giftWrap(r, sk, m.pubkey), 'r'); // same inner, fresh wrap
  assert.equal(sent().filter(s => s.kind === 8444).length, 0);
  m.pool.close();
});

test('a contact gets one ack; echoes and replays within 10 minutes get none', async () => {
  const { m, sent } = mk();
  const sk = generateSecretKey();
  m.setContacts([getPublicKey(sk)]);
  const r = askRumor(ask(), getPublicKey(sk));
  const w = giftWrap(r, sk, m.pubkey);
  await m.onWrap(w, 'r1');
  await m.onWrap(w, 'r2'); // echo from another relay
  await m.onWrap(giftWrap(r, sk, m.pubkey), 'r3'); // replay in a new wrap
  assert.equal(sent().filter(s => s.kind === 8444).length, 1);
  m.pool.close();
});

test('an ask to two people is tracked for each of them', async () => {
  const { m } = mk();
  const a = getPublicKey(generateSecretKey()), b = getPublicKey(generateSecretKey());
  m.setContacts([a, b]);
  await m.ask({ type: 'help', topic: 'bike-repair', tags: [] });
  const keys = Object.keys(m.st.pending);
  assert.equal(keys.length, 2);
  assert.deepEqual(new Set(Object.values(m.st.pending).map(p => p.to)), new Set([a, b]));
  m.pool.close();
});

test('vouches from keys more than two hops away are not kept', async () => {
  const { m } = mk();
  const { createVouch } = await import('../../../src/vouch.ts');
  const contact = generateSecretKey(), friend = generateSecretKey(), stranger = generateSecretKey();
  m.setContacts([getPublicKey(contact)]);
  m.addVouch(createVouch(stranger, getPublicKey(generateSecretKey()), { createdAt: nowSeconds() }));
  assert.equal(m.vouchEvents.size, 0, 'a stranger\'s vouch is ignored');
  m.addVouch(createVouch(contact, getPublicKey(friend), { createdAt: nowSeconds() }));
  m.addVouch(createVouch(friend, getPublicKey(generateSecretKey()), { createdAt: nowSeconds() }));
  assert.equal(m.vouchEvents.size, 2, 'a contact\'s vouch and its subject\'s vouch are kept');
  m.pool.close();
});

test('a wrap nobody can open costs no state write and is not retried', async () => {
  const { m, dir } = mk();
  const sk = generateSecretKey();
  const other = getPublicKey(generateSecretKey());
  const w = giftWrap(askRumor(ask(), getPublicKey(sk)), sk, other); // addressed to someone else
  const before = readFileSync(join(dir, 'state.json'), 'utf8');
  await m.onWrap(w, 'r');
  assert.equal(readFileSync(join(dir, 'state.json'), 'utf8'), before);
  assert.ok(m.junkWraps.has(w.id));
  m.pool.close();
});

test('a contact gets at most 20 asks a day looked at', async () => {
  const { m, dir } = mk();
  const sk = generateSecretKey();
  m.setContacts([getPublicKey(sk)]);
  for (let i = 0; i < 25; i++) await m.onWrap(giftWrap(askRumor({ ...ask(), topic: 'bike-repair-' + i }, getPublicKey(sk)), sk, m.pubkey), 'r');
  const ev = readFileSync(join(dir, 'events.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l));
  assert.equal(ev.filter(e => e.ev === 'ask_handled').length, 20);
  assert.equal(ev.filter(e => e.why === 'too many asks today').length, 5);
  m.pool.close();
});
