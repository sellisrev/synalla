// SPDX-FileCopyrightText: 2026 Serge Versillé
// SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Synalla-Commercial

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { request } from 'node:http';
import { MemoryStore } from '../src/store.ts';
import { McpServer, INSTRUCTIONS } from '../src/mcp.ts';
import { startRevealPage } from '../src/reveal_page.ts';

const open = () => MemoryStore.open(':memory:', { key: new Uint8Array(randomBytes(32)), dim: 4 });
// A raw GET, so the test can send any Host header (fetch would set its own).
const get = (url, host) => new Promise((ok, fail) => {
  const u = new URL(url);
  const r = request({ host: u.hostname, port: u.port, path: u.pathname, method: 'GET', headers: { host: host ?? u.host } }, res => {
    let b = ''; res.setEncoding('utf8'); res.on('data', d => { b += d; }); res.on('end', () => ok({ status: res.statusCode, headers: res.headers, body: b }));
  });
  r.on('error', fail); r.end();
});
const call = async (srv, name, args) => (await srv.handle({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } })).result;

test('show_to_owner: the server opens the page itself, the agent gets no link, only stand-ins it was given are shown, once', async () => {
  const store = open();
  const opened = [];
  const srv = new McpServer(store, { revealPage: () => startRevealPage(t => store.reveal(t)), openUrl: u => opened.push(u) });
  try {
    store.addItem({ id: 'n1', date: '2026-11-20', source: 'notes', title: 'Rent', text: 'Rent to DE89 3704 0044 0532 0130 00 <b>monthly</b>',
      chunks: ['Rent to DE89 3704 0044 0532 0130 00 <b>monthly</b>'] });
    store.addItem({ id: 'n2', date: '2026-11-21', source: 'notes', title: 'Savings', text: 'Savings at FR76 3000 6000 0112 3456 7890 189',
      chunks: ['Savings at FR76 3000 6000 0112 3456 7890 189'] });
    const rec = (await call(srv, 'recall', { question: 'where does the rent go' })).structuredContent;
    const passage = rec.passages.find(p => /Rent/.test(p.text)).text;
    assert.match(passage, /Rent to ⟦IBAN 1⟧/);
    assert.equal(JSON.stringify(rec).includes('⟦IBAN 2⟧'), false, 'the savings record was not given to this session');
    // the agent asks for both, though it was only given ⟦IBAN 1⟧ (an agent guessing stand-in numbers)
    const r = (await call(srv, 'show_to_owner', { text: `Your rent goes to ⟦IBAN 1⟧, savings ⟦IBAN 2⟧. ${passage}` })).structuredContent;
    assert.equal('link' in r, false);
    assert.doesNotMatch(JSON.stringify(r), /DE89|FR76|127\.0\.0\.1/);
    assert.deepEqual([r.shown, r.revealed, r.withheld], [true, 1, 1]);
    assert.equal(opened.length, 1);
    assert.match(opened[0], /^http:\/\/127\.0\.0\.1:\d+\/r\/[0-9a-f]{32}$/);
    // a page asked for under another host name (DNS rebinding) or with a wrong code shows nothing, and does not burn it
    assert.equal((await get(opened[0], 'evil.example:80')).status, 404);
    assert.equal((await get(opened[0].replace(/[0-9a-f]{32}$/, '0'.repeat(32)))).status, 404);
    const page = await get(opened[0]);
    assert.equal(page.status, 200);
    assert.match(page.body, /<mark title="⟦IBAN 1⟧">DE89 3704 0044 0532 0130 00<\/mark>/);
    assert.doesNotMatch(page.body, /FR76/);
    assert.match(page.body, /savings ⟦IBAN 2⟧/);
    assert.match(page.body, /1 stand-in not shown/);
    assert.match(page.body, /Never paste them into a chat/);
    assert.match(page.body, /&lt;b&gt;monthly/); // text is escaped, never rendered as markup
    assert.equal(page.headers['cache-control'], 'no-store');
    assert.match(page.headers['content-security-policy'], /default-src 'none'/);
    // one opening only
    assert.equal((await get(opened[0])).status, 404);
  } finally { await srv.close(); store.close(); }
});

test('links expire after an hour', async () => {
  let t = 0;
  const page = await startRevealPage(s => s, { now: () => t });
  try {
    assert.equal((await get(await page.publish('hello'))).status, 200);
    const link = await page.publish('hello again');
    t += 61 * 60 * 1000;
    assert.equal((await get(link)).status, 404);
  } finally { page.close(); }
});

test('recall finds a real value the owner types under its stand-in (owner CLI only), and the instructions explain stand-ins', async () => {
  const store = open();
  const srv = new McpServer(store, { guard: false }), agent = new McpServer(store);
  try {
    store.addItem({ id: 'c', date: '2026-11-20', source: 'notes', title: 'Card', text: 'The shared Visa 4539 1488 0343 6467 is for groceries',
      chunks: ['The shared Visa 4539 1488 0343 6467 is for groceries'] });
    const rec = (await call(srv, 'recall', { question: 'what is 4539 1488 0343 6467 for' })).structuredContent;
    assert.match(rec.passages[0]?.text ?? '', /Visa ⟦card number 1⟧ is for groceries/);
    // an agent's question is not swapped: a right guess must not change what it gets back (security review, 30 Nov 2026)
    const right = (await call(agent, 'recall', { question: '4539 1488 0343 6467' })).structuredContent;
    const wrong = (await call(agent, 'recall', { question: '4539 1488 0343 6468' })).structuredContent;
    assert.equal(right.passages.length, wrong.passages.length);
    assert.match(INSTRUCTIONS, /show_to_owner/);
    assert.match(INSTRUCTIONS, /never guess or reconstruct a value/);
    const noPage = await call(srv, 'show_to_owner', { text: 'x' });
    assert.equal(noPage.isError, true);
  } finally { await srv.close(); store.close(); }
});

test('export --plain writes stand-ins; with --reveal, the real values (a folder on this computer only)', async () => {
  const { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { main } = await import('../src/cli.ts');
  const root = mkdtempSync(join(tmpdir(), 'synalla-export-'));
  try {
    const notes = join(root, 'notes'); mkdirSync(notes);
    writeFileSync(join(notes, 'rent.md'), '# Rent\nRent goes to DE89 3704 0044 0532 0130 00 from January.');
    const e = { home: join(root, 'home'), keychain: (() => { const m = new Map(); return { kind: 't', get: n => m.get(n) ?? null, set: (n, v) => m.set(n, v), delete: n => m.delete(n) }; })(),
      out: s => e.o.push(s), err: s => e.r.push(s), o: [], r: [], readStdin: async () => '', now: () => new Date('2026-11-28T10:00:00Z'), openclawDir: join(root, 'oc') };
    assert.equal(await main(['init', '--no-embed'], e), 0);
    assert.equal(await main(['import-notes', notes], e), 0);
    const all = dir => { const out = []; const walk = d => { for (const f of readdirSync(d, { withFileTypes: true })) f.isDirectory() ? walk(join(d, f.name)) : f.name.endsWith('.md') && f.name !== 'README.md' && out.push(readFileSync(join(d, f.name), 'utf8')); }; walk(dir); return out.join('\n'); };
    assert.equal(await main(['export', '--plain', join(root, 'a')], e), 0);
    assert.match(all(join(root, 'a')), /Rent goes to ⟦IBAN 1⟧/);
    assert.match(e.o.join(''), /add --reveal for the real values/);
    assert.equal(await main(['export', '--plain', join(root, 'b'), '--reveal'], e), 0);
    assert.match(all(join(root, 'b')), /Rent goes to DE89 3704 0044 0532 0130 00/);
    assert.doesNotMatch(all(join(root, 'b')), /⟦IBAN/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
