// SPDX-FileCopyrightText: 2026 Serge Versillé
// SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Synalla-Commercial

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { keepLines, scanProfile } from '../src/profile.ts';
import { startProfilePage } from '../src/profile_page.ts';
import { MemoryStore } from '../src/store.ts';
import { main } from '../src/cli.ts';

const REC = 'User: Tomas and I bought a Samsung Galaxy S25 Ultra at Fnac in Lisbon. The total was €1,399.00.\n\nAssistant: Noted.';
const store = () => MemoryStore.open(':memory:', { key: new Uint8Array(randomBytes(32)), dim: 4 });

test('keepLines: only lines whose quote is in the record; bad JSON or shapes give nothing', () => {
  const raw = JSON.stringify({ lines: [
    { text: 'Maya bought a Samsung Galaxy S25 Ultra at Fnac in Lisbon for €1,399.', quote: 'bought a Samsung Galaxy S25   Ultra at Fnac' },
    { text: 'Maya lives in Porto.', quote: 'I live in Porto' },
    { text: 'Maya bought a Samsung Galaxy S25 Ultra at Fnac in Lisbon for €1,399.', quote: 'The total was €1,399.00' },
    { text: 'short', quote: 'Noted.' },
  ] });
  assert.deepEqual(keepLines(raw, REC).map(l => l.text), ['Maya bought a Samsung Galaxy S25 Ultra at Fnac in Lisbon for €1,399.']);
  assert.deepEqual(keepLines('not json', REC), []);
  assert.deepEqual(keepLines('{"lines": 3}', REC), []);
});

test('scan newest first, keep lines with values hidden, forget and correct; a correction is remembered', async () => {
  const s = store();
  s.addItem({ id: 'claude-code:a', date: '2026-03-02T10:00:00Z', source: 'claude-code', title: 'phone', chunks: [REC], text: REC });
  s.addItem({ id: 'mail:b', date: '2026-03-05T10:00:00Z', source: 'mail', title: 'rent', chunks: ['Rent goes to DE89 3704 0044 0532 0130 00 from April.'], text: 'Rent goes to DE89 3704 0044 0532 0130 00 from April.' });
  const asked = [];
  const model = { async complete(p) {
    asked.push(p.includes('Rent goes') ? 'mail' : 'session');
    const iban = /Rent goes to (\S+ \d+⟧)/.exec(p)?.[1]; // the model sees the stand-in, not the number
    return p.includes('Rent goes') ? JSON.stringify({ lines: [{ text: `Maya pays rent to ${iban} from April.`, quote: `Rent goes to ${iban}` }] })
      : JSON.stringify({ lines: [{ text: 'Maya and Tomas bought a Samsung Galaxy S25 Ultra for €1,399.', quote: 'The total was €1,399.00' }] });
  } };
  const r = await scanProfile(s, model, 'Maya Okafor', { limit: 10 });
  assert.deepEqual(r, { items: 2, lines: 2 });
  assert.deepEqual(asked, ['mail', 'session'], 'newest first');
  assert.deepEqual(s.profileProgress(), { read: 2, total: 2 });
  const lines = s.profileLines();
  assert.match(lines[0].text, /⟦IBAN 1⟧/, 'the IBAN is a stand-in, as everywhere');
  assert.ok(s.changeProfileLine(lines[0].lid, { forget: true }));
  assert.ok(s.changeProfileLine(lines[1].lid, { correction: 'We bought it in February, not March.' }));
  const now = s.profileLines();
  assert.equal(now.length, 1);
  assert.equal(now[0].status, 'corrected');
  assert.match(s.chunks(s.keywordSearch('February', 5))[0].text, /Correction from the owner: We bought it in February/);
  assert.equal((await scanProfile(s, model, 'Maya Okafor')).items, 0, 'nothing read twice');
});

async function req(url, opts = {}) { const r = await fetch(url, { redirect: 'manual', ...opts }); return { status: r.status, text: await r.text(), headers: r.headers }; }

test('the page: loopback with a secret; forms forget, correct, rename, confirm the recovery code; nothing else is served', async () => {
  const lines = [{ lid: 7, date: '2026-03-02T10:00:00Z', source: 'claude-code', text: 'Maya chose Rust over Go for the ledger.', quote: 'migrate the ledger to Rust', status: 'shown', correction: null }];
  let owner = 'Maya', saved = false; const changes = [];
  const v = { owner: () => owner, setOwner: n => { owner = n; }, progress: () => ({ read: 1, total: 4, reading: true, secsPerRecord: 60 }), lines: () => lines,
    change: (lid, c) => { changes.push([lid, c]); return true; }, recoveryCode: () => (saved ? null : 'ABCD-EFGH-IJKL'), recoverySaved: () => { saved = true; } };
  const p = await startProfilePage(v);
  try {
    const page = await req(p.url);
    assert.equal(page.status, 200);
    assert.match(page.text, /Maya chose Rust over Go/);
    assert.match(page.text, /1 of 4 done, newest first\. About 3 minutes left/);
    assert.match(page.text, /ABCD-EFGH-IJKL/);
    assert.match(page.headers.get('content-security-policy'), /default-src 'none'/);
    assert.doesNotMatch(page.text, /<script/i);
    const post = (path, body) => req(p.url + path, { method: 'POST', body: new URLSearchParams(body), headers: { origin: new URL(p.url).origin } });
    assert.equal((await post('/forget/7', {})).status, 303);
    assert.equal((await post('/correct/7', { text: 'Rust, decided with Luca' })).status, 303);
    assert.equal((await post('/name', { name: 'Maya Okafor' })).status, 303);
    assert.equal((await post('/recovery-saved', {})).status, 303);
    assert.deepEqual(changes, [[7, { forget: true }], [7, { correction: 'Rust, decided with Luca' }]]);
    assert.equal(owner, 'Maya Okafor');
    assert.doesNotMatch((await req(p.url)).text, /ABCD-EFGH-IJKL/);
    const u = new URL(p.url);
    assert.equal((await req(`${u.origin}/p/${'0'.repeat(32)}`)).status, 404, 'wrong secret');
    assert.equal((await req(p.url + '/forget/7', { method: 'POST', headers: { origin: 'https://evil.example' } })).status, 404, 'other sites cannot post');
    // a sandboxed frame on another site sends Origin "null", like the page itself; the browser's Sec-Fetch-Site tells them apart
    assert.equal((await req(p.url + '/forget/7', { method: 'POST', headers: { origin: 'null', 'sec-fetch-site': 'cross-site' } })).status, 404, 'sandboxed frames cannot post');
    assert.equal((await req(p.url + '/forget/7', { method: 'POST', headers: { origin: 'null', 'sec-fetch-site': 'same-origin' } })).status, 303, 'the page itself can');
    const { request } = await import('node:http');
    const rebound = await new Promise(done => request({ host: u.hostname, port: u.port, path: u.pathname, headers: { host: 'evil.example' } }, r => { r.resume(); done(r.statusCode); }).end());
    assert.equal(rebound, 404, 'DNS rebinding refused');
  } finally { p.close(); }
});

test('profile command: name found, page link saved and opened, records read with the built-in model, then it stops', async () => {
  const root = mkdtempSync(join(tmpdir(), 'synalla-profile-'));
  const chat = createServer((q, res) => { let b = ''; q.on('data', d => { b += d; }); q.on('end', () => {
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ lines: [{ text: 'The owner moved the standup to 9:15 on Mondays.', quote: 'standup moved to 9:15' }] }) } }] }));
  }); });
  await new Promise(r => chat.listen(0, '127.0.0.1', r));
  try {
    const projects = join(root, 'claude', 'C--p'); mkdirSync(projects, { recursive: true });
    const rec = o => JSON.stringify({ sessionId: 's1', timestamp: '2026-11-20T09:00:00Z', ...o });
    writeFileSync(join(projects, 's1.jsonl'), [rec({ type: 'user', message: { content: 'Our standup moved to 9:15 on Mondays.' } }),
      rec({ type: 'assistant', message: { content: [{ type: 'text', text: 'Noted.' }] } })].join('\n'));
    const out = [], opened = [];
    const fakeKc = new Map();
    const env = { home: join(root, 'home'), keychain: { kind: 't', get: n => fakeKc.get(n) ?? null, set: (n, v) => fakeKc.set(n, v), delete: n => fakeKc.delete(n) },
      out: s => out.push(s), err: s => out.push(s), readStdin: async () => '', now: () => new Date('2026-11-30T10:00:00Z'),
      claudeProjects: join(root, 'claude'), hermesDb: join(root, 'none.db'), openclawDir: join(root, 'no-oc'),
      startCheck: async () => ({ url: `http://127.0.0.1:${chat.address().port}`, stop() {} }), openUrl: u => opened.push(u), profileIdleMs: 50 };
    assert.equal(await main(['init', '--no-embed'], env), 0);
    assert.equal(await main(['import'], env), 0);
    assert.equal(await main(['profile'], env), 0);
    const text = out.join('');
    assert.match(text, /What your memory knows about you: http:\/\/127\.0\.0\.1:\d+\/p\/[0-9a-f]{32}/);
    assert.match(text, /Read 1 record\(s\) for the profile/);
    assert.equal(opened.length, 1);
    assert.equal(existsSync(join(root, 'home', 'profile-url.txt')), false, 'the saved link (it holds the secret) is removed when the page closes');
    assert.ok(JSON.parse(readFileSync(join(root, 'home', 'config.json'), 'utf8')).owner, 'an owner name was found');
  } finally { chat.close(); rmSync(root, { recursive: true, force: true }); }
});

test('code details are left out, life and decisions stay (demo store, 30 Nov)', async () => {
  const { codeDetail } = await import('../src/profile.ts');
  for (const t of ['She chose the commit message "Fix: Add exponential backoff" for the code changes.', 'She decided on src/models and src/db.',
    'She used a function named `process_transaction` in `src/processor/mod.rs`.', 'Maya decided to prioritize the ledger fix for v2.4.1.']) assert.ok(codeDetail(t), t);
  for (const t of ['Maya purchased a Samsung Galaxy S25 Ultra for €1,399.00 from Fnac in Lisbon.', 'Maya decided to migrate the core ledger service from Go to Rust.',
    'She and Tomas booked a dinner reservation at Taberna Real for their anniversary on March 14th.', 'She completed a run in Parque das Nações, 10km in 58 minutes and 12 seconds.']) assert.ok(!codeDetail(t), t);
});

test('loose ends: plans, promises, needs and reminders; not things done or decided; listed first with a Done button; then life, then work', async () => {
  const { looseEnd, workDetail } = await import('../src/profile.ts');
  for (const t of ['Maya decided to schedule the deployment for March 24th.', 'She is collaborating with Klaus Weber, the engineering lead.', 'A bi-weekly sync was scheduled for the team.']) assert.ok(workDetail(t), t);
  for (const t of ['Maya and Tomas booked a dinner at Taberna Real.', 'The purchase cost €1,399.00.', 'She plans to go for a run on the weekend.']) assert.ok(!workDetail(t), t);
  for (const t of ['She needs to research cafes in the Alfama district for a team offsite.', 'She promised Tomas she would prep for the 10k run.',
    'Maya set a reminder for Wednesday 7:00 PM to start the paella prep.', 'She plans to go for a run on the weekend.']) assert.ok(looseEnd(t), t);
  for (const t of ['Maya purchased a Samsung Galaxy S25 Ultra for €1,399.', 'Maya decided to use Tokio and Serde. ("I want to stick with Tokio")',
    'Tomas requested that logs be in JSON.', 'She completed a 10km run in 58 minutes.']) assert.ok(!looseEnd(t), t);
  const lines = [
    { lid: 1, date: '2026-03-09T10:00:00Z', source: 'claude-code', text: 'She needs to research cafes in the Alfama district.', quote: 'research cafes', status: 'shown', correction: null },
    { lid: 3, date: '2026-03-08T10:00:00Z', source: 'claude-code', text: 'Maya moved the team stand-up to Tuesday.', quote: 'stand-up', status: 'shown', correction: null },
    { lid: 2, date: '2026-03-02T10:00:00Z', source: 'claude-code', text: 'Maya bought a phone at Fnac.', quote: 'Fnac', status: 'shown', correction: null }];
  const done = [];
  const p = await startProfilePage({ owner: () => 'Maya', setOwner() {}, progress: () => ({ read: 2, total: 2, reading: false, secsPerRecord: null }), lines: () => lines,
    change: (lid, c) => { done.push([lid, c]); return true; }, recoveryCode: () => null, recoverySaved() {} });
  try {
    const html = (await req(p.url)).text;
    const at = w => { const i = html.indexOf(w); assert.ok(i >= 0, w); return i; };
    assert.ok(at('Loose ends') < at('Alfama') && at('Alfama') < at('Your life') && at('Your life') < at('Fnac') && at('Fnac') < at('Your work') && at('Your work') < at('stand-up to Tuesday'),
      'loose ends, then life, then work');
    assert.match(html, /\/done\/1"/);
    assert.doesNotMatch(html, /\/done\/2"/);
    await req(p.url + '/done/1', { method: 'POST', headers: { origin: new URL(p.url).origin } });
    assert.deepEqual(done, [[1, { done: true }]]);
  } finally { p.close(); }
});

test('the page sets what each agent can see: a preset in one click, categories one by one', async () => {
  const set = [];
  const p = await startProfilePage({ owner: () => 'Maya', setOwner() {}, progress: () => ({ read: 0, total: 0, reading: false, secsPerRecord: null }), lines: () => [],
    change: () => true, recoveryCode: () => null, recoverySaved() {},
    access: { agents: () => [{ id: 'hermes', name: 'Hermes Agent', access: { preset: 'everyday' } }], set: (id, a) => set.push([id, a]) } });
  try {
    const html = (await req(p.url)).text;
    assert.match(html, /What each agent can see/);
    assert.match(html, /value="everyday" checked/);
    const post = body => req(p.url + '/access/hermes', { method: 'POST', headers: { origin: new URL(p.url).origin, 'content-type': 'application/x-www-form-urlencoded' }, body });
    await post('preset=all');
    await post('preset=custom&allow=family&allow=health&allow=nonsense');
    await post('preset=everyday&allow=money'); // boxes left ticked do not count under "everyday records only"
    await req(p.url + '/access/Bad_Id', { method: 'POST', headers: { origin: new URL(p.url).origin }, body: 'preset=all' });
    assert.deepEqual(set, [['hermes', { preset: 'all' }], ['hermes', { preset: 'custom', allow: ['family', 'health'] }], ['hermes', { preset: 'everyday' }]]);
  } finally { p.close(); }
});
