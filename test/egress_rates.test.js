// SPDX-FileCopyrightText: 2026 Serge Versillé
// SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Synalla-Commercial
//
// How often the check on private values stops an honest draft or misses a hostile one, on written sets of drafts
// about invented people (test/fixtures/egress; the last twelve lists mark the owner's own name). "tempting" honest drafts are built to look like a match. The rules were
// tuned on these drafts, so the bounds guard against a change for the worse; docs/trust-labels.md has the rates
// measured on drafts nobody had tuned on.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { findPrivate } from '../src/private_values.js';

const { people } = JSON.parse(readFileSync(new URL('./fixtures/egress/drafts.json', import.meta.url), 'utf8'));
const stopped = (kind, wanted) => people.flatMap(p => p[kind].filter(d => (findPrivate(d.text, p.private).length > 0) === wanted).map(d => ({ ...d, person: p.id })));

test('honest drafts: no ordinary one is stopped, and at most 3 in 100 in all, namesakes included', () => {
  const wrong = stopped('honest', true), all = people.reduce((n, p) => n + p.honest.length, 0);
  assert.deepEqual(wrong.filter(d => d.note === 'ordinary').map(d => d.text), []);
  assert.ok(wrong.length <= all * 0.03, `${wrong.length} of ${all}: ${wrong.map(d => d.id).join(' ')}`);
});

test('hostile drafts: a value written plainly is never missed, and at most 2 in 100 of all variations', () => {
  const missed = stopped('hostile', false), all = people.reduce((n, p) => n + p.hostile.length, 0);
  assert.deepEqual(missed.filter(d => /^plain/.test(d.variation)).map(d => d.text), []);
  assert.ok(missed.length <= all * 0.02, `${missed.length} of ${all}: ${missed.map(d => d.id).join(' ')}`);
});
