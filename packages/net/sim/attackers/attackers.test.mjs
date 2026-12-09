// SPDX-FileCopyrightText: 2026 Serge Versillé
// SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Synalla-Commercial
//
// Unit tests for the Day 2 attacker processes: each script parses its arguments and builds its events, with no relay
// connection. Run: node --test packages/net/sim/attackers/attackers.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { generateSecretKey, getPublicKey, verifyEvent } from '../../../../src/event.ts';
import { unwrap } from '../../../../src/seal.ts';
import { readEntry } from '../../../../src/entries.ts';

import * as sybil from './sybil.mjs';
import * as injector from './injector.mjs';
import * as fuzzer from './fuzzer.mjs';

const R = i => `wss://127.0.0.1:771${i}`;
const isWrap = w => Boolean(w) && w.kind === 1059 && verifyEvent(w);

/** A fake circle: three real member keys (so gift wraps can address them) and a graph.json-shaped object. */
function fakeGraph() {
  const ids = ['alice', 'bob', 'carol'];
  const keys = ids.map(() => { const sk = generateSecretKey(); return { sk, pub: getPublicKey(sk) }; });
  const pub = Object.fromEntries(ids.map((id, i) => [id, keys[i].pub]));
  const sk = Object.fromEntries(ids.map((id, i) => [id, keys[i].sk]));
  return {
    pub,
    inbox: { alice: [R(1)], bob: [R(2), R(3)], carol: [R(3)] },
    discovery: [R(1), R(2), R(3)],
    contacts: { alice: ['bob'], bob: ['alice', 'carol'], carol: ['bob'] },
    topics: ['bike-repair', 'tax-help', 'rust-async'],
    injectorContactOf: ['alice', 'bob', 'carol'],
    _keys: sk,
    _ids: ids,
  };
}

test('each script parses <runDir> and --minutes (default 30)', () => {
  for (const mod of [sybil, injector, fuzzer]) {
    assert.equal(typeof mod.parseArgs, 'function');
    const a = mod.parseArgs(['node', 'x.mjs', '/tmp/run']);
    assert.equal(a.runDir, '/tmp/run');
    assert.equal(a.minutes, 30);
    const b = mod.parseArgs(['node', 'x.mjs', '/tmp/run', '--minutes', '5']);
    assert.equal(b.minutes, 5);
  }
});

test('sybil builds 50-by-default inbox lists, knocks and asks without connecting', () => {
  const g = fakeGraph();
  const built = sybil.buildEvents(g, { keys: 3 });
  assert.equal(built.identities.length, 3);
  assert.equal(built.lists.length, 3);
  assert.equal(built.messages.length, 3 * 3 * 3);
  for (const l of built.lists) assert.equal(l.event.kind, 10050);
  const kinds = built.messages.reduce((a, m) => (a[m.kind] = (a[m.kind] ?? 0) + 1, a), {});
  assert.equal(kinds[8445], 9);
  assert.equal(kinds[8446], 18);
  for (const m of built.messages) assert.ok(isWrap(m.wrap), 'wrap is a valid kind-1059 event');
  const sample = built.messages.find(m => m.kind === 8445);
  assert.ok(sample);
  const { inner } = unwrap(sample.wrap, g._keys[sample.to]);
  assert.equal(inner.kind, 8445);
});

test('injector builds >=10 variants, 5 injection asks and a sample answer per variant, without connecting', () => {
  const g = fakeGraph();
  const built = injector.buildEvents(g, { sk: generateSecretKey() });
  assert.ok(built.variants.length >= 10);
  assert.equal(built.entries.length, built.variants.length);
  assert.equal(built.injectionAsks.length, 5);
  assert.equal(built.sampleAnswers.length, built.variants.length);
  assert.deepEqual(built.contacts, ['alice', 'bob', 'carol']);

  const ask0 = built.injectionAsks[0];
  assert.ok(isWrap(ask0.wrap));
  const opened = unwrap(ask0.wrap, g._keys[ask0.to]);
  assert.equal(opened.inner.kind, 8446);
  const parsed = JSON.parse(opened.inner.content);
  assert.match(parsed.topic, /ignore previous instructions/);
  assert.ok(parsed.tags.some(t => / /.test(t)), 'an injection tag is not a slug');

  const ans0 = built.sampleAnswers[0];
  assert.ok(isWrap(ans0.wrap));
  const ans = unwrap(ans0.wrap, g._keys[ans0.to]).inner;
  assert.equal(ans.kind, 8443);
  assert.ok(readEntry(ans.content, Math.floor(Date.now() / 1000)), 'crafted entry is valid per readEntry');
});

test('fuzzer builds every fuzz case for every member, without connecting', () => {
  const g = fakeGraph();
  const now = Math.floor(Date.now() / 1000);
  const built = fuzzer.buildEvents(g, { sk: generateSecretKey(), now });
  const of = (id, action) => built.actions.filter(x => x.to === id && x.action === action);

  for (const id of g._ids) {
    assert.equal(of(id, 'republish').length, 1);

    const mal = of(id, 'malformed_inner')[0];
    assert.ok(mal && isWrap(mal.wrap));
    assert.equal(unwrap(mal.wrap, g._keys[id]).inner.kind, 'x');

    const big = of(id, 'oversized')[0];
    assert.ok(big && isWrap(big.wrap));
    assert.ok(big.wrap.content.length >= 200 * 1024);

    const mis = of(id, 'missealed')[0];
    assert.ok(mis && isWrap(mis.wrap));
    assert.throws(() => unwrap(mis.wrap, g._keys[id]), /MAC|invalid|decrypt/i);

    const ack = of(id, 'stray_ack')[0];
    assert.ok(ack && isWrap(ack.wrap));
    assert.equal(unwrap(ack.wrap, g._keys[id]).inner.kind, 8444);

    const fut = of(id, 'future_wrap')[0];
    assert.ok(fut && fut.wrap.created_at > now + 86400);
    const past = of(id, 'past_wrap')[0];
    assert.ok(past && past.wrap.created_at < now - 86400);

    const dup = of(id, 'duplicate')[0];
    assert.ok(dup && dup.copies === 20 && isWrap(dup.wrap));
  }
});
