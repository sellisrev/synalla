// SPDX-FileCopyrightText: 2026 Serge Versillé
// SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Synalla-Commercial
//
// The member daemon with a list of private values: every way out is checked, the agent's side never sees the value or
// a way to allow it, and the logs hold neither.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, existsSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Member } from '../src/member.ts';
import { shapes } from '../src/shapes.ts';
import { generateSecretKey, getPublicKey, nowSeconds } from '../../../src/event.ts';
import { giftWrap, makeRumor } from '../../../src/seal.ts';
import { askRumor } from '../../../src/entries.ts';

const PRIVATE = [{ kind: 'address', value: 'Zieglergasse 41/7, 1070 Vienna' }, { kind: 'name', value: 'Léa Morvanec' }, { kind: 'school', value: 'Volksschule Kenyongasse' }];
const LEAK = /ziegler|morvanec|kenyon/i;
const mk = (hooks = {}, dir = mkdtempSync(join(tmpdir(), 'private-'))) => {
  const cards = [];
  const m = new Member({ name: 't', dir, inboxRelays: ['wss://127.0.0.1:1'], discoveryRelays: [] }, { privateValues: () => PRIVATE, onHeld: c => cards.push(c), ...hooks });
  const lines = f => existsSync(join(dir, f)) ? readFileSync(join(dir, f), 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l)) : [];
  return { m, dir, cards, sent: () => lines('sent.jsonl').filter(s => s.kind !== 8444), events: () => lines('events.jsonl') };
};
const contact = m => { const sk = generateSecretKey(), pk = getPublicKey(sk); m.setContacts([...m.st.contacts, pk]); return { sk, pk }; };
const entry = (text, o = {}) => ({ v: 'circle/1', id: 'pump', type: 'lend', topic: 'bike-repair', tags: [], text, expires: nowSeconds() + 3600, ...o });
const askFrom = async (m, c, o = {}) => { const r = askRumor({ v: 'circle/1', type: 'lend', topic: 'bike-repair', tags: [], at: nowSeconds(), ...o }, c.pk); await m.onWrap(giftWrap(r, c.sk, m.pubkey), 'r'); return r; };

test('an ask with a private value never reaches the ordinary approval: the caller gets the kinds, the owner\'s screen the card', async () => {
  const { m, sent, cards, events } = mk(); const c = contact(m);
  const p = m.prepareAsk({ type: 'help', topic: 'school-run', tags: ['kenyongasse'] });
  assert.equal(p.refused, true); assert.deepEqual(p.kinds, ['school']);
  assert.equal(cards.length, 1); assert.equal(m.held().length, 1);
  const seen = JSON.stringify(p) + JSON.stringify(events());
  assert.doesNotMatch(seen, LEAK); assert.ok(!seen.includes(cards[0].token), 'the token stays with the owner\'s screen');
  assert.equal(m.approve(cards[0].token, true), 'held');
  assert.equal(await m.sendApproved(cards[0].token), null);
  assert.equal(sent().length, 0);
  assert.equal(m.allowPrivate(cards[0].token, true), 'yes');
  assert.ok(await m.sendApproved(cards[0].token));
  assert.deepEqual(sent().map(s => s.to), [c.pk]);
  assert.equal(await m.sendApproved(cards[0].token), null, 'once');
  assert.doesNotMatch(JSON.stringify(events()) + JSON.stringify(sent()), LEAK, 'not in the logs either once allowed');
  m.pool.close();
});

test('the scripted ask() never allows a private value by itself', async () => {
  const { m, sent } = mk(); contact(m);
  assert.equal(await m.ask({ type: 'help', topic: 'kenyongasse', tags: [] }), null);
  assert.equal(sent().length, 0); m.pool.close();
});

test('a stored entry with a private value is not sent by the standing answer rule; the owner can allow that one answer', async () => {
  const { m, sent, cards, events } = mk({ onAsk: (_a, _f, cands) => cands }); const c = contact(m);
  m.setEntries([entry('Pump to lend, ring at Zieglergasse 41.'), entry('Tyre levers to lend.', { id: 'levers' })]);
  await askFrom(m, c);
  assert.equal(sent().length, 1); assert.match(sent()[0].content, /levers/);
  assert.equal(cards.length, 1); assert.deepEqual(cards[0].kinds, ['address']); assert.deepEqual(cards[0].to, [c.pk]);
  assert.doesNotMatch(JSON.stringify(events()), LEAK);
  assert.equal(m.allowPrivate(cards[0].token, true), 'yes');
  await m.sendApproved(cards[0].token);
  assert.equal(sent().length, 2);
  await askFrom(m, c, { at: nowSeconds() - 60 });
  assert.equal(cards.length, 2, 'the next answer is asked again'); m.pool.close();
});

test('a contact who keeps asking can\'t fill the owner\'s screen or block the owner\'s own drafts', async () => {
  const { m, cards } = mk({ onAsk: (_a, _f, cands) => cands }); const c = contact(m);
  m.setEntries([entry('Pump at Zieglergasse 41.')]);
  for (let i = 0; i < 8; i++) await askFrom(m, c, { at: nowSeconds() - 60 * i });
  assert.equal(cards.length, 1);
  assert.ok(m.prepareAsk({ type: 'help', topic: 'bike-repair', tags: [] }).token); m.pool.close();
});

test('the last step before the network checks again, whichever way a message came', async () => {
  const { m, sent, events } = mk(); const c = contact(m);
  const r = makeRumor({ kind: 14, created_at: nowSeconds(), tags: [], content: 'Zieglergasse 41' }, m.pubkey);
  assert.equal(await m.deliver(c.pk, r, true), false);
  assert.equal(sent().length, 0); assert.equal(Object.keys(m.st.pending).length, 0);
  assert.ok(events().some(e => e.ev === 'send_refused' && e.kinds?.includes('address')));
  assert.equal(await m.deliver(c.pk, r, true, ['name']), false, 'another kind allowed is not this one'); m.pool.close();
});

test('if the list of private values can\'t be read, nothing with text leaves; acks still do', async () => {
  const { m, sent, dir } = mk({ privateValues: () => { throw new Error('Morvanec'); }, onAsk: (_a, _f, cands) => cands }); const c = contact(m);
  m.setEntries([entry('Tyre levers to lend.')]);
  const p = m.prepareAsk({ type: 'help', topic: 'bike-repair', tags: [] });
  assert.equal(p.refused, true); assert.deepEqual(p.kinds, []);
  await askFrom(m, c);
  assert.equal(sent().length, 0);
  assert.equal(readFileSync(join(dir, 'sent.jsonl'), 'utf8').trim().split('\n').length, 1, 'the ack');
  assert.doesNotMatch(readFileSync(join(dir, 'events.jsonl'), 'utf8'), LEAK); m.pool.close();
});

test('held messages survive a restart, and the list of values is never written to the member\'s folder', () => {
  const a = mk(); contact(a.m);
  a.m.prepareAsk({ type: 'help', topic: 'kenyongasse', tags: [] }); a.m.save(); a.m.pool.close();
  const b = mk({}, a.dir);
  assert.equal(b.m.held().length, 1);
  for (const f of readdirSync(a.dir)) assert.doesNotMatch(readFileSync(join(a.dir, f), 'utf8'), /Zieglergasse|Morvanec/);
  b.m.pool.close();
});

test('without a list, passwords and bank numbers are still recognised, and the log says no list is connected', async () => {
  const { m, events } = mk({ privateValues: undefined }); const c = contact(m);
  const r = makeRumor({ kind: 14, created_at: nowSeconds(), tags: [], content: 'Pay to AT61 1904 3002 3457 3201' }, m.pubkey);
  assert.throws(() => m.approvals.ask(r, c.pk, 's'), e => e.kinds.join() === 'id-number');
  assert.ok(events().some(e => e.ev === 'private_values' && e.connected === false)); m.pool.close();
});

test('shapes: secrets and ID numbers by the memory\'s own detectors; ids and references are not secrets', () => {
  assert.deepEqual(shapes('The Wi-Fi password is Kx7!mmw2Qp'), ['secret']);
  assert.deepEqual(shapes('IBAN AT61 1904 3002 3457 3201'), ['id-number']);
  assert.deepEqual(shapes('Order 4711-2026-0098, tracking 00340434161094015902, see https://example.net/a/Zx81kQp0aa7TtR5mN2bV9cL4sD6fG8hJ'), []);
});

test('the member sends to the network in the places listed here only: a new one must go through deliver()', () => {
  const src = readFileSync(new URL('../src/member.ts', import.meta.url), 'utf8');
  assert.equal(src.match(/giftWrap\(/g).length, 1, 'only deliver() seals a message');
  const calls = [...src.matchAll(/this\.pool\.publish\((\w[\w.]*)/g)].map(x => x[1]);
  assert.deepEqual(calls, ['list', 'v', 'wrap', 'p.wrap'], 'inbox list, vouch (both without text), a delivered wrap, and the same wrap again');
});
