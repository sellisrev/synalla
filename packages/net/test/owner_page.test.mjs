// SPDX-FileCopyrightText: 2026 Serge Versillé
// SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Synalla-Commercial
//
// The owner's screen: what it shows, whom it answers, and that one press of a button is one answer to one message.
// No relays: the pool's publish is replaced.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, existsSync, readdirSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Member } from '../src/member.ts';
import { startOwnerPage, visible } from '../src/owner_page.ts';
import { generateSecretKey, getPublicKey, nowSeconds } from '../../../src/event.ts';
import { giftWrap, makeRumor, getConversationKey } from '../../../src/seal.ts';
import { askRumor } from '../../../src/entries.ts';

const ADDRESS = [{ kind: 'address', value: '14 Harbour Lane, 90210 Eastport' }];
const peer = () => { const sk = generateSecretKey(); return { sk, pk: getPublicKey(sk) }; };
/** A member on a folder of its own, and the page on it. `relay`: 'takes', 'silent' (given, not confirmed) or 'none'. */
async function mk(t, { dir = mkdtempSync(join(tmpdir(), 'owner-page-')), names = {}, list = ADDRESS, hooks = {} } = {}) {
  const x = { dir, relay: 'takes', list, out: [] };
  const m = x.m = new Member({ name: 't', dir, inboxRelays: ['wss://relay.example'], discoveryRelays: [] }, { privateValues: () => { if (!x.list) throw new Error('locked'); return x.list; }, ...hooks });
  m.inboxOf = async () => x.relay === 'none' ? [] : ['wss://relay.example'];
  m.pool.publish = async (w, relays, mayLeave = () => true) => relays.map(relay => { if (!mayLeave()) return { relay, ok: false, message: 'stopped before it left' }; x.out.push(w); return { relay, ok: x.relay === 'takes', message: '' }; });
  const page = x.page = await startOwnerPage({ member: m, nameOf: pk => names[pk] }); x.url = page.url;
  t.after(() => { page.close(); m.pool.close(); });
  x.note = (content, to, { tags = [], at = nowSeconds() } = {}) => {
    const r = makeRumor({ kind: 14, created_at: at, tags, content }, m.pubkey);
    try { return m.approvals.ask(r, to, 's'); } catch (e) { if (e.name !== 'PrivateValueRefused') throw e; return m.held().find(c => c.content === content)?.token; }
  };
  x.get = async (path = '') => (await http(x.url + path)).body;
  /** Press a button, as a browser does, and read the page that follows. */
  x.press = async (action, token) => {
    const r = await post(x.url, action, `token=${token}`); assert.equal(r.status, 303);
    const to = r.headers.location; assert.ok(!to.includes(token)); return (await http(new URL(to, x.url).href)).body.replace(/<style>.*<\/style>/s, '');
  };
  x.state = token => m.approvals.view(token)?.state;
  return x;
}
const http = (url, { method = 'GET', body, headers = {} } = {}) => new Promise((ok, fail) => {
  const u = new URL(url), r = request({ host: u.hostname, port: u.port, path: u.pathname + u.search, method, headers: { host: u.host, ...headers } }, res => {
    let b = ''; res.setEncoding('utf8'); res.on('data', d => { b += d; }); res.on('end', () => ok({ status: res.statusCode, headers: res.headers, body: b }));
  });
  r.on('error', fail); r.end(body);
});
const post = (url, action, body, headers = {}) => http(`${url}/${action}`, { method: 'POST', body, headers: { origin: new URL(url).origin, 'content-type': 'application/x-www-form-urlencoded', ...headers } });
/** The part of the page about one section. */
const section = (html, id) => html.split('<section ').find(s => s.startsWith(`aria-labelledby="${id}"`)) ?? '';
const buttons = html => [...html.matchAll(/action="[^"]*\/([a-z]+)"[^>]*><button name="token" value="([0-9a-f]{16})"/g)].map(b => [b[1], b[2]]);
const badKey = (() => { const { sk } = peer(); for (let i = 0; ; i++) { const k = i.toString(16).padStart(64, '0'); try { getConversationKey(sk, k); } catch { return k; } } })();
const plain = html => html.replace(/<style>.*?<\/style>/s, '').replace(/<[^>]+>/g, '');

// ---- what is shown ----

test('what can\'t be seen is written out; ordinary text, accents and emoji stay as they are', () => {
  const p = s => plain(visible(s));
  assert.equal(visible('<a href="x">&\'</a>'), '&lt;a href=&quot;x&quot;&gt;&amp;&#39;&lt;/a&gt;');
  assert.equal(visible('Grüße, naïve\nשלום 👩‍🌾❤️ 1️⃣ ©'), 'Grüße, naïve\nשלום 👩‍🌾❤️ 1️⃣ ©');
  for (const cp of [0, 7, 9, 13, 0x7f, 0x85, 0xa0, 0xad, 0x34f, 0x61c, 0x115f, 0x180e, 0x2003, 0x200b, 0x200d, 0x200e, 0x200f, 0x2028, 0x202a, 0x202d, 0x202e, 0x202f, 0x2060, 0x2066, 0x2069, 0x2800, 0x3000, 0x3164, 0xe000, 0xfe0f, 0xfeff, 0xfff9, 0xfffc, 0xe0041, 0xe0100, 0x378, 0xd800]) {
    const c = String.fromCodePoint(cp), out = visible(`a${c}b`), code = `U+${cp.toString(16).toUpperCase().padStart(4, '0')}`;
    assert.ok(out.includes(code), code); assert.ok(!out.includes(c), `${code} itself is not in the page`);
  }
  assert.match(p('a' + ' '.repeat(300) + 'b'), /300 spaces/); assert.match(p('a' + '\n'.repeat(60) + 'b'), /59 empty lines/); assert.equal(p('a\n\nb'), 'a\n\nb');
  assert.match(p('a' + '\n '.repeat(400) + 'b'), /a gap of 400 lines and 400 spaces/); assert.equal(p('a\n\n    b'), 'a\n\n    b'); assert.equal(p('a' + '\u200b'.repeat(500)), 'a500 × zero-width space U+200B');
  assert.match(p('e' + '\u0301'.repeat(30)), /accent U\+0301/); assert.equal(visible('e\u0301\u0323'), 'e\u0301\u0323');
});

test('a waiting message: its whole text, its tags, every recipient with name and full key, the deadline; nothing foreign becomes markup', async t => {
  const a = peer().pk, b = peer().pk, names = { [a]: 'Nora <i>Field</i>\u202e' };
  const x = await mk(t, { names }); x.m.setContacts([a]);
  const evil = '</div></li><form action="http://evil.example"><script>alert(1)</script> https://evil.example \u202eabc';
  const token = x.note(evil, [a, b], { tags: [['subject', '<img src=x>\u200b']] }), html = await x.get(), card = section(html, 'open');
  assert.ok(card.includes(visible(evil))); assert.ok(card.includes(visible('<img src=x>\u200b'))); assert.ok(card.includes(visible('Nora <i>Field</i>\u202e')));
  assert.ok(!/<script|<img|<i>|href="http|action="http|\u202e|\u200b/.test(html)); assert.equal([...html.matchAll(/<a /g)].length, 1, 'only the page\'s own link');
  for (const k of [a, b]) assert.ok(card.includes(k)); assert.match(card, /, your contact/); assert.match(card, /Not one of your contacts, and nobody you know vouches for them/);
  assert.match(card, /Waits for your answer until \w{3}, \d+ \w+ \d{4}/);
  assert.deepEqual(buttons(html), [['send', token], ['dont', token]]);
  assert.ok(card.includes(x.m.approvals.view(token).fp)); assert.equal(html.indexOf(token) < html.indexOf('<button'), false, 'the token is in the buttons only');
});

test('a question is told in everyday words and shown exactly as sent; one that hides more than the words say is not put in words', async t => {
  const a = peer().pk, x = await mk(t); x.m.setContacts([a]);
  const p = x.m.prepareAsk({ type: 'lend', topic: 'cargo-bike', tags: ['weekend'] });
  let card = section(await x.get(), 'open');
  assert.match(plain(card), /You are looking forsomething to borrow/); assert.match(plain(card), /Topic, as agents write itcargo-bike/); assert.match(plain(card), /as agents write itweekend/);
  const [shown, more] = card.split('<details class="tech">'), json = visible(x.m.outgoing()[0].rumor.content);
  assert.ok(!shown.includes(json)); assert.ok(more.includes(json)); assert.match(shown, /the exact form is under "Technical details"/);
  await x.press('dont', p.token);
  const c = JSON.stringify({ v: 'circle/1', type: 'lend', topic: 'cargo-bike', tags: [], at: 5 }).replace('{', '{"topic":"my-secret",');
  x.m.approvals.ask(makeRumor({ kind: 8446, created_at: 5, tags: [], content: c }, x.m.pubkey), a, 's');
  card = section(await x.get(), 'open'); assert.ok(!card.includes('looking for')); assert.ok(card.split('<details')[0].includes('my-secret'));
});

test('an answer in agent form: every part is a field, and the page says what is only in the details', async t => {
  const a = peer().pk, x = await mk(t), q = 'ab'.repeat(32), e = { v: 'circle/1', id: 'secret-word', type: 'lend', topic: 'bike-repair', tags: ['at-eastport'], text: 'A pump \u05d0 5\u200b', expires: 1_900_000_001 };
  const put = (content, tags) => { x.m.approvals.ask(makeRumor({ kind: 8443, created_at: 5, tags, content }, x.m.pubkey), a, 's'); };
  put(JSON.stringify(e), [['e', q]]); let shown = section(await x.get(), 'open').split('<details class="tech">')[0];
  for (const y of ['secret-word', 'bike-repair', 'at-eastport', 'zero-width space', 'runs from right to left', 'abababab…abababab']) assert.ok(shown.includes(y), y); assert.match(shown, /Good until<\/dt><dd>[^<]*:\d\d:\d\d/); assert.ok(!shown.includes('&quot;v&quot;'));
  for (const o of x.m.outgoing()) await x.press('dont', o.token);
  for (const tags of [[['e', q, 'more']], [['e', q], ['x', 'y']], [['p', q]], [['e', 'hello']]]) { put(JSON.stringify(e), tags); const s = section(await x.get(), 'open').split('<details class="tech">')[0]; assert.ok(s.includes('Sent along with it')); assert.ok(s.includes(tags.at(-1).at(-1))); for (const o of x.m.outgoing()) if (o.state === 'open') await x.press('dont', o.token); }
  put(JSON.stringify(e, null, 1), [['e', q]]); shown = section(await x.get(), 'open').split('<details class="tech">')[0]; assert.ok(shown.includes('&quot;v&quot;')); assert.ok(shown.includes(q));
});

test('one contact is named once and the key is in the details; anyone the name doesn\'t tell apart has the key beside it', async t => {
  const [a, b, c, d, e, f] = Array.from({ length: 6 }, () => peer().pk), short = k => `${k.slice(0, 8)}…${k.slice(-8)}`;
  const x = await mk(t, { names: { [a]: 'Ann', [b]: 'Lee Park', [c]: 'l\u00e9e\u200b park', [d]: 'Dan', [e]: 'ann' } }); x.m.setContacts([a, b, c, f]); assert.deepEqual(x.m.contacts(), [a, b, c, f]); x.m.contacts().pop(); assert.equal(x.m.contacts().length, 4);
  const card = async to => { const token = x.note('hello', to), s = section(await x.get(), 'open'); await x.press('dont', token); const [shown, more] = s.split('<details class="tech">'); for (const k of [to].flat()) assert.ok(more.includes(k), 'the full key is in the details'); return shown; };
  let s = await card(a); assert.match(plain(s), /To Ann, your contact/); assert.equal(s.split('Ann').length, 2, 'named once'); assert.ok(!s.includes(short(a)) && !s.includes(a)); assert.ok(!s.includes('class="people"'));
  s = await card(b); assert.match(s, /has the same name/); assert.ok(s.includes(b), 'the other Lee is not on the page, but a contact');
  s = await card(d); assert.match(plain(s), /To DanNot one of your contacts, and nobody you know vouches for them\. Key/); assert.ok(s.includes(short(d)) && !s.includes(d));
  s = await card(e); assert.match(s, /Not one of your contacts/); assert.match(s, /has the same name/); assert.ok(s.includes(e));
  s = await card(f); assert.match(plain(s), /To someone without a name here, your contact/); assert.ok(s.includes(short(f)));
  s = await card([a, b, d]); assert.match(plain(s), /To 3 people/); assert.match(plain(s), /Ann, your contact/); assert.ok(s.includes(b) && s.includes(short(d)) && !s.includes(short(a)));
  assert.ok((await x.press('send', x.note('two', [a, b]))).includes(short(b)), 'the answer page tells them apart as well');
});

test('an answer that is not on the owner\'s list is not called one that is', async t => {
  const a = peer().pk, x = await mk(t), e = { v: 'circle/1', id: 'pump', type: 'lend', topic: 'bike-repair', tags: [], text: 'A pump to lend.', expires: nowSeconds() + 3600 };
  x.m.approvals.ask(makeRumor({ kind: 8443, created_at: 5, tags: [['e', 'x']], content: JSON.stringify(e) }, x.m.pubkey), a, 's');
  assert.match(await x.get(), /<strong>not<\/strong> on your list/); x.m.setEntries([e]); assert.match(await x.get(), /An answer from your list of things to share/);
});

test('text from right to left can\'t turn other lines around, and is pointed out; tags can\'t look like other tags', async t => {
  const a = peer().pk, x = await mk(t); x.note('\u05d0 555 010', a, { tags: [['a | b\nc', ''], []] }); const html = await x.get();
  assert.match(html, /runs from right to left/); assert.match(html, /class="text sent"/); assert.ok(!/ dir=/.test(html)); assert.match(html, /unicode-bidi:plaintext/);
  assert.match(html, /<span class="val">a \| b<span class="mark">new line<\/span>c<\/span> <span class="val"><span class="mark">empty/); assert.equal([...section(html, 'open').matchAll(/<ul class="text tags"[^>]*>(<li>.*?<\/li>){2}<\/ul>/g)].length, 1);
});

test('messages made of characters that can\'t be seen don\'t blow up the page, and a long history doesn\'t either', async t => {
  const a = peer().pk, x = await mk(t); x.note('\x7f'.repeat(38000), a); x.note('\x7f\x80'.repeat(9000) + 'end', a); x.note('a\x7f'.repeat(9000), a);
  let html = await x.get(); assert.match(html, /38000 × invisible character U\+007F/); assert.ok(html.length < 2_000_000); assert.ok([...html.matchAll(/class="mark"/g)].length <= 402); assert.match(html, /end<\/div>/);
  for (const o of x.m.outgoing()) await x.press('dont', o.token);
  for (let i = 0; i < 40; i++) await x.press('send', x.note(`sent ${i}`, a));
  html = await x.get(); assert.equal([...section(html, 'way').matchAll(/<h3/g)].length, 30); assert.match(html, /10 older ones not shown/);
});

test('a message dated outside any calendar, an empty one and a name lookup that fails don\'t break the page', async t => {
  const a = peer().pk, x = await mk(t); x.note('', a, { at: Number.MAX_SAFE_INTEGER }); x.note('b', a, { at: -5 });
  const names = await startOwnerPage({ member: x.m, nameOf: () => { throw new Error('x'); } }); t.after(() => names.close());
  const r = await http(names.url); assert.equal(r.status, 200); assert.match(r.body, /no text/); assert.match(r.body, /someone without a name here/);
});

// ---- who may ask ----

test('only this page\'s own address, secret and Origin get an answer; everything else changes nothing', async t => {
  const x = await mk(t), token = x.note('hello', peer().pk), u = new URL(x.url), body = `token=${token}`;
  const wrong = [
    http(x.url, { headers: { host: 'evil.example' } }), http(x.url, { headers: { host: `localhost:${u.port}` } }), http(x.url, { headers: { host: '127.0.0.1' } }),
    http(u.origin), http(`${u.origin}/o/${'0'.repeat(32)}`), http(x.url + 'x'), http(`${x.url}/send`), http(`${x.url}/send?${body}`), http(`${x.url}?${body}`), http(x.url, { method: 'PUT' }), http(x.url, { method: 'OPTIONS' }),
    post(x.url, 'send', body, { host: 'evil.example' }), post(`${u.origin}/o/${'0'.repeat(32)}`, 'send', body), post(x.url, 'other', body), post(x.url, 'send/', body), post(x.url, '', body),
    http(`${x.url}/send`, { method: 'POST', body, headers: { 'content-type': 'application/x-www-form-urlencoded' } }), // no Origin
    ...['null', 'http://evil.example', `http://localhost:${u.port}`, `https://${u.host}`, `http://127.0.0.1:${+u.port + 1}`].map(origin => post(x.url, 'send', body, { origin })),
    ...['cross-site', 'same-site', 'none'].map(s => post(x.url, 'send', body, { 'sec-fetch-site': s })),
  ];
  for (const r of await Promise.all(wrong)) { assert.equal(r.status, 404); assert.ok(!r.body.includes('hello')); }
  for (const [b, h] of [['', {}], ['token=', {}], [`${body}&token=${token}`, {}], [`${body}&yes=1`, {}], [`x=1&${body}`, {}], [`token=${token.toUpperCase().replace(/\d/g, 'A')}`, {}], [body + ' '.repeat(5000), {}], [body, { 'content-type': 'text/plain' }], [body, { 'content-type': 'application/json' }], [body, { 'content-type': 'multipart/form-data' }]]) assert.equal((await post(x.url, 'send', b, h)).status, 400);
  assert.equal(x.state(token), 'open'); assert.equal(x.out.length, 0);
  assert.equal((await post(x.url, 'send', body, { 'sec-fetch-site': 'same-origin' })).status, 303); assert.equal(x.state(token), 'used');
});

test('no scripts, no frames, nothing from outside, nothing stored; the style is the one the policy names', async t => {
  const x = await mk(t), token = x.note('hello', peer().pk);
  for (const r of [await http(x.url), await post(x.url, 'dont', `token=${token}`), await http(x.url + '/no')]) {
    const csp = r.headers['content-security-policy']; assert.match(csp, /default-src 'none'/); assert.match(csp, /frame-ancestors 'none'/); assert.match(csp, /form-action 'self'/); assert.ok(!/unsafe/.test(csp));
    assert.equal(r.headers['cache-control'], 'no-store'); assert.equal(r.headers['x-frame-options'], 'DENY'); assert.equal(r.headers['referrer-policy'], 'same-origin'); assert.equal(r.headers['access-control-allow-origin'], undefined);
  }
  const { createHash } = await import('node:crypto'), r = await http(x.url);
  assert.ok(r.headers['content-security-policy'].includes(createHash('sha256').update(/<style>(.*?)<\/style>/s.exec(r.body)[1]).digest('base64'))); assert.ok(!/ style="|<script| on\w+="/.test(r.body));
});

// ---- answers ----

test('Send sends that message once; the answer page has no button; the same form again says so and sends nothing', async t => {
  const a = peer().pk, x = await mk(t), one = x.note('one', a), two = x.note('two', a);
  const [p, q] = await Promise.all([x.press('send', one), x.press('send', one)]);
  for (const h of [p, q]) { assert.equal(buttons(h).length, 0); assert.ok(!h.includes('<button')); }
  assert.match(p + q, /On its way/); assert.match(p + q, /already answered this one/);
  assert.equal(x.out.length, 1); assert.equal(x.state(two), 'open', 'the next message is untouched');
  assert.match(await x.press('allow', one), /already answered/); assert.match(await x.press('resume', one), /already answered/); assert.equal(x.out.length, 1);
});

test('an old form says what became of the message and never turns a no, a lapsed or a stopped message into a yes', async t => {
  const a = peer().pk, x = await mk(t), no = x.note('no', a), late = x.note('late', a), open = x.note('open', a), held = x.note('at 14 Harbour Lane', a);
  assert.match(await x.press('dont', no), /never left this computer/); assert.match(await x.press('send', no), /already answered/); assert.equal(x.state(no), 'no');
  assert.match(await x.press('send', '0123456789abcdef'), /no longer waiting here/);
  for (const [action, token] of [['allow', open], ['resume', open], ['takeback', open], ['send', held], ['resume', held], ['takeback', held]]) assert.match(await x.press(action, token), /Nothing was done/);
  assert.equal(x.state(open), 'open'); assert.equal(x.state(held), 'held');
  const real = Date.now; t.after(() => { Date.now = real; }); Date.now = () => real() + 3 * 86400_000;
  assert.match(await x.press('send', late), /ran out of time/); assert.match(await x.press('allow', held), /ran out of time/); assert.match(await x.press('dont', late), /ran out of time/);
  assert.match(section(await x.get(), 'lapsed'), /late/); assert.equal(x.out.length, 0);
  // the answer of another program, not of this page
  Date.now = real; const other = x.note('other', a); x.m.approve(other, false); assert.match(await x.press('send', other), /already said no/); assert.equal(x.out.length, 0);
});

test('two tabs: Don\'t send in one after Send in the other stops what has not left, and says what it did', async t => {
  const a = peer().pk, x = await mk(t); x.relay = 'none'; const token = x.note('hello', a);
  await x.press('send', token); assert.match(section(await x.get(), 'way'), /still on this computer/);
  assert.match(await x.press('dont', token), /Stopped: .*never left this computer/); x.relay = 'takes'; for (const p of Object.values(x.m.st.pending)) p.last = 0; await x.m.retryPending();
  assert.equal(x.out.length, 0); assert.equal(section(await x.get(), 'way'), '');
});

test('Take back: offered while it can work, honest about a relay that may have it, and too late once one has it', async t => {
  const a = peer().pk, x = await mk(t);
  x.relay = 'silent'; const maybe = x.note('maybe', a); await x.press('send', maybe);
  let way = section(await x.get(), 'way'); assert.match(way, /may already have it/); assert.match(way, /can still arrive/); assert.deepEqual(buttons(way), [['takeback', maybe]]);
  assert.match(await x.press('takeback', maybe), /may still arrive/); assert.equal(x.state(maybe), 'no'); assert.equal(Object.keys(x.m.st.pending).length, 0);
  x.relay = 'none'; const late = x.note('late', a); await x.press('send', late); assert.deepEqual(buttons(section(await x.get(), 'way')), [['takeback', late]]);
  x.relay = 'takes'; for (const p of Object.values(x.m.st.pending)) p.last = 0; await x.m.retryPending(); // the relay takes it while the page is open
  assert.match(await x.press('takeback', late), /already answered|can't be stopped/); assert.equal(x.state(late), 'used');
  way = section(await x.get(), 'way'); assert.deepEqual(buttons(way), []); assert.match(way, /no longer be taken back/);
});

test('a message to several people: each copy is judged by where it is, on the page and in the answer', async t => {
  const all = [peer(), peer(), peer()], names = Object.fromEntries(all.map((p, i) => [p.pk, `P${i}`])), x = await mk(t, { names }), token = x.note('hello', all.map(p => p.pk));
  const says = [{ ok: true }, { ok: false }]; x.m.inboxOf = async pk => pk === all[2].pk ? [] : ['wss://relay.example'];
  x.m.pool.publish = async (w, rs, may) => { may(); return [{ relay: rs[0], message: '', ...says[all.findIndex(p => p.pk === w.tags[0][1])] }]; };
  await x.press('send', token); const way = plain(section(await x.get(), 'way'));
  assert.match(way, /A relay has it.*/s); assert.match(way, /has not confirmed\. The relay may/); assert.match(way, /still on this computer/);
  const said = await x.press('takeback', token); assert.match(said, /never left.*may still arrive.*P1.*Too late for <bdi>P0/s); assert.match(said, /message to <bdi>P2<\/bdi> \(key \w+…\w+\) never left/);
});

test('an ack moves the message to Arrived; one given up on is under Could not be delivered, with what is known', async t => {
  const a = peer(), x = await mk(t), token = x.note('hello', a.pk); await x.press('send', token);
  const id = x.m.outgoing()[0].id; await x.m.onWrap(giftWrap(makeRumor({ kind: 8444, created_at: nowSeconds(), tags: [['e', id]], content: '' }, a.pk), a.sk, x.m.pubkey), 'r');
  let html = await x.get(); assert.match(section(html, 'there'), /Arrived/); assert.equal(section(html, 'way'), '');
  for (const [relay, words] of [['none', /Nothing was sent/], ['silent', /A relay may have it/], ['takes', /A relay has it, so/]]) {
    x.relay = relay; const n = x.note(`to ${relay}`, a.pk); await x.press('send', n); for (const p of Object.values(x.m.st.pending)) p.until = 0; await x.m.retryPending();
    const o = x.m.outgoing().find(y => y.token === n); assert.ok(o.copies[0].failed); assert.match(section(await x.get(), 'failed'), words); assert.match(section(await x.get(), 'failed'), new RegExp(`to ${relay}`));
  }
  html = await x.get(); assert.equal(buttons(html).length, 0);
  const bad = x.note('bad key', badKey); await x.press('send', bad); assert.match(section(await x.get(), 'unsent'), /key isn't valid/);
});

test('a yes that a restart left unsent is shown, and goes out only when the owner says so again', async t => {
  const a = peer().pk, x = await mk(t), go = x.note('go', a), stop = x.note('stop', a); x.m.approve(go, true); x.m.approve(stop, true); x.page.close(); x.m.stop();
  const y = await mk(t, { dir: x.dir }); const s = section(await y.get(), 'unsent'); assert.match(s, /You said yes, but it has not gone out/); assert.equal(buttons(s).length, 4); assert.equal(y.out.length, 0);
  await y.press('resume', go); await y.press('dont', stop); await y.press('resume', stop); await y.press('resume', go); assert.equal(y.out.length, 1); assert.equal(section(await y.get(), 'unsent'), '');
});

test('an answer a standing rule sent is shown without buttons', async t => {
  const a = peer(), x = await mk(t, { hooks: { onAsk: (_a, _f, c) => c } }); x.m.setContacts([a.pk]);
  x.m.setEntries([{ v: 'circle/1', id: 'pump', type: 'lend', topic: 'bike-repair', tags: [], text: 'A pump to lend.', expires: nowSeconds() + 3600 }]);
  await x.m.onWrap(giftWrap(askRumor({ v: 'circle/1', type: 'lend', topic: 'bike-repair', tags: [], at: nowSeconds() }, a.pk), a.sk, x.m.pubkey), 'r');
  const html = await x.get(); assert.match(section(html, 'way'), /sent by itself because you allow such answers/); assert.equal(buttons(html).length, 0);
});

// ---- private values ----

test('a stopped message: the kinds, the owner\'s value and the whole text; allowing it sends this one only', async t => {
  const a = peer().pk, x = await mk(t), text = 'Come to 14 Harbour Lane at 3', token = x.note(text, a), html = await x.get(), card = section(html, 'held');
  assert.equal(section(html, 'open'), ''); assert.match(card, /home address/); assert.ok(card.includes(ADDRESS[0].value)); assert.ok(card.includes(text)); assert.match(card, /exactly this message, once.*stopped again/s);
  assert.deepEqual(buttons(card), [['allow', token], ['dont', token]]);
  await x.press('allow', token); assert.equal(x.out.length, 1); await x.press('allow', token); assert.equal(x.out.length, 1);
  const next = x.note('Again: 14 Harbour Lane', a); assert.equal(x.state(next), 'held'); await x.press('dont', next); assert.equal(x.state(next), 'no'); assert.equal(x.out.length, 1);
});

test('a value marked while the page is open: Send does not send, the message comes back with that shown; an unreadable list sends nothing', async t => {
  const a = peer().pk, x = await mk(t, { list: [] }), token = x.note('Come to 14 Harbour Lane', a); x.list = ADDRESS;
  assert.match(await x.press('send', token), /contains something else that is on your private list by now/); assert.equal(x.out.length, 0);
  const [, [, fresh]] = [0, buttons(section(await x.get(), 'held'))[0]]; assert.notEqual(fresh, token);
  for (const act of ['send', 'allow', 'resume']) await x.press(act, token); assert.equal(x.out.length, 0, 'the old form is worth nothing');
  x.list = null; assert.match(await x.press('allow', fresh), /could not be read/); assert.equal(x.out.length, 0); assert.match(section(await x.get(), 'held'), /Look in the text for: home address/);
  x.list = ADDRESS; assert.match(await x.press('allow', fresh), /On its way/); assert.equal(x.out.length, 1);
});

test('a message stopped after a relay was given it says so on its card, and is shown once', async t => {
  const a = peer().pk, x = await mk(t, { list: [] }); x.relay = 'silent'; const token = x.note('Come to 14 Harbour Lane', a); await x.press('send', token);
  x.list = ADDRESS; for (const p of Object.values(x.m.st.pending)) p.last = 0; await x.m.retryPending();
  const html = await x.get(); assert.match(section(html, 'held'), /A relay may already have the copy/); assert.equal(section(html, 'way'), '');
  assert.match(await x.press('dont', buttons(html)[1][1]), /may still arrive/); assert.equal(buttons(await x.get()).length, 0);
  const way = section(await x.get(), 'way'); assert.match(way, /Not sent again\. A relay may already have a copy/); assert.equal([...way.matchAll(/<h3/g)].length, 1);
});

// ---- one message, several approvals ----

test('a no to one of two equal drafts stops the message for good, also when the other one is on its way already', async t => {
  const a = peer().pk, x = await mk(t); x.m.setContacts([a]); x.relay = 'none';
  const at = Date.now; Date.now = () => 1_800_000_000_000; t.after(() => { Date.now = at; }); // the same second, so the same id
  const [one, two] = [0, 0].map(() => x.m.prepareAsk({ type: 'help', topic: 'moving-day', tags: [] })); assert.equal(one.id, two.id);
  await x.press('send', one.token); assert.match(section(await x.get(), 'open'), /on its way to them already/);
  assert.match(await x.press('dont', two.token), /never left this computer/);
  x.relay = 'takes'; for (const p of Object.values(x.m.st.pending)) p.last = 0; await x.m.retryPending(); await x.press('resume', one.token); assert.equal(x.out.length, 0);
  assert.equal(section(await x.get(), 'way'), '');
});

test('a no to an equal draft when a relay has the message: it is told, and stays on the list', async t => {
  const a = peer().pk, x = await mk(t), at = 1_800_000_000, one = x.note('hello', a, { at }), two = x.note('hello', a, { at });
  await x.press('send', one); assert.match(await x.press('dont', two), /Too late/); assert.match(section(await x.get(), 'way'), /A relay has it/);
});

test('a card names everyone its button acts on, and nobody else as a recipient', async t => {
  const a = peer().pk, b = peer().pk, x = await mk(t, { names: { [a]: 'ANN', [b]: 'BOB' } }), at = 1_800_000_000, both = x.note('hello', [a, b], { at }); x.m.approve(both, true);
  const only = x.note('hello', a, { at }), title = html => plain(/<h3[^>]*>.*?<div class="text"/s.exec(html)?.[0] ?? '');
  assert.match(title(section(await x.get(), 'unsent')), /ANN/); assert.match(title(section(await x.get(), 'unsent')), /BOB/);
  await x.press('dont', only); const s = section(await x.get(), 'unsent'); assert.match(title(s), /^To BOB/); assert.match(title(s), /doesn't send it to these people.*ANN/s); assert.match(plain(s), /You took it back before it left/);
  assert.match(await x.press('resume', both), /goes out to <bdi>BOB<\/bdi> \(key \w+…\w+\) now/); assert.deepEqual(x.out.map(w => w.tags[0][1]), [b]);
  assert.doesNotMatch(section(await x.get(), 'way'), /may already have/);
});

test('what became of a message is known as long as the message is listed', async t => {
  const a = peer().pk, x = await mk(t), real = Date.now, ran = performance.now; t.after(() => { Date.now = real; performance.now = ran; }); x.relay = 'none'; const token = x.note('hello', a); await x.press('send', token);
  for (const p of Object.values(x.m.st.pending)) p.until = 0; await x.m.retryPending();
  for (let day = 1; day < 20; day++) {
    Date.now = () => real() + day * 86400_000; performance.now = () => ran.call(performance) + day * 86400_000; x.m.prune(); const html = await x.get(), listed = x.m.outgoing().length > 0;
    assert.equal(section(html, 'way'), ''); assert.equal(/Nothing was sent/.test(section(html, 'failed')), listed);
  }
  assert.equal(x.m.outgoing().length, 0);
});

test('one recipient whose key is no good: the answer names those it goes to and those it doesn\'t', async t => {
  const a = peer().pk, x = await mk(t, { names: { [a]: 'ANN', [badKey]: 'BAD' } }), said = await x.press('send', x.note('hello', [a, badKey]));
  assert.match(said, /not to everyone/); assert.match(said, /Nothing was sent to <bdi>BAD/); assert.match(said, /goes out to <bdi>ANN<\/bdi> \(key \w+…\w+\) now/);
});

// ---- failures ----

test('an answer that can\'t be saved sends nothing and says so; a home that was stopped or replaced answers nothing', async t => {
  const a = peer().pk, x = await mk(t), token = x.note('hello', a), no = x.note('no', a), save = x.m.save;
  x.m.save = () => { throw new Error('ENOSPC'); };
  assert.match(await x.press('send', token), /could not be saved.*Your yes still stands/s); assert.equal(x.out.length, 0); assert.match(await x.press('dont', no), /Your no counts, but it could not be saved/);
  assert.match(await x.get(), /A no you gave is not saved on this computer yet/); x.m.save = save; assert.match(await x.press('resume', token), /On its way/); assert.doesNotMatch(await x.get(), /not saved on this computer yet/); assert.equal(x.out.length, 1);
  const left = x.note('left', a); save.call(x.m); const y = await mk(t, { dir: x.dir });
  assert.match(await x.press('send', left), /out of date/); const r = await http(x.url); assert.equal(r.status, 503); assert.ok(!r.body.includes('<button')); assert.equal(x.out.length, 1); assert.equal(y.state(left), 'open');
});

// ---- never for an agent ----

test('no token, text or private value in the logs or in an address', async t => {
  const a = peer().pk, x = await mk(t), tokens = [x.note('pineapple 14 Harbour Lane', a), x.note('pineapple two', a)]; x.m.setContacts([a]);
  const p = x.m.prepareAsk({ type: 'help', topic: 'pineapple', tags: [] }); tokens.push(p.token);
  await x.press('allow', tokens[0]); await x.press('dont', tokens[1]); await x.press('send', p.token); await x.press('send', p.token); await x.m.sendApproved(p.token); await x.get();
  const log = readFileSync(join(x.dir, 'events.jsonl'), 'utf8'), sent = readFileSync(join(x.dir, 'sent.jsonl'), 'utf8'), secret = new URL(x.url).pathname.split('/')[2];
  for (const y of [...tokens, secret, 'pineapple', 'Harbour']) assert.ok(!log.includes(y), y); for (const y of [...tokens, secret, 'Harbour']) assert.ok(!sent.includes(y), y);
});

/** Every file a program file loads, however deep. */
function loads(entry, seen = new Set()) {
  if (seen.has(entry) || !existsSync(entry)) return seen; seen.add(entry);
  for (const [, a, b] of readFileSync(entry, 'utf8').matchAll(/(?:from|import)\s*\(?\s*'([^']+)'|import\(\s*"([^"]+)"/g)) { const f = a ?? b; if (f.startsWith('.')) loads(resolve(dirname(entry), f), seen); }
  return seen;
}
test('the tools an agent can call never reach the owner\'s screen, the member or the approvals; only the page uses its accessor', () => {
  const root = fileURLToPath(new URL('../../../', import.meta.url)), rel = f => relative(root, f).replaceAll('\\', '/');
  for (const start of ['packages/memory/src/mcp.ts', 'packages/memory/src/cli.ts', 'packages/memory/src/index.ts']) {
    const files = [...loads(join(root, start))].map(rel); assert.ok(files.length > 3, start);
    for (const f of files) assert.ok(!/^packages\/net\/|^src\/approval\.ts$/.test(f), `${start} loads ${f}`);
  }
  assert.ok([...loads(join(root, 'packages/net/src/member.ts'))].map(rel).includes('src/approval.ts'), 'the walk works');
  const ts = d => readdirSync(join(root, d), { recursive: true }).filter(f => f.endsWith('.ts')).map(f => join(root, d, f));
  const users = [...ts('src'), ...ts('packages/net/src'), ...ts('packages/memory/src')].filter(f => /\.(?:outgoing|allowPrivate|held)\(|startOwnerPage/.test(readFileSync(f, 'utf8'))).map(rel).sort();
  assert.deepEqual(users, ['packages/net/src/member.ts', 'packages/net/src/owner_page.ts']);
});

test('outgoing() changes nothing and hands out copies', async t => {
  const x = await mk(t), token = x.note('hello', peer().pk), before = JSON.stringify(x.m.approvals.saved()), o = x.m.outgoing()[0];
  o.copies.pop(); o.kinds.push('name'); assert.throws(() => { o.rumor.content = 'other'; }); assert.throws(() => { o.rumor.tags.push(['x']); });
  assert.equal(JSON.stringify(x.m.approvals.saved()), before); assert.equal(x.m.outgoing()[0].copies.length, 1); assert.equal(x.m.outgoing()[0].token, token);
});
