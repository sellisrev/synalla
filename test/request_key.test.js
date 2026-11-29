// SPDX-FileCopyrightText: 2026 Serge Versillé
// SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Synalla-Commercial

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildRequest, collectOffers } from '../src/askaround.js';
import { signRequest } from '../src/request_key.js';
import { generateSecretKey, getPublicKey, verifyEvent } from '../src/event.js';

const need = { category: 'books', topics: ['reading-method', 'age-4'], at: 1795000000, region: 'AT' };

test('each need is signed by its own one-time key, never by the identity key', () => {
  const t = buildRequest(need);
  assert.ok(t.ok);
  const idSk = generateSecretKey(), id = getPublicKey(idSk);
  const a = signRequest(t.template, [id]), b = signRequest(t.template, [id]);
  assert.ok(verifyEvent(a.event) && verifyEvent(b.event));
  assert.notEqual(a.event.pubkey, b.event.pubkey);
  assert.notEqual(a.event.pubkey, id);
  assert.equal(getPublicKey(a.secretKey), a.event.pubkey);
  assert.throws(() => signRequest(t.template, [id], () => idSk), /identity key/);
  assert.throws(() => signRequest({ kind: 1, created_at: 0, tags: [], content: '' }), TypeError);
});

test('offers answering the one-time key are collected as before', () => {
  const t = buildRequest(need);
  const { event } = signRequest(t.template);
  const r = collectOffers(event, [], { now: 1795000100, verify: verifyEvent });
  assert.ok(r.ok, JSON.stringify(r));
});
