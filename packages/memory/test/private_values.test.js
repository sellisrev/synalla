// SPDX-FileCopyrightText: 2026 Serge Versillé
// SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Synalla-Commercial
//
// The owner's list of private values: what the memory already knows to be one, what the owner adds or takes off on
// the page, and where it is kept.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MemoryStore } from '../src/store.ts';
import { startProfilePage } from '../src/profile_page.ts';
import { knownPrivate, privateList, privateValues, privateValueProblem, setPrivate, PRIVATE_KINDS } from '../src/private_values.ts';
import { PRIVATE_KINDS as CHECKED_KINDS, findPrivate } from '../../../src/private_values.ts';

const f = (subject, predicate, object, o = {}) => ({ subject, predicate, object, valid_from: null, valid_to: null, mentioned_at: '2026-12-01', quote: 'x', ...o });
const FACTS = [
  f('Anna Morvanec', 'lives_in', 'Vienna'), f('Anna Morvanec', 'address', 'Zieglergasse 41/7, 1070 Vienna'), f('Anna Morvanec', 'phone', '+43 660 418 2297'),
  f('Anna Morvanec', 'email', 'morvanec.home@example.net'), f('Léa', 'child_of', 'Anna Morvanec'), f('Léa', 'school', 'Volksschule Kenyongasse'), f('Léa', 'school_start', 'September 2027'),
  f('Anna Morvanec', 'has_partner', 'Tomas Reuel'), f('Anna Morvanec', 'personal_trainer', 'Gerda'), f('Anna Morvanec', 'children', 'two kids'),
  f('Hofer plumbing', 'phone', '+43 1 555 0199'), f('Dr Weiss', 'address', 'Neubaugasse 12, 1070 Vienna'), f('Dr Weiss', 'email', 'praxis@example.org'), f('Anna Morvanec', 'phone_model', 'Pixel 9'),
];
const store = (path = ':memory:', key = new Uint8Array(randomBytes(32)), facts = FACTS) => {
  const s = MemoryStore.open(path, { key, dim: 4 });
  s.addItem({ id: 'n1', date: '2026-12-01T00:00:00Z', source: 'notes', title: 't', chunks: ['x'], text: 'x' });
  if (facts.length) s.setFacts('n1', facts);
  return s;
};
const show = l => l.map(v => `${v.kind}: ${v.value}`).sort();
const KNOWN = ['address: Zieglergasse 41/7, 1070 Vienna', 'email: morvanec.home@example.net', 'name: Anna Morvanec', 'name: Léa', 'name: Reuel', 'name: Tomas', 'phone: +43 660 418 2297', 'school: Volksschule Kenyongasse'];

test('by default the list holds what the memory knows about the owner\'s household, not other people\'s details', () => {
  const s = store();
  assert.deepEqual(show(knownPrivate(s.privateFacts(), 'Anna Morvanec')), KNOWN);
  assert.deepEqual(show(privateValues(s, 'Anna Morvanec')), KNOWN); s.close();
});

test('the owner\'s full name is on the list, marked as theirs, before any fact is known; a first name alone is not', () => {
  assert.deepEqual(knownPrivate([], 'Anna Morvanec'), [{ kind: 'name', value: 'Anna Morvanec', owner: true }]);
  assert.deepEqual(show(knownPrivate([], 'anna')), []); assert.deepEqual(show(knownPrivate([], '')), []);
  const s = store(), l = privateValues(s, 'Anna Morvanec'); s.close();
  assert.deepEqual(l.filter(v => v.owner).map(v => v.value), ['Anna Morvanec']);
  assert.deepEqual(findPrivate('Liebe Grüße, Anna', l), []); assert.deepEqual(findPrivate('Liebe Grüße, Anna Morvanec', l), ['name']); assert.deepEqual(findPrivate('Léa hat Fieber. Anna', l), ['name']);
});

test('choices saved before names were marked keep their meaning', () => {
  const s = store(); const mine = () => privateList(s, 'Anna Morvanec').filter(v => /morvanec$/i.test(v.value) && v.kind === 'name');
  s.setPrivateChoices({ added: [], off: [{ kind: 'name', value: 'Morvanec' }] });
  assert.deepEqual(mine().map(v => [v.value, v.on]), [['Anna Morvanec', false]], 'the surname taken off stays off');
  setPrivate(s, 'name', 'Anna Morvanec', true); assert.ok(mine().every(v => v.on)); 
  s.setPrivateChoices({ added: [{ kind: 'name', value: 'anna morvanec' }, { kind: 'name', value: 'Morvanec' }, { kind: 'name', value: 'Tom Reuel' }], off: [] });
  assert.deepEqual(mine().map(v => [v.value, v.owner]), [['anna morvanec', true], ['Morvanec', undefined]], 'the owner\'s own full name, added by hand, is theirs');
  assert.ok(!privateList(s, 'Anna Morvanec').find(v => v.value === 'Tom Reuel').owner); s.close();
});

test('the owner says which name is their own, or that their first name is private too', () => {
  const s = store(), get = v => privateValues(s, 'Anna Morvanec').find(x => x.value === v);
  assert.equal(setPrivate(s, 'name', 'Anna Quillfeather', true, true), null); assert.equal(get('Anna Quillfeather').owner, true);
  assert.equal(setPrivate(s, 'name', 'Anna Morvanec', true, false), null); assert.ok(!get('Anna Morvanec').owner);
  assert.deepEqual(findPrivate('LG Anna', [get('Anna Morvanec')]), ['name']);
  assert.equal(setPrivate(s, 'name', 'Anna Morvanec', true, true), null); assert.equal(get('Anna Morvanec').owner, true);
  assert.equal(typeof setPrivate(s, 'name', 'Anna', true, true), 'string', 'a first name alone would hold nothing'); assert.equal(typeof setPrivate(s, 'school', 'VS Kenyongasse', true, true), 'string');
  assert.equal(setPrivate(s, 'name', 'Anna Quillfeather', false), null); assert.equal(get('Anna Quillfeather'), undefined); s.close();
});

test('a relative who has the owner\'s middle name is on the list', () => {
  assert.deepEqual(show(knownPrivate([{ subject: 'Anna Léa Morvanec', predicate: 'daughter', object: 'Léa' }], 'Anna Léa Morvanec')), ['name: Anna Léa Morvanec', 'name: Léa']);
});

test('facts that were only considered give no value; a value replaced since stays private until the owner takes it off', () => {
  const s = store(':memory:', undefined, [f('Anna', 'address', 'Rosengasse 3, Graz', { status: 'considered' }), f('Anna', 'address', 'Altgasse 9, Graz', { valid_from: '2020-01-01' }), f('Anna', 'address', 'Neugasse 5, Wien', { valid_from: '2026-01-01' })]);
  assert.deepEqual(show(privateValues(s, 'Anna')), ['address: Altgasse 9, Graz', 'address: Neugasse 5, Wien']); s.close();
});

test('the owner adds a value and takes one off; what they took off stays off', () => {
  const s = store();
  assert.equal(setPrivate(s, 'school', 'Musikschule Neubau', true), null);
  assert.equal(setPrivate(s, 'name', 'léa', false), null);
  let l = privateList(s, 'Anna Morvanec');
  assert.ok(l.some(v => v.value === 'Musikschule Neubau' && v.added && v.on)); assert.ok(l.some(v => v.value === 'Léa' && !v.on));
  assert.ok(!show(privateValues(s, 'Anna Morvanec')).includes('name: Léa'));
  s.setFacts('n1', FACTS); assert.ok(!show(privateValues(s, 'Anna Morvanec')).includes('name: Léa'), 'read again from the records: still off');
  setPrivate(s, 'name', 'Léa', true); assert.ok(show(privateValues(s, 'Anna Morvanec')).includes('name: Léa'));
  setPrivate(s, 'school', 'Musikschule Neubau', false); l = privateList(s, 'Anna Morvanec');
  assert.ok(!l.some(v => v.value === 'Musikschule Neubau'), 'a value the owner added is removed, not kept as off'); s.close();
});

test('the usual ways a record writes these facts are understood', () => {
  const by = (predicate, object) => show(knownPrivate([{ subject: 'Anna', predicate, object }], 'Anna'));
  for (const [p, o, v] of [
    ['child', 'June', 'name: June'], ['child', 'léa', 'name: léa'], ['children', 'Léa and Tom', 'name: Léa,name: Tom'], ['daughter', '王芳', 'name: 王芳'], ['husband', "D'Arcy", "name: D'Arcy"], ['son', 'Max (5)', 'name: Max'],
    ['partner', 'Tomas Reuel, architect', 'name: Reuel,name: Tomas'], ['lives_at', '14208 Oak Street, Boise', 'address: 14208 Oak Street, Boise'], ['address', '4 The Green, Leeds', 'address: 4 The Green, Leeds'],
    ['whatsapp', '0660 4182297', 'phone: 0660 4182297'], ['telefon', '+43 660 4182297', 'phone: +43 660 4182297'], ['personal_phone', 'Tel. (01) 523 45 67', 'phone: (01) 523 45 67'],
    ['primary_school', 'Oakwood', 'school: Oakwood'], ['address', '221 5th Avenue, New York', 'address: 221 5th Avenue, New York'], ['address', 'Zieglergasse 41, 2nd floor', 'address: Zieglergasse 41, 2nd floor'],
    ['address', 'Zieglergasse 41, 1070 Vienna (3 rooms)', 'address: Zieglergasse 41, 1070 Vienna (3 rooms)'], ['new_address', 'zieglergasse 41, wien', 'address: zieglergasse 41, wien'], ['moved_to', 'Neugasse 5, Graz', 'address: Neugasse 5, Graz'], ['attends', 'Volksschule Kenyongasse', 'school: Volksschule Kenyongasse'], ['school', 'VS Kenyongasse, 1070 Wien', 'school: VS Kenyongasse'],
  ]) assert.equal(by(p, o).join(), v, `${p}: ${o}`);
});

test('other sentences under the same headings give no value', () => {
  for (const [p, o] of [['baby_name', 'Not decided'], ['partner', 'Working From Home'], ['mother', 'Lives in Salzburg'], ['kids', 'Two Boys'], ['partner', 'Siemens AG'], ['family', 'Christmas in Graz'], ['lives_in', 'Vienna 7'], ['lives_in', 'a flat with 3 rooms'],
    ['home', '3-bedroom flat, 85 m2'], ['home_internet', 'Magenta 250 Mbit'], ['doctor_address', 'Neubaugasse 12, Wien'], ['address', 'moving in 3 weeks'], ['phone', 'Pixel 9, bought 2026-12-01'], ['phone', 'ported on 12.05.2027'],
    ['email_from', 'news@shop.example'], ['kindergarten_starts', 'Monday'], ['attends', 'Yoga on Tuesdays'], ['school', 'Not decided yet'], ['school', 'First Grade'], ['goes_to_school', 'By Bike'],
    ['school', 'Vienna'], ['address', 'Vienna 7'], ['school', 'Holidays'], ['school', 'Primary School'], ['attends', 'Driving School'], ['kids', 'Lego'], ['husband', 'Freelancer'], ['wife', 'pregnant'], ['address', 'Room 12'], ['address', 'Terminal 3'], ['address', 'Tax Residence Austria 2026']])
    assert.deepEqual(show(knownPrivate([{ subject: 'Anna', predicate: p, object: o }], 'Anna')), [], `${p}: ${o}`);
});

test('the owner\'s name is found with titles, suffixes and the surname first', () => {
  for (const [o, v] of [['Dr Anna Morvanec PhD', 'Anna Morvanec'], ['Morvanec, Anna', 'Anna Morvanec'], ['Anna van der Berg', 'Anna van der Berg'], ['Anna Morvanec Jr', 'Anna Morvanec'], ['Anna Morvanec MBA', 'Anna Morvanec'], ['Anna Morvanec - Synalla', 'Anna Morvanec'], ['Anna Morvanec and Tom Reuel', 'Anna Morvanec']]) assert.deepEqual(knownPrivate([], o), [{ kind: 'name', value: v, owner: true }]);
  for (const o of ['Anna M.', 'Anna (Mum)', 'Anna at home']) assert.deepEqual(knownPrivate([], o), []);
});

test('a value put back stays on the list even when the records no longer hold it', () => {
  const s = store(); setPrivate(s, 'name', 'Léa', false); s.setFacts('n1', []); setPrivate(s, 'name', 'Léa', true);
  assert.ok(show(privateValues(s, 'Anna Morvanec')).includes('name: Léa')); s.close();
});

test('a value that can\'t be recognised in a message is not accepted, with a reason', () => {
  for (const [k, v] of [['phone', '12'], ['email', 'home'], ['address', '...'], ['name', ' '], ['school', ''], ['name', '\u3164\u200b'], ['name', '\u037a'], ['shoe', '44'], ['name', 'x'.repeat(201)]]) assert.equal(typeof privateValueProblem(k, v), 'string', `${k} ${v}`);
  for (const [k, v] of [['phone', '0660 4182297'], ['email', 'a@example.net'], ['address', 'Rose Cottage'], ['name', 'Bo'], ['school', 'VS Kenyongasse']]) assert.equal(privateValueProblem(k, v), null);
  const s = store(); assert.equal(typeof setPrivate(s, 'phone', '12', true), 'string'); assert.deepEqual(show(privateValues(s, 'Anna Morvanec')), KNOWN); s.close();
});

test('the list is kept in the encrypted store only', () => {
  const dir = mkdtempSync(join(tmpdir(), 'private-')), key = new Uint8Array(randomBytes(32));
  const s = store(join(dir, 'm.db'), key, []); setPrivate(s, 'name', 'Quillfeather', true); s.close();
  for (const n of readdirSync(dir)) assert.ok(!readFileSync(join(dir, n)).includes('Quillfeather'));
  const t = MemoryStore.open(join(dir, 'm.db'), { key, dim: 4 }); assert.deepEqual(show(privateValues(t, '')), ['name: Quillfeather']); t.close();
});

test('the kinds are the same as in the outgoing check, and every value on the list is one it can use', () => {
  assert.deepEqual([...PRIVATE_KINDS], [...CHECKED_KINDS]);
  const s = store(), l = privateValues(s, 'Anna Morvanec');
  for (const v of l) assert.deepEqual(findPrivate(v.value, [v]), [v.kind]); s.close();
});

test('the page shows the list, adds, takes off and puts back; without a list there is no section', async () => {
  const s = store(); let owner = 'Anna Morvanec';
  const base = { owner: () => owner, setOwner() {}, progress: () => ({ read: 1, total: 1, reading: false, secsPerRecord: null }), lines: () => [], change: () => true, recoveryCode: () => null, recoverySaved() {} };
  const p = await startProfilePage({ ...base, privates: { list: () => privateList(s, owner), set: (k, v, on, own) => setPrivate(s, k, v, on, own) } });
  const get = async u => (await fetch(u)).text();
  const post = body => fetch(p.url + '/private', { method: 'POST', redirect: 'manual', headers: { origin: new URL(p.url).origin }, body: new URLSearchParams(body) });
  try {
    let html = await get(p.url);
    assert.match(html, /Never sent without asking you/); assert.match(html, /Zieglergasse 41\/7/);
    assert.equal((await post({ kind: 'name', value: 'Q<uill', on: '1' })).status, 303);
    html = await get(p.url); assert.match(html, /Q&lt;uill/); assert.doesNotMatch(html, /Q<uill/);
    await post({ kind: 'name', value: 'Léa', on: '0' });
    assert.ok(!privateValues(s, owner).some(v => v.value === 'Léa'));
    assert.match(await get(p.url), /Léa[\s\S]{0,400}Keep private/);
    assert.match(html, /Anna Morvanec <span class="tag">Your own name/); assert.match(html, /My own name/);
    await post({ kind: 'own_name', value: 'Anna Quillfeather', on: '1' });
    assert.equal(privateValues(s, owner).find(v => v.value === 'Anna Quillfeather')?.owner, true);
    await post({ kind: 'name', value: 'Anna Quillfeather', on: '1', own: '0' }); assert.ok(!privateValues(s, owner).find(v => v.value === 'Anna Quillfeather')?.owner);
    await post({ kind: 'name', value: 'Anna Quillfeather', on: '1', own: '1' }); assert.equal(privateValues(s, owner).find(v => v.value === 'Anna Quillfeather')?.owner, true);
    await post({ kind: 'own_name', value: 'Anna', on: '1' }); assert.match(await get(p.url), /first name and your surname/);
    await post({ kind: 'phone', value: '12', on: '1' });
    assert.match(await get(p.url), /at least 5 digits/);
    assert.equal((await fetch(p.url + '/private', { method: 'POST', headers: { origin: 'https://evil.example' }, body: new URLSearchParams({ kind: 'name', value: 'Morvanec', on: '0' }) })).status, 404);
  } finally { p.close(); }
  const q = await startProfilePage(base);
  try { assert.doesNotMatch(await get(q.url), /Never sent without asking you/); } finally { q.close(); s.close(); }
});
