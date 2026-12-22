// SPDX-FileCopyrightText: 2026 Serge Versillé
// SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Synalla-Commercial
//
// A message with a private value is held for the owner: the agent that wrote it learns the kinds and nothing it could
// answer with; the owner can allow that exact message once.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateSecretKey, getPublicKey } from '../src/event.js';
import { makeRumor } from '../src/seal.js';
import { Approvals, PrivateValueRefused, permitSend } from '../src/approval.js';
import { privateCheck, PrivateCheckUnavailable } from '../src/private_values.js';

const me = getPublicKey(generateSecretKey()), pk = () => getPublicKey(generateSecretKey());
const rumor = (content, o = {}) => makeRumor({ kind: 14, created_at: 1_800_000_000, tags: [], content, ...o }, me);
const list = [{ kind: 'address', value: 'Zieglergasse 41/7, 1070 Vienna' }];
const mk = (o = {}) => new Approvals({ now: () => 1000, check: privateCheck({ values: () => list }), ...o });
const refused = f => { try { f(); } catch (e) { assert.ok(e instanceof PrivateValueRefused, String(e)); return e; } assert.fail('not refused'); };
const leaky = 'Come to Zieglergasse 41';

test('a draft with a private value is refused: the refusal names the kind and carries neither the value nor a token', () => {
  const a = mk(), to = pk();
  const e = refused(() => a.ask(rumor(leaky), to, 'Reply to an author'));
  assert.deepEqual(e.kinds, ['address']);
  const [card] = a.held();
  const everything = e.message + JSON.stringify(e) + e.stack + String(e.cause);
  assert.ok(!everything.includes(card.token)); assert.doesNotMatch(everything, /Ziegler/i);
  assert.match(e.message, /home address/); assert.match(e.message, /only the owner/i);
});

test('the owner sees the exact message, its recipients and the kinds, and can allow it once', () => {
  const a = mk(), to = pk(), r = rumor(leaky);
  refused(() => a.ask(r, to, 'Reply to an author'));
  const [card] = a.held();
  assert.deepEqual({ ...card, token: '', fp: '' }, { token: '', fp: '', to: [to], summary: 'Reply to an author', kinds: ['address'], content: leaky, tags: [], expires: 1000 + 86400, matched: list });
  assert.equal(a.release(card.token), null, 'held is not allowed');
  assert.equal(a.answer(card.token, true), 'held', 'the ordinary yes does not cover private values');
  assert.equal(a.release(card.token), null);
  for (const v of ['yes', 1, 'true', {}, null]) assert.equal(a.allowPrivate(card.token, v), 'refused');
  assert.equal(a.allowPrivate(card.token, true), 'yes');
  assert.deepEqual(a.held(), []);
  const out = a.release(card.token);
  assert.equal(out.rumor.content, leaky); assert.deepEqual(out.to, [to]); assert.deepEqual(out.allowed, ['address']);
  assert.equal(a.release(card.token), null, 'once');
});

test('the permission covers that message only: not another text, recipient or a second try', () => {
  const a = mk(), to = pk();
  refused(() => a.ask(rumor(leaky), to, 's'));
  a.allowPrivate(a.held()[0].token, true);
  assert.equal(permitSend(rumor(leaky + '.'), to, [], a).ok, false);
  assert.equal(permitSend(rumor(leaky), pk(), [], a).ok, false);
  assert.deepEqual(permitSend(rumor(leaky), to, [], a), { ok: true, by: 'approval', allowed: ['address'] });
  assert.equal(permitSend(rumor(leaky), to, [], a).ok, false);
  refused(() => a.ask(rumor(leaky, { created_at: 1_800_000_001 }), to, 's'));
});

test('the owner\'s no, and no answer in time, both mean no', () => {
  let t = 1000; const a = mk({ now: () => t, ttl: 60 });
  refused(() => a.ask(rumor(leaky), pk(), 's'));
  const one = a.held()[0].token;
  assert.equal(a.allowPrivate(one, false), 'no'); assert.equal(a.allowPrivate(one, true), 'no'); assert.equal(a.release(one), null);
  refused(() => a.ask(rumor(leaky + '!'), pk(), 's'));
  const two = a.held()[0].token; t = 1060;
  assert.deepEqual(a.held(), []); assert.equal(a.allowPrivate(two, true), 'expired');
  assert.equal(a.allowPrivate('nonsense', true), 'unknown'); assert.equal(a.allowPrivate('ab'.repeat(8), true), 'unknown');
});

test('allowPrivate does not stand in for the ordinary yes', () => {
  const a = mk(), token = a.ask(rumor('Hello'), pk(), 's');
  assert.equal(a.allowPrivate(token, true), 'open'); assert.equal(a.release(token), null);
  assert.equal(a.answer(token, true), 'yes'); assert.equal(a.release(token).allowed, undefined);
});

test('a value marked private after the owner\'s yes still stops the message, which goes back to the owner', () => {
  const now = []; const a = mk({ check: privateCheck({ values: () => now }) }), to = pk();
  const token = a.ask(rumor(leaky), to, 's');
  a.answer(token, true); now.push(...list);
  assert.equal(permitSend(rumor(leaky), to, [], a).ok, false);
  assert.equal(a.release(token), null);
  const [card] = a.held();
  assert.deepEqual(card.kinds, ['address']); assert.notEqual(card.token, token, 'the token the agent knows is worthless now');
  assert.equal(a.allowPrivate(token, true), 'unknown'); a.allowPrivate(card.token, true); assert.equal(a.release(card.token).rumor.content, leaky);
});

test('if another kind turns up between showing the card and the answer, the owner is asked again', () => {
  const now = [...list]; const a = mk({ check: privateCheck({ values: () => now }) });
  refused(() => a.ask(rumor(leaky + ', Morvanec'), pk(), 's'));
  const { token } = a.held()[0]; now.push({ kind: 'name', value: 'Morvanec' });
  assert.equal(a.allowPrivate(token, true), 'held');
  assert.deepEqual(a.held()[0].kinds, ['address', 'name']); assert.equal(a.allowPrivate(token, true), 'unknown', 'a second click on the old card');
  assert.equal(a.allowPrivate(a.held()[0].token, true), 'yes');
});

test('after five unanswered refusals no further draft is looked at, which bounds guessing', () => {
  const a = mk();
  for (let i = 0; i < 5; i++) refused(() => a.ask(rumor(`Zieglergasse 41 ${'x'.repeat(i + 1)}`), pk(), 's'));
  const hit = refused(() => a.ask(rumor('Zieglergasse 41 again'), pk(), 's')), miss = refused(() => a.ask(rumor('Hello'), pk(), 's'));
  assert.deepEqual([hit.kinds, miss.kinds], [[], []]); assert.equal(hit.message, miss.message);
  assert.equal(a.held().length, 5);
  a.allowPrivate(a.held()[0].token, false);
  assert.equal(typeof a.ask(rumor('Hello'), pk(), 's'), 'string');
});

test('the same draft twice is one question to the owner', () => {
  const a = mk(), to = pk();
  refused(() => a.ask(rumor(leaky), to, 's')); refused(() => a.ask(rumor(leaky), to, 's')); refused(() => a.ask(rumor(leaky, { created_at: 1_800_000_009 }), to, 's'));
  assert.equal(a.held().length, 1);
  for (const at of [1, 2]) refused(() => a.ask(rumor(JSON.stringify({ topic: 'zieglergasse 41', at })), to, 's'));
  assert.equal(a.held().length, 2);
  for (const c of ['{"topic":"zieglergasse 41","at":"morvanec"}', '{"topic":"x","topic":"zieglergasse 41","at":3}']) refused(() => a.ask(rumor(c), to, 's'));
  assert.equal(a.held().length, 4, 'another text is another card');
});

test('twenty open drafts are the limit, so wrong guesses are not free either', () => {
  const a = mk(); let token;
  for (let i = 0; i < 20; i++) token = a.ask(rumor(`Hello ${i}`), pk(), 's');
  assert.deepEqual(refused(() => a.ask(rumor('Hello'), pk(), 's')).kinds, []);
  assert.equal(a.held().length, 0); a.answer(token, false); assert.ok(a.ask(rumor('Hello'), pk(), 's'));
});

test('answers of a standing rule: three waiting for one person, fifteen in all', () => {
  const a = mk(), hold = (to, i) => a.hold(rumor(`${leaky} ${'x'.repeat(i + 1)}`), to, 's', ['address'], 'rule'), one = pk();
  assert.deepEqual([0, 1, 2, 3].map(i => hold(one, i) !== null), [true, true, true, false]);
  assert.equal(Array.from({ length: 20 }, (_, i) => hold(pk(), i)).filter(Boolean).length, 12);
});

test('a hook that returns no list stops everything; a message too long to check is not taken', () => {
  for (const v of [undefined, null, {}]) assert.throws(() => mk({ check: privateCheck({ values: () => v }) }).ask(rumor('Hi'), pk(), 's'), PrivateCheckUnavailable);
  assert.throws(() => mk().ask(rumor('x'.repeat(70000)), pk(), 's'), /too long/);
});

test('a standing rule does not cover a private value', () => {
  const a = mk(), rule = { name: 'any', allows: () => true };
  assert.deepEqual(permitSend(rumor(leaky), pk(), [rule], a), { ok: false, by: 'private value', rule: 'any', kinds: ['address'] });
  assert.deepEqual(permitSend(rumor('Hello'), pk(), [rule], a), { ok: true, by: 'rule:any' });
  assert.deepEqual(permitSend(rumor(leaky), pk(), [], a), { ok: false, by: 'no rule or approval' }, 'without a rule nothing is said about the content');
});

test('when the list can\'t be read, nothing is asked, released or sent by rule', () => {
  let broken = false; const a = mk({ check: privateCheck({ values: () => { if (broken) throw new Error('disk'); return list; } }) }), to = pk();
  const token = a.ask(rumor('Hello'), to, 's'); a.answer(token, true); broken = true;
  assert.throws(() => a.ask(rumor('Hi'), to, 's'), PrivateCheckUnavailable);
  let asked = 0;
  assert.equal(permitSend(rumor('Hi'), to, [{ name: 'any', allows: () => { asked++; return true; } }], a).ok, false);
  assert.equal(asked, 0, 'a rule that counts its answers is not used up');
  assert.equal(a.release(token), null);
  broken = false; assert.equal(a.release(token).rumor.content, 'Hello', 'the owner\'s yes is kept');
});

test('held messages and what the owner allowed survive a restart', () => {
  const a = mk(); refused(() => a.ask(rumor(leaky), pk(), 's'));
  const b = mk({ saved: JSON.parse(JSON.stringify(a.saved())) });
  const { token } = b.held()[0]; b.allowPrivate(token, true);
  const c = mk({ saved: JSON.parse(JSON.stringify(b.saved())) });
  assert.deepEqual(c.release(token).allowed, ['address']);
});
