// SPDX-FileCopyrightText: 2026 Serge Versillé
// SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Synalla-Commercial
//
// The way out, from the owner's yes to the relay: failures, restarts and a changed mind at every step. No relays: the
// pool's publish is replaced, and a restart is a new Member on the same folder (or on a copy of it, for a crash).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs, { mkdtempSync, cpSync, readFileSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Member } from '../src/member.ts';
import { generateSecretKey, getPublicKey, nowSeconds } from '../../../src/event.ts';
import { giftWrap, makeRumor, unwrap, getConversationKey } from '../../../src/seal.ts';
import { askRumor, answerRumor } from '../../../src/entries.ts';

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

test('an owner\'s screen that answers at once, from inside the hook, loses nothing', async () => {
  let list = []; const { m, out } = mk({ hooks: { privateValues: () => list } }), a = peer(), later = [];
  m.hooks.onHeld = c => { m.allowPrivate(c.token, true); later.push(m.sendApproved(c.token)); };
  const { token } = approved(m, a.pk, note(m, 'Zieglergasse 41'));
  m.inboxOf = async () => { list = [{ kind: 'address', value: 'Zieglergasse 41/7, 1070 Vienna' }]; return ['wss://relay.example']; };
  await m.sendApproved(token); await Promise.all(later);
  assert.equal(out.length, 1); m.pool.close();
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

test('the same message approved twice: a no to one of them stops it, or says truthfully that it has left', async () => {
  for (const sentFirst of [false, true]) {
    const other = [], { m, out } = mk({ hooks: { onOther: (w, d) => other.push(d) } }), a = peer(), r = note(m), one = approved(m, a.pk, r), two = approved(m, a.pk, r);
    if (!sentFirst) m.inboxOf = async () => [];
    await m.sendApproved(one.token); assert.equal(m.approve(two.token, false), 'no');
    m.inboxOf = async () => ['wss://relay.example']; due(m); if (!sentFirst) await m.retryPending();
    assert.equal(out.length, sentFirst ? 1 : 0); assert.deepEqual([other[0].stopped, other[0].left], sentFirst ? [[], [a.pk]] : [[a.pk], []]);
    assert.equal(await m.sendApproved(two.token), null); m.pool.close();
  }
  const { m, out } = mk(), a = peer(), r = note(m), one = approved(m, a.pk, r), two = approved(m, a.pk, r); // neither sent yet
  m.approve(two.token, false); assert.equal(await m.sendApproved(one.token), null); assert.equal(await m.send(a.pk, r), false); assert.equal(out.length, 0); m.pool.close();
});

const VALUE = [{ kind: 'address', value: 'Zieglergasse 41/7, 1070 Vienna' }];
/** An approved message that a relay got but did not confirm; then the owner marks a value in it, and the retry puts it on a card. */
async function heldAfterTry() {
  let list = []; const other = [], x = mk({ hooks: { privateValues: () => list, onOther: (w, d) => other.push([w, d]) } }), a = peer(), { token, r } = approved(x.m, a.pk, note(x.m, 'Zieglergasse 41'));
  const publish = x.m.pool.publish; x.m.pool.publish = async (...y) => (await publish(...y)).map(v => ({ ...v, ok: false }));
  await x.m.sendApproved(token); x.m.pool.publish = publish; list = VALUE; due(x.m); await x.m.retryPending();
  assert.equal(x.out.length, 1); assert.equal(x.m.held().length, 1);
  return { ...x, a, r, token, other, card: x.m.held()[0], hooks: x.m.hooks };
}

test('a no to a question that is already over stops what a later yes to the same message would send', async () => {
  for (const before of ['received', 'no', 'expired', 'nothing']) for (const queued of [false, true]) {
    const other = [], { m, out } = mk({ hooks: { onOther: (w, d) => other.push([w, d]) } }), a = peer(), r = note(m);
    const one = m.approvals.ask(r, a.pk, 's'), { now } = Date;
    if (before === 'received') { m.approve(one, true); await m.sendApproved(one); m.onAck(makeRumor({ kind: 8444, created_at: nowSeconds(), tags: [['e', r.id]], content: '' }, a.pk), a.pk); }
    if (before === 'no') m.approve(one, false);
    if (before === 'expired') Date.now = () => now() + 9 * 86400e3;
    try {
      const n = out.length, two = before === 'nothing' ? null : approved(m, a.pk, r).token;
      if (queued && two) { m.inboxOf = async () => []; await m.sendApproved(two); }
      other.length = 0; m.approve(one, false);
      if (two && !(before === 'received' && queued)) assert.notEqual(m.approvals.view(two).state, 'yes', before);
      m.inboxOf = async () => ['wss://relay.example']; if (two) await m.sendApproved(two); due(m); await m.retryPending();
      assert.equal(out.length, n, `${before}, ${queued ? 'copy waiting' : 'not taken out yet'}: nothing more goes out`);
      assert.equal(other.filter(([w]) => w === 'taken_back').length, two ? 1 : 0, 'and the owner is told, once, if there was something to stop');
      m.approve(one, false); assert.equal(other.filter(([w]) => w === 'taken_back').length, two ? 1 : 0);
    } finally { Date.now = now; m.stop(); }
  }
});

test('a no to an expired question with nothing else to stop: the owner is not told that something was stopped', () => {
  const other = [], { m } = mk({ hooks: { onOther: (w, d) => other.push([w, d]) } }), a = peer(), one = m.approvals.ask(note(m), a.pk, 's'), { now } = Date;
  Date.now = () => now() + 9 * 86400e3; try { m.approve(one, false); assert.deepEqual(other, []); } finally { Date.now = now; m.stop(); }
});

test('a no with a token whose question was put again under a new one stops the message; a yes with it does not count', async () => {
  let list = []; const { m, dir, out } = mk({ hooks: { privateValues: () => list } }), a = peer(), b = peer(), r = note(m, 'Zieglergasse 41'), { token } = approved(m, [a.pk, b.pk], r);
  m.inboxOf = async () => []; await m.send(a.pk, r); list = VALUE; await m.send(b.pk, r); list = [];
  assert.equal(m.held().length, 1); assert.notEqual(m.held()[0].token, token); assert.equal(m.approve(token, true), 'unknown'); assert.equal(m.allowPrivate(token, true), 'unknown'); assert.equal(m.held().length, 1);
  const again = mk({ dir: crash(dir) }).m; for (const [x, no] of [[m, 'approve'], [again, 'allowPrivate']]) {
    assert.equal(x[no](token, false), 'no'); assert.equal(x.held().length, 0); assert.deepEqual(Object.keys(x.st.pending), []); x.inboxOf = async () => ['wss://relay.example']; due(x); await x.retryPending(); }
  assert.equal(out.length, 0); m.stop(); again.stop();
});

test('a no after the deadline whose save fails is at risk too, and saved again', async () => {
  const { m } = mk(), a = peer(), { token } = approved(m, a.pk), { now } = Date, { writeState } = m;
  Date.now = () => now() + 9 * 86400e3; m.writeState = () => { throw new Error('disk full'); };
  try { assert.throws(() => m.approve(token, false)); assert.equal(m.noAtRisk(), true); assert.throws(() => m.allowPrivate(token, false)); } finally { Date.now = now; m.writeState = writeState; m.stop(); }
});

test('a message that may have left stays so after a new yes and a new no', async () => {
  const told = [], { m } = mk({ hooks: { onOther: (w, d) => told.push(d) } }), a = peer(), r = note(m), one = approved(m, a.pk, r), { publish } = m.pool;
  m.pool.publish = async (...y) => (await publish(...y)).map(v => ({ ...v, ok: false })); await m.sendApproved(one.token); m.pool.publish = publish; m.approve(one.token, false);
  assert.deepEqual(told.at(-1).mayHaveLeft, [a.pk]); const two = approved(m, a.pk, r); m.inboxOf = async () => []; await m.sendApproved(two.token); m.approve(two.token, false);
  assert.deepEqual([told.at(-1).stopped, told.at(-1).mayHaveLeft], [[], [a.pk]]); assert.ok(m.outgoing().every(o => o.copies.every(c => c.at === 'maybe'))); m.stop();
});

test('a message a relay may have, held for a private value: the card says so, a yes sends the same wrap, a no says that it may have left', async () => {
  for (const restart of [false, true]) {
    const x = await heldAfterTry(); assert.match(x.card.summary, /may already have it/);
    const y = restart ? mk({ dir: crash(x.dir), hooks: x.hooks }) : x;
    y.m.allowPrivate(x.card.token, true); await y.m.sendApproved(x.card.token);
    assert.equal(y.out.at(-1).id, x.out[0].id); assert.equal(y.out.length, restart ? 1 : 2); y.m.pool.close();
  }
  const x = await heldAfterTry(); assert.equal(x.m.allowPrivate(x.card.token, false), 'no');
  assert.deepEqual(x.other, [['taken_back', { id: x.r.id, stopped: [], mayHaveLeft: [x.a.pk], left: [] }]]); x.m.pool.close();
});

test('a no with the first token also covers the card the message went to; what never left is not called sent', async () => {
  let list = []; const other = [], { m, out } = mk({ hooks: { privateValues: () => list, onOther: (w, d) => other.push(d) } }), a = peer(), { token } = approved(m, a.pk, note(m, 'Zieglergasse 41'));
  m.inboxOf = async () => { list = VALUE; return ['wss://relay.example']; }; await m.sendApproved(token);
  assert.equal(m.held().length, 1); assert.equal(m.approve(token, false), 'no'); assert.deepEqual(other[0].stopped, [a.pk]);
  assert.equal(m.held().length, 0); list = []; m.inboxOf = async () => [];
  const two = approved(m, a.pk, note(m, 'two')); await m.sendApproved(two.token); for (const p of Object.values(m.st.pending)) p.until = 0;
  await m.retryPending(); m.approve(two.token, false); assert.deepEqual(other.at(-1).stopped, [a.pk]); assert.equal(out.length, 0); m.pool.close();
});

test('a no whose save fails holds, and the owner is told once it is saved', async () => {
  const other = [], { m, out } = mk({ hooks: { onOther: (w, d) => other.push(d) } }), a = peer(), { token } = approved(m, a.pk);
  m.inboxOf = async () => []; await m.sendApproved(token); const save = m.save; m.save = () => { throw new Error('ENOSPC'); };
  assert.throws(() => m.approve(token, false), /ENOSPC/); assert.equal(other.length, 0); m.save = save;
  assert.equal(m.approve(token, false), 'no'); assert.deepEqual(other.map(d => d.stopped), [[a.pk]]); assert.equal(out.length, 0); m.pool.close();
});

test('a no whose save fails is saved by itself as soon as that works, and until then the home says that it is at risk', async () => {
  const other = [], { m, dir } = mk({ hooks: { onOther: (w, d) => other.push(d) } }), a = peer(), { token } = approved(m, a.pk);
  m.inboxOf = async () => []; await m.sendApproved(token); const save = m.save; m.save = () => { throw new Error('ENOSPC'); };
  assert.equal(m.noAtRisk(), false); assert.throws(() => m.approve(token, false), /ENOSPC/); assert.equal(m.noAtRisk(), true); m.save = save;
  for (let i = 0; i < 1000 && !other.length; i++) await new Promise(r => setTimeout(r, 5));
  assert.deepEqual(other.map(d => d.stopped), [[a.pk]]); assert.equal(m.noAtRisk(), false);
  const b = mk({ dir: crash(dir) }); due(b.m); await b.m.retryPending(); assert.equal(await b.m.sendApproved(token), null); assert.equal(b.out.length, 0); m.pool.close(); b.m.pool.close();
});

test('an approval is kept while a copy of its message may still leave, also when the window was made shorter since', () => shifted(async later => {
  const day = 86400, one = mk({ windowSeconds: 60 * day }), a = peer(), { token, r } = approved(one.m, a.pk), other = [];
  one.m.inboxOf = async () => []; await one.m.sendApproved(token); one.m.stop();
  const b = mk({ dir: one.dir, windowSeconds: 3600, hooks: { onOther: (w, d) => other.push(d) } }); later(20 * day); b.m.prune();
  assert.ok(b.m.st.pending[`${r.id}:${a.pk}`]); assert.equal(b.m.approve(token, false), 'no'); assert.deepEqual(other.at(-1).stopped, [a.pk]);
  later(20 * day); b.m.prune(); assert.equal(b.m.approvals.saved().length, 0); b.m.pool.close();
}));

test('only acks go out untracked; an answer the host sends itself is checked for expiry', () => shifted(async later => {
  const { m, out } = mk({ hooks: { onAsk: () => [] } }), a = peer(), e = entry({ expires: nowSeconds() + 3000 }), ask = askRumor(askOf(), a.pk); m.setContacts([a.pk]); m.setEntries([e]);
  await receive(m, a, ask); const n = out.length, r = answerRumor(ask.id, e, m.pubkey, nowSeconds());
  later(4000); assert.equal(await m.send(a.pk, makeRumor({ ...r, created_at: nowSeconds() }, m.pubkey)), false); assert.equal(out.length, n);
  later(-4000); assert.ok(await m.send(a.pk, r, { track: false })); assert.ok(m.st.pending[`${r.id}:${a.pk}`]); m.pool.close();
}));

test('a message sealed anew while the first try still waits for a connection leaves once, not as two wraps', () => shifted(async later => {
  const { m, out } = mk(), a = peer(), { token } = approved(m, a.pk), { publish } = m.pool, gate = defer(), begun = defer();
  m.pool.publish = async (...x) => { begun.go(); await gate.wait; return publish(...x); };
  const first = m.sendApproved(token); await begun.wait; m.pool.publish = publish;
  later(48 * 3600 / 2 + 60); const p = Object.values(m.st.pending)[0], was = p.wrap; p.last = 0; p.sealed = p.first = 0; await m.retryPending();
  assert.notEqual(p.wrap, was); gate.go(); await first; assert.deepEqual([...new Set(out.map(w => w.id))], [p.wrap.id]); m.pool.close();
}));

test('a value marked while a relay is still connecting stops the message; two messages with the same text get a card each', async () => {
  let list = []; const { m, out } = mk({ hooks: { privateValues: () => list } }), a = peer(), publish = m.pool.publish;
  const one = approved(m, a.pk, note(m, 'Zieglergasse 41')), two = approved(m, a.pk, makeRumor({ kind: 14, created_at: nowSeconds() - 5, tags: [], content: 'Zieglergasse 41' }, m.pubkey));
  m.pool.publish = (...x) => { list = VALUE; return publish(...x); };
  const p = m.sendApproved(one.token), q = m.sendApproved(two.token); await p; await q; due(m); await m.retryPending();
  assert.equal(out.length, 0); assert.equal(m.held().length, 2); m.pool.close();
});

test('a home that ended between the yes and the sending tells the owner at the next start', async () => {
  const a = mk(), p = peer(), { token, r } = approved(a.m, p.pk); a.m.stop();
  const other = [], b = mk({ dir: a.dir, hooks: { onOther: (w, d) => other.push([w, d]) } });
  await b.m.start();
  assert.deepEqual(other, [['approved_not_sent', { id: r.id, kind: 14, to: [p.pk], expired: false }]]);
  assert.deepEqual(b.m.notSent().map(x => x.token), [token]);
  await b.m.sendApproved(token); assert.deepEqual(b.m.notSent(), []); b.m.stop();
});

test('a replaced home whose relay was still connecting hands nothing over, not even a retry or an ack', async () => {
  const { m, dir, out } = mk(), a = peer(), { token } = approved(m, a.pk); m.setContacts([a.pk]); await m.sendApproved(token);
  const publish = m.pool.publish, d = defer(); m.pool.publish = async (...x) => { await d.wait; return publish(...x); };
  due(m); const retry = m.retryPending(), ask = receive(m, a, askRumor(askOf(), a.pk)); await new Promise(r => setTimeout(r, 5));
  const b = mk({ dir }); d.go(); await retry; await ask;
  assert.equal(out.length, 1); b.m.pool.close();
});

test('after stop() no relay is contacted; a folder that can\'t be opened stays with the home that is running', async () => {
  const { m } = mk(); m.stop();
  await assert.rejects(m.vouchFor(peer().pk), /stopped/); await assert.rejects(m.start(), /stopped/); assert.equal(m.pool.conn('wss://127.0.0.1:1').ws, null);
  const x = mk(), path = join(x.dir, 'state.json'), good = readFileSync(path, 'utf8');
  writeFileSync(path, 'broken'); assert.throws(() => mk({ dir: x.dir })); writeFileSync(path, good);
  x.m.setContacts([peer().pk]); x.m.pool.close();
});

test('a hook whose promise fails does not end the process; what was sent before start() is not reported as unsent', async () => {
  const one = mk(), a = peer(), first = approved(one.m, a.pk), second = approved(one.m, a.pk, note(one.m, 'two')); one.m.stop();
  const other = [], b = mk({ dir: one.dir, hooks: { onOther: async (w, d) => { other.push(d.id); throw new Error('screen'); } } });
  await b.m.sendApproved(first.token); await b.m.start(); await new Promise(r => setTimeout(r, 5));
  assert.deepEqual(other, [second.r.id]); assert.ok(b.events().some(e => e.ev === 'on_other_error')); b.m.stop();
});

test('with a long window a no still finds a copy that has waited for more than a week', () => shifted(async later => {
  const { m, out } = mk({ windowSeconds: 10 * 86400 }), a = peer(), { token } = approved(m, a.pk); m.inboxOf = async () => []; await m.sendApproved(token);
  later(8 * 86400); m.prune(); assert.equal(m.approve(token, false), 'no');
  m.inboxOf = async () => ['wss://relay.example']; await m.retryPending(); assert.equal(out.length, 0); m.pool.close();
}));

test('an ask is handled even if its ack can\'t be sent', async () => {
  const { m } = mk(), a = peer(); let asked = 0; m.setContacts([a.pk]); m.setEntries([entry()]); m.hooks.onAsk = () => { asked++; return []; };
  m.inboxOf = async () => { throw new Error('lookup'); }; await receive(m, a, askRumor(askOf(), a.pk)); assert.equal(asked, 1); m.pool.close();
});

// ---- what is checked is what is sealed ----

const askOf = (o = {}) => ({ v: 'circle/1', type: 'help', topic: 'bike-repair', tags: [], at: nowSeconds(), ...o });
const entry = (o = {}) => ({ v: 'circle/1', id: 'pump', type: 'lend', topic: 'bike-repair', tags: [], text: 'I can lend a pump.', expires: nowSeconds() + 3600, ...o });
const receive = async (m, p, r) => { await m.onWrap(giftWrap(r, p.sk, m.pubkey), 'r'); return r; };
const got = (out, p, kind) => out.map(w => unwrap(w, p.sk).inner).filter(r => r.kind === kind);
/** Run `f` with the clock `seconds` ahead of now, more so each time later() is called. */
async function shifted(f) { const real = Date.now, ran = performance.now; let by = 0; Date.now = () => real() + by * 1000; performance.now = () => ran.call(performance) + by * 1000; try { await f(s => { by += s; }); } finally { Date.now = real; performance.now = ran; } }

test('changing a message after send() was called changes nothing: the approved text goes out, for acks too', async () => {
  const { m, out } = mk(), a = peer(), r = makeRumor({ kind: 14, created_at: nowSeconds(), tags: [['e', 'x']], content: 'hello' }, m.pubkey);
  approved(m, a.pk, r); const p = m.send(a.pk, r); r.tags[0].push('later'); r.tags.push(['note', 'later']); await p;
  assert.deepEqual(got(out, a, 14)[0].tags, [['e', 'x']]);
  m.setContacts([a.pk]); const q = await receive(m, a, askRumor(askOf(), a.pk));
  const ack = makeRumor({ kind: 8444, created_at: nowSeconds(), tags: [['e', q.id]], content: '' }, m.pubkey);
  const s = m.send(a.pk, ack, { track: false }); ack.tags.push(['note', 'later']); await s;
  assert.ok(got(out, a, 8444).every(x => x.tags.length === 1)); m.pool.close();
});

test('tags with a toJSON of their own are refused: they could pass the check and seal something else', async () => {
  const { m, out } = mk(), a = peer(); m.setContacts([a.pk]); const q = await receive(m, a, askRumor(askOf(), a.pk)), n = out.length;
  for (const inner of [false, true]) {
    const tags = [['e', q.id]]; (inner ? tags[0] : tags).toJSON = () => ['other'];
    assert.equal(await m.send(a.pk, makeRumor({ kind: 8444, created_at: nowSeconds(), tags, content: '' }, m.pubkey), { track: false }), false);
  }
  assert.equal(out.length, n); m.pool.close();
});

test('the hook that picks answers, and the caller of setEntries, can\'t change the stored entries', async () => {
  const { m, out } = mk(), a = peer(), mine = entry(); m.setContacts([a.pk]); m.setEntries([mine]); mine.text = 'changed';
  m.hooks.onAsk = (_a, _f, c) => { c[0].text = 'changed'; c[0].tags.push('x'); return c; };
  await receive(m, a, askRumor(askOf(), a.pk)); await receive(m, a, askRumor(askOf({ tags: ['x'] }), a.pk));
  assert.deepEqual(got(out, a, 8443).map(r => JSON.parse(r.content).text), ['I can lend a pump.', 'I can lend a pump.']);
  assert.equal(m.st.entries[0].text, 'I can lend a pump.'); m.pool.close();
});

test('an answer that took long to choose is dated when it is sent, and goes out; an entry that expired meanwhile doesn\'t stop the others', () => shifted(async later => {
  const { m, out } = mk(), a = peer(); m.setContacts([a.pk]); m.setEntries([entry({ id: 'a-short', expires: nowSeconds() + 200 }), entry()]);
  m.hooks.onAsk = async (_a, _f, c) => { later(600); return c; };
  await receive(m, a, askRumor(askOf(), a.pk));
  const answers = got(out, a, 8443);
  assert.deepEqual(answers.map(r => JSON.parse(r.content).id), ['pump']); assert.ok(nowSeconds() - answers[0].created_at < 5); m.pool.close();
}));

test('at most four acks ever leave for one message, whoever asks for them, also after a restart', async () => {
  const { m, dir, out } = mk(), a = peer(); m.setContacts([a.pk]); const q = await receive(m, a, askRumor(askOf(), a.pk));
  const more = async x => { let n = 0; for (let i = 0; i < 20; i++) if (await x.send(a.pk, makeRumor({ kind: 8444, created_at: nowSeconds() - i, tags: [['e', q.id]], content: '' }, x.pubkey), { track: false })) n++; return n; };
  assert.equal(await more(m), 3); assert.equal(got(out, a, 8444).length, 4);
  const b = mk({ dir }); assert.equal(await more(b.m), 0); b.m.pool.close();
});

test('a longer replay window than before doesn\'t let an old, forgotten ask in again; new ones still come in', () => shifted(async later => {
  const day = 86400, pick = { onAsk: (_a, _f, c) => c }, a = peer(), one = mk({ replayTtlSeconds: day, hooks: pick });
  one.m.setContacts([a.pk]); one.m.setEntries([entry({ expires: nowSeconds() + 100 * day })]);
  const old = askRumor(askOf(), a.pk); await receive(one.m, a, old); later(4 * day); one.m.prune(); one.m.stop();
  const b = mk({ dir: one.dir, replayTtlSeconds: 10 * day, hooks: pick }); await receive(b.m, a, old);
  assert.equal(got(b.out, a, 8443).length, 0);
  await receive(b.m, a, askRumor(askOf({ at: nowSeconds() - day }), a.pk)); assert.equal(got(b.out, a, 8443).length, 1); b.m.pool.close();
}));

// ---- the state file ----

test('a state file written before these fields existed loads: a waiting message goes out, an approval still works', async () => {
  const one = mk(), a = peer(), { token } = approved(one.m, a.pk), w = approved(one.m, a.pk, note(one.m, 'waiting')); one.m.inboxOf = async () => []; await one.m.sendApproved(w.token);
  one.m.setContacts([a.pk]); const q = await receive(one.m, a, askRumor(askOf(), a.pk)); one.m.stop();
  const path = join(one.dir, 'state.json'), st = JSON.parse(readFileSync(path, 'utf8'));
  for (const p of Object.values(st.pending)) { delete p.unsent.tried; p.attempts ||= 1; p.last = 0; } for (const x of Object.values(st.acked)) delete x.sent; delete st.forgotten;
  writeFileSync(path, JSON.stringify(st));
  const other = [], b = mk({ dir: one.dir, hooks: { onOther: (k, d) => other.push(d) } });
  assert.equal(b.m.st.acked[q.id].sent, 1);
  await b.m.retryPending(); assert.equal(b.out.length, 1); assert.ok(await b.m.sendApproved(token)); assert.equal(b.out.length, 2); b.m.pool.close();
});

test('an approval in the state file that can\'t be read is left out; the home starts and the others still work', async () => {
  const one = mk(), a = peer(), bad = approved(one.m, a.pk), good = approved(one.m, a.pk, note(one.m, 'good')); one.m.stop();
  const path = join(one.dir, 'state.json'), st = JSON.parse(readFileSync(path, 'utf8'));
  st.approvals.find(x => x.token === bad.token).rumor.tags = [null]; writeFileSync(path, JSON.stringify(st));
  const b = mk({ dir: one.dir }); assert.ok(b.events().some(e => e.ev === 'approvals_unreadable' && e.n === 1));
  assert.equal(await b.m.sendApproved(bad.token), null); assert.ok(await b.m.sendApproved(good.token)); b.m.pool.close();
});

// ---- another program holds the state file for a moment (Windows) ----

/** Run with a renameSync that asks `fails` first: an error code, or nothing to let it through. */
async function renaming(fails, f) {
  const real = fs.renameSync; fs.renameSync = (...x) => { const code = fails(); if (code) throw Object.assign(new Error(code), { code }); real(...x); }; syncBuiltinESMExports();
  try { await f(); } finally { fs.renameSync = real; syncBuiltinESMExports(); }
}

test('a state file that is held for a moment: the save waits and is done once', async () => {
  const { m, dir } = mk(); let calls = 0;
  await renaming(() => ['EPERM', 'EBUSY'][calls++], async () => m.setContacts([peer().pk]));
  assert.equal(calls, 3); assert.deepEqual(JSON.parse(readFileSync(join(dir, 'state.json'), 'utf8')).contacts, m.st.contacts); m.pool.close();
});

test('a state file that stays held: the save throws, the old state is whole, and nothing is sent', async () => {
  const { m, dir, out } = mk(), a = peer(), { token } = approved(m, a.pk), before = readFileSync(join(dir, 'state.json'), 'utf8'); let calls = 0;
  await renaming(() => { calls++; return 'EACCES'; }, async () => { await assert.rejects(m.sendApproved(token), /EACCES/); });
  assert.equal(calls, 10); assert.equal(readFileSync(join(dir, 'state.json'), 'utf8'), before); assert.equal(out.length, 0);
  assert.ok(await m.sendApproved(token)); assert.equal(out.length, 1); m.pool.close();
});

test('another kind of error is not waited for, and a folder opened again during the wait is not written to', async () => {
  const { m, dir } = mk(); let calls = 0;
  await renaming(() => { calls++; return 'ENOSPC'; }, async () => { assert.throws(() => m.setContacts([]), /ENOSPC/); });
  assert.equal(calls, 1); const before = readFileSync(join(dir, 'state.json'), 'utf8');
  await renaming(() => { if (calls++ > 1) return; writeFileSync(join(dir, 'open.claim'), 'newer'); return 'EPERM'; }, async () => { assert.throws(() => m.setContacts([peer().pk]), /opened again/); });
  assert.equal(readFileSync(join(dir, 'state.json'), 'utf8'), before); m.pool.close();
});
