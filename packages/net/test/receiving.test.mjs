// SPDX-FileCopyrightText: 2026 Serge Versillé
// SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Synalla-Commercial
//
// The way in: no mail is lost at a restart, after days away, or when a relay cuts its answers short. The relays are
// small ones in memory behind a stand-in for WebSocket, so the real relay pool is tested too.

import { test, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, cpSync, readFileSync, writeFileSync } from 'node:fs';
import { performance } from 'node:perf_hooks';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Member } from '../src/member.ts';
import { RelayPool } from '../src/relay_pool.ts';
import { Lane } from '../src/lane.ts';
import { generateSecretKey, getPublicKey, nowSeconds, signEvent } from '../../../src/event.ts';
import { giftWrap, makeRumor, encrypt, getConversationKey, unwrap } from '../../../src/seal.ts';
import { createVouch } from '../../../src/vouch.ts';
import { KIND } from '../../../src/kinds.ts';
import { askRumor, answerRumor } from '../../../src/entries.ts';

const relays = new Map();
/**
 * `limit`: most events per answer, newest first. `mute`: takes requests and never answers. `drip`: ms between events.
 * `refuse`: ends every request at once. `ignores`: takes no notice of a request's own limit. `during`: called after each stored event it sends for a one-off request, with a
 * function that publishes an event; like some relays, it sends such events to a request it is still answering.
 */
function relay(url, o = {}) {
  const r = { url, limit: 500, stored: [], sockets: new Set(), requests: [], ...o };
  r.publish = e => { r.stored.push(e); for (const s of r.sockets) for (const [id, fs] of s.subs) if (fs.some(f => matches(f, e))) s.say(['EVENT', id, e]); };
  r.drop = () => { for (const s of [...r.sockets]) { r.sockets.delete(s); s.onclose?.(); } };
  relays.set(url, r);
  return r;
}
const matches = (f, e) => (!f.ids || f.ids.includes(e.id)) && (!f.kinds || f.kinds.includes(e.kind)) && (!f.authors || f.authors.includes(e.pubkey))
  && (!f['#p'] || e.tags.some(t => t[0] === 'p' && f['#p'].includes(t[1]))) && e.created_at >= (f.since ?? 0) && e.created_at <= (f.until ?? Infinity);
class FakeSocket {
  constructor(url) {
    this.r = relays.get(url); this.subs = new Map();
    setImmediate(() => { if (!this.r || this.r.down) this.onclose?.(); else { this.r.sockets.add(this); this.onopen?.(); } });
  }
  say(m) { setImmediate(() => this.onmessage?.({ data: JSON.stringify(m) })); }
  async send(raw) {
    const [what, id, ...fs] = JSON.parse(raw), r = this.r;
    if (what === 'CLOSE') return this.subs.delete(id);
    if (r.mute) return;
    if (what === 'EVENT') { r.publish(id); return this.say(['OK', id.id, true, '']); }
    r.requests.push(fs[0]);
    if (r.refuse) return this.say(['CLOSED', id, 'no']);
    this.subs.set(id, fs);
    const found = r.stored.filter(e => fs.some(f => matches(f, e))).sort((a, b) => b.created_at - a.created_at).slice(0, Math.min(r.limit, (r.ignores ? undefined : fs[0].limit) ?? Infinity));
    for (const e of found) {
      if (r.drip) await new Promise(go => setTimeout(go, r.drip));
      if (this.subs.get(id) !== fs) return;
      this.say(['EVENT', id, e]);
      if (id[0] === 'q') r.during?.(r.publish);
    }
    this.say(['EOSE', id]);
  }
  close() { this.r?.sockets.delete(this); }
}
const real = globalThis.WebSocket;
const open = [];
beforeEach(() => { relays.clear(); for (const m of open.splice(0)) m.stop(); globalThis.WebSocket = FakeSocket; });
after(() => { for (const m of open) m.stop(); globalThis.WebSocket = real; });

const folder = () => mkdtempSync(join(tmpdir(), 'receiving-'));
const peer = () => { const sk = generateSecretKey(); return { sk, pk: getPublicKey(sk) }; };
/** `hurry`: the member's own waits (30 s for a relay, 10 s for vouches) pass in as many milliseconds. */
function mk({ dir = folder(), contacts = [], hurry = false, inbox = ['wss://in.example'], lookup = ['wss://look.example'], ...cfg } = {}) {
  const got = [];
  const m = new Member({ name: 't', dir, inboxRelays: inbox, discoveryRelays: lookup, ...cfg }, { onOther: (what, d) => { if (what === 'unknown_kind') got.push(d.from); } });
  if (contacts.length) m.setContacts(contacts);
  m.send = async () => true; // acks are not what is tested here
  if (hurry) { const { pause } = m; m.pause = s => pause.call(m, s / 1000); }
  open.push(m);
  return { m, dir, got, events: () => readFileSync(join(dir, 'events.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l)) };
}
const until = async (f, ms = 40000) => { const end = Date.now() + ms; while (!f()) { if (Date.now() > end) assert.fail('waited too long for ' + f); await new Promise(r => setTimeout(r, 5)); } };
const DAY = 86400;
/** A wrapped note, sent `age` seconds ago; the wrap's own date can be fixed. */
function mail(from, to, { age = 0, dated } = {}) {
  const now = nowSeconds() - age, w = giftWrap(makeRumor({ kind: 14, created_at: now, tags: [], content: 'n' + Math.random() }, from.pk), from.sk, to, { now });
  if (dated === undefined) return w;
  const once = generateSecretKey(); // sign again with the wanted date
  const seal = signEvent({ kind: 13, created_at: now, tags: [], content: encrypt(JSON.stringify(makeRumor({ kind: 14, created_at: now, tags: [], content: 'n' + Math.random() }, from.pk)), getConversationKey(from.sk, to)) }, from.sk);
  return signEvent({ kind: 1059, created_at: dated, tags: [['p', to]], content: encrypt(JSON.stringify(seal), getConversationKey(once, to)) }, once);
}

test('after a restart, mail from someone a contact vouched for waits for the vouches instead of being refused', async () => {
  const inbox = relay('wss://in.example'), look = relay('wss://look.example', { refuse: true });
  const friend = peer(), theirs = peer(), stranger = peer(), { m, got, events } = mk({ contacts: [friend.pk], hurry: true });
  inbox.stored.push(mail(theirs, m.pubkey), mail(stranger, m.pubkey), mail(friend, m.pubkey));
  look.stored.push(createVouch(friend.sk, theirs.pk, { createdAt: nowSeconds() - 5 }));
  await m.start();
  await until(() => got.length === 1 && m.waitingMail.size === 2);
  assert.deepEqual(got, [friend.pk], 'a contact is known without vouches');
  assert.equal(events().filter(e => e.ev === 'refused').length, 0);
  assert.equal(m.st.mailReadTo['wss://in.example'], undefined, 'not noted as read while mail waits');
  look.refuse = false; // the relay comes back
  await until(() => got.length === 2);
  assert.ok(got.includes(theirs.pk));
  await until(() => events().some(e => e.ev === 'refused' && e.from === stranger.pk));
  await until(() => m.st.mailReadTo['wss://in.example']);
});

test('vouches two steps away are known before mail is judged', async () => {
  const inbox = relay('wss://in.example'), look = relay('wss://look.example', { limit: 3 });
  const a = peer(), b = peer(), c = peer(), { m, got, events } = mk({ contacts: [a.pk] });
  look.stored.push(createVouch(a.sk, b.pk, { createdAt: nowSeconds() - 50 }), createVouch(b.sk, c.pk, { createdAt: nowSeconds() - 60 }));
  inbox.stored.push(mail(c, m.pubkey));
  await m.start();
  await until(() => got.length === 1);
  assert.equal(events().find(e => e.ev === 'received').tier, 'B');
});

test('mail refused as a stranger\'s is taken when it comes again and the sender has been vouched for since', async () => {
  relay('wss://in.example'); relay('wss://look.example');
  const friend = peer(), late = peer(), { m, got } = mk({ contacts: [friend.pk] });
  const w = mail(late, m.pubkey);
  await m.onWrap(w, 'wss://in.example'); await m.onWrap(w, 'wss://in.example');
  assert.deepEqual(got, []);
  m.addVouch(createVouch(friend.sk, late.pk, { createdAt: nowSeconds() }));
  await m.onWrap(w, 'wss://in.example'); await m.onWrap(w, 'wss://in.example');
  assert.deepEqual(got, [late.pk], 'once');
});

test('more mail waiting for vouches than fits is read again, not lost', async () => {
  const inbox = relay('wss://in.example'), look = relay('wss://look.example', { refuse: true });
  const friend = peer(), theirs = peer(), { m, got } = mk({ contacts: [friend.pk], hurry: true }), max = Member.MAX_WAITING_MAIL;
  Member.MAX_WAITING_MAIL = 4;
  try {
    for (let i = 0; i < 12; i++) inbox.stored.push(mail(theirs, m.pubkey));
    look.stored.push(createVouch(friend.sk, theirs.pk, { createdAt: nowSeconds() - 5 }));
    await m.start(); await until(() => m.waitingMail.size === 4 && m.catchUp.get('wss://in.example').missed);
    look.refuse = false;
    await until(() => got.length === 12);
  } finally { Member.MAX_WAITING_MAIL = max; }
});

test('after days away all mail is read, whatever number of events the relay gives at once', async () => {
  const inbox = relay('wss://in.example', { limit: 20 }); relay('wss://look.example');
  const friend = peer(), { m, got } = mk({ contacts: [friend.pk] }), t = nowSeconds() - DAY;
  for (let i = 0; i < 70; i++) inbox.stored.push(mail(friend, m.pubkey, { age: DAY, dated: t - Math.floor(i / 7) })); // seven in every second
  await m.start();
  await until(() => got.length === 70);
  await until(() => m.st.mailReadTo['wss://in.example']);
  assert.ok(inbox.requests.every(f => f.kinds?.[0] !== 1059 || f.since));
});

test('one second with more events than the relay gives at once does not hide the mail before it', async () => {
  const inbox = relay('wss://in.example', { limit: 20 }); relay('wss://look.example');
  const friend = peer(), { m, got } = mk({ contacts: [friend.pk] }), t = nowSeconds() - DAY;
  for (let i = 0; i < 30; i++) inbox.stored.push(mail(friend, m.pubkey, { age: DAY, dated: t }));
  inbox.stored.push(mail(friend, m.pubkey, { age: DAY, dated: t - 500 }));
  await m.start();
  await until(() => m.st.mailReadTo['wss://in.example'] && got.length === 21);
});

test('a crash while catching up: the next start reads the part that was missing', async () => {
  const inbox = relay('wss://in.example', { limit: 20 }); relay('wss://look.example');
  const friend = peer(), first = mk({ contacts: [friend.pk] });
  first.m.st.mailReadTo['wss://in.example'] = nowSeconds() - 8 * DAY; first.m.save();
  for (let i = 0; i < 20; i++) inbox.stored.push(mail(friend, first.m.pubkey, { age: 60, dated: nowSeconds() - 60 }));
  for (let i = 0; i < 15; i++) inbox.stored.push(mail(friend, first.m.pubkey, { age: 8 * DAY, dated: nowSeconds() - 8 * DAY }));
  let read = 0; const { readBack } = first.m.pool; // the newest page arrives, and then the process ends
  first.m.pool.readBack = (r, f, each, o) => readBack.call(first.m.pool, r, f, e => { if (f.kinds[0] === 1059) read++; return each(e); }, f.kinds[0] === 1059 ? { ...o, goOn: () => read < 20 } : o);
  await first.m.start();
  await until(() => first.got.length === 20);
  first.m.save();
  const copy = folder(); cpSync(first.dir, copy, { recursive: true });
  const again = mk({ dir: copy });
  await again.m.start();
  await until(() => again.got.length === 15);
});

test('each inbox relay has its own time: mail on a relay that was away longer is still read', async () => {
  const one = relay('wss://one.example'), two = relay('wss://two.example', { down: true }); relay('wss://look.example');
  const inbox = ['wss://one.example', 'wss://two.example'], friend = peer(), a = mk({ contacts: [friend.pk], inbox });
  a.m.st.mailReadTo = { 'wss://one.example': nowSeconds() - 8 * DAY, 'wss://two.example': nowSeconds() - 8 * DAY }; a.m.save();
  one.stored.push(mail(friend, a.m.pubkey));
  two.stored.push(mail(friend, a.m.pubkey, { age: 8 * DAY }));
  await a.m.start();
  await until(() => a.got.length === 1 && a.m.st.mailReadTo['wss://one.example'] > nowSeconds() - DAY);
  a.m.stop(); two.down = false;
  const b = mk({ dir: a.dir, inbox });
  await b.m.start();
  await until(() => b.got.length === 1);
});

test('a state file with one time for all relays still works', async () => {
  relay('wss://in.example'); relay('wss://look.example');
  const a = mk(), file = join(a.dir, 'state.json'); a.m.stop();
  const st = JSON.parse(readFileSync(file, 'utf8')); delete st.mailReadTo; st.lastWrapAt = 1700000000; writeFileSync(file, JSON.stringify(st));
  const b = mk({ dir: a.dir });
  assert.deepEqual(b.m.st.mailReadTo, { 'wss://in.example': 1700000000 });
  assert.equal(b.m.st.lastWrapAt, undefined);
});

test('a relay that stops answering halfway is not taken as read to the end', async () => {
  const r = relay('wss://in.example', { limit: 20 }), pool = new RelayPool(), seen = [];
  for (let i = 0; i < 50; i++) r.stored.push({ id: String(i), kind: 1, created_at: 1000 - i, pubkey: '', tags: [] });
  const each = e => { seen.push(e.id); if (seen.length === 20) r.mute = true; };
  const from = await pool.readBack('wss://in.example', { kinds: [1] }, each, { timeoutMs: 40 });
  assert.equal(from, 986);
  r.mute = false;
  assert.equal(await pool.readBack('wss://in.example', { kinds: [1] }, each, { until: from, timeoutMs: 1000 }), null);
  assert.equal(new Set(seen).size, 50);
  pool.close();
});

test('a wrap whose own signature, or whose seal\'s signature, is wrong is dropped', async () => {
  relay('wss://in.example'); relay('wss://look.example');
  const friend = peer(), other = peer(), { m, got } = mk({ contacts: [friend.pk] });
  const good = mail(friend, m.pubkey);
  await m.onWrap({ ...good, sig: good.sig.replace(/^./, c => (c === '0' ? '1' : '0')) }, 'r');
  // someone else writes "from friend" and can only sign as themselves
  const forged = who => {
    const now = nowSeconds(), once = generateSecretKey(), inner = makeRumor({ kind: 14, created_at: now, tags: [], content: 'x' }, friend.pk);
    const seal = { ...signEvent({ kind: 13, created_at: now, tags: [], content: encrypt(JSON.stringify(inner), getConversationKey(other.sk, m.pubkey)) }, other.sk), pubkey: who };
    return signEvent({ kind: 1059, created_at: now, tags: [['p', m.pubkey]], content: encrypt(JSON.stringify(seal), getConversationKey(once, m.pubkey)) }, once);
  };
  await m.onWrap(forged(friend.pk), 'r'); await m.onWrap(forged(other.pk), 'r');
  // the seal really encrypted between friend and us, but with a signature that is not friend's
  const now = nowSeconds(), once = generateSecretKey(), inner = makeRumor({ kind: 14, created_at: now, tags: [], content: 'y' }, friend.pk);
  const seal = signEvent({ kind: 13, created_at: now, tags: [], content: encrypt(JSON.stringify(inner), getConversationKey(friend.sk, m.pubkey)) }, friend.sk);
  seal.sig = seal.sig.replace(/^./, c => (c === '0' ? '1' : '0'));
  await m.onWrap(signEvent({ kind: 1059, created_at: now, tags: [['p', m.pubkey]], content: encrypt(JSON.stringify(seal), getConversationKey(once, m.pubkey)) }, once), 'r');
  assert.deepEqual(got, []);
  await m.onWrap(good, 'r');
  assert.deepEqual(got, [friend.pk]);
});

test('the public expiry date of a wrap does not tell when it was sent', () => {
  const { m } = mk({ wrapExpirySeconds: 3 * DAY }), now = nowSeconds();
  const dates = Array.from({ length: 12 }, () => Number(m.seal(peer().pk, makeRumor({ kind: KIND.REQUEST, created_at: now, tags: [], content: 'x' }, m.pubkey)).tags[1][1]) - now);
  assert.ok(dates.every(d => d >= 3 * DAY && d <= 5 * DAY + 5));
  assert.ok(Math.max(...dates) - Math.min(...dates) > 3600);
});

// ---- after the review of 22 Dec 2026 ----

const IN = 'wss://in.example', LOOK = 'wss://look.example';
const pageOf = (n, at = i => 1000 - i) => Array.from({ length: n }, (_, i) => ({ id: 'e' + i, kind: 1, created_at: at(i), pubkey: '', tags: [], content: '' }));
/** Read everything with a pool of its own. */
async function readAll(r, o = {}) {
  const pool = new RelayPool(), seen = new Set();
  const end = await pool.readBack(r.url, { kinds: [1] }, e => { seen.add(e.id); }, o);
  pool.close();
  return { end, seen };
}
/** Run with other values of a class's constants. */
async function having(owner, values, f) {
  const was = Object.fromEntries(Object.keys(values).map(k => [k, owner[k]]));
  Object.assign(owner, values);
  try { return await f(); } finally { Object.assign(owner, was); }
}
const never = () => new Promise(() => {});
const onDisk = dir => JSON.parse(readFileSync(join(dir, 'state.json'), 'utf8'));
const crash = dir => { const copy = folder(); cpSync(dir, copy, { recursive: true }); return copy; };

test('a time noted while the clock was ahead is dropped, at a start and while running', async t => {
  const inbox = relay(IN); relay(LOOK);
  const friend = peer(), a = mk({ contacts: [friend.pk] }), now = nowSeconds();
  a.m.st.mailReadTo[IN] = now + 30 * DAY; a.m.save();
  inbox.stored.push(mail(friend, a.m.pubkey));
  await a.m.start();
  await until(() => a.got.length === 1 && a.m.st.mailReadTo[IN] <= nowSeconds());
  assert.ok(inbox.requests.every(f => f.kinds[0] !== 1059 || f.since < now));
  const { now: clock } = Date; t.after(() => { Date.now = clock; });
  Date.now = () => clock() + 60_000; // a minute ahead, so that the message itself is not refused
  inbox.publish(mail(friend, a.m.pubkey)); await until(() => a.got.length === 2);
  assert.ok(a.m.st.mailReadTo[IN] >= now + 59);
  Date.now = clock;
  inbox.publish(mail(friend, a.m.pubkey)); await until(() => a.got.length === 3);
  assert.ok(a.m.st.mailReadTo[IN] <= nowSeconds());
});

test('a clock put back while stored mail is read: the time noted is not later than now, and it is saved', async t => {
  relay(IN); relay(LOOK); const { m, dir } = mk(), { now: clock } = Date, { readBack } = m.pool; t.after(() => { Date.now = clock; });
  m.pool.readBack = async (...x) => { const end = await readBack.apply(m.pool, x); if (x[0] === IN) Date.now = clock; return end; };
  Date.now = () => clock() + 3 * DAY * 1000;
  await m.start(); await until(() => onDisk(dir).mailReadTo[IN]);
  assert.ok(m.st.mailReadTo[IN] <= nowSeconds());
});

test('new mail moves the time noted', async () => {
  const inbox = relay(IN); relay(LOOK);
  const friend = peer(), { m, got } = mk({ contacts: [friend.pk] });
  await m.start(); await until(() => m.st.mailReadTo[IN]);
  m.st.mailReadTo[IN] = 5;
  inbox.publish(mail(friend, m.pubkey)); await until(() => got.length === 1);
  assert.ok(m.st.mailReadTo[IN] > nowSeconds() - 60);
});

test('an answer that comes slowly but steadily is read to its end', async () => {
  const r = relay('wss://r.example', { drip: 15 }); r.stored = pageOf(40);
  const { end, seen } = await readAll(r, { timeoutMs: 400 }); // the whole answer takes longer
  assert.equal(end, null); assert.equal(seen.size, 40);
  assert.ok(r.requests.every(f => !f.limit), 'and no part of it had to be asked for again');
});

test('an answer cut off by the time or size limit is asked for in smaller parts; nothing is skipped', async () => {
  for (const limits of [{ PAGE_SECONDS: 0.4 }, { PAGE_EVENTS: 30 }, { PAGE_CHARS: 3000 }]) await having(RelayPool, limits, async () => {
    const r = relay('wss://r.example', limits.PAGE_SECONDS ? { drip: 8 } : {});
    r.stored = pageOf(90, i => 1000 - Math.floor(i / 3)).map(e => ({ ...e, content: 'x'.repeat(100) }));
    r.stored.reverse(); // within a second, a relay may give any order
    const { end, seen } = await readAll(r);
    assert.equal(end, null); assert.equal(seen.size, 90);
    assert.ok(r.requests.some(f => f.limit));
  });
});

test('a second that is longer than our own smaller limit is still read whole', () => having(RelayPool, { PAGE_EVENTS: 30 }, async () => {
  const r = relay('wss://r.example'); r.stored = [...pageOf(40, i => 1000 - i), ...pageOf(25, () => 500).map(e => ({ ...e, id: 's' + e.id })), ...pageOf(3, i => 400 - i).map(e => ({ ...e, id: 'o' + e.id }))];
  const { end, seen } = await readAll(r);
  assert.equal(end, null); assert.equal(seen.size, 68);
}));

test('however few events a relay gives at once, all are read', async () => {
  for (const limit of [1, 2, 3, 9]) {
    const r = relay('wss://r.example', { limit }); r.stored = pageOf(30);
    const { end, seen } = await readAll(r);
    assert.equal(end, null); assert.equal(seen.size, 30, 'limit ' + limit);
  }
});

test('old-dated events published while a relay answers don\'t make the reader skip what lies between', async () => {
  const r = relay('wss://r.example', { limit: 40 }); r.stored = pageOf(200, i => 10_000 - i);
  let sent = 0, n = 0; // thirteen in every answer: a third of a page
  r.during = publish => { if (n++ % 40 < 13) publish({ id: 'x' + sent++, kind: 1, created_at: 100, pubkey: '', tags: [], content: '' }); };
  const { seen } = await readAll(r);
  assert.ok(sent > 13); assert.equal([...seen].filter(id => id[0] === 'e').length, 200, 'and it ends, though every answer has something new');
});

test('a relay that refuses the request, or gives no more, is not taken as read to the end', async () => {
  const r = relay('wss://r.example', { refuse: true }), t = performance.now();
  assert.equal((await readAll(r)).end, Infinity);
  assert.ok(performance.now() - t < 7000, 'a refusal is an answer: no waiting for the timeout');
});

test('stored mail is read by requests of its own; the subscription is for new mail', async () => {
  const inbox = relay(IN); relay(LOOK);
  const { m } = mk(); await m.start(); await until(() => m.st.mailReadTo[IN]);
  const [sub, first] = inbox.requests.filter(f => f.kinds[0] === 1059);
  assert.equal(sub.limit, 1); assert.equal(first.limit, undefined); assert.equal(first.until, undefined);
});

test('a relay that did not answer is asked again, and a connection lost halfway starts anew', async () => {
  const inbox = relay(IN, { limit: 20 }); relay(LOOK);
  const friend = peer(), { m, got, events } = mk({ contacts: [friend.pk], hurry: true }), now = nowSeconds(), { readBack } = m.pool;
  for (let i = 0; i < 60; i++) inbox.stored.push(mail(friend, m.pubkey, { age: 100, dated: now - 100 - i }));
  let calls = 0, asked, letGo; const held = new Promise(go => { letGo = go; });
  m.pool.readBack = async function (r, f, each, o) {
    if (r !== IN) return readBack.call(this, r, f, each, o);
    if (++calls === 1) return Infinity; // no answer
    if (calls === 2) { asked = o; await held; return null; } // answers for a connection that is gone
    return readBack.call(this, r, f, each, o);
  };
  await m.start(); await until(() => calls === 2);
  assert.ok(events().some(e => e.ev === 'catch_up_waits'));
  const old = m.catchUp.get(IN);
  inbox.mute = true; inbox.drop(); await until(() => m.catchUp.get(IN) !== old);
  assert.equal(asked.goOn(), false);
  letGo(); await new Promise(go => setImmediate(go)); await m.saved();
  assert.equal(m.st.mailReadTo[IN], undefined, 'the old connection\'s reader notes nothing');
  inbox.mute = false; inbox.drop();
  await until(() => got.length === 60 && m.st.mailReadTo[IN]);
});

test('acks to a dead relay and a hook that never ends hold up nobody else, nor the catching up', async () => {
  const inbox = relay(IN, { limit: 20 }), look = relay(LOOK);
  const friend = peer(), bad = peer(), good = peer(), { m, got } = mk({ contacts: [friend.pk] }), now = nowSeconds();
  look.stored.push(createVouch(friend.sk, bad.pk, { createdAt: now - 5 }), createVouch(friend.sk, good.pk, { createdAt: now - 5 }));
  m.send = to => (to === bad.pk ? never() : Promise.resolve(true));
  m.setEntries([{ v: 'circle/1', id: 'pump', type: 'lend', topic: 'bike-repair', tags: [], text: 'I can lend a pump.', expires: now + DAY }]);
  let asked = 0; m.hooks.onAsk = () => { asked++; return never(); };
  for (let i = 0; i < 40; i++) inbox.stored.push(giftWrap(askRumor({ v: 'circle/1', type: 'help', topic: 'bike-repair', tags: ['n' + i], at: now }, bad.pk), bad.sk, m.pubkey, { now: now - 60 }));
  for (let i = 0; i < 5; i++) inbox.stored.push(mail(good, m.pubkey, { age: 60, dated: now - 3 * DAY }));
  await m.start();
  await until(() => got.filter(p => p === good.pk).length === 5 && m.st.mailReadTo[IN]);
  assert.equal(asked, 1, 'one at a time for one person');
});

test('lanes: a few at once, people take turns, and a job that takes too long gives up its place', () => having(Lane, { SLOTS: 2, PATIENCE_SECONDS: 0.05 }, async () => {
  const lane = new Lane(), order = [], free = {}; let now = 0, most = 0;
  const job = name => async () => { order.push(name); most = Math.max(most, ++now); await new Promise(go => { free[name] = go; }); now--; };
  for (const n of ['a1', 'a2', 'b1', 'b2', 'c1']) void lane.run(n[0], job(n));
  assert.deepEqual(order, ['a1', 'b1']); assert.equal(most, 2);
  free.a1(); await until(() => order.length === 3); assert.equal(order[2], 'c1', 'not a again');
  await until(() => order.length === 5); // b1 and c1 never end
  assert.deepEqual(order.slice(3).sort(), ['a2', 'b2']);
  await lane.run('d', async () => { throw new Error('x'); });
  lane.close(); void lane.run('e', job('e1')); assert.ok(!order.includes('e1'));
}));

test('someone with too much waiting: the rest stays on the relay and is taken later; others are let in', () => having(Member, { TODO_EACH: 3000, TODO_ALL: 5000 }, async () => {
  const inbox = relay(IN); relay(LOOK);
  const a = peer(), b = peer(), c = peer(), { m } = mk({ contacts: [a.pk, b.pk, c.pk], hurry: true }), got = [], free = [];
  m.hooks.onOther = (w, d) => { got.push(d.from); return new Promise(go => { free.push(go); }); };
  for (let i = 0; i < 8; i++) inbox.stored.push(mail(a, m.pubkey));
  await m.start(); await until(() => m.catchUp.get(IN).missed && Object.keys(m.st.todo).length === 3);
  for (let i = 0; i < 3; i++) inbox.publish(mail(b, m.pubkey));
  await until(() => Object.keys(m.st.todo).length === 5);
  inbox.publish(mail(c, m.pubkey)); await until(() => got.includes(c.pk));
  assert.equal(Object.keys(m.st.todo).length, 6, 'the first of someone with nothing waiting');
  assert.equal(m.st.mailReadTo[IN], undefined);
  while (!(m.st.mailReadTo[IN] && got.length === 12)) { for (const go of free.splice(0)) go(); await new Promise(go => setTimeout(go, 5)); }
  assert.equal(got.filter(p => p === a.pk).length, 8);
}));

test('more live mail at once than fits is read again', () => having(Member, { MAX_INCOMING: 5 }, async () => {
  const inbox = relay(IN); relay(LOOK);
  const friend = peer(), { m, got } = mk({ contacts: [friend.pk], hurry: true });
  await m.start(); await until(() => m.st.mailReadTo[IN]);
  const pump = m.pump; m.pump = async () => {}; // as if it were busy
  for (let i = 0; i < 12; i++) inbox.publish(mail(friend, m.pubkey));
  await until(() => m.incoming.length === 5 && !m.catchUp.get(IN).done);
  m.pump = pump; void m.pump();
  await until(() => got.length === 12 && m.catchUp.get(IN).done);
}));

test('one slow lookup relay does not hold up the mail, and what it brings later still counts', () => having(Member, { OTHER_LOOKUPS_SECONDS: 0.05 }, async () => {
  const inbox = relay(IN); relay(LOOK); const slow = relay('wss://slow.example', { mute: true });
  const friend = peer(), theirs = peer(), { m, got, events } = mk({ contacts: [friend.pk], lookup: [LOOK, 'wss://slow.example'] });
  inbox.stored.push(mail(theirs, m.pubkey), mail(friend, m.pubkey));
  slow.stored.push(createVouch(friend.sk, theirs.pk, { createdAt: nowSeconds() - 5 }));
  const t = performance.now(); await m.pool.conn('wss://slow.example').whenOpen(1000);
  m.pool.publish = async () => []; await m.start();
  await until(() => events().some(e => e.ev === 'refused' && e.from === theirs.pk));
  assert.ok(performance.now() - t < 7000, 'not only after the slow one was given up');
  await until(() => !m.judging && m.catchUp.get(IN).done); // what is judged now is judged because of the vouch
  slow.mute = false; slow.drop();
  await until(() => got.includes(theirs.pk));
}));

test('lookup relays that don\'t answer are not taken as having no vouches; acks get in meanwhile', async () => {
  const inbox = relay(IN), look = relay(LOOK, { refuse: true });
  const friend = peer(), theirs = peer(), { m, got, events } = mk({ contacts: [friend.pk], hurry: true });
  look.stored.push(createVouch(friend.sk, theirs.pk, { createdAt: nowSeconds() - 5 }));
  const id = 'ab'.repeat(32); m.st.pending[`${id}:${theirs.pk}`] = { id, to: theirs.pk, kind: 1, wrap: {}, relays: [], first: nowSeconds(), last: nowSeconds(), attempts: 1, until: nowSeconds() + DAY };
  inbox.stored.push(mail(theirs, m.pubkey), giftWrap(makeRumor({ kind: KIND.ACK, created_at: nowSeconds(), tags: [['e', id]], content: '' }, theirs.pk), theirs.sk, m.pubkey));
  await m.start();
  await until(() => m.st.delivered[`${id}:${theirs.pk}`] && events().filter(e => e.ev === 'vouches_unavailable').length > 2);
  assert.equal(events().filter(e => e.ev === 'refused').length, 0); assert.deepEqual(got, []);
  look.refuse = false; await until(() => got.length === 1);
});

test('a lookup relay with no end of vouches is read only so far, and then mail is judged', () => having(Member, { VOUCH_PAGES: 3 }, async () => {
  const inbox = relay(IN), look = relay(LOOK, { limit: 4 }), friend = peer(), { m, got } = mk({ contacts: [friend.pk] });
  for (let i = 0; i < 60; i++) look.stored.push({ id: 'v' + i, kind: KIND.VOUCH, created_at: 1000 - i, pubkey: friend.pk, tags: [], content: '' });
  inbox.stored.push(mail(friend, m.pubkey));
  await m.start(); await until(() => m.vouchesKnown && got.length === 1);
  assert.equal(look.requests.filter(f => f.kinds[0] === KIND.VOUCH).length, 4, 'the subscription and three pages');
}));

test('a relay that is no longer an inbox relay is forgotten: if it comes back, its mail is read from further back', async () => {
  relay(IN); relay(LOOK); const { m } = mk(); m.st.mailReadTo = { 'wss://gone.example': 1700000000 };
  await m.start(); await until(() => m.st.mailReadTo[IN]); assert.deepEqual(Object.keys(m.st.mailReadTo), [IN]);
});

test('mail refused from someone who becomes a contact is fetched and taken', async () => {
  const inbox = relay(IN); relay(LOOK);
  const late = peer(), { m, got, events } = mk(); inbox.stored.push(mail(late, m.pubkey), mail(late, m.pubkey));
  await m.start(); await until(() => events().filter(e => e.ev === 'refused').length === 2 && !m.judging && m.catchUp.get(IN).done);
  m.setContacts([late.pk]); await until(() => got.length === 2);
  assert.ok(Object.values(m.st.wrapInner).every(w => !w.refused));
});

test('mail refused before that finds no room keeps its record, so that it is not lost', () => having(Member, { TODO_EACH: 1000 }, async () => {
  relay(IN); relay(LOOK); const late = peer(), { m, got } = mk(), w = [mail(late, m.pubkey), mail(late, m.pubkey)];
  for (const x of w) await m.onWrap(x, IN);
  m.setContacts([late.pk]); let go; m.hooks.onOther = () => new Promise(x => { go = x; got.push(1); });
  void m.onWrap(w[0], IN); await m.onWrap(w[1], IN);
  assert.equal(m.st.wrapInner[w[1].id].refused, true);
  await until(() => go); go(); await until(() => !Object.keys(m.st.todo).length);
  void m.onWrap(w[1], IN); await until(() => got.length === 2);
}));

test('one save covers many messages, no ack leaves before its message is on disk, and timers get their turn', async () => {
  const inbox = relay(IN), look = relay(LOOK, { refuse: true });
  const friend = peer(), theirs = peer(), { m, dir } = mk({ contacts: [friend.pk], hurry: true }), N = 60; let saves = 0, acks = 0, early = 0, ticks = 0;
  look.stored.push(createVouch(friend.sk, theirs.pk, { createdAt: nowSeconds() - 5 }));
  for (let i = 0; i < N; i++) inbox.stored.push(mail(theirs, m.pubkey));
  m.send = async (to, r) => { acks++; if (!onDisk(dir).acked[r.tags[0][1]]) early++; return true; };
  await m.start(); await until(() => m.waitingMail.size === N);
  const write = m.writeState.bind(m); m.writeState = () => { saves++; write(); };
  look.refuse = false;
  await until(() => m.vouchesKnown); const every = setInterval(() => { if (m.waitingMail.size) ticks++; }, 1);
  await until(() => acks === N); clearInterval(every);
  assert.equal(early, 0); assert.ok(saves <= N / 2, `${saves} saves`); assert.ok(ticks >= 2, `${ticks} ticks`);
});

test('a hook runs only once its message is on disk, and an entry once per ask by the rule itself', async () => {
  const friend = peer(), { m, dir } = answering({ contacts: [friend.pk] }), e = pump(); m.setEntries([e]); let saved;
  const r = askRumor({ v: 'circle/1', type: 'help', topic: 'bike-repair', tags: [], at: nowSeconds() }, friend.pk);
  m.hooks.onAsk = (_a, _f, c) => { saved = onDisk(dir).todo[r.id]; return c; };
  await m.onWrap(giftWrap(r, friend.sk, m.pubkey), IN); assert.ok(saved);
  assert.equal(m.rules.find(x => x.name === 'answer').allows(answerRumor(r.id, e, m.pubkey, nowSeconds()), friend.pk), false);
});

test('saves are spaced by how long one takes', async () => {
  const { m } = mk(); m.saveMs = 50; const t = performance.now(); await m.saved(); assert.ok(performance.now() - t > 450);
});

test('while saving fails no ack leaves; both follow once it works', async () => {
  const friend = peer(), { m, events } = mk({ contacts: [friend.pk] }); let acks = 0; m.send = async () => { acks++; return true; };
  const save = m.save; m.save = () => { throw new Error('ENOSPC'); };
  const done = m.onWrap(mail(friend, m.pubkey), IN);
  await until(() => events().some(e => e.ev === 'save_error')); assert.equal(acks, 0);
  m.save = save; await done; assert.equal(acks, 1);
});

test('stop() leaves no timer, whatever is under way', async () => {
  const timers = () => process.getActiveResourcesInfo().filter(x => x === 'Timeout').length;
  relay('wss://down.example', { down: true });
  for (const inbox of [{ mute: true }, {}]) for (const look of [{ mute: true }, { refuse: true }, {}]) {
    const before = timers(), box = relay(IN, inbox); relay(LOOK, look);
    const friend = peer(), { m } = mk({ contacts: [friend.pk], lookup: [LOOK, 'wss://down.example'] });
    m.send = never; box.stored.push(mail(friend, m.pubkey));
    m.pool.publish = async () => []; await m.start(); // publishing waits for its timeout otherwise
    if (!inbox.mute) await until(() => m.acks.busy.size); else await until(() => m.pool.conn(IN).open);
    void m.pool.query(['wss://down.example', IN], { kinds: [1] });
    m.judgeSoon(); void m.saved(); void m.pause(30);
    m.stop();
    await new Promise(go => setImmediate(go)); await new Promise(go => setImmediate(go));
    assert.equal(timers(), before, JSON.stringify([inbox, look]));
  }
});

// ---- a crash at any moment ----

const pump = () => ({ v: 'circle/1', id: 'pump', type: 'lend', topic: 'bike-repair', tags: [], text: 'I can lend a pump.', expires: nowSeconds() + DAY });
/** A member that answers asks for real; `out` is what a relay got. */
function answering(o) {
  const x = mk(o), out = []; delete x.m.send;
  x.m.inboxOf = async () => ['wss://their.example'];
  x.m.pool.publish = async (w, rs, may = () => true) => { if (w.kind !== 1059) return []; if (!may()) return [{ relay: 'r', ok: false, message: 'stopped before it left' }]; out.push(w); return [{ relay: 'r', ok: true, message: '' }]; };
  x.m.hooks.onAsk = (_a, _f, c) => c;
  return { ...x, out };
}

test('a crash at any moment: the ask is answered exactly once, and acked', async () => {
  relay(IN); relay(LOOK);
  const friend = peer(), a = answering({ contacts: [friend.pk] }), copies = [];
  a.m.setEntries([pump()]);
  const at = f => async (...x) => { copies.push([crash(a.dir), [...a.out]]); const y = await f(...x); copies.push([crash(a.dir), [...a.out]]); return y; };
  const save = a.m.save.bind(a.m); a.m.save = () => { copies.push([crash(a.dir), [...a.out]]); save(); copies.push([crash(a.dir), [...a.out]]); };
  a.m.pool.publish = at(a.m.pool.publish); a.m.inboxOf = at(a.m.inboxOf); a.m.hooks.onAsk = at(a.m.hooks.onAsk);
  const wrap = giftWrap(askRumor({ v: 'circle/1', type: 'help', topic: 'bike-repair', tags: [], at: nowSeconds() }, friend.pk), friend.sk, a.m.pubkey);
  await a.m.onWrap(wrap, IN);
  const ids = (out, kind) => new Set(out.map(w => unwrap(w, friend.sk).inner).filter(r => r.kind === kind).map(r => r.id));
  assert.equal(ids(a.out, KIND.OFFER).size, 1); assert.equal(ids(a.out, KIND.ACK).size, 1); a.m.stop();
  let again = 0;
  assert.ok(copies.length >= 10);
  for (const [dir, before] of copies) {
    const b = answering({ dir }); if (Object.keys(b.m.st.todo).length) again++;
    await b.m.start(); await b.m.onWrap(wrap, IN); // the relay still has it
    await until(() => !Object.keys(b.m.st.todo).length && !Object.values(b.m.st.acked).some(x => x.owed));
    for (const p of Object.values(b.m.st.pending)) p.last = 0;
    await b.m.retryPending();
    const all = [...before, ...b.out];
    assert.equal(ids(all, KIND.OFFER).size, 1); assert.ok(ids(all, KIND.ACK).size >= 1);
    assert.ok(!b.events().some(e => e.ev === 'send_refused'), 'not even tried again');
    b.m.stop();
  }
  assert.ok(again > 2);
});

test('a save that fails while answering loses neither the answer nor the once', async () => {
  const friend = peer(), { m, out, events } = answering({ contacts: [friend.pk] }); m.setEntries([pump()]);
  const { save } = m; m.hooks.onAsk = (_a, _f, c) => { m.save = () => { throw new Error('ENOSPC'); }; return c; };
  const done = m.onWrap(giftWrap(askRumor({ v: 'circle/1', type: 'help', topic: 'bike-repair', tags: [], at: nowSeconds() }, friend.pk), friend.sk, m.pubkey), IN);
  await until(() => events().some(e => e.ev === 'save_error')); m.save = save; await done;
  assert.equal(out.filter(w => unwrap(w, friend.sk).inner.kind === KIND.OFFER).length, 1);
});

/** Start a home in a process of its own that dies in the hook for kind 20. Returns the kinds it showed and what it told the owner. */
async function doomed(dir, wraps = []) {
  const src = new URL('../src/member.ts', import.meta.url).href, code = `
    const { Member } = await import(${JSON.stringify(src)}); globalThis.WebSocket = class { constructor() { setImmediate(() => this.onclose?.()); } close() {} };
    const say = x => writeSync(1, JSON.stringify(x) + String.fromCharCode(10)); const { writeSync } = await import('node:fs');
    const m = new Member({ name: 't', dir: process.env.HOME_DIR, inboxRelays: ['wss://in.example'], discoveryRelays: [] }, { onOther: (what, d) => {
      say([what, d.kind]); if (what === 'unknown_kind' && d.kind === 20) process.kill(process.pid, 'SIGKILL'); } });
    m.send = async () => true; m.pool.publish = async () => []; await m.start(); for (const w of JSON.parse(process.env.WRAPS)) void m.onWrap(w, 'wss://in.example');
    while (Object.keys(m.st.todo).length) await new Promise(r => setTimeout(r, 5)); m.stop(); process.exit(0);`;
  const child = spawn(process.execPath, ['--import', new URL('../../../tools/ts-resolve.mjs', import.meta.url).href, '--input-type=module', '-e', code], { env: { ...process.env, HOME_DIR: dir, WRAPS: JSON.stringify(wraps) }, stdio: ['ignore', 'pipe', 'inherit'] });
  let out = ''; child.stdout.on('data', d => { out += d; }); const [status] = await once(child, 'close');
  return { status, said: out.trim().split('\n').filter(Boolean).map(l => JSON.parse(l)) };
}
const ofKind = (kind, from, to) => giftWrap(makeRumor({ kind, created_at: nowSeconds(), tags: [], content: 'k' + kind }, from.pk), from.sk, to);

test('a message that ends the process each time is given up after three crashes and the owner is told; mail that only waited is shown', async () => {
  relay(IN); relay(LOOK); const friend = peer(), other = peer(), a = mk({ contacts: [friend.pk, other.pk] }), to = a.m.pubkey; a.m.stop();
  const runs = [await doomed(a.dir, [ofKind(20, friend, to), ofKind(21, friend, to), ofKind(22, friend, to), ofKind(23, other, to)])];
  assert.equal(Object.keys(onDisk(a.dir).todo).length, 4, 'all were accepted');
  while (runs.length < 6 && runs.at(-1).status !== 0) runs.push(await doomed(a.dir));
  assert.equal(runs.length, 4); const said = runs.flatMap(r => r.said);
  assert.equal(said.filter(([, k]) => k === 20).length, 4, 'three times handled, once given up'); assert.deepEqual(said.filter(([w]) => w === 'handle_given_up'), [['handle_given_up', 20]]);
  for (const k of [21, 22, 23]) assert.ok(said.some(([w, x]) => w === 'unknown_kind' && x === k), 'shown: ' + k);
});

test('stopping cleanly gives nothing up, however often, whether a message was being handled or only waited', async () => {
  relay(IN); relay(LOOK, { refuse: true }); const friend = peer(), theirs = peer(); let a = mk({ contacts: [friend.pk] }), calls = 0;
  a.m.addVouch(createVouch(friend.sk, theirs.pk, { createdAt: nowSeconds() - 5 })); a.m.hooks.onOther = never;
  for (const p of [friend, friend, theirs]) void a.m.onWrap(mail(p, a.m.pubkey), IN);
  await until(() => Object.keys(onDisk(a.dir).todo).length === 3);
  for (let i = 1; i <= 5; i++) {
    a.m.stop(); a = mk({ dir: a.dir }); a.m.hooks.onOther = () => { calls++; return never(); };
    await a.m.start(); await until(() => calls === i); assert.equal(Object.keys(a.m.st.todo).length, 3);
  }
  assert.ok(Object.values(a.m.st.todo).every(t => t.tries === 0));
});

test('a hook that waits for long is no longer what a crash is blamed on', () => having(Lane, { PATIENCE_SECONDS: 0.05 }, async () => {
  relay(IN); relay(LOOK); const friend = peer(), a = mk({ contacts: [friend.pk] }), list = () => JSON.parse(readFileSync(join(a.dir, 'handling.json'), 'utf8')); let during;
  a.m.hooks.onOther = () => { during = list(); return never(); }; void a.m.onWrap(mail(friend, a.m.pubkey), IN);
  await until(() => during); assert.deepEqual(during, Object.keys(a.m.st.todo)); await until(() => !list().length);
  const b = mk({ contacts: [friend.pk] }); await b.m.onWrap(mail(friend, b.m.pubkey), IN); assert.equal(b.got.length, 1);
  assert.deepEqual(JSON.parse(readFileSync(join(b.dir, 'handling.json'), 'utf8')), [], 'nor is one that is done');
}));

test('messages that were being handled at a crash are handled one at a time afterwards, so that only the cause is there at the next one', async () => {
  relay(IN); relay(LOOK); const [x, y, z] = [peer(), peer(), peer()], a = mk({ contacts: [x.pk, y.pk, z.pk] }), to = a.m.pubkey; a.m.hooks.onOther = never;
  for (const p of [x, y]) void a.m.onWrap(mail(p, to), IN); await until(() => a.m.running.size === 2);
  const b = mk({ dir: crash(a.dir) }), begun = []; b.m.hooks.onOther = (_w, d) => { begun.push(d.from); return never(); };
  await b.m.start(); await until(() => begun.length); assert.ok(Object.values(b.m.st.todo).every(t => t.tries === 1));
  void b.m.onWrap(mail(z, to), IN); await until(() => begun.includes(z.pk)); assert.deepEqual(begun, [x.pk, z.pk]);
  const last = crash(b.dir), st = onDisk(last); for (const t of Object.values(st.todo)) t.tries = 2; for (const k of Object.values(st.acked)) delete k.owed; writeFileSync(join(last, 'state.json'), JSON.stringify(st));
  writeFileSync(join(last, 'handling.json'), JSON.stringify(Object.keys(st.todo))); relay(IN, { refuse: true }); /* with no mail to read and no ack owed, nothing else saves */ const c = mk({ dir: last }); await c.m.start();
  await until(() => !Object.keys(onDisk(last).todo).length); assert.deepEqual(c.got, [], 'given up, and that is saved');
});

test('someone no longer trusted when the turn of their message comes: it is not shown, and an ask gets no answer', async () => {
  const friend = peer(), a = answering({ contacts: [friend.pk] }); a.m.setEntries([pump()]); let go, shown = 0; const wait = new Promise(r => { go = r; });
  a.m.hooks.onOther = () => { shown++; return wait; };
  const both = [a.m.onWrap(mail(friend, a.m.pubkey), IN), a.m.onWrap(mail(friend, a.m.pubkey), IN)]; await until(() => shown);
  a.m.setContacts([]); go(); await Promise.all(both);
  assert.equal(shown, 1); assert.equal(Object.keys(a.m.st.todo).length, 1); assert.equal(a.events().filter(e => e.ev === 'waits_for_trust').length, 1);
  a.m.prune(); assert.equal(Object.keys(a.m.st.todo).length, 1, 'trust may come back');
  for (const x of Object.values(a.m.st.acked)) x.first -= 11 * DAY; a.m.prune(); assert.equal(Object.keys(a.m.st.todo).length, 0, 'but it does not wait for ever');
  a.m.setContacts([friend.pk]); a.m.hooks.onAsk = (_a, _f, c) => { a.m.setContacts([]); return c; };
  await a.m.onWrap(giftWrap(askRumor({ v: 'circle/1', type: 'help', topic: 'bike-repair', tags: [], at: nowSeconds() }, friend.pk), friend.sk, a.m.pubkey), IN);
  assert.ok(a.events().some(e => e.ev === 'ask_handled' && e.chosen === 1)); assert.ok(!a.out.some(w => unwrap(w, friend.sk).inner.kind === KIND.OFFER));
  const stranger = peer(), cards = []; a.m.gate.receive = () => ({ action: 'show', tier: 'D', reasons: [] }); a.m.hooks.onOther = (what, d) => { cards.push([what, d.from]); };
  await a.m.onWrap(ofKind(KIND.KNOCK, stranger, a.m.pubkey), IN); assert.deepEqual(cards, [['knock', stranger.pk]], 'a knock needs no trust');
});

test('a message whose sender is not known to be trusted yet after a restart is shown once the vouch is there', async () => {
  const friend = peer(), sender = peer(), look2 = 'wss://look2.example', vouch = createVouch(friend.sk, sender.pk, { createdAt: nowSeconds() - 60 });
  relay(IN); const look = relay(LOOK, { stored: [vouch] }); relay(look2);
  const a = mk({ contacts: [friend.pk], lookup: [LOOK, look2] }); a.m.hooks.onOther = () => new Promise(() => {});
  await a.m.start(); await until(() => a.m.vouchesKnown); void a.m.onWrap(mail(sender, a.m.pubkey), IN); await until(() => a.m.running.size); a.m.stop();
  look.stored.length = 0; // for now that relay has nothing
  const { m, got } = mk({ dir: a.dir, contacts: [friend.pk], lookup: [LOOK, look2] }); await m.start();
  await until(() => a.events().some(e => e.ev === 'waits_for_trust')); assert.deepEqual(got, []);
  look.publish(vouch); await until(() => got.length); await until(() => !Object.keys(m.st.todo).length); assert.equal(m.parked.size, 0); m.stop();
});

test('a home that dies of the notice that a message was given up starts the next time', async () => {
  const friend = peer(), a = mk({ contacts: [friend.pk] }); a.m.hooks.onOther = () => new Promise(() => {}); void a.m.onWrap(mail(friend, a.m.pubkey), IN); await until(() => a.m.running.size);
  const id = Object.keys(a.m.st.todo)[0]; a.m.st.todo[id].tries = Member.TODO_TRIES - 1; a.m.save(); const list = JSON.stringify([id]); a.m.stop(); writeFileSync(join(a.dir, 'handling.json'), list);
  relay(IN); relay(LOOK); let onDiskThen; const { m } = mk({ dir: a.dir, contacts: [friend.pk] }); m.hooks.onOther = () => { onDiskThen ??= onDisk(a.dir); }; await m.start(); await until(() => onDiskThen);
  assert.deepEqual(Object.keys(onDiskThen.todo), [], 'the removal was on disk before the owner was told'); m.stop();
});

test("a stranger's wrap with a date that does not fit is opened once, not at every delivery", async () => {
  const { m, events } = mk({ contacts: [] }), w = mail(peer(), m.pubkey, { age: 30 * DAY }), drops = () => events().filter(e => e.why === 'too old').length;
  await m.onWrap(w, IN); await m.onWrap(w, IN); assert.equal(drops(), 1); m.prune(); await m.onWrap(w, IN); assert.equal(drops(), 2, 'looked at again after the hourly clean-up');
});

test('a stop whose save fails is still not taken for a crash', async () => {
  const friend = peer(), a = mk({ contacts: [friend.pk] }), list = () => readFileSync(join(a.dir, 'handling.json'), 'utf8'); a.m.hooks.onOther = () => new Promise(() => {});
  void a.m.onWrap(mail(friend, a.m.pubkey), IN); await until(() => a.m.running.size); assert.notEqual(list(), '[]');
  a.m.writeState = () => { throw new Error('disk full'); }; try { a.m.stop(); } catch { /* as expected */ } assert.equal(list(), '[]');
});

test('state from before clean-up times: a first clean-up with the clock ahead goes by the mail seen earlier', async t => {
  const { now: clock } = Date; t.after(() => { Date.now = clock; }); const friend = peer(), a = mk({ contacts: [friend.pk] }), old = mail(friend, a.m.pubkey);
  await a.m.onWrap(old, IN); a.m.stop(); const st = onDisk(a.dir); delete st.cleanedTo; writeFileSync(join(a.dir, 'state.json'), JSON.stringify(st));
  Date.now = () => clock() + 30 * DAY * 1000; const { m, got } = mk({ dir: a.dir }); await m.onWrap(mail(friend, m.pubkey), IN); assert.equal(got.length, 1); m.prune(); Date.now = clock;
  assert.ok(m.st.seenWraps[old.id], 'still known'); await m.onWrap(mail(friend, m.pubkey, { age: 3600 }), IN); assert.equal(got.length, 2);
});

// ---- a wrong clock, older state files, acks that fail ----

test('mail refused because the clock was wrong comes in once it is right, without a new connection', t => having(Member, { LOOK_AGAIN_SECONDS: 0.02 }, async () => {
  const { now: clock } = Date; t.after(() => { Date.now = clock; });
  for (const [off, why] of [[-3600, 'dated in the future'], [11 * DAY, 'too old']]) {
    const inbox = relay(IN); relay(LOOK); const friend = peer(), { m, got, events } = mk({ contacts: [friend.pk] });
    await m.start(); await until(() => m.st.mailReadTo[IN] && m.vouchesKnown && !m.judging); const w = mail(friend, m.pubkey), n = inbox.requests.length;
    Date.now = () => clock() + off * 1000; inbox.publish(w); await until(() => events().some(e => e.why === why));
    assert.equal(m.st.seenWraps[w.id], undefined); Date.now = clock; await until(() => got.length === 1);
    assert.ok(inbox.requests.slice(n).every(f => f.ids), 'only that wrap was asked for'); assert.equal(m.undated.size, 0, 'and it is not asked for again'); m.stop();
  }
}));

test('a clean-up while the clock is ahead forgets nothing, so mail still comes in and none twice', async t => {
  const { now: clock } = Date; t.after(() => { Date.now = clock; }); const friend = peer();
  for (const any of [true, false]) {
    const { m, got } = mk({ contacts: [friend.pk] }), w = mail(friend, m.pubkey); if (any) await m.onWrap(w, IN);
    Date.now = () => clock() + 30 * DAY * 1000; m.prune(); m.prune(); Date.now = clock;
    await m.onWrap(w, IN); await m.onWrap(mail(friend, m.pubkey, { age: 60 }), IN); assert.equal(got.length, 2);
  }
});

test('mail that older code refused or dated wrongly is judged again; what it took is not', async () => {
  const inbox = relay(IN), look = relay(LOOK), friend = peer(), theirs = peer(), a = mk({ contacts: [friend.pk] });
  const [refused, late, taken] = [mail(theirs, a.m.pubkey), mail(friend, a.m.pubkey), mail(friend, a.m.pubkey)]; inbox.stored.push(refused, late, taken);
  await a.m.onWrap(refused, IN); await a.m.onWrap(taken, IN); a.m.stop();
  const st = onDisk(a.dir); for (const w of Object.values(st.wrapInner)) delete w.refused;
  st.seenWraps[late.id] = nowSeconds(); st.wrapInner[late.id] = { inner: unwrapId(late, a.m), sender: friend.pk, kind: 14, lastAck: 0 };
  look.stored.push(createVouch(friend.sk, theirs.pk, { createdAt: nowSeconds() - 5 })); writeFileSync(join(a.dir, 'state.json'), JSON.stringify(st));
  const b = mk({ dir: a.dir }); assert.ok(b.m.st.wrapInner[refused.id].refused); assert.ok(!b.m.st.wrapInner[taken.id].refused); await b.m.start(); await until(() => b.got.length === 2); assert.deepEqual(new Set(b.got), new Set([friend.pk, theirs.pk]));
  await b.m.onWrap(taken, IN); assert.equal(b.got.length, 2); b.m.stop();
  delete st.acked; writeFileSync(join(a.dir, 'state.json'), JSON.stringify(st)); const c = mk({ dir: a.dir });
  assert.ok(Object.values(c.m.st.wrapInner).every(w => !w.refused), 'nothing says what was taken, so nothing is judged again');
});
const unwrapId = (w, m) => unwrap(w, m.st.sk).inner.id;

test('an ack that no relay took stays owed, over a restart too, and is tried again, four times at most', () => having(Member, { LOOK_AGAIN_SECONDS: 0.02 }, async () => {
  relay(IN); relay(LOOK); const friend = peer(), a = answering({ contacts: [friend.pk] }), w = mail(friend, a.m.pubkey), one = m => Object.values(m.st.acked)[0];
  a.m.inboxOf = async () => []; await a.m.onWrap(w, IN); assert.equal(one(a.m).owed, true); a.m.stop();
  const b = answering({ dir: a.dir }); await b.m.start(); await until(() => b.out.length === 1 && !one(b.m).owed); assert.equal(one(b.m).sent, 2);
  const c = answering({ contacts: [friend.pk] }), v = mail(friend, c.m.pubkey); c.m.inboxOf = async () => []; await c.m.start(); await c.m.onWrap(v, IN); assert.equal(one(c.m).sent, 1);
  one(c.m).lastAck = nowSeconds() - 601; await c.m.onWrap(v, IN); assert.equal(one(c.m).sent, 2, 'asked for by the sender');
  const calls = []; const { firstAck } = c.m; c.m.firstAck = id => { calls.push(id); return firstAck.call(c.m, id); };
  one(c.m).lastAck = nowSeconds() - 700; c.m.oweAcks(); assert.equal(calls.length, 0, 'the waits grow'); one(c.m).lastAck = nowSeconds() - 3100; c.m.oweAcks(); assert.equal(calls.length, 1);
  await until(() => { if (one(c.m).owed) one(c.m).lastAck = 0; return !one(c.m).owed; }); assert.equal(one(c.m).sent, Member.ACKS_PER_MESSAGE);
}));

test('a relay that ignores the limit is asked for less and less, then left alone; the pauses grow', async () => {
  await having(RelayPool, { PAGE_EVENTS: 30 }, async () => {
    const r = relay('wss://r.example', { ignores: true }); r.stored = pageOf(90); const { end } = await readAll(r);
    assert.equal(end, Infinity); assert.deepEqual(r.requests.map(f => f.limit), [undefined, 15, 7]);
  });
  relay(IN); relay(LOOK); const { m } = mk(), waits = []; let calls = 0; const { readBack } = m.pool;
  m.pool.readBack = async (r, ...x) => r === IN ? (++calls > 8 ? null : calls > 7 ? 5 : Infinity) : readBack.call(m.pool, r, ...x); m.pause = async s => { waits.push(s); };
  await m.start(); await until(() => m.catchUp.get(IN)?.done); assert.deepEqual(waits.filter(s => s >= 30), [30, 60, 120, 240, 480, 600, 600, 30]);
});

test('the size limit of an answer counts tags too', () => having(RelayPool, { PAGE_CHARS: 3000 }, async () => {
  const r = relay('wss://r.example'); r.stored = pageOf(60).map(e => ({ ...e, tags: [['x', 'y'.repeat(100)]] })); const { end, seen } = await readAll(r);
  assert.equal(end, null); assert.equal(seen.size, 60); assert.ok(r.requests.some(f => f.limit));
}));

test('after a crash, unfinished mail from someone who isn\'t a contact waits for the vouches; a contact\'s does not', async () => {
  relay(IN); const look = relay(LOOK, { refuse: true }); const friend = peer(), theirs = peer(), a = mk({ contacts: [friend.pk] }), v = createVouch(friend.sk, theirs.pk, { createdAt: nowSeconds() - 5 });
  a.m.addVouch(v); look.stored.push(v); a.m.hooks.onOther = never;
  void a.m.onWrap(mail(friend, a.m.pubkey), IN); void a.m.onWrap(mail(theirs, a.m.pubkey), IN);
  await until(() => Object.keys(onDisk(a.dir).todo).length === 2); a.m.stop();
  const b = mk({ dir: a.dir, hurry: true }), tiers = []; b.m.hooks.onOther = (w, d) => { tiers.push([d.from, b.m.tierOf(d.from).tier]); };
  await b.m.start(); await until(() => tiers.length === 1); assert.equal(tiers[0][0], friend.pk);
  look.refuse = false; await until(() => tiers.length === 2); assert.deepEqual(tiers[1], [theirs.pk, 'A']);
});

// ---- messages that waited long at the sender ----

test('a message that waited here for days and never left is sealed anew; one a relay may have is not, and its time is limited', async () => {
  const to = peer().pk, { m } = mk(), W = m.cfg.windowSeconds, now = nowSeconds(), sent = [];
  m.inboxOf = async () => ['wss://their.example']; m.pool.publish = async (w, _r, may) => { assert.ok(may()); assert.equal(onDisk(m.cfg.dir).pending[Object.keys(m.st.pending)[0]].wrap.id, w.id, 'on disk before it leaves'); sent.push(w); return [{ relay: 'r', ok: false, message: '' }]; };
  const put = (age, tried) => { const rumor = makeRumor({ kind: 14, created_at: now - age, tags: [], content: 'x' }, m.pubkey), key = `${rumor.id}:${to}`, wrap = giftWrap(rumor, m.st.sk, to, { now: now - age });
    m.st.pending = { [key]: { id: rumor.id, to, kind: 14, wrap, relays: [], first: now - age, last: 0, attempts: 0, until: now + W, unsent: { rumor, allowed: [], logged: true, tried } } }; m.save(); return { key, wrap, rumor }; };
  let x = put(3 * DAY, false); await m.retryPending();
  assert.notEqual(sent[0].id, x.wrap.id); assert.ok(sent[0].created_at > now - 2 * DAY - 60);
  m.st.pending[x.key].last = 0; await m.retryPending(); assert.equal(sent[1].id, sent[0].id, 'the same from now on');
  x = put(3 * DAY, true); await m.retryPending(); assert.equal(sent[2].id, x.wrap.id);
  x = put(3600, false); await m.retryPending(); assert.equal(sent[3].id, x.wrap.id);
  for (const tried of [true, false]) { // held, and then allowed
    x = put(5 * DAY, tried); m.st.aside = m.st.pending; m.st.pending = {}; m.queue([to], x.rumor, [], () => {});
    assert.equal(m.st.pending[x.key].until, tried ? now - 5 * DAY + 3 * W : m.st.pending[x.key].until); assert.ok(tried || m.st.pending[x.key].until >= now + W);
  }
});

test('a wrap that a relay got three windows after it was sealed is still found', async () => {
  const inbox = relay(IN); relay(LOOK); const friend = peer(), { m, got } = mk({ contacts: [friend.pk] });
  m.st.mailReadTo[IN] = nowSeconds() - 60; inbox.stored.push(mail(friend, m.pubkey, { age: 6 * DAY - 3600, dated: nowSeconds() - 8 * DAY + 3600 }));
  await m.start(); await until(() => got.length === 1);
});
