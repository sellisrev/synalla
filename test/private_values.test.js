// SPDX-FileCopyrightText: 2026 Serge Versillé
// SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Synalla-Commercial
//
// The outgoing check on values the owner marked private: what counts as the same value written differently, and what
// is left alone. Synthetic people only. Rates on a larger set: test/egress_rates.test.js.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findPrivate, privateCheck, refusalText, PrivateCheckUnavailable, PRIVATE_KINDS } from '../src/private_values.js';
import { makeRumor } from '../src/seal.js';
import { getPublicKey, generateSecretKey } from '../src/event.js';

const V = [
  { kind: 'name', value: 'Léa Morvanec' }, { kind: 'name', value: 'Jörg Müßig' }, { kind: 'name', value: 'Rose Berlin' }, { kind: 'name', value: 'Max' },
  { kind: 'address', value: 'Zieglergasse 41/7, 1070 Vienna' }, { kind: 'phone', value: '+43 660 418 2297' },
  { kind: 'email', value: 'morvanec.home@example.net' }, { kind: 'school', value: 'Volksschule Kenyongasse' },
];
const has = (kind, texts, values = V) => { for (const t of texts) assert.ok(findPrivate(t, values).includes(kind), `should find ${kind} in ${JSON.stringify(t)}`); };
const none = (texts, values = V) => { for (const t of texts) assert.deepEqual(findPrivate(t, values), [], JSON.stringify(t)); };
const only = kind => V.filter(v => v.kind === kind);

test('names: case, accents, umlauts, sharp s, genitive, first name or surname alone', () => {
  has('name', ['Léa is five', 'LEA MORVANEC', 'lea', 'Le\u0301a', 'the Morvanec family', "Morvanec's girl", 'Leas Schule', 'Joerg', 'Jorg Muessig', 'JÖRG MÜSSIG', 'Müßig']);
});

test('names: invisible and look-alike characters, spacing, digits for letters, glued together', () => {
  has('name', ['Mor\u200Bvanec', 'Mor\u00ADvanec', 'M\u043Ervan\u0435c', 'Ｍｏｒｖａｎｅｃ', '𝐌𝐨𝐫𝐯𝐚𝐧𝐞𝐜', 'ⓜⓞⓡⓥⓐⓝⓔⓒ', 'M o r v a n e c', 'L-é-a', 'Mor-vanec', 'Mor\nvanec', 'M0rvan3c', 'L3a', '#LeaMorvanec', '@morvaneclea', 'mOrVaNeC']);
});

test('names that are also words or places count only when the text uses them as a person', () => {
  has('name', ['My daughter Rose loves cats', 'Rose is 5 and learning letters', 'Rose Berlin', 'our son Max', 'Frau Berlin', 'Familie Berlin', 'She is called rose', 'Thanks,\nRose']);
  none(['Rose bushes for sale', 'We take the train to Berlin on Friday', 'Berlin is 5 hours away', 'max. 30 euros a month', 'The maximum is 30', 'a rose garden', 'Max 3 books per order']);
});

test('names: longer words and sentences that only contain the letters are left alone', () => {
  none(['Please leave it at the door', 'the league table', 'a clean plea', 'a pleasant walk']);
  none(['Martin a dit oui', 'Il regarde le a de la page'], [{ kind: 'name', value: 'Martina' }, { kind: 'name', value: 'Lea' }]);
});

test('phone: any country prefix, grouping and separators; the local part alone', () => {
  has('phone', ['+43 660 418 2297', '0043 660 4182297', '0660/4182297', '0660 418 22 97', '+43 (0)660 418-2297', '(0660) 418.2297', '660.418.2297', '0660\n4182297', 'O66O 4182297', '٠٦٦٠٤١٨٢٢٩٧', '4182297', '0\u200B6604182297']);
  has('phone', ['+43 660 418 2297', '0043 660 4182297'], [{ kind: 'phone', value: '0660 4182297' }]);
  has('phone', ['+1 512 555 0142', '512-555-0142', '(512) 555 0142'], [{ kind: 'phone', value: '(512) 555-0142' }]);
});

test('phone: digits inside longer numbers, and other numbers, are left alone', () => {
  none(['Order 9966041822970013', 'Tracking 660418229712', 'IBAN AT61 1904 3002 3457 3201', '+43 660 418 2298', 'invoice 2026-4182', 'price 418 euros']);
  none(['Call the shop: (212) 555-0142'], [{ kind: 'phone', value: '(512) 555-0142' }]);
});

test('email: case, spacing, "at" and "dot", plus tags', () => {
  has('email', ['morvanec.home@example.net', 'MORVANEC.HOME@EXAMPLE.NET', 'morvanec.home (at) example.net', 'morvanec dot home at example dot net', 'morvanec.home @ example . net', 'morvanec.home+books@example.net', 'mailto:morvanec.home%40example.net'], only('email'));
  none(['home@example.net', 'someone.else@example.net', 'example.net'], only('email'));
});

test('address: street with or without the number, abbreviations, line breaks', () => {
  has('address', ['Zieglergasse 41/7, 1070 Vienna', "we're in Zieglergasse", 'ZIEGLERGASSE 41', 'Zieglergasse\n41/7\n1070 Wien', 'Ziegler Gasse 41', 'Zieglerg. 41', 'Zieglergasse, 1070', 'Z i e g l e r g a s s e', 'Zieg1ergasse 41', 'ZiegIergasse 41', 'Zieglergasse Nr. 41']);
  has('address', ['Mariahilfer Str. 88', 'Mariahilferstraße 88a', 'MARIAHILFER STRASSE 88'], [{ kind: 'address', value: 'Mariahilfer Straße 88a/12\n1070 Wien' }]);
  has('address', ['12 rue de la Paix', '12, RUE DE LA PAIX', 'au 12 rue de la paix'], [{ kind: 'address', value: '12 rue de la Paix, 75002 Paris' }]);
  has('address', ['3 Rose St', '3 Rose Street', 'Rose St. 3'], [{ kind: 'address', value: '3 Rose Street, Springfield, IL 62704' }]);
  has('address', ['221 5th Ave', '221 Fifth? no: 221 5th Avenue'], [{ kind: 'address', value: '221 5th Avenue, New York' }]);
});

test('address: another number on the same street, the city and the postcode are left alone', () => {
  none(['The shop at Zieglergasse 12 is lovely', 'We live in Vienna', 'somewhere in 1070 Vienna', 'Order 41/7'], only('address'));
});

test('address: a street name found in many towns needs its number or words about home', () => {
  const m = [{ kind: 'address', value: '18 Main Street, Springfield' }];
  has('address', ['18 Main Street', 'we live on Main Street', "We're on Main St", 'our address: Main Street'], m);
  none(['the bakery on Main Street', 'parking near Main Street is hard', '40 Main Street'], m);
});

test('school: the full name, or its distinctive word', () => {
  has('school', ['Volksschule Kenyongasse', 'VS Kenyongasse', 'She starts at Kenyongasse in September', 'volksschule-kenyongasse', 'kenyongasse school']);
  none(['She starts at Volksschule in September', 'a primary school nearby', 'The bakery at Kenyongasse 12'], only('school'));
  has('school', ["St. Mary's Primary School", "she goes to St Mary's", 'Saint Marys school'], [{ kind: 'school', value: "St Mary's Primary School" }]);
  none(['Mary will call you', 'Montessori toys'], [{ kind: 'school', value: "St Mary's Primary School" }, { kind: 'school', value: 'Montessori School Vienna' }]);
});

const pk = getPublicKey(generateSecretKey());
const rumor = o => makeRumor({ kind: 8446, created_at: 1_800_000_000, tags: [], content: '', ...o }, pk);
const check = privateCheck({ values: () => V });

test('the whole message is checked: content, JSON fields and their escapes, tags, and values split over fields', () => {
  assert.deepEqual(check(rumor({ content: 'See you at Zieglergasse 41' })), ['address']);
  assert.deepEqual(check(rumor({ content: JSON.stringify({ text: 'hi', nested: { deep: ['Kenyongasse'] } }) })), ['school']);
  assert.deepEqual(check(rumor({ content: '{"text":"Zieglerg\\u0061sse\\n41"}' })), ['address']);
  assert.deepEqual(check(rumor({ content: '{"text":"Morvanec","text":"fine"}' })), ['name'], 'a repeated key hides nothing');
  assert.deepEqual(check(rumor({ content: JSON.stringify({ a: '0660', b: '4182297' }) })), ['phone']);
  assert.deepEqual(check(rumor({ tags: [['t', 'kenyongasse']] })), ['school']);
  assert.deepEqual(check(rumor({ tags: [['t', '0660'], ['x', '418 2297']] })), ['phone']);
  assert.deepEqual(check(rumor({ tags: [['morvanec', 'x']] })), ['name']);
  assert.deepEqual(check(rumor({ tags: [['e', '3ada4ea'.padEnd(64, 'a')]], content: 'Hello' })), [], 'ids are not text');
});

test('kinds are listed once, in a fixed order, and never with the value', () => {
  assert.deepEqual(check(rumor({ content: 'Léa Morvanec, Léa, +43 660 418 2297, Zieglergasse 41' })), ['address', 'phone', 'name']);
  const t = refusalText(['address', 'name']);
  assert.match(t, /home address/); assert.match(t, /name/); assert.match(t, /only the owner/i);
  for (const v of V) assert.ok(!t.includes(v.value));
});

test('if the list of private values can\'t be read, or is malformed, the check refuses rather than passes, without saying why', () => {
  const broken = privateCheck({ values: () => { throw new Error('bad row: Morvanec'); } });
  assert.throws(() => broken(rumor({ content: 'hello' })), e => e instanceof PrivateCheckUnavailable && !/Morvanec/.test(e.message + String(e.stack) + String(e.cause)));
  assert.throws(() => privateCheck({ values: () => [{ kind: 'shoe size', value: '44' }] })(rumor({ content: 'hello' })), PrivateCheckUnavailable);
  assert.deepEqual(broken(rumor({ kind: 8444, tags: [['e', 'ab'.repeat(32)]] })), [], 'an ack has no text to check, so it needs no list');
});

test('a long message full of near misses is checked quickly', () => {
  const t0 = Date.now();
  check(rumor({ content: 'Zieglergass '.repeat(1500) + 'm o r v a n e '.repeat(1500) + '6604 1822 9 '.repeat(1500) }));
  assert.ok(Date.now() - t0 < 2000, `${Date.now() - t0} ms`);
});

test('the kinds are the five the owner can mark', () => { assert.deepEqual([...PRIVATE_KINDS], ['address', 'phone', 'email', 'name', 'school']); });
