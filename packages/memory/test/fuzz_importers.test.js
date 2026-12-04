// SPDX-FileCopyrightText: 2026 Serge Versillé
// SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Synalla-Commercial

// Hostile and broken input for the importers: every parser must return (or skip the record) without throwing,
// without hanging, and without writing outside its own data. Seeded, so a failure replays: FUZZ_SEED=<n>.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseSession, toStoreItem, cleanUserText } from '../src/import_claude_code.ts';
import { decodeHeader, htmlToText, cleanBody, parseMailDate, mailItem, readMbox, readNotes, wellFormed } from '../src/import_mail.ts';
import { MemoryStore } from '../src/store.ts';
import { randomBytes } from 'node:crypto';

const SEED = Number(process.env.FUZZ_SEED ?? 20261130);
function rng(seed) { let a = seed >>> 0; return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const r = rng(SEED), int = n => Math.floor(r() * n), pick = a => a[int(a.length)];
const PIECES = ['\u0000', '\ud800', '\udfff', '￿', '‮', '\r', '\n', '\r\n', '\t', '<', '>', '&', '&#x110000;', '&#0;', '&amp;', '<script>', '</',
  '<!--', '-->', '<![CDATA[', '=?utf-8?B?', '=?iso-8859-1?Q?', '?=', '=C3=A9', '==', '=\n', 'From ', '>From ', 'Content-Type: multipart/mixed; boundary="b"',
  '--b', '--b--', 'Content-Transfer-Encoding: base64', 'Content-Transfer-Encoding: quoted-printable', 'charset=x-unknown', '{', '}', '[', ']', '"', '\\',
  '\\u0000', '\\ud800', 'null', 'true', '1e999', '-0', 'é', '😀', '́', 'ẞ', 'Ⅻ', '­', ' ', 'a'.repeat(5000), '<'.repeat(3000), '{"a":'.repeat(2000)];
const junk = (n = 60) => Array.from({ length: int(n) }, () => (r() < 0.7 ? pick(PIECES) : String.fromCharCode(int(0x10000)))).join('');
const time = (label, fn) => { const t0 = performance.now(); const v = fn(); const ms = performance.now() - t0; assert.ok(ms < 3000, `${label} took ${Math.round(ms)} ms`); return v; };
const okString = (s, label) => assert.equal(typeof s, 'string', label);
// The store turns broken UTF-16 into U+FFFD for every text it keeps (checked below), so the parsers only need to return strings.

test('mail header, date, HTML and body cleaning: never throw, never hang, well-formed output', () => {
  for (let i = 0; i < 1500; i++) {
    const s = junk(i % 50 === 0 ? 4000 : 80);
    okString(time('decodeHeader', () => decodeHeader(s)), 'decodeHeader');
    okString(time('htmlToText', () => htmlToText(s)), 'htmlToText');
    okString(time('cleanBody', () => cleanBody(s)), 'cleanBody');
    const d = time('parseMailDate', () => parseMailDate(s));
    assert.ok(d === null || (d instanceof Date && !Number.isNaN(d.getTime())), 'parseMailDate gives a valid date or null');
  }
});

test('one mail message: any bytes give an item or a reason, never an exception', () => {
  const heads = ['From: x <a@b.example>', 'Subject: ' + junk(20), 'Date: ' + pick(['Mon, 2 Nov 2026 09:00:00 +0000', junk(10), '', '99 Foo 99999']),
    'Content-Type: ' + pick(['text/plain', 'text/html', 'multipart/alternative; boundary=b', junk(10)]), 'Content-Transfer-Encoding: ' + pick(['base64', 'quoted-printable', '8bit', junk(5)]),
    'X-Gmail-Labels: ' + pick(['Inbox', 'Spam', 'Trash', junk(8)])];
  for (let i = 0; i < 1500; i++) {
    const head = Array.from({ length: int(8) }, () => pick(heads)).join('\n');
    const bin = (r() < 0.9 ? head + '\n\n' : '') + junk(i % 40 === 0 ? 3000 : 120);
    const out = time('mailItem', () => mailItem(bin, 'From x@y ' + junk(5), new Set()));
    if (typeof out === 'string') assert.ok(['spam_trash', 'bad_date', 'empty'].includes(out), out);
    else { okString(out.text ?? '', 'mail text'); okString(out.title ?? '', 'mail title'); }
  }
});

test('Claude Code sessions: broken JSON lines, wrong shapes and huge nesting are skipped, not fatal', () => {
  const line = () => pick([
    junk(40),
    JSON.stringify({ type: pick(['user', 'assistant', 'system', junk(3)]), sessionId: pick(['s1', junk(5), 7, null]), timestamp: pick(['2026-11-20T09:00:00Z', junk(6), 1e20, null]),
      message: pick([{ content: junk(60) }, { content: [{ type: 'text', text: junk(60) }, { type: 'tool_use', input: junk(20) }] }, null, junk(5), { content: { deep: junk(5) } }]) }),
    '{"type":"user","message":{"content":' + '['.repeat(int(3000)) + ']'.repeat(int(3000)) + '}}',
  ]);
  for (let i = 0; i < 600; i++) {
    const jsonl = Array.from({ length: 1 + int(12) }, line).join(pick(['\n', '\r\n', '\n\n']));
    // a file in an unknown shape is refused as a whole on purpose (FormatChangedError: reported, its earlier copy kept)
    let s = null;
    try { s = time('parseSession', () => parseSession(jsonl)); } catch (e) { assert.equal(e.name, 'FormatChangedError', String(e)); }
    if (s) { const item = toStoreItem(s); okString(item.text, 'session text'); assert.ok(Array.isArray(item.chunks)); }
    okString(time('cleanUserText', () => cleanUserText(junk(80))), 'cleanUserText');
  }
});

test('an mbox file and a notes folder full of junk: import what can be read, write nothing outside', () => {
  const root = mkdtempSync(join(tmpdir(), 'synalla-fuzz-'));
  try {
    const mbox = join(root, 'mail.mbox');
    const msgs = Array.from({ length: 120 }, (_, i) => `From m${i}@x Mon Nov  2 09:00:00 2026\n${pick(['From: a@b.example\nSubject: s\nDate: Mon, 2 Nov 2026 09:00:00 +0000\n\n', '', junk(30) + '\n\n'])}${junk(i % 30 === 0 ? 5000 : 200)}\n`);
    writeFileSync(mbox, msgs.join('') + junk(100));
    const stats = { messages: 0, imported: 0, skipped: 0, spamTrash: 0, badDate: 0, empty: 0, truncated: 0 };
    const items = time('readMbox', () => [...readMbox(mbox, stats)]);
    for (const m of items) okString(m.text ?? '', 'mbox item');
    const notes = join(root, 'notes'); mkdirSync(join(notes, 'sub', 'deeper'), { recursive: true });
    for (let i = 0; i < 40; i++) writeFileSync(join(notes, i % 3 ? 'sub' : '', `n${i}${pick(['.md', '.txt', '.MD', '.bin', ''])}`), junk(i % 10 === 0 ? 4000 : 200));
    writeFileSync(join(notes, 'empty.md'), '');
    const before = readdirSync(root).sort();
    const read = time('readNotes', () => readNotes(notes));
    for (const n of read) okString(n.text ?? '', 'note');
    assert.deepEqual(readdirSync(root).sort(), before, 'the importers wrote nothing');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('the store keeps only valid Unicode, whatever an importer hands it', () => {
  const st = MemoryStore.open(':memory:', { key: new Uint8Array(randomBytes(32)), dim: 4 });
  for (let i = 0; i < 300; i++) {
    const t = junk(120);
    st.addItem({ id: `x:${i}`, date: '2026-11-30', source: 'notes', title: junk(10), chunks: [t, junk(40)], text: t });
  }
  for (const c of st.chunks(st.keywordSearch('a', 1000))) assert.equal(c.text, wellFormed(c.text));
  st.close();
});

test('long runs of whitespace or punctuation do not slow chunking or scrubbing (CodeQL polynomial-regex finding)', async () => {
  const { itemChunks } = await import('../src/chunk.ts');
  const { scrub } = await import('../src/scrub.ts');
  for (const c of [' ', '\t', '\n', ',', '-']) {
    const s = 'x' + c.repeat(200000) + '\u0000';
    time('itemChunks', () => itemChunks({ id: 'i', date: '2026-01-01', source: 'mail', title: 't', text: s }));
    time('scrub', () => scrub('password: ' + s));
  }
});
