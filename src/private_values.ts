// SPDX-FileCopyrightText: 2026 Serge Versillé
// SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Synalla-Commercial

// The outgoing check on values the owner marked private: home address, phone, e-mail, names, school.
//
// Code, not a model, compares an outgoing message with the owner's list. It answers only with the kinds it found
// ("home address"), never the value, its place or how often it occurs: the answer goes back to the agent that wrote
// the draft. approval.ts holds a message with a private value back until the owner allows that exact message.
//
// Both sides are folded before they are compared: Unicode compatibility forms, invisible characters, accents, umlauts
// written ä/ae/a, sharp s, look-alike letters from Cyrillic and Greek, any script's digits. Then words and numbers are
// compared from edge to edge, however they are spaced or punctuated, so "Ziegler-\ngasse 41" is found and an order
// number that merely contains the phone's digits is not. A name that is also a word or a city (Rose, Berlin) counts
// only where the text uses it as a person; a street name found in many towns only with its number or words about home.
//
// Not caught: a paraphrase, a translation, digits written as words, initials, a value encoded (base64, reversed) or
// given piece by piece over several messages. docs/trust-labels.md lists the limits and the measured rates.

import { cleanText } from './parcel.ts';
import type { Rumor } from './seal.ts';
import { ADDRESSED, AFTER_PICKUP, ALSO_WORDS, CALLED, COMMON_STREETS, NUMBER_WORDS, PARTICLES, PERSON_AFTER, PERSON_BEFORE, PLACES, SAINT, SCHOOL_WORDS, SIGN_OFF, STREET_TYPES, UNIT_WORDS, YEARS, collapse, schoolGeneric } from './private_words.ts';

export const PRIVATE_KINDS = ['address', 'phone', 'email', 'name', 'school'] as const;
export type PrivateKind = (typeof PRIVATE_KINDS)[number];
/** A value the owner marked private, as the owner wrote it. */
export interface PrivateValue { kind: PrivateKind; value: string }
/** What a check can find: the owner's kinds, plus values recognised by their shape alone (passwords, IBANs...). */
export type FoundKind = PrivateKind | 'secret' | 'id-number';

const FOUND_KINDS: readonly FoundKind[] = [...PRIVATE_KINDS, 'secret', 'id-number'];
const KIND_NAMES: Readonly<Record<FoundKind, string>> = {
  address: 'home address', phone: 'phone number', email: 'e-mail address', name: 'a private name', school: 'school', secret: 'a password or key', 'id-number': 'a bank, card or ID number',
};
export const kindNames = (kinds: readonly FoundKind[]): string => kinds.map(k => KIND_NAMES[k]).join(', ');

// ---- folding ---------------------------------------------------------------------------------

const pairs = (s: string): [string, string][] => s.trim().split(/\s+/).map(p => [[...p][0] as string, [...p].slice(1).join('')]);
// Look-alike letters (after compatibility decomposition), each followed by the Latin letters it stands for.
const LOOK_ALIKE = new Map(pairs(`аa вb еe кk мm нh оo рp сc тt уy хx іi јj ѕs һh ԁd ԛq ԝw ӏl АA ВB ЕE КK МM НH ОO РP СC ТT УY ХX ІI ЈJ ЅS ԌG ԚQ ԜW ӀI ьb гr пn иu
  αa βb εe ιi κk νv οo ρp τt υu χx γy ηn ωw ςs σo ΑA ΒB ΕE ΖZ ΗH ΙI ΚK ΜM ΝN ΟO ΡP ΤT ΥY ΧX
  ßss øo ØO łl ŁL đd ĐD ıi æae ÆAe œoe ŒOe þth ÞTh ðd ÐD ɡg ɑa ɩi ʟl ɴn ʀr ᴀa ʙb ᴄc ᴅd ᴇe ғf ɢg ʜh ɪi ᴊj ᴋk ᴍm ᴏo ᴘp ᴛt ᴜu ᴠv ᴡw ʏy ᴢz ɾr ʋv օo հh ոn ս`.replace(/ ս$/, ' սu') + ' ẞSs'));
const HIDDEN = /[\p{M}\p{Cf}\p{Default_Ignorable_Code_Point}]/gu;

function plain(s: string): string {
  const t = cleanText(s).replace(HIDDEN, m => (/\p{M}/u.test(m) ? m : '')).normalize('NFKD').replace(HIDDEN, '');
  let out = '';
  for (const c of t) {
    const cp = c.codePointAt(0) as number;
    if (cp < 128) { out += c; continue; }
    const like = LOOK_ALIKE.get(c);
    if (like !== undefined) { out += like; continue; }
    if (cp >= 0x1F130 && cp <= 0x1F189) { const n = (cp - 0x1F130) % 32; if (n < 26) { out += String.fromCharCode(65 + n); continue; } }
    if (/\p{Nd}/u.test(c)) { // a digit of another script: its place in a run of ten
      let n = 0;
      while (n < 9 && /\p{Nd}/u.test(String.fromCodePoint(cp - n - 1))) n++;
      out += String(n);
      continue;
    }
    out += c;
  }
  return out;
}


interface Token {
  /** Lower case, before `collapse`: joining tokens and then collapsing gives the same as collapsing the joined word. */
  raw: string; word: string; digits: boolean; capital: boolean;
  /** What stands between the previous token and this one. */
  sep: string;
  /** Some letter here was written as a digit or a look-alike of l. */
  guessed: boolean;
}

function tokens(text: string, guessed: ReadonlySet<number> = new Set()): Token[] {
  const out: Token[] = [];
  let end = 0;
  const push = (s: string, start: number) => {
    const raw = s.toLowerCase(), digits = /^\d/.test(s);
    let g = false;
    if (guessed.size) for (let i = start; i < start + s.length; i++) if (guessed.has(i)) { g = true; break; }
    out.push({ raw, word: digits ? raw : collapse(raw), digits, capital: !digits && s[0] !== raw[0], sep: text.slice(end, start), guessed: g });
    end = start + s.length;
  };
  for (const m of text.matchAll(/\p{L}+|\d+/gu)) {
    if (/^\d/.test(m[0])) { push(m[0], m.index); continue; }
    let at = 0; // "LeaMorvanec" is two words: a boundary before each capital that follows a small letter
    const w = m[0];
    for (let i = 1; i < w.length; i++) {
      const a = w[i - 1] as string, b = w[i] as string;
      if (a !== a.toUpperCase() && b !== b.toLowerCase()) { push(w.slice(at, i), m.index + at); at = i; }
    }
    push(w.slice(at), m.index + at);
  }
  return out;
}

const AS_LETTER: Record<string, string> = { '0': 'o', '1': 'l', '3': 'e', '4': 'a', '5': 's', '7': 't', '8': 'b', '@': 'a', $: 's', '|': 'l' };
/**
 * A second reading of words written with digits or look-alikes for letters ("M0rvan3c", "Zieg1er"). i and l are one
 * letter in this reading, on both sides. `at` marks the characters that were read differently.
 */
function secondReading(text: string): { text: string; at: Set<number> } | null {
  const at = new Set<number>();
  let out = '', end = 0;
  for (const m of text.matchAll(/[\p{L}\d@$|]{3,}/gu)) {
    const w = m[0], letters = (w.match(/\p{L}/gu) ?? []).length;
    if (letters < 2) continue;
    let r = '';
    for (let i = 0; i < w.length; i++) {
      const c = w[i] as string, l = AS_LETTER[c];
      const inside = i > 0 && i < w.length - 1 && /\p{L}/u.test(w[i - 1] as string) && /\p{L}/u.test(w[i + 1] as string);
      if (l !== undefined && (inside || letters >= 4)) { r += l; at.add(m.index + i); }
      else if (c === 'I' && ((i > 0 && /\p{Ll}/u.test(w[i - 1] as string)) || (i === 0 && letters >= 4 && /\p{Ll}/u.test(w[1] as string)))) { r += 'l'; at.add(m.index + i); }
      else r += c;
    }
    out += text.slice(end, m.index) + r;
    end = m.index + w.length;
  }
  return at.size ? { text: out + text.slice(end), at } : null;
}
const oneIL = (s: string): string => s.replace(/i/g, 'l');

// ---- comparing words edge to edge --------------------------------------------------------------

/** A folded word or phrase to look for, with the places where the owner's own writing breaks it. */
interface Phrase { text: string; cuts: ReadonlySet<number> }
function phrase(words: readonly string[]): Phrase {
  const cuts = new Set<number>(); let s = '';
  for (const w of words) { if (s) cuts.add(collapse(s).length); s += w; }
  return { text: collapse(s), cuts };
}

/**
 * The index just past the tokens that spell `p` starting at token i, or -1. Tokens are joined whatever stands between
 * them, as long as the breaks are believable: a long word may be broken anywhere, a shorter one only letter by letter,
 * without spaces, or into pieces of two letters or more (so "Martin a dit" is not Martina).
 */
function spelled(ts: readonly Token[], i: number, p: Phrase, tail: boolean, il: boolean): number {
  let raw = '', guessed = false, loose = false, single = true, small = false;
  for (let j = i; j < ts.length; j++) {
    const t = ts[j] as Token;
    if (j > i) {
      if (t.sep.length > 12) return -1;
      if (!p.cuts.has(collapse(raw).length) && /\s/.test(t.sep)) loose = true;
    }
    raw += t.raw; guessed ||= t.guessed;
    if (t.raw.length === 1) small = true; else single = false;
    let w = collapse(raw);
    if (il) w = oneIL(w);
    if (w === p.text || (tail && w === p.text + 's')) {
      if (il && !guessed) return -1;
      const n = p.text.length;
      return !loose || n >= 9 || (single && n >= 3) || (n >= 6 && !small) ? j + 1 : -1;
    }
    // the last letter may still collapse with the next token ("Mu" + "eller"), so it is not compared yet
    if (w.length > p.text.length || !p.text.startsWith(w.slice(0, -1))) return -1;
  }
  return -1;
}

// ---- one matcher per kind ------------------------------------------------------------------------

type Matcher = (ts: readonly Token[], il: boolean) => boolean;
const forReading = (p: Phrase, il: boolean): Phrase => (il ? { text: oneIL(p.text), cuts: p.cuts } : p);
const words = (s: string): string[] => tokens(plain(s).replace(/['’`]/g, '')).map(t => t.raw);

/** Finds a whole phrase anywhere; the fallback when a value has none of the parts its kind usually has. */
const wholePhrase = (value: string): Matcher => {
  const p = phrase(words(value));
  return (ts, il) => { const q = forReading(p, il); return ts.some((_, i) => spelled(ts, i, q, false, il) > 0); };
};

/** Common words are ambiguous, and so is anything of one or two letters. */
const ambiguous = (w: string): boolean => w.length <= 2 || ALSO_WORDS.has(w) || (w.endsWith('er') && ALSO_WORDS.has(w.slice(0, -2)) && w.length > 7);

function nameMatcher(values: readonly string[]): Matcher | null {
  const clear = new Map<string, Phrase>(), unclear = new Map<string, Phrase>(), full: Phrase[] = [];
  for (const v of values) {
    const parts = plain(v).split(/[^\p{L}\d'’-]+/u).map(w => words(w).join('')).filter(w => w.length > 0);
    const real = parts.filter(w => !PARTICLES.has(collapse(w)) && w.length > 1);
    if (parts.length > 1) full.push(phrase(parts));
    for (const w of real.length ? real : parts) { const p = phrase([w]); (ambiguous(p.text) ? unclear : clear).set(p.text, p); }
    for (const w of plain(v).split(/\s+/)) if (w.includes('-')) for (const h of w.split('-')) { const p = phrase(words(h)); if (p.text.length >= 5 && !ambiguous(p.text)) clear.set(p.text, p); }
  }
  const all = [...clear.keys(), ...unclear.keys()];
  if (!all.length) return null;
  const glued = new Set<string>();
  for (const a of all) {
    for (const b of all) if (a !== b && a.length + b.length >= 6) glued.add(a + b);
    for (const f of ['familie', 'family', 'famille']) { glued.add(f + a); glued.add(a + f); }
  }
  const known = new Set(all);

  /** Does the text use this ambiguous word, tokens i to end, as a person's name? */
  const asPerson = (ts: readonly Token[], i: number, end: number): boolean => {
    const t = ts[i] as Token, prev = ts[i - 1], prev2 = ts[i - 2], next = ts[end], after = ts[end + 1];
    const near = (s: string) => !/[.!?;:\n]/.test(s) && s.length <= 3;
    const next1 = next && near(next.sep) ? next : undefined;
    if (prev && near(t.sep) && CALLED.has(prev.word)) return true;
    if (prev && prev2 && near(t.sep) && CALLED.has(prev2.word) && /^(?:is|ist|est|was|war|lautet|sie|er|elle|il)$/.test(prev.word)) return true;
    if (prev && /[:=]/.test(t.sep) && t.sep.length <= 5 && CALLED.has(prev.word)) return true;
    if ((ts[i] as Token).guessed) return true; // nobody writes the everyday word as "P1erre"
    if (!t.capital) return false;
    if (prev && t.sep.length <= 3 && !/[.!?;\n]/.test(t.sep) && known.has(prev.word) && prev.capital) return true;
    if (next1?.capital && known.has(next1.word)) return true;
    if (prev && (near(t.sep) || /^\.\s$/.test(t.sep)) && PERSON_BEFORE.has(prev.word)) return true;
    if (prev && near(t.sep) && AFTER_PICKUP.has(prev.word) || (prev?.word === 'up' && prev2 && AFTER_PICKUP.has(prev2.word))) return true;
    if (prev && near(t.sep) && ADDRESSED.has(prev.word) && !PLACES.has(t.word)) return true;
    if (next1 && !next1.capital && PERSON_AFTER.has(next1.word)) return true;
    // "May's teacher", not "Berlin's parks"
    if (next?.word === 's' && /^['’`]$/.test(next.sep) && after && !after.capital && near(after.sep) && !PLACES.has(t.word)) return true;
    // "Rose is 5", "Rose (5)", "Rose, 5 years old": an age, not a distance or an amount
    const verb = next1 && /^(?:is|ist|est|turns|wird|a|aged|just)$/.test(next1.word) ? 1 : 0;
    const age = ts[end + verb], then = ts[end + verb + 1];
    if (age?.digits && Number(age.raw) < 18 && (verb || /[(,]/.test(age.sep)) && (!then || (verb && /[.,;!?)\n]/.test(then.sep)) || /\)/.test(then.sep) || (near(then.sep) && YEARS.has(then.word)))) return true;
    if (next1 && after && /^(?:is|ist|est)$/.test(next1.word) && /^(?:my|our|mein|meine|unser|unsere|mon|ma|notre|learning|starting|allergic|sick|ill|krank|malade)$/.test(after.word)) return true;
    // a signature: the name alone on the last line, or right after the closing words
    if (!next && prev && /[\n,]/.test(t.sep) && (SIGN_OFF.has(prev.word) || /\n/.test(t.sep))) return true;
    return false;
  };

  return (ts, il) => {
    for (let i = 0; i < ts.length; i++) {
      for (const p of clear.values()) if (spelled(ts, i, forReading(p, il), p.text.length >= 3, il) > 0) return true;
      for (const p of unclear.values()) {
        const end = spelled(ts, i, forReading(p, il), true, il);
        if (end > 0 && asPerson(ts, i, end)) return true;
      }
      const one = (ts[i] as Token).word;
      if (!il && glued.has(one)) return true;
      if (il && (ts[i] as Token).guessed && [...glued].some(g => oneIL(g) === oneIL(one))) return true;
      // glued with capitals ("#FamilieKoch"): two tokens with nothing between them
      const n = ts[i + 1];
      if (n && n.sep === '' && !n.digits && glued.has(collapse((ts[i] as Token).raw + n.raw))) return true;
      if (ts[i]?.capital) for (const p of full) {
        const end = spelled(ts, i, forReading(p, il), true, il);
        if (end > 0 && ts.slice(i, end).every(t => t.capital || PARTICLES.has(t.word))) return true;
      }
    }
    return false;
  };
}

// Country calling codes of one and two digits; the others have three.
const TWO = new Set('20 27 30 31 32 33 34 36 39 40 41 43 44 45 46 47 48 49 51 52 53 54 55 56 57 58 60 61 62 63 64 65 66 81 82 84 86 90 91 92 93 94 95 98'.split(' '));
const codeLength = (d: string): number => (d[0] === '1' || d[0] === '7' ? 1 : TWO.has(d.slice(0, 2)) ? 2 : 3);

function phoneMatcher(value: string): Matcher {
  const s = plain(value).trim(), plus = /^[^\d]*\+/.test(s);
  let d = s.replace(/\(0\)/, '').replace(/\D/g, ''), code: string | null = null;
  if (plus || d.startsWith('00')) {
    if (!plus) d = d.slice(2);
    code = d.slice(0, codeLength(d));
    d = d.slice(code.length);
  }
  const local = d.replace(/^0+/, '');
  if (local.length < 5) return wholePhrase(value);
  return ts => {
    for (let i = 0; i < ts.length; i++) {
      if (!(ts[i] as Token).digits) continue;
      let run = '', first = '';
      for (let j = i; j < ts.length && run.length <= local.length + 6; j++) {
        const t = ts[j] as Token;
        if (!t.digits || (j > i && t.sep.length > 6)) break;
        run += t.raw;
        if (j === i) first = t.raw;
        if (run.endsWith(local)) {
          const pre = run.slice(0, -local.length).replace(/^00/, '');
          if (pre === '' || pre === '0') return true;
          if (code !== null ? pre === code || pre === code + '0' : /^[1-9]\d{0,2}0?$/.test(pre) && (first.length <= 5 || /\+\s*$/.test((ts[i] as Token).sep) || run.startsWith('00'))) return true;
        }
        // the number without its area code, when no other digits stand before it
        const before = ts[i - 1];
        if (run.length >= 7 && local.endsWith(run) && !(before?.digits && (ts[i] as Token).sep.length <= 3)) return true;
      }
    }
    return false;
  };
}

const EMAIL_JOIN = new Set(['at', 'dot', 'punkt', 'point', 'arobase', 'klammeraffe']);
function emailMatcher(value: string): Matcher {
  const s = plain(value).trim(), at = s.lastIndexOf('@');
  if (at < 1) return wholePhrase(value);
  const local = words(s.slice(0, at)).join(''), whole = local + words(s.slice(at + 1)).join('');
  const walk = (ts: readonly Token[], i: number, want: string, cut: number, il: boolean): boolean => {
    let pos = 0;
    for (let j = i; j < ts.length; j++) {
      const t = ts[j] as Token, r = il ? oneIL(t.raw) : t.raw;
      if (j > i && t.sep.length > 12) return false;
      if (want.startsWith(r, pos)) { pos += r.length; if (pos === want.length) return true; }
      else if (pos === 0 || !(EMAIL_JOIN.has(t.raw) || (pos === cut && !/@/.test(t.sep) && (/\+/.test(t.sep) || t.raw === 'plus')))) return false;
    }
    return false;
  };
  return (ts, il) => { const w = il ? oneIL(whole) : whole; return ts.some((_, i) => walk(ts, i, w, local.length, il)); };
}

/** The spellings of a street: its last word (or first, in French) with each usual short form, written apart or together. */
function streetForms(ws: readonly string[]): { long: Phrase[]; short: Phrase[]; bare: string } {
  const long: Phrase[] = [], short: Phrase[] = [];
  let bare = ws.join('');
  const add = (list: string[], weak: boolean) => { (weak ? short : long).push(phrase(list)); };
  add([...ws], false);
  for (const group of STREET_TYPES) for (const at of [ws.length - 1, 0]) {
    const w = ws[at] as string;
    for (const form of group) {
      const head = w === form ? '' : at === ws.length - 1 && w.endsWith(form) && w.length - form.length >= 3 && form.length > 2 ? w.slice(0, -form.length) : null;
      if (head === null || (head === '' && ws.length < 2)) continue;
      const rest = ws.filter((_, k) => k !== at);
      bare = (at === 0 && ws.length > 1 ? rest.join('') : rest.join('') + head);
      for (const other of group) if (other !== form) {
        const list = head ? [...rest, head, other] : at === 0 ? [other, ...rest] : [...rest, other];
        add(list, other.length < 2);
      }
    }
    if (ws.length === 1) break;
  }
  return { long, short, bare: collapse(bare) };
}

/** The street and house number in an address, wherever its lines put them; null when there is no such part. */
function parseAddress(value: string): { street: string[]; house: string | null; numbers: Set<string> } | null {
  const text = plain(value), numbers = new Set(text.match(/\d+/g) ?? []);
  type Part = { street: string[]; house: string | null; score: number };
  const parts: Part[] = [];
  for (const seg of text.split(/[,;\n|]+/)) {
    const ts: Token[] = [];
    for (const t of tokens(seg.replace(/['’`]/g, ''))) {
      const last = ts[ts.length - 1];
      if (last?.digits && t.sep === '' && /^(?:st|nd|rd|th)$/.test(t.raw)) { last.raw += t.raw; last.digits = false; } else ts.push({ ...t });
    }
    const isWord = (t: Token) => !t.digits && t.raw.length > 1 && !UNIT_WORDS.has(t.word);
    const first = ts.findIndex(isWord), last = ts.length - 1 - [...ts].reverse().findIndex(isWord);
    if (first < 0) continue;
    const street = ts.slice(first, last + 1).map(t => t.raw);
    const num = (t: Token | undefined) => (t?.digits && t.raw.length <= 5 ? t.raw : null);
    let k = last + 1;
    while (ts[k] && !(ts[k] as Token).digits && UNIT_WORDS.has((ts[k] as Token).word)) k++;
    const behind = num(ts[k]), ahead = first > 0 ? ts.slice(0, first).map(num).find(n => n !== null) ?? null : null;
    const ends = [street[0], street[street.length - 1]];
    const typed = STREET_TYPES.some(g => ends.some((w, n) => g.some(f => w === f || (n === 1 && f.length > 2 && !!w?.endsWith(f)))));
    const postcode = ahead !== null && ahead.length >= 4 && behind === null && !typed;
    parts.push({ street, house: postcode ? null : behind ?? ahead, score: (typed ? 2 : 0) + (!postcode && (behind ?? ahead) !== null ? 1 : 0) });
  }
  parts.sort((a, b) => b.score - a.score); // the sort is stable: the first of equals stays first
  const best = parts[0];
  return best ? { street: best.street, house: best.house, numbers } : null;
}

const HOME_WORDS = /\b(?:live|lives|living|home|address|wohne|wohnen|wohnt|wohnung|zuhause|daheim|adresse|anschrift|habite|habitons|habitent|domicile|chez|moved|umgezogen|doorbell|our (?:house|home|flat|place|door|street)|my (?:house|home|flat|place|door|street)|bei uns|zu uns|chez nous|(?:we|i|wir|ich|nous|je)(?: re| m| are| am| sind| bin| sommes| suis)(?: \w+)?(?: in| at| on| an| der| au| a| rue| sur)+)\b/;

function addressMatcher(value: string): Matcher {
  const a = parseAddress(value);
  if (!a || a.street.join('').length < 4) return wholePhrase(value);
  const { long, short, bare } = streetForms(a.street), whole = wholePhrase(value);
  const common = COMMON_STREETS.has(bare) || bare.length < 4;
  const house = a.house === null ? null : a.house.replace(/^0+/, '');
  return (ts, il) => {
    const isHouse = (t: Token | undefined) => !!t?.digits && t.raw.replace(/^0+/, '') === house;
    /** The house number written digit by digit ("4 8 Maple Ave"), from token k in steps of d. */
    const digitByDigit = (k: number, d: 1 | -1): boolean => {
      let run = '';
      for (let t = ts[k]; t?.digits && t.raw.length === 1 && run.length < 5; k += d, t = ts[k]) { run = d === 1 ? run + t.raw : t.raw + run; if (run.length > 1 && run === house) return true; }
      return false;
    };
    const at = (i: number, end: number, weak: boolean): boolean => {
      let k = end;
      while (k < end + 2 && ts[k] && NUMBER_WORDS.has((ts[k] as Token).word)) k++;
      const after = ts[k], before = ts[i - 1];
      if (house !== null) {
        if (isHouse(before) || isHouse(after) || digitByDigit(i - 1, -1) || digitByDigit(k, 1)) return true;
        for (let j = end; j < end + 4; j++) if (isHouse(ts[j]) && !/^(?:uhr|h|pm|am|euros?|eur|km|min|minutes|days|people)$/.test(ts[j + 1]?.word ?? '')) return true;
      }
      if (weak) return false;
      const other = (t: Token | undefined, sep: string) => !!t?.digits && t.raw.length <= 4 && !a.numbers.has(t.raw) && sep.length <= 3 && !/[.!?\n]/.test(sep);
      if (house !== null && (other(after, after?.sep ?? '') || other(before, (ts[i] as Token).sep))) return false; // another house on that street
      if (!common) return true;
      const context = ts.slice(Math.max(0, i - 7), i).map(t => t.word).join(' ') + ' ' + ts.slice(end, end + 4).map(t => t.word).join(' ');
      return HOME_WORDS.test(context);
    };
    for (let i = 0; i < ts.length; i++) {
      for (const [list, weak] of [[long, false], [short, true]] as const) for (const p of list) {
        const end = spelled(ts, i, forReading(p, il), false, il);
        if (end > 0 && at(i, end, weak)) return true;
      }
    }
    return whole(ts, il);
  };
}

function schoolMatcher(value: string): Matcher {
  const ws = words(value), whole = wholePhrase(value);
  const own = ws.filter(w => !schoolGeneric(collapse(w)) && !ALSO_WORDS.has(collapse(w)));
  const named = ws.filter(w => !schoolGeneric(collapse(w)));
  if (!named.length) return whole;
  const saint = ws.some(w => SAINT.has(w)), p = phrase(own.length ? own : named), sure = own.length > 0 && p.text.length >= 5 && !saint;
  const lead = own.length > 1 && (own[0] as string).length >= 5 ? phrase([own[0] as string]) : null;
  const schoolNear = (ts: readonly Token[], i: number, end: number): boolean =>
    ts.slice(Math.max(0, i - 3), i).some(t => SCHOOL_WORDS.has(t.word)) || ts.slice(end, end + 3).some(t => SCHOOL_WORDS.has(t.word));
  return (ts, il) => {
    if (whole(ts, il)) return true;
    const q = forReading(p, il);
    for (let i = 0; i < ts.length; i++) {
      const end = spelled(ts, i, q, true, il);
      if (end < 0) continue;
      const next = ts[end];
      const other = !!next?.digits && next.raw.length <= 4 && next.sep.length <= 3 && !/[.!?\n]/.test(next.sep); // a house number: the street, not the school
      if (sure && !other) return true;
      if (saint && SAINT.has(ts[i - 1]?.word ?? '')) return true;
      if (schoolNear(ts, i, end)) return true;
    }
    // the first distinctive word of a longer name, next to a word for school ("Regenbogen Grundsch. Buckow")
    if (lead) for (let i = 0; i < ts.length; i++) { const end = spelled(ts, i, forReading(lead, il), false, il); if (end > 0 && schoolNear(ts, i, end)) return true; }
    return false;
  };
}

// ---- the check -------------------------------------------------------------------------------------

function compile(values: readonly PrivateValue[]): { kind: PrivateKind; match: Matcher }[] {
  const out: { kind: PrivateKind; match: Matcher }[] = [];
  for (const v of values) {
    if (!v || !(PRIVATE_KINDS as readonly unknown[]).includes(v.kind) || typeof v.value !== 'string' || !words(v.value).length) throw new TypeError('malformed private value');
    if (v.kind === 'phone') out.push({ kind: v.kind, match: phoneMatcher(v.value) });
    else if (v.kind === 'email') out.push({ kind: v.kind, match: emailMatcher(v.value) });
    else if (v.kind === 'address') out.push({ kind: v.kind, match: addressMatcher(v.value) });
    else if (v.kind === 'school') out.push({ kind: v.kind, match: schoolMatcher(v.value) });
  }
  const names = nameMatcher(values.filter(v => v.kind === 'name').map(v => v.value));
  if (names) out.push({ kind: 'name', match: names });
  return out;
}

function matchKinds(texts: readonly string[], matchers: readonly { kind: PrivateKind; match: Matcher }[]): PrivateKind[] {
  const readings: [Token[], boolean][] = [];
  for (const t of texts) {
    const s = plain(t);
    readings.push([tokens(s), false]);
    // digits written as letters ("O66O"), then letters written as digits ("M0rvanec")
    const d = s.replace(/[\dOoIl|]{3,}/g, w => (/\d/.test(w) ? w.replace(/[Oo]/g, '0').replace(/[Il|]/g, '1') : w));
    if (d !== s) readings.push([tokens(d), false]);
    const r = secondReading(s);
    if (r) readings.push([tokens(r.text, r.at), true]);
  }
  const found = new Set<PrivateKind>();
  for (const { kind, match } of matchers) if (!found.has(kind) && readings.some(([ts, il]) => match(ts, il))) found.add(kind);
  return PRIVATE_KINDS.filter(k => found.has(k));
}

/** The kinds of private value in a text. */
export function findPrivate(text: string, values: readonly PrivateValue[]): PrivateKind[] {
  return matchKinds([unescaped(text)], compile(values));
}

const ID = /(?<![0-9a-f])[0-9a-f]{64}(?![0-9a-f])/gi;

/** JSON escapes, percent signs and numeric HTML entities read as the characters they stand for (three layers deep). */
function unescaped(s: string): string {
  for (let k = 0; k < 3; k++) {
    const t = s.replace(/\\u([0-9a-f]{4})/gi, (_, h: string) => String.fromCharCode(parseInt(h, 16))).replace(/\\[nrt]/g, '\n').replace(/\\(["\\/])/g, '$1')
      .replace(/(?:%[0-9a-f]{2})+/gi, m => { try { return decodeURIComponent(m); } catch { return m; } })
      .replace(/&#(x[0-9a-f]{1,6}|\d{1,7});/gi, (m, n: string) => { const c = /^x/i.test(n) ? parseInt(n.slice(1), 16) : Number(n); return c > 0 && c < 0x110000 ? String.fromCodePoint(c) : m; });
    if (t === s) break;
    s = t;
  }
  return s;
}

function leaves(v: unknown, out: string[], depth = 0): void {
  if (typeof v === 'string') out.push(v);
  else if (typeof v === 'number') out.push(String(v));
  else if (v && typeof v === 'object' && depth < 20) for (const [k, x] of Object.entries(v)) { if (!Array.isArray(v)) out.push(k); leaves(x, out, depth + 1); }
}

/**
 * Everything in a message that can carry words: its content as it stands with escapes read, and the values of its JSON
 * fields and its tags one after the other, so a value split over fields is found too. Ids (64 hex) are not words.
 */
export function messageTexts(r: Pick<Rumor, 'content' | 'tags' | 'created_at'>): string[] {
  const fields: string[] = [], inTags = r.tags.flat().filter(x => x.replace(ID, '') !== '' && !/^[ep]$/.test(x));
  if (!r.content && !inTags.length) return [];
  let json = false;
  try { const v: unknown = JSON.parse(r.content); if (v && typeof v === 'object') { json = true; leaves(v, fields); } } catch { /* plain text */ }
  if (!json) fields.push(r.content);
  const values = (list: string[]) => unescaped(list.join('\n')).replace(ID, ' ; ');
  const out = [unescaped(r.content).replace(ID, ' ; '), String(r.created_at)];
  if (json || inTags.length) out.push(values([...fields, ...inTags]));
  // only the values, without the field names between them
  if (json) { const v: string[] = []; onlyValues(JSON.parse(r.content), v); out.push(values(v)); }
  if (inTags.length) out.push(values(r.tags.flatMap(t => t.slice(1)).filter(x => x.replace(ID, '') !== '')));
  return out.filter(t => t.trim() !== '');
}
function onlyValues(v: unknown, out: string[], depth = 0): void {
  if (typeof v === 'string' || typeof v === 'number') out.push(String(v));
  else if (v && typeof v === 'object' && depth < 20) for (const x of Object.values(v)) onlyValues(x, out, depth + 1);
}

/** The list of private values could not be read or used, so nothing can be said about a message. Carries no detail. */
export class PrivateCheckUnavailable extends Error {
  constructor() { super('the list of private values could not be read, so nothing is sent'); this.name = 'PrivateCheckUnavailable'; }
}

export interface PrivateSource {
  /** The owner's current list; read again for every message, so a new mark counts at once. */
  values: () => readonly PrivateValue[];
  /** More kinds recognised by shape alone (passwords, IBANs...). */
  shapes?: (text: string) => readonly FoundKind[];
}
export type PrivateCheck = (r: Pick<Rumor, 'content' | 'tags' | 'created_at'>) => FoundKind[];

/** The check over a whole message. Throws PrivateCheckUnavailable when the list can't be read: the caller must refuse. */
export function privateCheck({ values, shapes }: PrivateSource): PrivateCheck {
  let key = '', compiled: ReturnType<typeof compile> = [];
  return r => {
    const texts = messageTexts(r);
    if (!texts.length) return [];
    try {
      const now = values(), k = JSON.stringify(now);
      if (k !== key) { compiled = compile(now); key = k; }
      const found = new Set<FoundKind>(matchKinds(texts, compiled));
      if (shapes) for (const t of texts) for (const x of shapes(t)) found.add(x);
      return FOUND_KINDS.filter(x => found.has(x));
    } catch { throw new PrivateCheckUnavailable(); }
  };
}

/** What the agent that wrote the draft is told. */
export function refusalText(kinds: readonly FoundKind[]): string {
  return `Not sent: the draft contains private information (${kindNames(kinds)}). Write it without that. Only the owner can allow it, for this one message, on their own screen.`;
}
