// SPDX-FileCopyrightText: 2026 Serge Versillé
// SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Synalla-Commercial

// Values the outgoing check recognises by their shape alone, with the detectors the memory already uses to put
// stand-ins in place (packages/memory): passwords and keys, IBANs, card, tax, social security and passport numbers.
// The owner doesn't have to mark these.
//
// In the memory a stand-in too many costs nothing; here it stops an honest message ("the key is under pot 3b", "PIN
// badges from 1985"). So the formats that are unmistakable (keys with a known prefix, private keys, webhooks) always
// count, a password only when the text gives it as one, and long random strings not at all: event ids, order
// references and links look the same.

import { findPii } from '../../memory/src/pii.ts';
import { scrub } from '../../memory/src/scrub.ts';
import type { FoundKind } from '../../../src/private_values.ts';

const TAX = /(?:steuer|st\.?-?nr|finanzamt|tax|fiscal|\b(?:TIN|UTR|NIF|SPI|IdNr)\b)[^\n]{0,40}$/i;
const NOT_A_CARD = /(?:tracking|order|parcel|sendung\w*|bestell\w*|auftrag\w*|suivi|colis|commande|ref(?:erenz|erence)?\b)[^\n]{0,25}$/i;
/** The text gives a value: "is", a colon or an equals sign right before it. */
const GIVEN = /(?:[:=→]|(?<!\p{L})(?:is|are|ist|sind|lautet|hei(?:ss|ß)t|was|war|est|now|jetzt))\s*["'`«„“]?$|\($/iu;
const PASSWORD_WORD = /(?:pass(?:word|wort|code|phrase)|kennwort|mot de passe|mdp|pwd|pw|token|secret|credential|recovery code|zugangscode)s?["'`]?[^\n]{0,30}$/i;
const PIN_WORD = /\b(?:pin|puk|geheimzahl|code)\b[^\n]{0,25}$/i;

function givenPassword(text: string, start: number, end: number): boolean {
  const line = text.slice(Math.max(0, start - 80), start).split('\n').pop() ?? '', v = text.slice(start, end).replace(/[.,;!?]+$/, '');
  if (/https?:\/\/\S*$/i.test(line)) return false; // part of a link the owner shares
  const given = GIVEN.test(line);
  if (/^\d+$/.test(v)) return given && v.length >= 4 && v.length <= 8 && (PIN_WORD.test(line) || PASSWORD_WORD.test(line)) && !(/\bpin\s*:\s*$/.test(line) && /^\s\p{Lu}/u.test(text.slice(end))); // "pin: 1070 Wien"
  if (PASSWORD_WORD.test(line)) return given ? v.length >= 6 : v.length >= 8 && /\d/.test(v) && /\s["'`]?$/.test(line) && !/^\d+-/.test(v) && !/\p{Ll}\s\p{Ll}+\s["'`]?$/u.test(line);
  return given && v.length >= 12 && /\d/.test(v) && /[A-Za-z]/.test(v);
}

export function shapes(text: string): FoundKind[] {
  const out: FoundKind[] = [], before = (n: number) => text.slice(Math.max(0, n - 60), n);
  if (scrub(text).found.some(f => f.kind !== 'high-entropy' && ((f.kind !== 'password' && f.kind !== 'assignment') || givenPassword(text, f.start, f.end)))) out.push('secret');
  if (findPii(text).some(f => {
    const v = text.slice(f.start, f.end);
    if (/\+{3}$/.test(before(f.start))) return false; // a Belgian payment reference, +++064/0005/00031+++
    if (f.kind === 'tax-id' && /^[\d/]+$/.test(v)) return TAX.test(before(f.start));
    if (f.kind === 'card-number') return !NOT_A_CARD.test(before(f.start)) || /\b(?:card|\w*karte|carte)\b[^\n]*$/i.test(before(f.start));
    return f.kind !== 'social-security-number' || v.replace(/\D/g, '').length >= 6 && !/^(?:19|20)\d\d \d{1,3}$/.test(v);
  })) out.push('id-number');
  return out;
}
