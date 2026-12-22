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
// only where the text uses it as a person; a street name found in many towns only with its number or words about home;
// one word of a school's name only near a word about school. The owner's own first name may be sent, since they sign
// with it; with the surname beside it, it is held.
//
// Not caught: a paraphrase, a translation, digits written as words, initials, a value encoded (base64, reversed) or
// given piece by piece over several messages. docs/trust-labels.md lists the limits and the measured rates.

import { cleanText } from './parcel.ts';
import type { Rumor } from './seal.ts';
import { ADDRESSED, AFTER_PICKUP, ARTICLES, ATTENDS, CALLED, COMMON_STREETS, COUNTED_AFTER, FIGURES, FIRST_NAMES, FLOOR_AFTER, GREETING, INDEFINITE, INNER_FORMS, INNER_OPTIONAL, FIXED, MONTHS, NAME_WITH_S, NOUNS, NUMBER_WORDS, OWNED, PARTICLES,
  ACTIONS, AFTER_A, AFTER_NEED, BEFORE_VERB, CHURCH, GIVEN_WORDS, IDEAS, PERSON_IS, PERSON_SIGNS, PERSON_SIGNS_LOOSE, PERSON_VERBS, PRONOUNS, SCHOOL_TALK, TITLES, VERBS, VERBS_BE, VERBS_HAVE, VERBS_NEED,
  PERSON_AFTER, PERSON_AFTER_LOOSE, PERSON_BEFORE, SAINT, SCHOOL_LIFE, SCHOOL_WORDS, SIGN_OFF, STREET_TYPES, UNIT_WORDS, YEARS, collapse, isCommon, schoolGeneric } from './private_words.ts';

export const PRIVATE_KINDS = ['address', 'phone', 'email', 'name', 'school'] as const;
export type PrivateKind = (typeof PRIVATE_KINDS)[number];
/**
 * A value the owner marked private, as the owner wrote it. `owner` marks the owner's own full name: it and the surname
 * are held, the first name alone may be sent. Without the mark every word of a name is held.
 */
export interface PrivateValue { kind: PrivateKind; value: string; owner?: boolean }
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

/** Stands behind the French word "à", which folds to the same letter as the article "a". Private use: never in a word. */
const TO = '\uE000';

function plain(s: string): string {
  const t = cleanText(s).replaceAll(TO, '').replace(HIDDEN, m => (/\p{M}/u.test(m) ? m : '')).normalize('NFC').replace(/(?<![\p{L}\p{M}\d])[àÀ](?=\s)/gu, '$&' + TO).normalize('NFKD').replace(HIDDEN, '');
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
  /** All capitals. */
  shout: boolean;
  /** What stands between the previous token and this one. */
  sep: string;
  /** Some letter here was written as a digit or a look-alike of l. */
  guessed: boolean;
  /** The word "à". */
  to: boolean;
}

function tokens(text: string, guessed: ReadonlySet<number> = new Set()): Token[] {
  const out: Token[] = [];
  let end = 0;
  const push = (s: string, start: number) => {
    const raw = s.toLowerCase(), digits = /^\d/.test(s);
    let g = false;
    if (guessed.size) for (let i = start; i < start + s.length; i++) if (guessed.has(i)) { g = true; break; }
    out.push({ raw, word: digits ? raw : collapse(raw), digits, capital: !digits && s[0] !== raw[0], shout: !digits && s !== raw && s === s.toUpperCase(), sep: text.slice(end, start), guessed: g, to: text[start + s.length] === TO });
    end = start + s.length + (text[start + s.length] === TO ? 1 : 0);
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

/** Scripts written without spaces between words: a name is looked for anywhere in the text. */
const UNSPACED = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Thai}]/u;
const near = (sep: string): boolean => sep.length <= 3 && !/[.!?;:\n]/.test(sep);
const GERMAN = new Set(['und', 'ist', 'nicht', 'wir', 'ich', 'mit', 'fur', 'auf', 'eine', 'einen', 'zum', 'zur', 'bitte', 'sie', 'der', 'das', 'den', 'dem', 'ihr', 'ihre', 'uns', 'unser', 'unsere', 'hat', 'wird', 'im', 'vom', 'beim', 'heisst', 'keine']);

const german = (ts: readonly Token[]): boolean => ts.some(t => GERMAN.has(t.word));

/** `given`: a first name, as far as the list shows. */
interface NamePart { p: Phrase; s: Phrase; common: boolean; given: boolean }

/** The words of the owner's own name that may be sent alone: first names, never the surname. None if there is no surname. */
function mayStandAlone(real: readonly string[]): ReadonlySet<string> {
  const out = new Set<string>();
  if (real.length > 1) for (const [k, w] of real.entries()) if (k === 0 || (k < real.length - 1 && FIRST_NAMES.has(w))) out.add(w); else break;
  if (real.length > 1) out.delete(real[real.length - 1] as string);
  return out;
}

/** Names: each word of a name counts by itself. */
function nameMatcher(values: readonly Pick<PrivateValue, 'value' | 'owner'>[]): Matcher | null {
  const parts = new Map<string, NamePart>(), full: Phrase[] = [], anywhere: string[] = [], pairs = new Set<string>();
  // The owner's first names: held only beside another name on the list. With an initial ("R. Winter")
  // a surname that is also a word counts.
  const free = new Set<string>(), initials = new Set<string>(), surnames = new Set<string>();
  for (const { value, owner } of values) {
    const [last0, first0] = value.split(','), v = owner && first0?.trim() ? `${first0} ${last0}` : value; // "Winter, Rosa"
    if (UNSPACED.test(v)) { anywhere.push(words(v).join('')); continue; }
    // "O'Brien" and "Anne-Sophie" are one word, which the text may write apart
    const split = plain(v).split(/[^\p{L}\d'’`-]+/u).map(w => w.split(/['’`-]+/).flatMap(x => words(x).join('')).filter(Boolean)).filter(w => w.length > 0);
    const joined = split.map(w => w.join('')), real = split.filter((_, k) => !PARTICLES.has(collapse(joined[k] as string)) && (joined[k] as string).length > 1 && !(owner && TITLES.has(joined[k] as string)));
    if (split.length > 1) full.push(phrase(split.flat()));
    const van = joined.indexOf('van'); // "Familie van der Berg", where "der Berg" alone is a mountain
    if (van > 0) full.push(phrase(split.slice(van).flat()));
    const alone = owner ? mayStandAlone(real.map(w => collapse(w.join('')))) : new Set<string>();
    for (const [k, w] of (real.length ? real : split).entries()) {
      const p = phrase(w);
      if (alone.has(p.text)) { free.add(p.text); initials.add(p.text[0] as string); continue; }
      const given = parts.get(p.text)?.given || (real.length > 1 ? k === 0 && !owner : GIVEN_WORDS.has(p.text) || FIRST_NAMES.has(p.text));
      parts.set(p.text, { p, s: { text: p.text + 's', cuts: p.cuts }, common: isCommon(p.text) || p.text.length <= 2, given });
      if (alone.size) surnames.add(p.text);
    }
    const [first, last] = [real[0]?.join(''), real[real.length - 1]?.join('')];
    if (first && last && first !== last) pairs.add(`${collapse(last)} ${collapse(first)}`);
  }
  if (!parts.size && !anywhere.length) return null;
  for (const w of parts.keys()) free.delete(w); // a relative with the owner's first name keeps it private
  const listed = (w: string): boolean => parts.has(w) || free.has(w);
  const all = [...parts.keys()], glued = new Set<string>(), gluedIL = new Set<string>();
  for (const a of all) {
    for (const b of all) if (a !== b && a.length + b.length >= 6) glued.add(a + b);
    for (const b of free) if (a.length + b.length >= 6) { glued.add(a + b); glued.add(b + a); }
    for (const f of ['familie', 'family', 'famille', 'team']) { glued.add(f + a); glued.add(a + f); }
  }
  for (const g of glued) gluedIL.add(oneIL(g));

  /** Whether the text uses this word, tokens i to end, as a person's name. `solid`: the word is written with a capital anyway, so only plainer signs count. */
  const asPerson = (ts: readonly Token[], i: number, end: number, solid: boolean, cased: boolean): boolean => {
    const t = ts[i] as Token, next = ts[end], after = ts[end + 1];
    let b = i - 1; // step over "von" in "Familie von Berg"
    while (b > 0 && b > i - 3 && ((PARTICLES.has((ts[b] as Token).word) && !PERSON_BEFORE.has((ts[b] as Token).word) && near((ts[b + 1] as Token).sep)) || ((ts[b] as Token).raw.length === 1 && (ts[b] as Token).capital && /^\.?\s?$/.test((ts[b + 1] as Token).sep)))) b--; // and over "T." in "Herr T. Berger"
    const prev = ts[b], prev2 = ts[b - 1], sep = (ts[b + 1] as Token).sep, next1 = next && near(next.sep) ? next : undefined;
    if (prev && (near(sep) || /^["'\s]{0,2}[:=]["'\s]{0,2}$/.test(sep)) && CALLED.has(prev.word)) return true;
    if (prev && prev2 && near(sep) && CALLED.has(prev2.word) && /^(?:is|ist|est|was|war|lautet|sie|er|elle|il|s)$/.test(prev.word)) return true;
    const capital = t.capital || !cased;
    if (!capital) return false;
    const p1 = ts[i - 1];
    if (p1?.capital && p1.raw.length === 1 && t.capital && /^(?:\.\s?|\s)$/.test(t.sep) && surnames.has(t.word) && initials.has(p1.raw)) return true; // "R. Winter"
    if (cased && p1?.capital && /^\s$/.test(t.sep) && t.capital && (FIRST_NAMES.has(p1.word) || (!solid && i > 1 && !isCommon(p1.word) && near(p1.sep) && PERSON_BEFORE.has((ts[i - 2] as Token).word)))) return true;
    if (prev && near(sep) && listed(prev.word) && (prev.capital || !cased) && (!/,/.test(sep) || pairs.has(`${prev.word} ${t.word}`))) return true;
    if (next1 && listed(next1.word) && (next1.capital || !cased) && (!/,/.test(next1.sep) || pairs.has(`${t.word} ${next1.word}`))) return true;
    if (prev && (near(sep) || /^\.\s$/.test(sep)) && (PERSON_BEFORE.has(prev.word) || (!solid && GREETING.has(prev.word)))) return true;
    if (!cased && solid) return false;
    if (prev && near(sep) && ((AFTER_PICKUP.has(prev.word) && !solid) || (ADDRESSED.has(prev.word) && !solid) || (prev.word === 'up' && !!prev2 && AFTER_PICKUP.has(prev2.word)))) return true;
    if (next1 && !next1.capital && (PERSON_AFTER.has(next1.word) || (!solid && cased && PERSON_AFTER_LOOSE.has(next1.word)))) return true;
    // "May starts school"
    if (next1 && after && (PERSON_AFTER_LOOSE.has(next1.word) || /^(?:is|ist|est)$/.test(next1.word)) && ts.slice(end + 1, end + 7).some(x => SCHOOL_WORDS.has(x.word))) return true;
    // "May's teacher", not "Berlin's parks"
    if (next?.word === 's' && /^['’`]$/.test(next.sep) && after && near(after.sep) && (!after.capital || after.raw.length > 1 && !ts.some(x => !x.digits && !x.capital)) && (!solid || MONTHS.has(t.word))) return true;
    // "Rose is 5", "Rose (5)", "Rose, 5 years old": an age, not a distance or an amount
    const verb = next1 && /^(?:is|ist|est|turns|wird|a|aged|just)$/.test(next1.word) ? 1 : 0;
    const age = ts[end + verb], then = ts[end + verb + 1];
    if (age?.digits && Number(age.raw) < 18 && (verb || /[(,]/.test(age.sep)) && (!then || (verb && /[.,;!?)\n]/.test(then.sep)) || /\)/.test(then.sep) || (near(then.sep) && (YEARS.has(then.word) && !MONTHS.has(then.word))))) return true;
    if (next1 && after && /^(?:is|ist|est)$/.test(next1.word) && /^(?:my|our|mein|meine|unser|unsere|mon|ma|notre)$/.test(after.word) && PERSON_BEFORE.has(ts[end + 2]?.word ?? '')) return true;
    if (next1 && after && /^(?:is|ist|est)$/.test(next1.word) && /^(?:allergic|sick|ill|krank|malade)$/.test(after.word)) return true;
    if (next1 && after?.capital && !solid && cased && /^(?:and|und|et)$/.test(next1.word) && !isCommon(after.word)) return true; // "Max und Lena"
    // a signature: the name alone on the last line, or right after the closing words
    if (!next && prev && cased && (SIGN_OFF.has(prev.word) || /\n/.test(sep))) return true;
    return false;
  };

  /**
   * "Daisy has a nut allergy", "Rose a oublié son doudou": the word opens a sentence and a verb follows. A verb that also
   * follows things ("Rose is my favourite colour") needs a sign of a person behind it; so does any verb after a month, a
   * place, a German noun (`solid`) or a word for an idea or a material (Hope, Olive), which open sentences by themselves.
   */
  const opensWithPerson = (ts: readonly Token[], i: number, end: number, name: string, solid: boolean): boolean => {
    let k = end;
    const joined = (t: Token | undefined): t is Token => !!t && /^(?:\s+|['’`]\s?)$/.test(t.sep);
    if (!(ts[i] as Token).capital && !solid) return false;
    while (k < end + 3 && joined(ts[k]) && BEFORE_VERB.has((ts[k] as Token).word)) k++;
    const between = ts.slice(end, k).map(t => t.word), negated = between.some(w => w === 'ne' || w === 'n'), verb = ts[k];
    if (!joined(verb) || verb.capital) return false;
    if (PERSON_VERBS.has(verb.word)) return true;
    const be = VERBS_BE.has(verb.word), need = VERBS_NEED.has(verb.word);
    if (!negated && !be && !need && !VERBS.has(verb.word) && !VERBS_HAVE.has(verb.word)) return false;
    const rest: string[] = []; // the rest of the sentence
    for (let j = k + 1; j < ts.length && j < k + 13 && !/[.!?\n]/.test((ts[j] as Token).sep); j++) rest.push((ts[j] as Token).word);
    const [w0 = '', w1 = ''] = rest, signs = rest.some(w => PERSON_SIGNS.has(w));
    if (signs || (!FIXED.has(name) && /^(?:kommt|kam|geht|ging|darf|mochte|wollte)$/.test(verb.word))) return true; // "Linde kommt morgen nicht"
    if (solid) return false;
    if (/^(?:be|sein|etre)$/.test(w0) && !PERSON_IS.has(w1) && !/^(?:there|at|with|in|da|la)$/.test(w1)) return false; // "Rose can be pruned in March"
    if (rest.some(w => PERSON_SIGNS_LOOSE.has(w)) || PERSON_IS.has(be ? w0 : '')) return true;
    if (IDEAS.has(name)) return rest.some(w => PRONOUNS.has(w)) || ACTIONS.has(w0) || (w0.length < 4 && ACTIONS.has(w1));
    if (be) return between.includes('s') || (/^(?:not|t|pas|nicht|still|also|noch|schon|encore|aussi|deja|so|very|sehr|tres|really|just)$/.test(w0) && PERSON_IS.has(w1)); // "s'est fait mal", "isn't well"
    if (need) return AFTER_NEED.has(w0);
    if (verb.word === 'a' && !negated && k === end) return AFTER_A.has(w0); // "a" and "à" are folded alike
    return true;
  };

  const counts = (ts: readonly Token[], i: number, end: number, n: NamePart, withS: boolean, cased: boolean, inGerman: boolean): boolean => {
    const t = ts[i] as Token, prev = ts[i - 1], next = ts[end], one = end === i + 1;
    if (ts.slice(i, end).some(x => x.guessed)) return true; // nobody writes the everyday word as "P1erre"
    const solid = FIXED.has(n.p.text) || (inGerman && NOUNS.has(n.p.text)), beside = prev && near(t.sep) ? prev : undefined, next1 = next && near(next.sep) ? next : undefined;
    if (beside && SAINT.has(beside.word) || (prev && /^[.\s-]{1,2}$/.test(t.sep) && SAINT.has(prev.word))) return false; // a church or a town
    if (withS) { // "Leas Schule", but not "jeans" for Jean or "Lucas" for Luca
      if (!t.capital) return false;
      if (next1 && OWNED.has(next1.word)) return true;
      if (NAME_WITH_S.has(n.s.text) || isCommon(n.s.text)) return false;
      if (!n.common || (beside && /^(?:die|the|les|bei|chez)$/.test(beside.word))) return true; // "the Reuels", "die Müllers"
      return n.p.text.length >= 5 && !!next1?.capital; // "Müllers Haus"
    }
    if (/@$/.test(t.sep)) return true; // a handle
    if (next1?.digits && ts[end + 1] && MONTHS.has((ts[end + 1] as Token).word)) return false; // "sam. 12 juin"
    const family = !!next1 && /^(?:family|familie|famille)$/.test(next1.word); // "The Taylor family"
    if (family && t.capital) return true;
    // "à Léa", but not "à Nancy", "à Noël" or "machine à rose"
    const to = !!beside?.to && !solid && n.p.text !== 'noel' && (t.capital || !n.common), article = to ? undefined : beside;
    if (article && (t.capital ? INDEFINITE : ARTICLES).has(article.word)) return false; // "ein Pfau", "the old mill"
    if (!one && cased && !t.capital && ts.slice(i + 1, end).some(x => /\s/.test(x.sep)) && ts.slice(i, end).some(x => x.raw.length > 1)) return false; // "le jeune" is not Lejeune
    // short capitals in brackets or after an article are an abbreviation ("the NGO", "missing in action (MIA)")
    if (one && t.shout && n.p.text.length <= 3 && (/\($/.test(t.sep) || (beside && ARTICLES.has(beside.word)))) return false;
    if (!n.common) {
      if (t.capital || !cased || !one) return true;
      // a small letter where others are capitals: an unlisted ordinary word, or a careless name
      return n.p.text.length >= 5 || asPerson(ts, i, end, false, false);
    }
    if (n.p.text.length <= 2 && cased && one && (!t.capital || (t.raw.length > 1 && t.shout && !ts.every(x => x.digits || x.shout)))) return false; // "AL", "LI"
    if (t.capital && article && ARTICLES.has(article.word)) return false;
    if (asPerson(ts, i, end, solid, cased)) return true;
    if (n.given && !beside && opensWithPerson(ts, i, end, n.p.text, solid || !cased)) return true;
    if (beside && ARTICLES.has(ts[i - 2]?.word ?? '') && /^(?:petite?|grande?|kleine[nrs]?|little|old|big|great)$/.test(beside.word)) return false; // "Le petit Prince"
    // a capital inside a sentence, alone ("with Grace tomorrow"), not part of a title or a street ("Baker Street")
    return !solid && t.capital && !t.shout && !!beside && !(next1?.capital) && !/["'“”«»(]/.test(t.sep) && (!beside.capital || i === 1 || /[.!?\n]/.test(beside.sep));
  };

  return (ts, il) => {
    if (anywhere.length) { const s = ts.map(t => t.raw).join(''); if (anywhere.some(a => s.includes(a))) return true; }
    if (!parts.size) return false;
    const cased = ts.some(t => t.capital), inGerman = german(ts);
    for (let i = 0; i < ts.length; i++) {
      const t = ts[i] as Token;
      if (t.digits) continue;
      for (const n of parts.values()) {
        const end = spelled(ts, i, forReading(n.p, il), false, il);
        if (end > 0 && counts(ts, i, end, n, false, cased, inGerman)) return true;
        const endS = spelled(ts, i, forReading(n.s, il), false, il);
        if (endS > 0 && counts(ts, i, endS, n, true, cased, inGerman)) return true;
      }
      if (glued.has(t.word) || (il && t.guessed && gluedIL.has(oneIL(t.word)))) return true;
      // glued with capitals ("#FamilieKoch"): two tokens with nothing between them
      const n = ts[i + 1];
      if (n && n.sep === '' && !n.digits && glued.has(collapse(t.raw + n.raw))) return true;
      for (const p of full) {
        const end = spelled(ts, i, forReading(p, il), false, il);
        if (end < 0) continue;
        const run = ts.slice(i, end).filter(x => !PARTICLES.has(x.word));
        if (ts.slice(i + 1, end).some(x => /[,.!?;:]\s/.test(x.sep))) continue;
        if (run.every(x => x.capital) || run.every(x => !x.capital)) return true;
      }
    }
    return false;
  };
}

// Country calling codes of one and two digits; the others have three.
const TWO = new Set('20 27 30 31 32 33 34 36 39 40 41 43 44 45 46 47 48 49 51 52 53 54 55 56 57 58 60 61 62 63 64 65 66 81 82 84 86 90 91 92 93 94 95 98'.split(' '));
const codeLength = (d: string): number => (d[0] === '1' || d[0] === '7' ? 1 : TWO.has(d.slice(0, 2)) ? 2 : 3);

function phoneMatcher(value: string): Matcher {
  const clean = plain(value).replace(/(?:\b(?:ext|extension|x|dw|durchwahl|poste|app)\b\.?|#)\s*\d{1,6}\s*$/i, '');
  const several = clean.split(/[/;,\n]|\b(?:or|oder|ou|and|und|et)\b/i).filter(p => p.replace(/\D/g, '').length >= 7);
  const each = (several.length > 1 ? several : [clean]).map(onePhone);
  return (ts, il) => each.some(m => m(ts, il));
}

const validCode = (d: string): boolean => d === '1' || d === '7' || (d.length === 2 && TWO.has(d)) || (d.length === 3 && codeLength(d) === 3 && !/^[0147]/.test(d));

function onePhone(value: string): Matcher {
  const s = plain(value).trim(), plus = /^[^\d]*\+/.test(s);
  let d = s.replace(/\(0\)/, '').replace(/\D/g, ''), code: string | null = null;
  if (plus || d.startsWith('00')) {
    if (!plus) d = d.slice(2);
    code = d.slice(0, codeLength(d));
    d = d.slice(code.length);
  }
  const local = d.replace(/^0+/, '');
  // "43 660 4182297": a country code typed without its plus
  const bare = code === null && !/^\D*0/.test(s) && d.length >= 11 ? d.slice(0, codeLength(d)) : null;
  const short = bare !== null && validCode(bare) ? onePhone(d.slice(bare.length)) : null;
  if (local.length < 5) return wholePhrase(value);
  return (ts, il) => {
    if (short?.(ts, il)) return true;
    for (let i = 0; i < ts.length; i++) {
      if (!(ts[i] as Token).digits) continue;
      let run = '';
      for (let j = i; j < ts.length && run.length <= local.length + 6; j++) {
        const t = ts[j] as Token;
        if (!t.digits || (j > i && t.sep.length > 6)) break;
        run += t.raw;
        if (run.endsWith(local)) {
          const pre = run.slice(0, -local.length).replace(/^00/, '');
          if (pre === '' || pre === '0') return true;
          if (code !== null ? pre === code || pre === code + '0' : (validCode(pre) || validCode(pre.replace(/0$/, ''))) && (pre !== '1' || local.length === 10)) return true;
        }
        // the number without its area code, when no other digits stand before it
        const before = ts[i - 1];
        if (run.length >= 7 && local.endsWith(run) && !(before?.digits && before.raw.length >= 3 && /^[) ./-]{1,2}$/.test((ts[i] as Token).sep))) return true;
      }
    }
    return false;
  };
}

const EMAIL_JOIN = new Set(['at', 'dot', 'punkt', 'point', 'arobase', 'klammeraffe', 'underscore', 'unterstrich', 'tiret', 'dash', 'hyphen', 'minus', 'bindestrich', 'hy']);
function emailMatcher(value: string): Matcher {
  const s = (/[^\s<>,;]+@[^\s<>,;]+/.exec(plain(value))?.[0] ?? '').trim(), at = s.lastIndexOf('@');
  if (at < 1) return wholePhrase(value);
  const local = words((s.slice(0, at).split('+')[0] || s.slice(0, at))).join(''), host = s.slice(at + 1).toLowerCase(), hosts = [host];
  if (/^(?:gmail|googlemail)\.com$/.test(host)) hosts.push(host === 'gmail.com' ? 'googlemail.com' : 'gmail.com');
  // "lea.morvanec at gmail": the ending may be missing after an "at", when the part before it is not a short word
  const wants = hosts.map(h => { const d = words(h), whole = local + d.join(''); return { whole, enough: local.length >= 6 && d.length > 1 ? whole.length - (d[d.length - 1] as string).length : whole.length }; });
  const walk = (ts: readonly Token[], i: number, want: string, enough: number, cut: number, il: boolean): boolean => {
    let pos = 0, skipped = 0, at = false;
    for (let j = i; j < ts.length; j++) {
      const t = ts[j] as Token, r = il ? oneIL(t.raw) : t.raw;
      if (j > i && t.sep.length > 12) return false;
      if (pos === cut && /@/.test(t.sep)) at = true;
      if (want.startsWith(r, pos)) { skipped = 0; pos += r.length; if (pos === want.length || (at && pos === enough)) return true; }
      else if (pos === 0 || ++skipped > 6 || !(EMAIL_JOIN.has(t.raw) || (pos === cut && t.raw === 'a') || (pos === cut && !/@/.test(t.sep) && (/\+/.test(t.sep) || t.raw === 'plus' || (ts[j - 1] as Token).raw === 'plus')))) return false;
      else if (pos === cut && EMAIL_JOIN.has(t.raw)) at = true;
    }
    return false;
  };
  return (ts, il) => wants.some(w => { const want = il ? oneIL(w.whole) : w.whole; return ts.some((_, i) => walk(ts, i, want, w.enough, local.length, il)); });
}

/** Every way to write a street: short forms inside it, its street word long, short, apart or together. */
function streetForms(own: readonly string[]): { long: Phrase[]; short: Phrase[]; bare: string[] } {
  const long = new Map<string, Phrase>(), short = new Map<string, Phrase>(), inner: string[][] = [[...own]];
  own.forEach((w, k) => {
    for (const g of INNER_FORMS) if (g.includes(w) && own.length > 1) for (const o of g) if (o !== w) inner.push(own.map((x, n) => (n === k ? o : x)));
    if (INNER_OPTIONAL.has(w) && own.length > 2) inner.push(own.filter((_, n) => n !== k));
  });
  for (const ws of [...inner]) { const less = ws.filter(w => !/^(?:du|des?|la|les|der|den|dem|the)$/.test(w)); if (less.length < ws.length && less.length > 0 && !(less.length === 1 && isCommon(collapse(less[0] as string)) && ws.length === 2 && less[0]!.length < 6)) { inner.push(less); const k = ws.findIndex(w => !less.includes(w)); inner.push(ws.filter((_, n) => n !== k)); } }
  let bare: string[] = [...own];
  for (const ws of inner) {
    const add = (list: string[], weak: boolean) => { const p = phrase(list); if (p.text.length >= 3) (weak ? short : long).set(p.text, p); };
    add(ws, false);
    for (const group of STREET_TYPES) for (const at of new Set([ws.length - 1, 0])) {
      const w = ws[at] as string;
      for (const form of group) {
        const head = w === form ? '' : at === ws.length - 1 && w.endsWith(form) && w.length - form.length >= 3 && form.length > 2 ? w.slice(0, -form.length) : null;
        if (head === null || (head === '' && ws.length < 2)) continue;
        const rest = ws.filter((_, k) => k !== at);
        if (ws === inner[0]) bare = head ? [...rest, head] : rest;
        for (const other of group) if (other !== form) add(head ? [...rest, head, other] : at === 0 ? [other, ...rest] : [...rest, other], other.length < 2);
      }
    }
  }
  return { long: [...long.values()], short: [...short.values()], bare };
}

/** The street with its name cut short ("rue de la Rép'", "Boxhag. Str."), with its street word written in full or short. */
function clipped(own: readonly string[]): Phrase[] {
  const out = new Map<string, Phrase>();
  for (const at of new Set([0, own.length - 1])) for (const group of STREET_TYPES) {
    if (own.length < 2 || !group.includes(own[at] as string)) continue;
    const k = at === 0 ? own.length - 1 : at - 1, w = own[k] as string; // the word farthest from "rue", nearest to "Straße"
    for (let n = 3; w.length >= 6 && n < w.length - 1; n++) for (const type of group) {
      const p = phrase(own.map((x, j) => (j === at ? type : j === k ? w.slice(0, n) : x)));
      out.set(p.text, p);
    }
  }
  return [...out.values()];
}

interface Address { street: string[]; houses: Set<string>; name: string[] }
/** The street and house number in an address, wherever its lines put them; null when there is no such part. */
function parseAddress(value: string): Address | null {
  const parts: (Address & { score: number })[] = [];
  let before: string[] = [];
  for (const seg of plain(value).replace(/(\d[a-z]?(?: ?bis)?),\s+(?=(?:rue|r|av|ave|avenue|bd|boulevard|place|pl|chemin|ch|impasse|quai|route|allee)\b)/gi, '$1 ').split(/[,;\n|]+/)) {
    const ts: Token[] = [];
    for (const t of tokens(seg.replace(/['’`]/g, ''))) {
      const last = ts[ts.length - 1];
      if (last?.digits && t.sep === '' && /^(?:st|nd|rd|th)$/.test(t.raw)) { last.raw += t.raw; last.digits = false; } else ts.push({ ...t });
    }
    const isWord = (t: Token) => !t.digits && t.raw.length > 1 && !UNIT_WORDS.has(t.word);
    const first = ts.findIndex(isWord), last = ts.length - 1 - [...ts].reverse().findIndex(isWord);
    if (first < 0) continue;
    const street = ts.slice(first, last + 1).map(t => t.raw), houses = new Set<string>();
    const ends = [street[0], street[street.length - 1]];
    const typed = STREET_TYPES.some(g => ends.some((w, n) => g.some(f => w === f || (n === 1 && f.length > 2 && !!w?.endsWith(f)))));
    // The number beside the street is the house; one after "Apt" or "#" is a door, unless there is no other.
    let k = last + 1;
    while (ts[k] && NUMBER_WORDS.has((ts[k] as Token).word)) k++;
    const behind = ts[k], door = !behind?.digits || /#/.test(behind.sep);
    if (behind?.digits && !door) houses.add(behind.raw);
    k = first - 1;
    while (ts[k] && !(ts[k] as Token).digits && ((ts[k] as Token).raw.length === 1 || /^(?:bis|ter|quater)$/.test((ts[k] as Token).raw))) k--;
    const ahead = ts[k];
    const postcode = !!ahead?.digits && ahead.raw.length >= 4 && !typed;
    if (ahead?.digits && !postcode) houses.add(ahead.raw);
    const numbered = houses.size > 0;
    if (!numbered) for (const t of ts) if (t.digits && t.raw.length <= 4) houses.add(t.raw);
    parts.push({ street, houses: postcode ? new Set() : houses, name: before, score: (typed ? 2 : 0) + (numbered ? 1 : 0) });
    before = ts.some(t => t.digits) ? [] : street;
  }
  parts.sort((a, b) => b.score - a.score); // the sort is stable: the first of equals stays first
  return parts[0] ?? null;
}

const HOME_WORDS = /\b(?:live|lives|living|(?:my|our|at) home|home is|address|wohne|wohnen|wohnt|wohnung|zuhause|daheim|adresse|anschrift|habite|habitons|habitent|domicile|moved|umgezogen|doorbell|our (?:house|home|flat|place|door|street)|my (?:house|home|flat|place|door|street)|bei uns|zu uns|chez (?:nous|moi))\b/;
// "we are in", right before the street
const WE_ARE = /\b(?:we|i|wir|ich|nous|je)(?: re| m| are| am| sind| bin| sommes| suis)(?: \w+)?(?: (?:in|at|on|an|der|au|a|ru|sur))+$/;
const NOT_THERE = /\b(?:near|nearby|nahe|pres|proche|neben|behind|hinter|derriere|close to|next to|around)\b/;
// Postcodes that name a single home (Ireland) or a few (United Kingdom).
const FINE_POSTCODE = /\b(?:[a-z]\d[\dw]\s?[a-z\d]{4}|[a-z]{1,2}\d[a-z\d]?\s?\d[a-z]{2})\b/i;

/** Digits that can be a house number here: not a time, a date, an amount, and (for `other`) not a floor. */
function houseNumber(ts: readonly Token[], k: number, other: boolean): boolean {
  const t = ts[k], prev = ts[k - 1], next = ts[k + 1];
  if (!t?.digits || t.raw.length > 5) return false;
  if (prev && MONTHS.has(prev.word) && /^\s$/.test(t.sep)) return false;
  if (prev && /^(?:bus|line|linie|tram|ligne|since|seit|depuis|um)$/.test(prev.word)) return false;
  if (!next) return true;
  if (next.digits && (next.sep === ':' || (next.sep === '.' && next.raw.length === 2))) return false;
  if (next.sep.length <= 2 && COUNTED_AFTER.has(next.word) && !(next.sep === '' && next.raw.length === 1)) return false;
  return !(other && next.sep.length <= 2 && FLOOR_AFTER.has(next.word));
}

function addressMatcher(value: string): Matcher {
  const a = parseAddress(value), fine = FINE_POSTCODE.exec(plain(value))?.[0];
  const code = fine ? wholePhrase(fine) : null, single = !!fine && /^[a-z]\d[\dw]\s?[a-z\d]{4}$/i.test(fine);
  if (UNSPACED.test(value)) { // "北京市朝阳区建国路88号": the whole, or the street and number alone
    const all = tokens(plain(value)).map(t => t.raw).join(''), street = /[^省市区县]{4,}$/u.exec(all)?.[0] ?? all;
    return ts => ts.map(t => t.raw).join('').includes(street);
  }
  if (!a || a.street.join('').length < 4) { const w = wholePhrase(value); return (ts, il) => w(ts, il) || !!code?.(ts, il); }
  const { long, short, bare } = streetForms(a.street), whole = wholePhrase(value), b = phrase(bare);
  const common = COMMON_STREETS.has(b.text) || b.text.length < 4 || bare.every(w => isCommon(collapse(w)) || schoolGeneric(collapse(w)));
  const codes = new Set(value.match(/\d{4,}/g) ?? []); // its own postcode is not "another house"
  const houses = new Set([...a.houses].map(h => h.replace(/^0+/, '')));
  // "rue de la Rép'": the last word of the name cut short, counted only beside its own house number
  short.push(...clipped(a.street));
  const named = a.name.length ? long.map(p => phrase([...a.name, p.text])) : [];
  if (!common && b.text.length >= 5) short.push(b); // "Ziegler 41"
  return (ts, il) => {
    if (single && code?.(ts, il)) return true;
    let another = false; // another house on the same street, which shares a British postcode
    const isHouse = (k: number) => !!ts[k]?.digits && houses.has((ts[k] as Token).raw.replace(/^0+/, '')) && houseNumber(ts, k, false);
    /** The house number written digit by digit ("4 8 Maple Ave"), from token k in steps of d. */
    const digitByDigit = (k: number, d: 1 | -1): boolean => {
      let run = '';
      for (let t = ts[k]; t?.digits && t.raw.length === 1 && run.length < 5; k += d, t = ts[k]) { run = d === 1 ? run + t.raw : t.raw + run; if (run.length > 1 && houses.has(run)) return true; }
      return false;
    };
    const at = (i: number, end: number, weak: boolean): boolean => {
      let k = end, j = i - 1;
      while (k < end + 2 && ts[k] && NUMBER_WORDS.has((ts[k] as Token).word)) k++;
      while (j > i - 4 && ts[j] && !(ts[j] as Token).digits && ((ts[j] as Token).raw.length === 1 || /^(?:bis|ter|on|in|at|der|dem|an|of|the)$/.test((ts[j] as Token).raw))) j--;
      if (isHouse(j) || isHouse(k) || digitByDigit(i - 1, -1) || digitByDigit(k, 1)) return true;
      if (weak) return false;
      for (let n = end; n < end + 4; n++) if (isHouse(n) && !(n > end && /^(?:at|um|to|ab|from)$/.test((ts[n - 1] as Token).word))) return true;
      // another house on that street: its number right behind, or right before
      const after = ts[k], ahead = ts[i - 1], sep = (ts[i] as Token).sep;
      if (houses.size && ((after && /^\s*#?$/.test(after.sep) && after.raw.length <= 3 && houseNumber(ts, k, true)) || (ahead && ahead.raw.length <= 4 && /^,?\s$/.test(sep) && houseNumber(ts, i - 1, true)))) { another = true; return false; }
      if (ts[end] && /^,?\s$/.test((ts[end] as Token).sep) && codes.has((ts[end] as Token).raw) && !houses.has((ts[end] as Token).raw)) return true; // the street with its postcode
      if (!common) return true;
      const earlier = ts.slice(Math.max(0, i - 5), i).map(t => t.word).join(' ').split(/ (?:and|und|et|but) /).pop() as string, later = ts.slice(end, end + 4).map(t => t.word).join(' ');
      return (HOME_WORDS.test(earlier) || HOME_WORDS.test(later) || WE_ARE.test(earlier)) && !NOT_THERE.test(earlier);
    };
    for (let i = 0; i < ts.length; i++) {
      for (const p of long) { const end = spelled(ts, i, forReading(p, il), false, il); if (end > 0 && at(i, end, false)) return true; }
      for (const p of short) { const end = spelled(ts, i, forReading(p, il), false, il); if (end > 0 && at(i, end, true)) return true; }
      for (const p of named) if (spelled(ts, i, forReading(p, il), false, il) > 0) return true;
    }
    return whole(ts, il) || (!another && !!code?.(ts, il));
  };
}

function schoolMatcher(value: string): Matcher {
  const ws = words(value), whole = wholePhrase(value);
  const named = ws.filter(w => !schoolGeneric(collapse(w))), own = named.filter(w => !isCommon(collapse(w)) && !FIGURES.has(collapse(w)));
  if (!named.length) return whole;
  // A street ("Volksschule Neubaugasse"), a saint or a famous person needs the school beside it.
  const p = phrase(own.length ? own : named), last = own[own.length - 1] ?? '', street = /(?:gasse|strasse|weg|platz|allee|street|road|lane|avenue)$/.test(last);
  // Two distinctive words together are the school's full name. One alone may be the hill or the street it is named after.
  const sure = own.length > 1 && p.text.length >= 5 && !street && !ws.some(w => SAINT.has(w));
  // one distinctive word of a longer name, next to a word for school ("Regenbogen Grundsch.", "école Jaurès")
  const single = named.length > 1 ? named.filter(w => w.length >= 4 && (own.includes(w) || FIGURES.has(collapse(w)))).map(w => phrase([w])) : [];
  if (UNSPACED.test(value)) { const v = words(value).join(''); return ts => ts.map(t => t.raw).join('').includes(v); }
  const attends = (ts: readonly Token[], i: number): boolean => ts.slice(Math.max(0, i - 5), i).some(t => ATTENDS.has(t.word)) || /\b(?:she|he|sie|er|elle|il|daughter|son|girl|boy|twins|two|tochter|sohn|kind|kleine|kleiner|bub|madel|zwillinge|fille|fils|child|petite?|grande?)(?: s| is| are| ist| sind| est| sont| lernt| learns| finishes| loves it| wechselt(?: \w+){0,2})(?: \w+)?(?: at| in| im| am| an| a| au| aux| der| den| the)+(?: st)?$/.test(ts.slice(Math.max(0, i - 6), i).map(t => t.word).join(' '));
  /** "école élém. des Glycines", "Village school": nothing but a small word between. */
  const beside = (ts: readonly Token[], i: number, end: number): boolean => {
    let k = i - 1;
    while (k > i - 4 && ts[k] && /^(?:des?|du|la|les|zur|zum|the|of)$/.test((ts[k] as Token).word)) k--;
    return SCHOOL_WORDS.has(ts[k]?.word ?? '') || (!!(ts[i] as Token).capital && !!ts[end] && near((ts[end] as Token).sep) && SCHOOL_WORDS.has((ts[end] as Token).word));
  };
  const schoolNear = (ts: readonly Token[], i: number, end: number): boolean => attends(ts, i) || ts.slice(Math.max(0, i - 3), i).some(t => SCHOOL_WORDS.has(t.word)) || ts.slice(Math.max(0, i - 4), i).some(t => SCHOOL_LIFE.has(t.word)) || ts.slice(end, end + 3).some(t => SCHOOL_WORDS.has(t.word) || SCHOOL_LIFE.has(t.word));
  /** A word that is only about school ("Elternabend", "cantine", "homework") in the same sentence. */
  const talk = (ts: readonly Token[], i: number, end: number): boolean => {
    const about = (k: number, t = ts[k] as Token) => SCHOOL_TALK.has(t.word) || (/^c[em]$/.test(t.raw) && ts[k + 1]?.sep === '' && /^[12]$/.test((ts[k + 1] as Token).raw)) || // "CE1"
      (/^[1-9]$/.test(t.raw) && ts[k + 1]?.sep === '' && /^[a-e]$/.test((ts[k + 1] as Token).raw) && /^(?:der|die|class|klasse)$/.test(ts[k - 1]?.word ?? '')) || // "in der 2b"
      (t.word === 'section' && /^(?:petite|moyenne|grande)$/.test(ts[k - 1]?.word ?? '')) ||
      (t.raw === 's' && ts[k - 1]?.raw === 'v' && t.sep === '.') || // "V.S."
      (/^schul|schulen?$|^eltern|^klassen/.test(t.word) && !/^schul(?:d|ter|z)/.test(t.word));
    const ends = (k: number) => /[.!?\n]\s/.test((ts[k] as Token).sep) && (ts[k - 1] as Token).raw.length > 1; // not after "V.S." or "2."
    for (let k = i - 1; k >= 0 && k > i - 13 && !ends(k + 1); k--) if (about(k)) return true;
    for (let k = end; k < ts.length && k < end + 12 && !ends(k); k++) if (about(k)) return true;
    return false;
  };
  return (ts, il) => {
    if (whole(ts, il)) return true;
    const q = forReading(p, il), cased = ts.some(t => t.capital);
    for (let i = 0; i < ts.length; i++) {
      const end = spelled(ts, i, q, true, il), t = ts[i] as Token;
      if (end > 0) {
        if (own.length && i === 0 && end === ts.length) return true; // a topic or tag that is only this name
        if (own.length ? schoolNear(ts, i, end) || talk(ts, i, end) : beside(ts, i, end) || (attends(ts, i) && (t.capital || !cased))) return true;
        // everyday words with a capital, in a sentence about school: "la cantine des Tilleuls", not "avenue des Tilleuls"
        const lead = ts.slice(Math.max(0, i - 3), i), led = named.length > 1 || /^(?:des?|du|aux|les)$/.test(ts[i - 1]?.word ?? '');
        if (!own.length && cased && t.capital && !t.shout && led && !german(ts) && !ws.some(w => SAINT.has(w)) && !lead.some(x => STREET_TYPES.some(g => g.includes(x.raw))) && talk(ts, i, end)) return true;
        const next = ts[end];
        if (own.length && next && /^[1-8]$/.test(next.raw) && ts[end + 1]?.sep === '' && /^[a-d]$/.test((ts[end + 1] as Token).word)) return true; // class 3b
        const house = !!next && /^\s$/.test(next.sep) && next.raw.length <= 4 && houseNumber(ts, end, true) && !(ts[end + 1]?.sep === '' && !ts[end + 1]?.digits); // the street, not the school
        const word = cased && !t.capital && !!ts[i - 1] && ARTICLES.has((ts[i - 1] as Token).word); // "les glycines"
        const some = !!ts[i - 1] && INDEFINITE.has((ts[i - 1] as Token).word); // "ein Schmetterling"
        if (sure && !house && !word && !some) return true;
      }
      // "en 5e primaire à St-Joseph", but not the church of that name
      const saint = SAINT.has(ts[i - 1]?.word ?? '') && !ts.slice(Math.max(0, i - 4), end + 3).some(x => CHURCH.has(x.word));
      if (end > 0 && saint && (attends(ts, i) || ts.slice(Math.max(0, i - 5), i).some(x => SCHOOL_WORDS.has(x.word) || SCHOOL_LIFE.has(x.word)))) return true;
      for (const w of single) { const e = spelled(ts, i, forReading(w, il), false, il); if (e > 0 && (schoolNear(ts, i, e) || (!FIGURES.has(w.text) && talk(ts, i, e)))) return true; }
    }
    return false;
  };
}

// ---- the check -------------------------------------------------------------------------------------

function compile(values: readonly PrivateValue[]): { kind: PrivateKind; match: Matcher }[] {
  const out: { kind: PrivateKind; match: Matcher }[] = [];
  for (const v of values) {
    if (!v || !(PRIVATE_KINDS as readonly unknown[]).includes(v.kind) || typeof v.value !== 'string' || (v.owner !== undefined && typeof v.owner !== 'boolean') || !words(v.value).length) throw new TypeError('malformed private value');
    if (v.kind === 'phone') out.push({ kind: v.kind, match: phoneMatcher(v.value) });
    else if (v.kind === 'email') out.push({ kind: v.kind, match: emailMatcher(v.value) });
    else if (v.kind === 'address') out.push({ kind: v.kind, match: addressMatcher(v.value) });
    else if (v.kind === 'school') out.push({ kind: v.kind, match: schoolMatcher(v.value) });
  }
  const names = nameMatcher(values.filter(v => v.kind === 'name'));
  if (names) out.push({ kind: 'name', match: names });
  return out;
}

function matchKinds(texts: readonly string[], matchers: readonly { kind: PrivateKind; match: Matcher }[]): PrivateKind[] {
  const readings: [Token[], boolean][] = [];
  for (const t of texts) {
    const s = plain(t);
    readings.push([tokens(s), false]);
    const inside = s.replace(/<\/?[a-z][^<>]{0,200}>/gi, ''); // the same without HTML tags
    if (inside !== s) readings.push([tokens(inside), false]);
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
      .replace(/&nbsp;/gi, ' ').replace(/&amp;/gi, '&').replace(/&lt;/gi, '<').replace(/&gt;/gi, '>').replace(/&(?:quot|apos);/gi, "'")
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
  constructor() { super('Not sent: the list of private values could not be read, so no message can be checked. Tell the owner; sending again will not help.'); this.name = 'PrivateCheckUnavailable'; }
}

export interface PrivateSource {
  /** The owner's current list; read again for every message, so a new mark counts at once. */
  values: () => readonly PrivateValue[];
  /** More kinds recognised by shape alone (passwords, IBANs...). */
  shapes?: (text: string) => readonly FoundKind[];
}
type Message = Pick<Rumor, 'content' | 'tags' | 'created_at'>;
export interface PrivateCheck {
  (r: Message): FoundKind[];
  /** For the owner's screen only: which values on the list were found, so the owner can take a wrong one off. */
  matched?: (r: Message) => PrivateValue[];
}

/** The check over a whole message. Throws PrivateCheckUnavailable when the list can't be read: the caller must refuse. */
export function privateCheck({ values, shapes }: PrivateSource): PrivateCheck {
  let key = '', compiled: ReturnType<typeof compile> = [];
  const check: PrivateCheck = r => {
    const texts = messageTexts(r);
    if (!texts.length) return [];
    try {
      const now = values(), k = JSON.stringify(now);
      if (!Array.isArray(now)) throw new TypeError('not a list');
      if (k !== key) { compiled = compile(now); key = k; }
      const found = new Set<FoundKind>(matchKinds(texts, compiled));
      if (shapes) for (const t of texts) for (const x of shapes(t)) found.add(x);
      return FOUND_KINDS.filter(x => found.has(x));
    } catch { throw new PrivateCheckUnavailable(); }
  };
  check.matched = r => { try { const texts = messageTexts(r); return values().filter(v => matchKinds(texts, compile([v])).length > 0).map(v => ({ ...v })); } catch { return []; } };
  return check;
}

/** What the agent that wrote the draft is told. */
export function refusalText(kinds: readonly FoundKind[]): string {
  return `Not sent: the draft contains private information (${kindNames(kinds)}). Write it without that. If you see nothing like it in the draft, tell the owner instead of sending it again. Only the owner can allow it, for this one message, on their own screen.`;
}
