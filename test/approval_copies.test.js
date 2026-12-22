// SPDX-FileCopyrightText: 2026 Serge Versillé
// SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Synalla-Commercial
//
// What the approvals take in: only messages that can be stored, read back and sealed.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Approvals, isBareRumor } from '../src/approval.js';
import { giftWrap, makeRumor } from '../src/seal.js';
import { generateSecretKey, getPublicKey } from '../src/event.js';

const sk = generateSecretKey(), me = getPublicKey(sk), to = getPublicKey(generateSecretKey());
const rumor = o => makeRumor({ kind: 14, created_at: 1000, tags: [], content: '', ...o }, me);

test('a list of tags with a hole is refused, so every stored approval can be read back', () => {
  for (const tags of [[,], [['e', 'x'], ,], [[,]], [['e', , 'x']]]) {
    assert.equal(isBareRumor(rumor({ tags })), false);
    assert.throws(() => new Approvals().ask(rumor({ tags }), to, 's'), TypeError);
  }
  assert.equal(isBareRumor(rumor({ tags: [[], ['e', 'x']] })), true);
});

test('a message longer than can be sealed is refused when it is put to the owner; the longest one can be sealed', () => {
  const size = r => Buffer.byteLength(JSON.stringify(r)), room = 40960 - size(rumor());
  const longest = rumor({ content: 'x'.repeat(room) }), over = rumor({ content: 'x'.repeat(room + 1) }), umlauts = rumor({ content: 'ü'.repeat(room / 2 + 1) });
  assert.ok(new Approvals().ask(longest, to, 's')); assert.ok(giftWrap(longest, sk, to));
  for (const r of [over, umlauts]) { assert.throws(() => new Approvals().ask(r, to, 's'), /too long/); assert.throws(() => giftWrap(r, sk, to)); }
});

test('checkpoint gives back only what was taken, to the approval it was taken from', () => {
  const a = new Approvals(), r = rumor({ content: 'hi' }), other = getPublicKey(generateSecretKey()), t = a.ask(r, [to, other], 's'); a.answer(t, true);
  const back = a.checkpoint(); assert.equal(a.release(t).to.length, 2); assert.equal(a.view(t).state, 'used');
  back([other]); assert.equal(a.view(t).state, 'yes'); assert.equal(a.consume(r, to), false); assert.equal(a.consume(r, other), true); assert.equal(a.consume(r, other), false);
});
