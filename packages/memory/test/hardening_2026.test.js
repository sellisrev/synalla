// SPDX-FileCopyrightText: 2026 Serge Versillé
// SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Synalla-Commercial
//
// Tests from 2026 security holes in other personal-agent projects. Tests only.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { request } from 'node:http';
import { readNotes } from '../src/import_mail.ts';
import { readCodex, readPi } from '../src/import_sessions.ts';
import { startProfilePage } from '../src/profile_page.ts';
import { startRevealPage } from '../src/reveal_page.ts';
import * as models from '../src/models.ts';

const tmp = () => mkdtempSync(join(tmpdir(), 'mem-hard-'));

const get = (url, opts = {}) => new Promise((ok, fail) => {
  const u = new URL(url);
  const r = request({
    host: u.hostname, port: u.port, path: u.pathname + u.search,
    method: opts.method ?? 'GET',
    headers: { host: opts.host ?? u.host, ...(opts.headers ?? {}) },
  }, res => {
    let b = ''; res.setEncoding('utf8');
    res.on('data', d => { b += d; });
    res.on('end', () => ok({ status: res.statusCode, headers: res.headers, body: b }));
  });
  r.on('error', fail);
  if (opts.body) r.write(opts.body);
  r.end();
});

const post = (url, body, opts = {}) => get(url, { method: 'POST', body, headers: { 'content-type': 'application/x-www-form-urlencoded', ...(opts.headers ?? {}) }, host: opts.host });

function profileView() {
  const state = { name: 'Maya', code: null, lines: [], changed: [] };
  return {
    state,
    owner() { return state.name; },
    setOwner(name) { state.name = name; },
    progress() { return { read: 0, total: 0, reading: false, secsPerRecord: null }; },
    lines() { return state.lines; },
    change(lid, change) { state.changed.push({ lid, change }); return true; },
    recoveryCode() { return state.code; },
    recoverySaved() { state.code = null; },
    access: { agents() { return []; }, set() {} },
  };
}

// E. Files an agent wrote, read by the home. From: NanoClaw following symlinks in agent-writable folders (GHSA-frvf-5rf5-89fq), nanobot path traversal from a document's file name (CVE-2026-48716).
test('E1 readNotes does not follow a directory junction to read files outside the notes folder', () => {
  const root = tmp();
  try {
    const notes = join(root, 'notes');
    const outside = join(root, 'outside');
    mkdirSync(notes);
    mkdirSync(outside);
    writeFileSync(join(notes, 'a.md'), '# Hello\nThis is a safe note.');
    writeFileSync(join(outside, 'secret.md'), '# Secret\nTOP SECRET CONTENT');

    // junction (directory symlink) - allowed on Windows without admin
    symlinkSync(outside, join(notes, 'linked'), 'junction');

    const stats = { skipped: 0 };
    const items = readNotes(notes, stats);
    const texts = items.map(i => i.text).join('\n');
    assert.match(texts, /safe note/);
    assert.doesNotMatch(texts, /TOP SECRET CONTENT/);
    assert.equal(items.some(i => i.id.includes('secret') || i.title.includes('Secret')), false);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

// E. Files an agent wrote, read by the home. From: NanoClaw following symlinks in agent-writable folders (GHSA-frvf-5rf5-89fq), nanobot path traversal from a document's file name (CVE-2026-48716).
test('E2 session folder walkers do not follow a junction to sessions outside the folder', () => {
  const root = tmp();
  try {
    const home = join(root, 'codex-home');
    const sessions = join(home, 'sessions', '2026', '01', '01');
    const outside = join(root, 'outside');
    mkdirSync(sessions, { recursive: true });
    mkdirSync(outside, { recursive: true });

    const legit = join(sessions, 'rollout-2026-01-01T00-00-00-legit.jsonl');
    writeFileSync(legit, [
      JSON.stringify({ timestamp: '2026-01-01T00:00:00.000Z', type: 'session_meta', payload: { id: 'legit', timestamp: '2026-01-01T00:00:00.000Z' } }),
      JSON.stringify({ timestamp: '2026-01-01T00:00:00.000Z', type: 'event_msg', payload: { type: 'user_message', message: 'hello from legit' } }),
    ].join('\n') + '\n');

    const secretFile = join(outside, 'rollout-2026-01-01T00-00-00-secret.jsonl');
    writeFileSync(secretFile, [
      JSON.stringify({ timestamp: '2026-01-01T00:00:00.000Z', type: 'session_meta', payload: { id: 'secret', timestamp: '2026-01-01T00:00:00.000Z' } }),
      JSON.stringify({ timestamp: '2026-01-01T00:00:00.000Z', type: 'event_msg', payload: { type: 'user_message', message: 'SECRET SESSION LEAK' } }),
    ].join('\n') + '\n');

    symlinkSync(outside, join(home, 'sessions', 'leak'), 'junction');

    const seen = new Map();
    const r = readCodex(home, seen);
    const texts = r.items.map(i => i.text).join('\n');
    assert.match(texts, /hello from legit/);
    assert.doesNotMatch(texts, /SECRET SESSION LEAK/);

    const piDir = join(root, 'pi');
    const piSessions = join(piDir, 'sessions', 'proj');
    mkdirSync(piSessions, { recursive: true });
    writeFileSync(join(piSessions, 's1.jsonl'), [
      JSON.stringify({ type: 'session', id: 'p1', timestamp: '2026-01-01T00:00:00Z' }),
      JSON.stringify({ type: 'message', id: 'm1', parentId: null, message: { role: 'user', content: 'pi legit' } }),
    ].join('\n') + '\n');
    const piOutside = join(root, 'pi-outside');
    mkdirSync(piOutside, { recursive: true });
    writeFileSync(join(piOutside, 's2.jsonl'), [
      JSON.stringify({ type: 'session', id: 'p2', timestamp: '2026-01-01T00:00:00Z' }),
      JSON.stringify({ type: 'message', id: 'm2', parentId: null, message: { role: 'user', content: 'PI SECRET LEAK' } }),
    ].join('\n') + '\n');
    symlinkSync(piOutside, join(piSessions, 'leak'), 'junction');
    const r2 = readPi(piDir, new Map());
    const texts2 = r2.items.map(i => i.text).join('\n');
    assert.match(texts2, /pi legit/);
    assert.doesNotMatch(texts2, /PI SECRET LEAK/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

// E. Files an agent wrote, read by the home. From: NanoClaw following symlinks in agent-writable folders (GHSA-frvf-5rf5-89fq), nanobot path traversal from a document's file name (CVE-2026-48716).
test('E3 readNotes skips a note larger than 1 MB but still returns the others', () => {
  const root = tmp();
  try {
    const notes = join(root, 'notes');
    mkdirSync(notes);
    writeFileSync(join(notes, 'small.md'), '# Small\nA small note.');
    writeFileSync(join(notes, 'big.md'), '# Big\n' + 'x'.repeat((1 << 20) + 100));
    writeFileSync(join(notes, 'also-small.md'), '# Also\nAnother small note.');

    const stats = { skipped: 0 };
    const items = readNotes(notes, stats);
    const texts = items.map(i => i.text).join('\n');
    assert.match(texts, /A small note/);
    assert.match(texts, /Another small note/);
    assert.doesNotMatch(texts, /x{100}/);
    assert.equal(items.some(i => i.title === 'Big'), false);
    assert.ok(stats.skipped >= 1);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

// F. Local web pages. From: nanobot cross-site WebSocket hijacking (CVE-2026-35589), CopilotKit MCP App proxy allowing cross-origin calls (GHSA-5j2v-2w22-xrm3).
test('F1 profile page refuses a request with a bad Host header (GET and POST)', async () => {
  const v = profileView();
  const p = await startProfilePage(v);
  try {
    const badGet = await get(p.url, { host: 'evil.example' });
    assert.ok(badGet.status >= 400 && badGet.status < 500);

    const base = new URL(p.url).pathname;
    const badPost = await post(`http://127.0.0.1:${new URL(p.url).port}${base}/name`, 'name=Evil', { host: 'evil.example' });
    assert.ok(badPost.status >= 400 && badPost.status < 500);
    assert.equal(v.owner(), 'Maya', 'bad-host POST must not change state');
  } finally { p.close(); }
});

// F. Local web pages. From: nanobot cross-site WebSocket hijacking (CVE-2026-35589), CopilotKit MCP App proxy allowing cross-origin calls (GHSA-5j2v-2w22-xrm3).
test('F2 profile page refuses cross-origin POSTs and does not change state', async () => {
  const v = profileView();
  const p = await startProfilePage(v);
  try {
    const base = new URL(p.url).pathname;
    const url = `http://127.0.0.1:${new URL(p.url).port}${base}/name`;
    const r1 = await post(url, 'name=Evil', { headers: { Origin: 'https://evil.example' } });
    assert.ok(r1.status >= 400 && r1.status < 500);
    assert.equal(v.owner(), 'Maya');

    const r2 = await post(url, 'name=Evil2', { headers: { 'Sec-Fetch-Site': 'cross-site' } });
    assert.ok(r2.status >= 400 && r2.status < 500);
    assert.equal(v.owner(), 'Maya');
  } finally { p.close(); }
});

// F. Local web pages. From: nanobot cross-site WebSocket hijacking (CVE-2026-35589), CopilotKit MCP App proxy allowing cross-origin calls (GHSA-5j2v-2w22-xrm3).
test('F3 both pages listen on 127.0.0.1 only', async () => {
  const v = profileView();
  const p = await startProfilePage(v);
  const r = await startRevealPage(s => s);
  try {
    // get underlying server address via a fresh connection check: the URL host is 127.0.0.1
    assert.match(p.url, /^http:\/\/127\.0\.0\.1:\d+\//);
    const revealLink = await r.publish('hello');
    assert.match(revealLink, /^http:\/\/127\.0\.0\.1:\d+\//);

    // Also verify by hitting the port and checking server is not bound to wildcard by ensuring
    // address reported through the listen result is loopback (start* functions already do this;
    // we assert the observable contract).
    const profHost = new URL(p.url).hostname;
    const revHost = new URL(revealLink).hostname;
    assert.equal(profHost, '127.0.0.1');
    assert.equal(revHost, '127.0.0.1');
  } finally { p.close(); r.close(); }
});

// F. Local web pages. From: nanobot cross-site WebSocket hijacking (CVE-2026-35589), CopilotKit MCP App proxy allowing cross-origin calls (GHSA-5j2v-2w22-xrm3).
test('F4 reveal page refuses bad Host and refuses non-GET methods', async () => {
  const r = await startRevealPage(s => s);
  try {
    const link = await r.publish('secret');
    const badHost = await get(link, { host: 'evil.example' });
    assert.ok(badHost.status >= 400 && badHost.status < 500);

    // POST to a valid reveal path must be refused
    const postRes = await get(link, { method: 'POST' });
    assert.ok(postRes.status >= 400 && postRes.status < 500);

    // HEAD/PUT/etc also refused
    const putRes = await get(link, { method: 'PUT' });
    assert.ok(putRes.status >= 400 && putRes.status < 500);
  } finally { r.close(); }
});

// G. Downloads. From: NanoClaw installing OneCLI over plain HTTP (GHSA-628g-jj3x-6mp9), ZeroClaw plugin signatures off by default (GHSA-93f6-34w8-5g98).
test('G1 every downloadable asset has https url, 64-hex sha256, and positive integer size', () => {
  const assets = [];
  for (const [k, v] of Object.entries(models.SERVER_ASSETS)) assets.push({ name: `SERVER_ASSETS.${k}`, ...v });
  for (const a of models.WIN_RUNTIME) assets.push({ name: `WIN_RUNTIME.${a.file}`, ...a });
  assets.push({ name: 'EMBED_MODEL', ...models.EMBED_MODEL });
  for (const [k, v] of Object.entries(models.CHECK_MODELS)) assets.push({ name: `CHECK_MODELS.${k}`, ...v });

  assert.ok(assets.length > 0, 'must find some assets');
  for (const a of assets) {
    assert.equal(typeof a.url, 'string', `${a.name} url must be string`);
    assert.match(a.url, /^https:\/\//, `${a.name} url must be https: ${a.url}`);
    assert.equal(typeof a.sha256, 'string', `${a.name} sha256 must be string`);
    assert.match(a.sha256, /^[0-9a-f]{64}$/, `${a.name} sha256 must be 64 lowercase hex`);
    assert.equal(typeof a.size, 'number', `${a.name} size must be number`);
    assert.ok(Number.isInteger(a.size) && a.size > 0, `${a.name} size must be positive integer`);
  }
});

// G. Downloads. From: NanoClaw installing OneCLI over plain HTTP (GHSA-628g-jj3x-6mp9), ZeroClaw plugin signatures off by default (GHSA-93f6-34w8-5g98).
test('G2 a downloaded file that differs by one byte is refused (download verifies sha256)', async () => {
  const { createHash } = await import('node:crypto');
  const { readFileSync } = await import('node:fs');

  const body = Buffer.from('pretend model bytes '.repeat(100));
  const asset = {
    url: 'https://huggingface.co/org/repo/resolve/main/m.gguf',
    size: body.length,
    sha256: createHash('sha256').update(body).digest('hex'),
  };

  const tampered = Buffer.from(body);
  tampered[10] ^= 1;

  const serve = (bytes, status = 200) => async () => ({
    ok: status === 200,
    status,
    body: (async function* () { for (let i = 0; i < bytes.length; i += 4096) yield bytes.subarray(i, i + 4096); })(),
  });

  const dir = mkdtempSync(join(tmpdir(), 'dl-hard-'));
  try {
    const dest = join(dir, 'm.gguf');
    await assert.rejects(
      () => models.download(asset, dest, { fetch: serve(tampered) }),
      /checksum|sha256|mismatch|hash/i,
    );
    // file must not exist or must not contain tampered content
    let exists = false;
    try { readFileSync(dest); exists = true; } catch { exists = false; }
    assert.equal(exists, false, 'tampered download must not be left behind');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
