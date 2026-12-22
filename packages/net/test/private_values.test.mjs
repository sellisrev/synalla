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
  const p = m.prepareAsk({ type: 'help', topic: 'school-run', tags: ['volksschule-kenyongasse'] });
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
  assert.equal(await m.ask({ type: 'help', topic: 'volksschule-kenyongasse', tags: [] }), null);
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
  a.m.prepareAsk({ type: 'help', topic: 'volksschule-kenyongasse', tags: [] }); a.m.save(); a.m.pool.close();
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

test('shapes: everyday sentences about keys, pins and references are not secrets; a password given as one is', () => {
  for (const t of ['The key is under pot 3b', 'La clé est sous le pot n°3b', 'une clé de 13mm', 'The pin from 1985', 'pin: 1070 Wien', 'Mein Passwort muss 12-stellig sein', 'Zoom https://zoom.example/j/84123?pwd=Qk1xZz09abcd',
    'Rechnung 123/4567/8901', 'Tracking 4532 0151 1283 0366', 'Communication : +++064/0005/00031+++', 'cookie: choc-chip2']) assert.deepEqual(shapes(t), [], t);
  for (const t of ['PIN is 4711', 'Kennwort: Sommer27', 'Passwort lautet Sommer-27', 'sk-ant-api03-abcdefghijklmnopqrstuv12', 'mot de passe : Lilas2027!', 'PIN: 4711 Bitte nicht weitergeben', 'pw: Kx7mmw2Qp', 'password (Kx7mmw2Qp)', 'password was Kx7mmw2Qp']) assert.deepEqual(shapes(t), ['secret'], t);
  for (const t of ['Steuernummer 123/456/78901', 'My card 4532 0151 1283 0366', 'Refund to card 4532 0151 1283 0366', 'my card for the order: 4532 0151 1283 0366']) assert.deepEqual(shapes(t), ['id-number'], t);
});

test('the log says the same whatever the draft holds, so reading it teaches an agent nothing about a guess', () => {
  const logs = topic => { const { m, events } = mk(); m.prepareAsk({ type: 'help', topic, tags: [] }); m.pool.close(); return JSON.stringify(events().map(({ t, ...e }) => e)); };
  assert.equal(logs('volksschule-kenyongasse'), logs('bike-repair'));
});

test('a value marked while the recipient\'s inbox is looked up, or while the message waits for one, still stops it', async () => {
  let list = []; const { m, sent, cards } = mk({ privateValues: () => list }); const c = contact(m);
  const say = content => makeRumor({ kind: 14, created_at: nowSeconds(), tags: [], content }, m.pubkey);
  m.inboxOf = async () => { list = PRIVATE; return ['wss://127.0.0.1:1']; };
  assert.equal(await m.deliver(c.pk, say('Zieglergasse 41'), true), false);
  assert.equal(sent().length, 0); assert.equal(cards.length, 1);
  list = []; m.inboxOf = async () => [];
  await m.deliver(c.pk, say('Léa Morvanec'), true);
  assert.equal(Object.keys(m.st.pending).length, 1);
  let published = 0; m.pool.publish = async () => { published++; return []; };
  list = PRIVATE; m.inboxOf = async () => ['wss://127.0.0.1:1']; for (const p of Object.values(m.st.pending)) p.last = 0;
  await m.retryPending();
  assert.equal(published, 0); assert.equal(Object.keys(m.st.pending).length, 0); assert.equal(cards.length, 2);
  m.pool.close();
});

test('a value marked after the owner\'s yes: the message comes back as a new card, and an owner\'s screen that fails stops nothing', async () => {
  let list = []; const { m, cards, sent, events } = mk({ privateValues: () => list }); contact(m);
  const { token } = m.prepareAsk({ type: 'help', topic: 'volksschule-kenyongasse', tags: [] });
  m.approve(token, true); list = PRIVATE;
  assert.equal(await m.sendApproved(token), null); assert.equal(cards.length, 1); assert.notEqual(cards[0].token, token);
  m.hooks.onHeld = () => { throw new Error('Kenyongasse'); };
  assert.equal(m.prepareAsk({ type: 'lend', topic: 'volksschule-kenyongasse', tags: [] }).refused, true);
  assert.equal(sent().length, 0); assert.doesNotMatch(JSON.stringify(events()), LEAK); m.pool.close();
});

test('a list that comes back empty-handed (no array) stops messages instead of letting them through', () => {
  const { m } = mk({ privateValues: () => undefined }); contact(m);
  assert.equal(m.prepareAsk({ type: 'help', topic: 'bike-repair', tags: [] }).refused, true); m.pool.close();
});

test('a message no relay has taken yet is checked again before the next try', async () => {
  let list = [], published = 0; const { m, cards } = mk({ privateValues: () => list }); contact(m);
  m.inboxOf = async () => ['wss://127.0.0.1:1']; m.pool.publish = async () => { published++; return [{ ok: false, relay: 'r', message: '' }]; };
  const { token } = m.prepareAsk({ type: 'help', topic: 'volksschule-kenyongasse', tags: [] }); m.approve(token, true); await m.sendApproved(token);
  assert.equal(published, 1); list = PRIVATE; for (const p of Object.values(m.st.pending)) p.last = 0;
  await m.retryPending();
  assert.equal(published, 1); assert.equal(cards.length, 1); assert.equal(Object.keys(m.st.pending).length, 0); m.pool.close();
});

test('an approved message is not lost: the rest of the recipients share one card, and an unreadable list only delays it', async () => {
  let list = [], broken = false, published = 0; const { m, cards, sent } = mk({ privateValues: () => { if (broken) throw new Error('x'); return list; } });
  for (let i = 0; i < 18; i++) contact(m);
  m.inboxOf = async () => ['wss://127.0.0.1:1']; m.pool.publish = async () => { published++; list = PRIVATE; return [{ ok: true, relay: 'r', message: '' }]; };
  const one = m.prepareAsk({ type: 'help', topic: 'volksschule-kenyongasse', tags: [] }); m.approve(one.token, true); await m.sendApproved(one.token);
  assert.equal(published, 1); assert.equal(cards.length, 1); assert.equal(cards[0].to.length, 17);
  m.allowPrivate(cards[0].token, true); await m.sendApproved(cards[0].token); assert.equal(published, 18);
  const two = m.prepareAsk({ type: 'help', topic: 'bike-repair', tags: [] }); m.approve(two.token, true); const n = sent().length;
  m.inboxOf = async () => { broken = true; return ['wss://127.0.0.1:1']; }; await m.sendApproved(two.token);
  assert.equal(published, 18); assert.equal(sent().length, n, 'not logged as sent');
  assert.equal(Object.values(m.st.pending).filter(p => p.unsent).length, 18);
  broken = false; m.inboxOf = async () => ['wss://127.0.0.1:1']; for (const p of Object.values(m.st.pending)) p.last = p.unsent ? 0 : p.last;
  await m.retryPending(); assert.equal(published, 36); assert.equal(sent().length, n + 18); m.pool.close();
});

test('the member sends to the network in the places listed here only: a new one must go through deliver()', () => {
  const src = readFileSync(new URL('../src/member.ts', import.meta.url), 'utf8');
  assert.equal(src.match(/giftWrap\(/g).length, 1, 'only deliver() seals a message');
  const calls = [...src.matchAll(/this\.pool\.publish\((\w[\w.]*)/g)].map(x => x[1]);
  assert.deepEqual(calls, ['list', 'v', 'wrap', 'p.wrap'], 'inbox list, vouch (both without text), a delivered wrap, and the same wrap again');
});
