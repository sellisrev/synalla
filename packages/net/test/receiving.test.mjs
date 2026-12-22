// SPDX-FileCopyrightText: 2026 Serge Versillé
// SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Synalla-Commercial
//
// The way in: no mail is lost at a restart, after days away, or when a relay cuts its answers short. The relays are
// small ones in memory behind a stand-in for WebSocket, so the real relay pool is tested too.

import { test, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, cpSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Member } from '../src/member.ts';
import { RelayPool } from '../src/relay_pool.ts';
import { generateSecretKey, getPublicKey, nowSeconds, signEvent } from '../../../src/event.ts';
import { giftWrap, makeRumor, encrypt, getConversationKey } from '../../../src/seal.ts';
import { createVouch } from '../../../src/vouch.ts';
import { KIND } from '../../../src/kinds.ts';

const relays = new Map();
/** `limit`: most events per answer, newest first. `mute`: takes requests and never answers. */
function relay(url, { limit = 500, mute = false, down = false } = {}) {
  const r = { url, limit, mute, down, stored: [], sockets: new Set(), requests: [] };
  relays.set(url, r);
  return r;
}
const matches = (f, e) => (!f.kinds || f.kinds.includes(e.kind)) && (!f.authors || f.authors.includes(e.pubkey))
  && (!f['#p'] || e.tags.some(t => t[0] === 'p' && f['#p'].includes(t[1]))) && e.created_at >= (f.since ?? 0) && e.created_at <= (f.until ?? Infinity);
class FakeSocket {
  constructor(url) {
    this.r = relays.get(url);
    setImmediate(() => { if (!this.r || this.r.down) this.onclose?.(); else { this.r.sockets.add(this); this.onopen?.(); } });
  }
  say(m) { setImmediate(() => this.onmessage?.({ data: JSON.stringify(m) })); }
  send(raw) {
    const [what, id, ...rest] = JSON.parse(raw), r = this.r;
    if (what === 'EVENT') { r.stored.push(id); return this.say(['OK', id.id, true, '']); }
    if (what !== 'REQ' || r.mute) return;
    r.requests.push(rest[0]);
    const found = r.stored.filter(e => rest.some(f => matches(f, e))).sort((a, b) => b.created_at - a.created_at).slice(0, r.limit);
    for (const e of found) this.say(['EVENT', id, e]);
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
function mk({ dir = folder(), contacts = [], inbox = ['wss://in.example'], lookup = ['wss://look.example'], ...cfg } = {}) {
  const got = [];
  const m = new Member({ name: 't', dir, inboxRelays: inbox, discoveryRelays: lookup, ...cfg }, { onOther: (what, d) => { if (what === 'unknown_kind') got.push(d.from); } });
  if (contacts.length) m.setContacts(contacts);
  m.send = async () => true; // acks are not what is tested here
  open.push(m);
  return { m, dir, got, events: () => readFileSync(join(dir, 'events.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l)) };
}
const until = async (f, ms = 40000) => { const end = Date.now() + ms; while (!f()) { if (Date.now() > end) assert.fail('waited too long for ' + f); await new Promise(r => setTimeout(r, 5)); } };
const soon = () => new Promise(r => setTimeout(r, 60));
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
  const inbox = relay('wss://in.example'), look = relay('wss://look.example', { mute: true });
  const friend = peer(), theirs = peer(), stranger = peer(), { m, got, events } = mk({ contacts: [friend.pk] });
  inbox.stored.push(mail(theirs, m.pubkey), mail(stranger, m.pubkey), mail(friend, m.pubkey));
  look.stored.push(createVouch(friend.sk, theirs.pk, { createdAt: nowSeconds() - 5 }));
  await m.start();
  await until(() => got.length === 1);
  await soon();
  assert.deepEqual(got, [friend.pk], 'a contact is known without vouches');
  assert.equal(events().filter(e => e.ev === 'refused').length, 0);
  assert.equal(m.st.mailReadTo['wss://in.example'], undefined, 'not noted as read while mail waits');
  look.mute = false;
  for (const s of look.sockets) s.onclose(); // the relay comes back
  await until(() => got.length === 2);
  assert.ok(got.includes(theirs.pk));
  await until(() => events().some(e => e.ev === 'refused' && e.from === stranger.pk));
  assert.ok(m.st.mailReadTo['wss://in.example']);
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
  const inbox = relay('wss://in.example'), look = relay('wss://look.example', { mute: true });
  const friend = peer(), theirs = peer(), { m, got } = mk({ contacts: [friend.pk] }), max = Member.MAX_WAITING_MAIL;
  Member.MAX_WAITING_MAIL = 4;
  try {
    for (let i = 0; i < 12; i++) inbox.stored.push(mail(theirs, m.pubkey));
    look.stored.push(createVouch(friend.sk, theirs.pk, { createdAt: nowSeconds() - 5 }));
    await m.start(); await soon();
    look.mute = false; for (const s of look.sockets) s.onclose();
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
  await until(() => m.st.mailReadTo['wss://in.example']);
  assert.equal(got.length, 21);
});

test('a crash while catching up: the next start reads the part that was missing', async () => {
  const inbox = relay('wss://in.example', { limit: 20 }); relay('wss://look.example');
  const friend = peer(), first = mk({ contacts: [friend.pk] });
  first.m.st.mailReadTo['wss://in.example'] = nowSeconds() - 8 * DAY; first.m.save();
  for (let i = 0; i < 20; i++) inbox.stored.push(mail(friend, first.m.pubkey, { age: 60, dated: nowSeconds() - 60 }));
  for (let i = 0; i < 15; i++) inbox.stored.push(mail(friend, first.m.pubkey, { age: 8 * DAY, dated: nowSeconds() - 8 * DAY }));
  first.m.pool.readBack = () => new Promise(() => {}); // the newest page arrives, and then the process ends
  first.m.vouchesKnown = true;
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
  assert.equal(from, 981);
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
