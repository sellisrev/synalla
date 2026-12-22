// SPDX-FileCopyrightText: 2026 Serge Versillé
// SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Synalla-Commercial
//
// The way out, from the owner's yes to the relay: failures, restarts and a changed mind at every step. No relays: the
// pool's publish is replaced, and a restart is a new Member on the same folder (or on a copy of it, for a crash).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, cpSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Member } from '../src/member.ts';
import { generateSecretKey, getPublicKey, nowSeconds } from '../../../src/event.ts';
import { giftWrap, makeRumor, unwrap, getConversationKey } from '../../../src/seal.ts';
import { askRumor } from '../../../src/entries.ts';

const folder = () => mkdtempSync(join(tmpdir(), 'sending-'));
function mk({ dir = folder(), hooks = {}, ...cfg } = {}) {
  const m = new Member({ name: 't', dir, inboxRelays: ['wss://relay.example'], discoveryRelays: [], ...cfg }, hooks);
  const out = [];
  m.inboxOf = async () => ['wss://relay.example'];
  m.pool.publish = async (wrap, relays, mayLeave = () => true) => {
    if (!mayLeave()) return relays.map(relay => ({ relay, ok: false, message: 'stopped before it left' }));
    out.push(wrap);
    return relays.map(relay => ({ relay, ok: true, message: '' }));
  };
  const events = () => readFileSync(join(dir, 'events.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l));
  return { m, dir, out, events };
}
const peer = () => { const sk = generateSecretKey(); return { sk, pk: getPublicKey(sk) }; };
const note = (m, content = 'hello') => makeRumor({ kind: 14, created_at: nowSeconds(), tags: [], content }, m.pubkey);
const approved = (m, to, r = note(m)) => { const token = m.approvals.ask(r, to, 's'); m.approve(token, true); return { token, r }; };
/** A process that ends right now: what is on disk is all that is left. */
const crash = dir => { const copy = folder(); cpSync(dir, copy, { recursive: true }); return copy; };
const due = m => { for (const p of Object.values(m.st.pending)) p.last = 0; };
const to = wrap => wrap.tags[0][1];
const defer = () => { let go; const wait = new Promise(r => { go = r; }); return { wait, go }; };
/** 64 hex characters that are no point on the curve. */
const badKey = (() => { const { sk } = peer(); for (let i = 0; ; i++) { const k = i.toString(16).padStart(64, '0'); try { getConversationKey(sk, k); } catch { return k; } } })();

for (const way of ['send', 'sendApproved']) {
  test(`${way}: if the save fails nothing leaves, the caller is told, and the approval is still good, once`, async () => {
    const { m, dir, out } = mk(), a = peer(), { token, r } = approved(m, a.pk);
    const go = x => way === 'send' ? x.send(a.pk, r) : x.sendApproved(token);
    const save = m.save; m.save = () => { throw new Error('ENOSPC'); };
    await assert.rejects(go(m), /ENOSPC/);
    due(m); await m.retryPending();
    assert.equal(out.length, 0);
    const b = mk({ dir: crash(dir) });
    assert.ok(await go(b.m)); assert.ok(!await go(b.m)); assert.equal(b.out.length, 1);
    m.save = save;
    assert.ok(await go(m)); assert.ok(!await go(m)); assert.equal(out.length, 1);
    m.pool.close(); b.m.pool.close();
  });

  test(`${way}: a crash at any moment leaves either a good approval or the one sealed message, never both or neither`, async () => {
    const { m, dir, out } = mk(), a = peer(), { token, r } = approved(m, a.pk), copies = [];
    const at = f => (...x) => { copies.push(crash(dir)); const y = f(...x); copies.push(crash(dir)); return y; };
    m.save = at(m.save.bind(m)); m.inboxOf = at(m.inboxOf); const publish = m.pool.publish;
    m.pool.publish = async (...x) => { copies.push(crash(dir)); const y = await publish(...x); copies.push(crash(dir)); return y; };
    await (way === 'send' ? m.send(a.pk, r) : m.sendApproved(token));
    assert.equal(out.length, 1); assert.ok(copies.length >= 8);
    const seen = { approval: 0, message: 0 };
    for (const c of copies) {
      const b = mk({ dir: c }), sealed = Object.values(b.m.st.pending), good = b.m.approvals.view(token).state === 'yes';
      assert.equal(sealed.length + (good ? 1 : 0), 1);
      seen[good ? 'approval' : 'message']++;
      await b.m.sendApproved(token); due(b.m); await b.m.retryPending();
      assert.equal(new Set(b.out.map(w => w.id)).size, 1);
      if (!good) assert.equal(b.out[0].id, out[0].id, 'the same wrap, not a second one');
      b.m.pool.close();
    }
    assert.ok(seen.approval && seen.message); m.pool.close();
  });
}

test('an approved message is kept until its ack even when the caller asks for no tracking', async () => {
  const { m } = mk(), a = peer(), { r } = approved(m, a.pk);
  m.pool.publish = async () => [{ relay: 'r', ok: false, message: 'x' }];
  await m.send(a.pk, r, { track: false });
  assert.equal(Object.keys(m.st.pending).length, 1); m.pool.close();
});

test('a message that can\'t be sealed for one recipient reaches the others; the owner sees which one failed', async () => {
  const other = []; const { m, out, events } = mk({ hooks: { onOther: (what, d) => other.push([what, d]) } }), a = peer(), b = peer();
  const { token, r } = approved(m, [badKey, a.pk, b.pk]);
  assert.equal(await m.sendApproved(token), r.id);
  assert.deepEqual(out.map(to).sort(), [a.pk, b.pk].sort());
  assert.match(m.st.failed[`${r.id}:${badKey}`].reason, /sealed/);
  assert.ok(events().some(e => e.ev === 'cannot_deliver' && e.to === badKey));
  assert.deepEqual(other.map(([w, d]) => [w, d.to]), [['cannot_deliver', badKey]]);
  assert.equal(await m.sendApproved(token), null, 'the others don\'t get it again'); assert.equal(out.length, 2);
  m.pool.close();
});

test('one recipient whose lookup fails doesn\'t stop the others, and is tried again', async () => {
  const { m, out } = mk(), a = peer(), b = peer(), { token } = approved(m, [a.pk, b.pk]), first = [a.pk, b.pk].sort()[0];
  let broken = true; m.inboxOf = async pk => { if (broken && pk === first) throw new Error('lookup'); return ['wss://relay.example']; };
  await m.sendApproved(token); assert.equal(out.length, 1);
  broken = false; for (const p of Object.values(m.st.pending)) if (p.to === first) p.last = 0;
  await m.retryPending(); assert.equal(out.length, 2); m.pool.close();
});

// ---- stopping, and one folder opened twice ----

test('stop() ends a waiting delivery: nothing is published or written after it, and the next start sends the message', async () => {
  const { m, dir, out } = mk(), a = peer(), one = approved(m, a.pk), two = approved(m, a.pk, note(m, 'two'));
  const d = defer(); m.inboxOf = async () => { await d.wait; return ['wss://relay.example']; };
  const waiting = m.sendApproved(one.token); m.stop();
  const b = mk({ dir }); await b.m.sendApproved(two.token);
  const state = readFileSync(join(dir, 'state.json'), 'utf8');
  d.go(); await waiting;
  assert.equal(out.length, 0); assert.equal(readFileSync(join(dir, 'state.json'), 'utf8'), state);
  due(b.m); await b.m.retryPending(); assert.equal(new Set(b.out.map(w => w.id)).size, 2);
  b.m.stop(); b.m.stop();
  const c = mk({ dir }); assert.equal(await c.m.sendApproved(two.token), null); assert.equal(await c.m.sendApproved(one.token), null);
  await assert.rejects(m.send(a.pk, one.r), /stopped/); assert.throws(() => m.setContacts([a.pk]), /stopped/);
  c.m.pool.close();
});

test('stop() while a message is with the relays: the next start publishes the same wrap, never another', async () => {
  const { m, dir } = mk(), a = peer(), { token } = approved(m, a.pk), d = defer(), first = [];
  m.pool.publish = async (w, relays, mayLeave) => { assert.ok(mayLeave()); first.push(w.id); await d.wait; return [{ relay: relays[0], ok: true, message: '' }]; };
  const sending = m.sendApproved(token); while (!first.length) await new Promise(r => setTimeout(r, 1));
  m.stop(); const b = mk({ dir }); d.go(); await sending;
  due(b.m); await b.m.retryPending();
  assert.deepEqual(b.out.map(w => w.id), first); b.m.pool.close();
});

test('opening the folder again ends the older Member: it can neither send nor save, its approvals are the new one\'s', async () => {
  const { m, dir, out, events } = mk(), a = peer(), { token } = approved(m, a.pk);
  const d = defer(); m.inboxOf = async () => { await d.wait; return ['wss://relay.example']; };
  const waiting = m.sendApproved(token), later = approved(m, a.pk, note(m, 'later'));
  const b = mk({ dir }); d.go(); await waiting;
  await assert.rejects(m.sendApproved(later.token), /opened again/); m.stop();
  assert.equal(out.length, 0); assert.ok(events().some(e => e.ev === 'replaced'));
  assert.ok(await b.m.sendApproved(later.token)); due(b.m); await b.m.retryPending();
  assert.equal(new Set(b.out.map(w => w.id)).size, 2);
  b.m.pool.close();
});

test('a folder opened again while the older Member writes: that save does not count, so nothing of it is sent', async () => {
  const { m, dir, out } = mk(), a = peer(), { token, r } = approved(m, a.pk); let b;
  m.approvals.saved = (f => () => { const s = f(); b ??= mk({ dir }); return s; })(m.approvals.saved.bind(m.approvals));
  await assert.rejects(m.send(a.pk, r), /opened again/);
  assert.equal(out.length, 0); assert.ok(await b.m.sendApproved(token)); assert.equal(b.out.length, 1); b.m.pool.close();
});

// ---- the owner's no after a yes ----

test('a no after a yes, before anything was sent: nothing goes out, by either way of sending, also after a restart', async () => {
  const { m, dir, out } = mk(), a = peer(), { token, r } = approved(m, a.pk);
  assert.equal(m.approve(token, false), 'no'); assert.equal(m.approve(token, true), 'no', 'and it stays a no');
  assert.equal(await m.sendApproved(token), null); assert.equal(await m.send(a.pk, r), false);
  const b = mk({ dir }); assert.equal(await b.m.sendApproved(token), null);
  assert.equal(out.length + b.out.length, 0); b.m.pool.close();
});

test('a no while the message goes out: those not yet served get nothing, and the owner sees who did', async () => {
  const other = []; const { m, dir, out } = mk({ hooks: { onOther: (w, d) => other.push([w, d]) } }), all = [peer().pk, peer().pk, peer().pk].sort(), { token, r } = approved(m, all);
  const publish = m.pool.publish; let n = 0;
  m.pool.publish = async (w, rs, mayLeave) => {
    if (++n !== 2) return publish(w, rs, mayLeave);
    mayLeave(); assert.equal(m.approve(token, false), 'no'); return publish(w, rs, mayLeave); // the second relay of the second recipient
  };
  await m.sendApproved(token); due(m); await m.retryPending();
  assert.deepEqual([...new Set(out.map(to))], [all[0]]);
  assert.deepEqual(other, [['taken_back', { id: r.id, stopped: [all[2]], mayHaveLeft: [all[1]], left: [all[0]] }]]);
  const b = mk({ dir }); due(b.m); await b.m.retryPending(); assert.equal(await b.m.sendApproved(token), null);
  assert.ok(b.out.every(w => w.id === out[0].id)); b.m.pool.close();
});

test('a no during the lookup, or while the message waits for an inbox or a relay, stops it; once a relay has it the answer is "used"', async () => {
  const { m, out } = mk(), a = peer(), d = defer();
  let t = approved(m, a.pk); m.inboxOf = async () => { await d.wait; return ['wss://relay.example']; };
  const waiting = m.sendApproved(t.token); assert.equal(m.approve(t.token, false), 'no'); d.go(); await waiting; assert.equal(out.length, 0);
  t = approved(m, a.pk, note(m, 'two')); m.inboxOf = async () => []; await m.sendApproved(t.token);
  assert.equal(m.approve(t.token, false), 'no'); m.inboxOf = async () => ['wss://relay.example']; due(m); await m.retryPending(); assert.equal(out.length, 0);
  t = approved(m, a.pk, note(m, 'three')); await m.sendApproved(t.token); assert.equal(out.length, 1);
  assert.equal(m.approve(t.token, false), 'used'); assert.equal(Object.keys(m.st.pending).length, 1); m.pool.close();
});

test('a relay still connecting: a no then stops the message before it is handed over', async () => {
  const { m } = mk(), a = peer(), { token } = approved(m, a.pk), sent = [], other = []; m.hooks.onOther = (w, d) => other.push(d);
  m.pool.publish = Object.getPrototypeOf(m.pool).publish;
  const d = defer(), conn = { whenOpen: () => d.wait.then(() => true), pending: new Map(), ws: { send: x => sent.push(x) } };
  conn.publish = m.pool.conn('wss://127.0.0.1:1').constructor.prototype.publish; m.pool.conn = () => conn;
  const sending = m.sendApproved(token); await new Promise(r => setTimeout(r, 5));
  assert.equal(m.approve(token, false), 'no'); d.go(); await sending;
  assert.equal(sent.length, 0); assert.deepEqual(other[0].stopped, [a.pk]); m.pool.close();
});

test('a no after the owner allowed a private value counts too', async () => {
  const cards = [], { m, out } = mk({ hooks: { privateValues: () => [{ kind: 'address', value: 'Zieglergasse 41/7, 1070 Vienna' }], onHeld: c => cards.push(c) } }), a = peer();
  const r = note(m, 'Zieglergasse 41'); assert.throws(() => m.approvals.ask(r, a.pk, 's')); const [{ token }] = m.held();
  assert.equal(m.allowPrivate(token, true), 'yes'); assert.equal(m.allowPrivate(token, false), 'no'); assert.equal(m.allowPrivate(token, true), 'no');
  assert.equal(await m.sendApproved(token), null); assert.equal(await m.send(a.pk, r), false); assert.equal(out.length, 0); m.pool.close();
});

test('a home that ended between the yes and the sending tells the owner at the next start', async () => {
  const a = mk(), p = peer(), { token, r } = approved(a.m, p.pk); a.m.stop();
  const other = [], b = mk({ dir: a.dir, hooks: { onOther: (w, d) => other.push([w, d]) } });
  await b.m.start();
  assert.deepEqual(other, [['approved_not_sent', { id: r.id, kind: 14, to: [p.pk], expired: false }]]);
  assert.deepEqual(b.m.notSent().map(x => x.token), [token]);
  await b.m.sendApproved(token); assert.deepEqual(b.m.notSent(), []); b.m.stop();
});
