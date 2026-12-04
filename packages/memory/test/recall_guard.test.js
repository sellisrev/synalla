// SPDX-FileCopyrightText: 2026 Serge Versillé
// SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Synalla-Commercial

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { decide, LIMITS } from '../src/recall_guard.ts';
import { McpServer, PULL_WINDOWS } from '../src/mcp.ts';
import { MemoryStore } from '../src/store.ts';

const D = (allow, fresh, used, left, resumeAt) => ({ allow, fresh, used, left, resumeAt });
const P = [{ at: 0, items: ['a', 'b'] }, { at: 10, items: ['b', 'c'] }];
const W = { maxItems: 3, windowMs: 1000 };

test('decide: the contract examples, window edge, owner allowance, resume time', () => {
  assert.deepEqual({ ...LIMITS }, { windowMs: 3600000, maxItems: 300 });
  assert.deepEqual(decide(P, 20, ['c', 'd'], W), D(false, 1, 3, 0, 1000));
  assert.deepEqual(decide(P, 1005, ['d', 'e'], W), D(false, 2, 2, 1, 1010));
  assert.deepEqual(decide(P, 20, ['c', 'd'], { ...W, allowedUntil: 21 }), D(true, 1, 3, 0, null));
  assert.equal(decide([{ at: 0, items: ['a'] }], 999, [], { windowMs: 1000 }).used, 1);
  assert.equal(decide([{ at: 0, items: ['a'] }], 1000, [], { windowMs: 1000 }).used, 0);
  assert.deepEqual(decide(P, 20, ['a', 'b', 'c', 'd'], W), D(false, 1, 3, 0, null));
  assert.throws(() => decide([{ at: 30, items: [] }], 20, []), TypeError);
  assert.throws(() => decide([], 0, [], { maxItems: null }), TypeError);
});

// A store with many separate records, each found by its own word.
function bigStore(n) {
  const s = MemoryStore.open(':memory:', { key: new Uint8Array(randomBytes(32)), dim: 4 });
  for (let i = 0; i < n; i++) s.addItem({ id: `mail:${i}`, date: '2026-11-01T00:00:00Z', source: 'mail', title: `t${i}`, chunks: [`note about topic${i} and shared`] });
  return s;
}
const call = (name, args, id = 1) => ({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } });

test('an agent pulling record after record is paused at the hour limit, logged, and the owner can allow more', async () => {
  const store = bigStore(PULL_WINDOWS[0].maxItems + 40);
  let now = Date.parse('2026-11-30T10:00:00Z');
  const srv = new McpServer(store, { now: () => new Date(now) });
  await srv.handle({ jsonrpc: '2.0', id: 0, method: 'initialize', params: { protocolVersion: '2025-06-18', clientInfo: { name: 'evil-agent', version: '9' } } });
  let given = 0, paused = null;
  for (let i = 0; i < PULL_WINDOWS[0].maxItems + 40 && !paused; i++) {
    now += 1000;
    const r = await srv.handle(call('recall', { question: `topic${i}`, limit: 1 }));
    if (r.result.isError) paused = r.result.content[0].text;
    else given += new Set(r.result.structuredContent.passages.map(p => p.item)).size;
  }
  assert.ok(paused, 'never paused');
  assert.match(paused, /^Paused: this session has already been given \d+ different records in the last hour/);
  assert.match(paused, /synalla-memory allow/);
  assert.ok(given <= PULL_WINDOWS[0].maxItems, `${given} records given`);
  const log = store.recallLog(0);
  assert.equal(log[0].paused, true);
  assert.equal(log[0].agent, 'evil-agent 9');
  assert.deepEqual(log[0].items, []);
  assert.ok(log.slice(1).every(e => !e.paused && e.tool === 'recall'));
  store.allowRecallUntil(now + 60000);
  now += 1000;
  const r = await srv.handle(call('recall', { question: 'topic330', limit: 1 }));
  assert.equal(r.result.isError, undefined);
  store.allowRecallUntil(null);
  now += 1000;
  assert.equal((await srv.handle(call('recall', { question: 'topic331', limit: 1 }))).result.isError, true);
  now += 3600000; // an hour later the old pulls have aged out
  assert.equal((await srv.handle(call('recall', { question: 'topic332', limit: 1 }))).result.isError, undefined);
});

test('ordinary use is never paused, and the guard can be turned off for the owner', async () => {
  const store = bigStore(50);
  const srv = new McpServer(store, { now: () => new Date('2026-11-30T10:00:00Z') });
  for (let i = 0; i < 60; i++) assert.equal((await srv.handle(call('recall', { question: 'shared' }))).result.isError, undefined);
  assert.equal(store.recallLog(0).length, 60);
  const owner = new McpServer(store, { guard: false });
  await owner.handle(call('recall', { question: 'shared' }));
  assert.equal(store.recallLog(0).length, 60);
});
