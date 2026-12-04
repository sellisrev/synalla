// SPDX-FileCopyrightText: 2026 Serge Versillé
// SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Synalla-Commercial

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { categoriesOf, blockedFor, defaultAccess, allowed, familyNames } from '../src/sensitivity.ts';
import { McpServer } from '../src/mcp.ts';
import { MemoryStore } from '../src/store.ts';
import { accessOf, agentsForPage } from '../src/cli.ts';

const NOW = () => new Date('2026-12-01T10:00:00.000Z');
const call = (name, args, id = 1) => ({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } });

test('categories: health, money, family and the others, in English, German and French; everyday text has none', () => {
  assert.deepEqual(categoriesOf('Blood test results came back, the cardiologist wants a follow-up'), ['health']);
  assert.deepEqual(categoriesOf('Termin beim Hausarzt am Dienstag'), ['health']);
  assert.deepEqual(categoriesOf('rendez-vous chez le médecin'), ['health']);
  assert.deepEqual(categoriesOf('The mortgage payment is due on the 5th'), ['money']);
  assert.deepEqual(categoriesOf('Picking up my daughter from school'), ['family']);
  assert.deepEqual(categoriesOf('Meeting my lawyer about the visa'), ['legal']);
  assert.deepEqual(categoriesOf('The release branch needs a rebase before Friday'), []);
  assert.deepEqual(categoriesOf('Looking for buckwheat flour near Graz'), []);
  // word edges: "son" in "person" and "rent" in "current" are not family or money
  assert.deepEqual(categoriesOf('The current person in charge'), []);
});

test('presets: everything, everyday only, custom; defaults by agent', () => {
  assert.equal(blockedFor({ preset: 'all' }).size, 0);
  assert.equal(blockedFor({ preset: 'everyday' }).size, 6);
  assert.deepEqual([...blockedFor({ preset: 'custom', allow: ['family', 'health', 'bogus'] })].sort(), ['beliefs', 'intimate', 'legal', 'money']);
  assert.equal(defaultAccess('claude-code').preset, 'all');
  assert.equal(defaultAccess('hermes').preset, 'everyday');
  assert.equal(defaultAccess('openclaw').preset, 'everyday');
  assert.equal(defaultAccess(undefined).preset, 'everyday');
  assert.equal(accessOf({ agentAccess: { hermes: { preset: 'all' } } }, 'hermes').preset, 'all');
  const fam = blockedFor({ preset: 'custom', allow: ['family', 'health'] });
  assert.ok(allowed('my son has a doctor appointment', fam));
  assert.ok(!allowed('my son needs money for the rent', fam));
});

test('the memory server keeps blocked categories from an agent, and says something was held back', async () => {
  const st = MemoryStore.open(':memory:', { key: new Uint8Array(randomBytes(32)), dim: 4 });
  const owner = new McpServer(st, { now: NOW, guard: false });
  for (const text of ['Oven repair: the oven technician comes Thursday', 'Oven note: the cardiologist said no salt, so I bake my own bread in the oven',
    'Oven budget: the mortgage payment leaves 200 euros for a new oven'])
    await owner.handle(call('remember', { text, title: text.slice(0, 12) }));
  const ask = async s => (await s.handle(call('recall', { question: 'oven' }))).result.structuredContent;
  const all = await ask(new McpServer(st, { now: NOW, blocked: blockedFor({ preset: 'all' }) }));
  assert.equal(all.passages.length, 3);
  assert.equal(all.held_back, undefined);
  const everyday = await ask(new McpServer(st, { now: NOW, blocked: blockedFor({ preset: 'everyday' }) }));
  assert.deepEqual(everyday.passages.map(p => p.text.includes('technician')), [true]);
  assert.match(everyday.held_back, /left out/);
  const health = await ask(new McpServer(st, { now: NOW, blocked: blockedFor({ preset: 'custom', allow: ['health'] }) }));
  assert.equal(health.passages.length, 2);
  assert.ok(!health.passages.some(p => p.text.includes('mortgage')));
});

test('the first-run page lists the agents connect set up', () => {
  const home = mkdtempSync(join(tmpdir(), 'synalla-access-'));
  assert.ok(agentsForPage(home, {}).includes('hermes'));
  writeFileSync(join(home, 'connected.json'), JSON.stringify([{ agent: 'claude-code' }, { agent: 'openclaw' }]));
  assert.deepEqual(agentsForPage(home, {}), ['claude-code', 'openclaw']);
  assert.deepEqual(agentsForPage(home, { agentAccess: { pi: { preset: 'all' } } }), ['claude-code', 'openclaw', 'pi']);
});

test("relatives' names come from the owner's facts, so a child named without a family word is still family", () => {
  const facts = [
    { subject: 'Inés Navarro', predicate: 'child_of', object: 'Carmen' }, { subject: 'Inés Navarro', predicate: 'sister', object: 'Elena Ruiz' },
    { subject: 'Diego', predicate: 'school_name', object: 'Instituto Buhaira' }, { subject: 'Inés Navarro', predicate: 'employer', object: 'Bufete Ortega' },
    { subject: 'Inés Navarro', predicate: 'children', object: 'kids' }, { subject: 'Inés Navarro', predicate: 'hobby', object: 'flamenco' }];
  const fam = familyNames(facts);
  assert.ok(fam.test("Carmen's choir sings on Friday") && fam.test('Diego has football') && fam.test('Elena called'));
  assert.ok(!fam.test('Inés went to the office') && !fam.test('Bufete Ortega moved'), 'the owner and an employer are not relatives');
  assert.deepEqual(categoriesOf("Carmen's choir sings on Friday", fam), ['family']);
  assert.equal(familyNames([{ subject: 'Ana', predicate: 'hobby', object: 'chess' }]), null);
});

test('the memory server applies the family names it learns from the facts', async () => {
  const st = MemoryStore.open(':memory:', { key: new Uint8Array(randomBytes(32)), dim: 4 });
  st.addItem({ id: 'a', date: '2026-11-01', source: 'notes', title: 'Choir', chunks: ["Choir: Carmen's choir sings on Friday at 18:00", 'Choir: the town choir needs a new piano'] });
  st.setFacts('a', [{ subject: 'Maya', predicate: 'child_of', object: 'Carmen', valid_from: null, valid_to: null, mentioned_at: '2026-11-01', quote: 'my daughter Carmen' }]);
  const r = (await new McpServer(st, { now: NOW, blocked: blockedFor({ preset: 'everyday' }) }).handle(call('recall', { question: 'choir' }))).result.structuredContent;
  assert.deepEqual(r.passages.map(p => p.text.includes('piano')), [true]);
});
