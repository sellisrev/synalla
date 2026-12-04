// SPDX-FileCopyrightText: 2026 Serge Versillé
// SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Synalla-Commercial

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, appendFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { readCodex, parseCodex, readOpenCode, readPi, parsePi, codexHome, opencodeDbPath, piAgentDir } from '../src/import_sessions.ts';
import { main } from '../src/cli.ts';

const require = createRequire(import.meta.url);
const tmp = () => mkdtempSync(join(tmpdir(), 'sessions-'));
const jsonl = rows => rows.map(r => JSON.stringify(r)).join('\n') + '\n';

test('Codex: typed text and replies from the event stream; injected context, tools and subagents left out', () => {
  const home = tmp(), day = join(home, 'sessions', '2026', '11', '20');
  mkdirSync(day, { recursive: true });
  const ts = '2026-11-20T09:00:00.000Z';
  writeFileSync(join(day, 'rollout-2026-11-20T09-00-00-a.jsonl'), jsonl([
    { timestamp: ts, type: 'session_meta', payload: { id: 'thr-a', timestamp: ts, cwd: 'C:/w', originator: 'codex_cli_rs' } },
    { timestamp: ts, type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '<environment_context>cwd C:/w</environment_context>' }] } },
    { timestamp: ts, type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Our standup moved to 9:15.' }] } },
    { timestamp: ts, type: 'event_msg', payload: { type: 'user_message', message: 'Our standup moved to 9:15.' } },
    { timestamp: ts, type: 'response_item', payload: { type: 'function_call', name: 'shell', arguments: '{"cmd":"ls"}' } },
    { timestamp: ts, type: 'event_msg', payload: { type: 'agent_message', message: 'Noted, 9:15 on Mondays.' } },
    { timestamp: ts, type: 'turn_context', payload: { cwd: 'C:/w' } },
  ]));
  writeFileSync(join(day, 'rollout-2026-11-20T10-00-00-b.jsonl'), jsonl([
    { timestamp: ts, type: 'session_meta', payload: { id: 'thr-b', timestamp: ts, parent_thread_id: 'thr-a', source: { subagent: 'review' } } },
    { timestamp: ts, type: 'event_msg', payload: { type: 'user_message', message: 'review this' } },
  ]));
  const seen = new Map();
  const r = readCodex(home, seen);
  assert.deepEqual(r.failed, []);
  assert.equal(r.items.length, 1);
  const it = r.items[0];
  assert.equal(it.id, 'codex:thr-a');
  assert.equal(it.source, 'codex');
  assert.equal(it.date, ts);
  assert.equal(it.title, 'Our standup moved to 9:15.');
  assert.equal(it.text, 'User: Our standup moved to 9:15.\n\nAssistant: Noted, 9:15 on Mondays.');
  assert.ok(it.chunks.length >= 1);
  assert.equal(readCodex(home, seen).items.length, 0, 'unchanged files are skipped');
  appendFileSync(join(day, 'rollout-2026-11-20T09-00-00-a.jsonl'), jsonl([{ timestamp: ts, type: 'event_msg', payload: { type: 'user_message', message: 'And lunch at 12.' } }]));
  assert.match(readCodex(home, seen).items[0].text, /lunch at 12/);
});

test('Codex: files from before the {type, payload} wrapper, without the event stream', () => {
  const s = parseCodex([
    { id: 'old-1', timestamp: '2025-05-07T17:24:21Z', instructions: null },
    { type: 'message', role: 'user', content: [{ type: 'input_text', text: '<user_instructions>be brief</user_instructions>' }] },
    { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Book the train to Graz.' }] },
    { type: 'reasoning', summary: [] },
    { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Which day?' }] },
  ]);
  assert.equal(s.id, 'old-1');
  assert.deepEqual(s.turns, [{ role: 'user', text: 'Book the train to Graz.' }, { role: 'assistant', text: 'Which day?' }]);
});

test('Codex: an unreadable file is reported, the others are read', () => {
  const home = tmp(), day = join(home, 'archived_sessions');
  mkdirSync(day, { recursive: true });
  writeFileSync(join(day, 'rollout-ok.jsonl'), jsonl([{ timestamp: '2026-01-01T00:00:00Z', type: 'event_msg', payload: { type: 'user_message', message: 'hello there' } }]));
  mkdirSync(join(day, 'rollout-dir.jsonl')); // a directory is not read as a file
  const r = readCodex(home, new Map());
  assert.equal(r.items.length, 1);
  assert.equal(r.items[0].id, 'codex:rollout-ok');
});

function openCodeDb(path) {
  const D = require('better-sqlite3-multiple-ciphers');
  const db = new D(path);
  db.exec(`CREATE TABLE session (id TEXT PRIMARY KEY, project_id TEXT, parent_id TEXT, slug TEXT, directory TEXT, title TEXT NOT NULL, version TEXT, time_created INTEGER NOT NULL, time_updated INTEGER);
    CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT NOT NULL, time_created INTEGER NOT NULL, time_updated INTEGER, data TEXT NOT NULL);
    CREATE TABLE part (id TEXT PRIMARY KEY, message_id TEXT NOT NULL, session_id TEXT NOT NULL, time_created INTEGER NOT NULL, time_updated INTEGER NOT NULL, data TEXT NOT NULL);`);
  return db;
}

test('OpenCode: text parts in order; reasoning, tools, injected text, summaries and subagent sessions left out', () => {
  const dir = tmp(), path = join(dir, 'opencode.db'), db = openCodeDb(path);
  const t = 1795000000000;
  db.prepare('INSERT INTO session (id, parent_id, title, time_created) VALUES (?, ?, ?, ?)').run('ses_1', null, 'Dentist and invoices', t);
  db.prepare('INSERT INTO session (id, parent_id, title, time_created) VALUES (?, ?, ?, ?)').run('ses_2', 'ses_1', 'subagent', t + 5);
  db.prepare('INSERT INTO session (id, parent_id, title, time_created) VALUES (?, ?, ?, ?)').run('ses_3', null, 'New session - 2026-11-20T09:00:00.000Z', t + 9);
  const msg = db.prepare('INSERT INTO message VALUES (?, ?, ?, ?, ?)'), part = db.prepare('INSERT INTO part VALUES (?, ?, ?, ?, ?, ?)');
  msg.run('m1', 'ses_1', t + 1, t + 1, JSON.stringify({ role: 'user', time: {} }));
  part.run('p1', 'm1', 'ses_1', t + 1, t + 1, JSON.stringify({ type: 'text', text: 'My dentist is on 14 Dec at 10:30.' }));
  part.run('p2', 'm1', 'ses_1', t + 1, t + 1, JSON.stringify({ type: 'text', text: '<file>secret.txt contents</file>', synthetic: true }));
  msg.run('m2', 'ses_1', t + 2, t + 2, JSON.stringify({ role: 'assistant', time: {} }));
  part.run('p3', 'm2', 'ses_1', t + 2, t + 2, JSON.stringify({ type: 'reasoning', text: 'thinking...' }));
  part.run('p4', 'm2', 'ses_1', t + 2, t + 2, JSON.stringify({ type: 'tool', tool: 'bash', callID: 'c', state: {} }));
  part.run('p5', 'm2', 'ses_1', t + 2, t + 2, JSON.stringify({ type: 'text', text: 'Noted.' }));
  msg.run('m3', 'ses_1', t + 3, t + 3, JSON.stringify({ role: 'assistant', summary: true, time: {} }));
  part.run('p6', 'm3', 'ses_1', t + 3, t + 3, JSON.stringify({ type: 'text', text: 'Summary of the conversation so far' }));
  msg.run('m4', 'ses_2', t + 6, t + 6, JSON.stringify({ role: 'user', time: {} }));
  part.run('p7', 'm4', 'ses_2', t + 6, t + 6, JSON.stringify({ type: 'text', text: 'subagent task' }));
  msg.run('m5', 'ses_3', t + 10, t + 10, JSON.stringify({ role: 'user', time: {} }));
  part.run('p8', 'm5', 'ses_3', t + 10, t + 10, JSON.stringify({ type: 'text', text: 'Pick up the parcel at the post office.' }));
  db.close();
  const seen = new Map();
  const r = readOpenCode(path, seen);
  assert.deepEqual(r.failed, []);
  assert.deepEqual(r.items.map(i => i.id), ['opencode:ses_1', 'opencode:ses_3']);
  assert.equal(r.items[0].text, 'User: My dentist is on 14 Dec at 10:30.\n\nAssistant: Noted.');
  assert.equal(r.items[0].title, 'Dentist and invoices');
  assert.equal(r.items[0].date, new Date(t).toISOString());
  assert.equal(r.items[1].title, 'Pick up the parcel at the post office.', 'a default title gives way to the first line');
  assert.equal(readOpenCode(path, seen).items.length, 0, 'unchanged sessions are skipped');
  assert.equal(readOpenCode(join(dir, 'none.db'), new Map()).items.length, 0);
});

test('OpenCode: a changed format names the missing column', () => {
  const dir = tmp(), path = join(dir, 'opencode.db');
  const D = require('better-sqlite3-multiple-ciphers');
  const db = new D(path);
  db.exec('CREATE TABLE session (id TEXT); CREATE TABLE message (id TEXT); CREATE TABLE part (id TEXT);');
  db.close();
  assert.throws(() => readOpenCode(path, new Map()), /no column session\.parent_id/);
});

test('pi: the branch that ends at the last entry; abandoned branches and tool results left out', () => {
  const rows = [
    { type: 'session', version: 3, id: 'pi-1', timestamp: '2026-11-21T08:00:00.000Z', cwd: '/w' },
    { type: 'model_change', id: 'e0', parentId: null, timestamp: 't', provider: 'x', modelId: 'y' },
    { type: 'message', id: 'e1', parentId: 'e0', timestamp: 't', message: { role: 'user', content: 'Plan the trip to Linz.' } },
    { type: 'message', id: 'e2', parentId: 'e1', timestamp: 't', message: { role: 'assistant', content: [{ type: 'thinking', thinking: 'hmm' }, { type: 'text', text: 'By train on Friday?' }, { type: 'toolCall', id: 'c', name: 'bash', arguments: {} }] } },
    { type: 'message', id: 'e3', parentId: 'e2', timestamp: 't', message: { role: 'toolResult', toolCallId: 'c', content: [{ type: 'text', text: 'tool output' }] } },
    { type: 'message', id: 'e4', parentId: 'e2', timestamp: 't', message: { role: 'user', content: [{ type: 'text', text: 'No, by car.' }] } }, // abandoned branch
    { type: 'message', id: 'e5', parentId: 'e2', timestamp: 't', message: { role: 'user', content: [{ type: 'text', text: 'Yes, the 8:10 train.' }] } },
    { type: 'session_info', id: 'e6', parentId: 'e5', timestamp: 't', name: 'Linz trip' },
  ];
  const s = parsePi(rows);
  assert.equal(s.id, 'pi-1');
  assert.equal(s.name, 'Linz trip');
  assert.deepEqual(s.turns, [{ role: 'user', text: 'Plan the trip to Linz.' }, { role: 'assistant', text: 'By train on Friday?' }, { role: 'user', text: 'Yes, the 8:10 train.' }]);
  const dir = tmp(), sess = join(dir, 'sessions', '--w--');
  mkdirSync(sess, { recursive: true });
  writeFileSync(join(sess, '2026-11-21T08-00-00-000Z_pi-1.jsonl'), jsonl(rows));
  const seen = new Map(), r = readPi(dir, seen);
  assert.equal(r.items.length, 1);
  assert.equal(r.items[0].id, 'pi:pi-1');
  assert.equal(r.items[0].title, 'Linz trip');
  assert.equal(readPi(dir, seen).items.length, 0);
});

test('default places and their overrides', () => {
  assert.equal(codexHome({ CODEX_HOME: '/c' }), '/c');
  assert.equal(opencodeDbPath({ XDG_DATA_HOME: '/d' }), join('/d', 'opencode', 'opencode.db'));
  assert.equal(piAgentDir({ PI_CODING_AGENT_DIR: '/p' }), '/p');
});

test('import reads Codex, OpenCode and pi only where the Env names them', async () => {
  const root = tmp(), home = join(root, 'home');
  const piDir = join(root, 'pi'), sess = join(piDir, 'sessions', '--w--');
  mkdirSync(sess, { recursive: true });
  writeFileSync(join(sess, 's.jsonl'), jsonl([{ type: 'session', id: 'p9', timestamp: '2026-11-21T08:00:00Z' },
    { type: 'message', id: 'a', parentId: null, message: { role: 'user', content: 'The bike service is due in March.' } }]));
  const o = [], e = { home, keychain: { kind: 't', m: new Map(), get(k) { return this.m.get(k) ?? null; }, set(k, v) { this.m.set(k, v); }, delete(k) { this.m.delete(k); } },
    out: s => o.push(s), err: s => o.push(s), readStdin: async () => '', now: () => new Date('2026-11-30T10:00:00Z'),
    claudeProjects: join(root, 'claude'), hermesDb: join(root, 'none.db'), openclawDir: join(root, 'no-oc'), piDir };
  assert.equal(await main(['init', '--no-embed'], e), 0);
  assert.equal(await main(['import'], e), 0);
  const text = o.join('');
  assert.match(text, /pi: 1 session\(s\) imported/);
  assert.doesNotMatch(text, /Codex|OpenCode/, 'not named in the Env, so not read');
  o.length = 0;
  assert.equal(await main(['recall', 'bike service'], e), 0);
  assert.match(o.join(''), /March/);
});
