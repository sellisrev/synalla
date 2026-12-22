// SPDX-FileCopyrightText: 2026 Serge Versillé
// SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Synalla-Commercial

// Values the outgoing check recognises by their shape alone, with the detectors the memory already uses to put
// stand-ins in place (packages/memory): passwords and keys, IBANs, card, tax, social security and passport numbers.
// The owner doesn't have to mark these. Long random strings without a word that calls them a key are left out: event
// ids, order references and links look the same.

import { findPii } from '../../memory/src/pii.ts';
import { scrub } from '../../memory/src/scrub.ts';
import type { FoundKind } from '../../../src/private_values.ts';

export function shapes(text: string): FoundKind[] {
  const out: FoundKind[] = [];
  if (scrub(text).found.some(f => f.kind !== 'high-entropy')) out.push('secret');
  if (findPii(text).length) out.push('id-number');
  return out;
}
