// SPDX-FileCopyrightText: 2026 Serge Versillé
// SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Synalla-Commercial

// The owner's private values: home address, phone, e-mail, names and school. The network side compares every outgoing
// message with this list and holds back a message that contains one (src/private_values.ts at the root of this
// repository; its member daemon reads the list through hooks.privateValues).
//
// The list starts from what the memory knows about the owner's household: facts about the owner or a relative that
// hold an address, a phone number, an e-mail address or a school, the relatives' names, and the owner's full name, marked
// as theirs: the check holds it and the surname, but lets the first name alone pass, since the owner signs with it. Other
// people's details are left out. On the first-run page the owner adds a value, takes one off, or says which name is
// their own. Their choices are kept in the encrypted store, never in config.json; the MCP
// server has no tool that reads or changes them.

import type { Fact, MemoryStore } from './store.ts';

export const PRIVATE_KINDS = ['address', 'phone', 'email', 'name', 'school'] as const;
export type PrivateKind = (typeof PRIVATE_KINDS)[number];
/** `owner`: the owner's own full name. Lists saved before there was such a mark have none, and load as they are. */
export interface PrivateValue { kind: PrivateKind; value: string; owner?: boolean }
export const PRIVATE_KIND_NAMES: Record<PrivateKind, string> = { address: 'Home address', phone: 'Phone', email: 'E-mail', name: 'Name', school: 'School' };

/** The owner's choices: values added by hand, and values from the records they took off. */
export interface PrivateChoices { added: PrivateValue[]; off: PrivateValue[] }

const list = (s: string) => new Set(s.split(/\s+/).filter(Boolean));
const KIN = list(`child children son sons daughter daughters kid kids baby parent parents mother father mum mom dad spouse wife husband partner sibling siblings brother sister grandson
  granddaughter grandchild grandmother grandfather niece nephew family kind kinder sohn tochter mann frau partnerin mutter vater bruder schwester enkel enfant enfants fils fille mari femme conjoint conjointe mere pere frere soeur`);
/** Words that start a predicate without changing whose relative it is: has_partner, is_married_to, child_of. */
const LINK = list('has is of to name names member first eldest youngest older younger married called named relation');
const ADDRESS = list('address has_address new_address old_address previous_address former_address home_address postal_address shipping_address delivery_address mailing_address billing_address current_address private_address street_address residence adresse anschrift wohnadresse domicile');
/** These often hold a town or a sentence, so they need a street with its number. */
const LIVES = list('moved_to lives lives_in lives_at lives_on home home_is residence_is resides_in resides_at wohnt wohnt_in habite habite_a');
const PHONE = list(`phone phone_number mobile mobile_number mobile_phone telephone telephone_number tel cell cellphone cell_phone home_phone work_phone personal_phone private_phone has_phone has_phone_number
  has_mobile contact_phone contact_number whatsapp whatsapp_number telefon telefonnummer handy handynummer portable`);
const EMAIL = list('email e_mail mail email_address e_mail_address has_email personal_email private_email home_email work_email contact_email adresse_email');
const SCHOOL = list('school school_name kindergarten nursery daycare preschool primary_school elementary_school secondary_school middle_school high_school current_school schule volksschule grundschule gymnasium kita ecole college lycee creche');
/** With these the object must itself say that it is a school. */
const ATTENDS = list('attends attends_school goes_to goes_to_school student_at pupil_at enrolled_in enrolled_at has_school besucht');
const SCHOOL_WORD = /(?:schule|school|academy|gymnasium|kindergarten|\bkita\b|\bhort\b|\bkrippe\b|nursery|daycare|college|lyc[ée]e|[ée]cole|cr[èe]che|\b(?:VS|NMS|AHS|HTL|BRG|BG)\b|universit|elementary|primary)/iu;
/** A word that no name, school or place of this kind consists of: the object says something else. */
const NOT_PART = list(`the and or not no yes none unknown undecided decided his her their my our your he she they it is was are were a an in at on by of from to with for since until both two three four five one zwei drei beide
  deux trois lives live living works work working retired turned due expecting considering looking starts started start begins half past true false boys girls boy girl men women kid kids child children son daughter
  sister brother mother father wife husband partner baby twin twins family tochter sohn kind frau mann mutter vater bruder schwester familie fille filles fils enfant enfants kleines kleine kleiner madchen junge
  la le les un une der die das ein eine teacher doctor engineer architect pilot nurse lawyer austrian german french english portuguese italian spanish american british upper lower school book books bikes skis
  car seat carrier football tennis yoga church concert evening tonight morning mornings afternoon only bike bus homeschool first second third grade class name user owner home monday tuesday wednesday thursday
  friday saturday sunday january february march july august september october november december christmas easter gmbh ag inc ltd llc kg company airlines library club bank dog cat hund katze bello married single google
  freelancer freelance pregnant healthy good fine well tbd lego holidays holiday vacation driving university retired student ceo founder manager writer author artist musician
  siemens deloitte openai microsoft amazon apple post office box`);
const RELATION = /^(?:oma|opa|granny|grandma|grandpa|aunt|uncle|tante|onkel|mr|mrs|ms|dr|herr|her|his|their|our|my|son|daughter|sister|brother|wife|husband|partner|baby|child)$/;
const STREET = /(?:gasse|stra(?:ss|ß)e|str\.?|weg|platz|allee|ring|ufer|steig|zeile)$|^(?:street|st\.?|road|rd\.?|lane|ln\.?|avenue|ave\.?|drive|dr\.?|court|close|square|terrace|place|crescent|way|boulevard|blvd\.?|view|row|hill|park|rue|av\.?|bd\.?|chemin|impasse|quai|route|all[ée]e|passage|via|calle)$/iu;
const UNIT = /\b\d+[.,]?\d*\s?(?:%|sqm|m2|m²|qm|mbit|euros?|eur|days?|weeks?|months?|years?|hours?|minutes?|degrees|grad|rooms|zimmer|people|coats|posts?|letters?|kids|kinder|km)\b|%/iu;
const TITLES = /^(?:dr|mag|prof|dipl|ing|mr|mrs|ms|mx|herr|frau|jr|sr|junior|senior|phd|md|ba|ma|mba|msc|bsc|ii|iii)$/;
/** Towns and other lone words that say nothing about where someone lives or learns. */
const TOO_WIDE = /^(?:vienna|wien|graz|linz|salzburg|berlin|hamburg|munich|munchen|zurich|paris|lyon|london|leeds|dublin|boston|austria|germany|france|england|room|terminal|gate|platform|tax|residence|zimmer|holidays?|driving|music|language|dance|public|private|local|new|old|the|a|of|in|bezirk|district)$/;
/** No more than this many values from the records: a list nobody can read through would be switched off. */
const MOST = 60;
const words = (s: string) => s.split(/[^\p{L}\p{M}'’-]+/u).filter(Boolean);
const key = (v: PrivateValue) => `${v.kind}\n${v.value.normalize('NFC').replace(/\s+/g, ' ').trim().toLowerCase()}`;
const same = (s: string) => s.normalize('NFC').toLowerCase().trim();
const bare = (s: string) => same(s).normalize('NFD').replace(/\p{M}/gu, '');
const UNSPACED = /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Thai}]{2,12}$/u;
const isNameWord = (w: string) => /^\p{Lu}[\p{L}\p{M}'’-]*$/u.test(w) && w.length > 1;
const PARTICLE = /^(?:van|von|der|den|de|di|da|du|del|della|la|le|el|al|bin|ben|ibn|zu|zur|ten|ter|y|dos|das)$/i;

/** The names in an object that holds nothing but names ("Léa and Tom", "Oma Gerda", "Tomas Reuel, architect"); else none. */
function namesIn(object: string, oneSmall: boolean): string[] {
  const inside = /^[^(]*\(([^)]*)\)/.exec(object)?.[1], head = (object.split(/[(;:\d]/)[0] ?? '').trim();
  const out: string[] = [];
  for (const part of head.split(/,|\s+(?:and|und|et|&|\+)\s+/)) {
    if (UNSPACED.test(part.trim())) { out.push(part.trim()); continue; }
    let ws = words(part);
    while (ws.length > 1 && RELATION.test(bare(ws[0] as string))) ws = ws.slice(1);
    const ok = ws.length > 0 && ws.length <= 5 && ws.every((w, i) => (i > 0 && i < ws.length - 1 && PARTICLE.test(w)) || (!NOT_PART.has(bare(w)) && (isNameWord(w) || (oneSmall && ws.length === 1 && /^\p{Ll}{3,}$/u.test(w)))));
    if (!ok) break; // what follows is about the first ones ("Léa, born in Vienna")
    if (out.length && /\bin\b/.test(part)) break;
    out.push(...ws.filter(w => !PARTICLE.test(w) && w.length > 1));
    if (!/\s(?:and|und|et|&|\+)\s/.test(head) && ws.length > 1) break; // "Tomas Reuel, Architect"
  }
  return out.length || !inside ? out : namesIn(inside, false);
}

/** The street part of an object that is an address. `street`: it needs a street word, since the predicate also holds towns. */
function addressIn(object: string, street: boolean): string | null {
  const o = object.trim();
  if (/@|\d{4}-\d{2}|\b(?:gmbh|post office box|http|www)\b/i.test(o) || o.length > 160) return null;
  const ok = o.split(/[,;\n]/).some(seg => {
    const s = seg.trim(), ws = words(s);
    const typed = ws.some(w => STREET.test(w)), own = ws.filter(w => !TOO_WIDE.test(bare(w)));
    if (!/(?<!\d)\d{1,5}(?!\d)/.test(s) || UNIT.test(s) || !own.some(w => w.length >= 3 && (typed || /^\p{Lu}/u.test(w))) || (ws.length === 1 && /^\d{4,}/.test(s))) return false;
    return (typed && (own.length > 1 || own.some(w => w.length > 5) || /\d(?:st|nd|rd|th)\b/i.test(s))) || (!street && /^(?:\d{1,5}\S{0,3}\s+\p{Lu}.*|\p{Lu}.*\s\d{1,4}[\w/. -]*)$/u.test(s) && !ws.some(w => /^(?:moving|since|may|june|july|policy)$/i.test(w)));
  });
  return ok ? o : null;
}

/** A phone number that is all the object holds; a date or a serial number is none. */
function phoneIn(object: string): string | null {
  const m = /^[^\w+(]*(?:(?:tel(?:efon|ephone)?|phone|mobile?|mob|home|work|private|handy|cell)[^\w+(]*)?(\+?[\d(][\d\s()./-]{5,}\d)/i.exec(object), v = m?.[1]?.trim() ?? '', n = v.replace(/\D/g, '').length;
  return n >= 7 && n <= 15 && !/(?<!\d)\d{1,2}[./]\s?\d{1,2}[./]\s?\d{4}|\d{4}-\d{2}-\d{2}/.test(v) ? v : null;
}

function schoolIn(object: string, say: boolean): string | null {
  const o = (object.split(/[,(;]/)[0] ?? '').trim(), ws = words(o), named = SCHOOL_WORD.test(o);
  if (!ws.length || ws.length > 7 || !ws.some(w => /^\p{Lu}/u.test(w)) || (say && !named)) return null;
  if (!named && ws.some(w => NOT_PART.has(bare(w)))) return null;
  return ws.some(w => /^\p{Lu}/u.test(w) && !NOT_PART.has(bare(w)) && !TOO_WIDE.test(bare(w)) && !/^(?:volksschule|grundschule|kindergarten|schule|gymnasium|kita|ecole|lycee|college|creche|nursery|daycare|primary|elementary|high|middle|secondary|school|academy|preschool|university|universitat|universite)$/.test(bare(w))) ? o : null;
}

/** The owner's names, first name first: "Dr Anna van der Berg", "Morvanec, Anna". */
function ownerNames(owner: string): string[] {
  const plain = (owner.replace(/\([^)]*\)/g, ' ').split(/\s[-–|]\s|\s(?:and|und|et|&)\s/)[0] ?? ''), [a, b] = plain.split(',');
  const ordered = b && words(b).some(w => !TITLES.test(bare(w))) ? `${b} ${a}` : a ?? '';
  return words(ordered).filter(w => !TITLES.test(bare(w)));
}

/** Whether a name has both a first name and a surname. */
export const isFullName = (name: string): boolean => ownerNames(name).filter(w => !PARTICLE.test(w) && /\p{L}/u.test(w)).length > 1;

/** The owner's list as the records suggest it, before the owner's own choices. */
export function knownPrivate(facts: readonly Pick<Fact, 'subject' | 'predicate' | 'object'>[], owner: string): PrivateValue[] {
  const out = new Map<string, PrivateValue>();
  const add = (kind: PrivateKind, value: string | null) => { if (value === null || out.size >= MOST) return; const v = { kind, value: value.trim() }; if (privateValueProblem(kind, v.value) === null && !out.has(key(v))) out.set(key(v), v); };
  const mine = ownerNames(owner), first = same(mine[0] ?? ''), last = mine[mine.length - 1] ?? '';
  if (mine.length > 1 && last.length > 1 && (/^\p{Lu}/u.test(last) || mine.every(w => /^\p{Ll}/u.test(w)))) { const v: PrivateValue = { kind: 'name', value: mine.join(' '), owner: true }; if (privateValueProblem(v.kind, v.value) === null) out.set(key(v), v); }
  const isOwner = (s: string) => { const w = words(s).map(same); return w.length > 0 && (/^(?:owner|user|the owner|the user|me|i)$/.test(same(s)) || (first !== '' && w.includes(first) && w.every(x => mine.some(m => same(m) === x)))); };
  const predicate = (p: string) => bare(p).replace(/[^\p{L}]+/gu, '_').replace(/^_+|_+$/g, '');

  // Relatives first: facts about them count as the household's.
  const relatives = new Set<string>();
  for (const f of facts) {
    const p = predicate(f.predicate).split('_');
    if (!p.some(w => KIN.has(w)) || !p.every(w => KIN.has(w) || LINK.has(w))) continue;
    // one side of the fact is the owner, the other the relative
    const other = isOwner(f.subject) ? f.object : isOwner(f.object) ? f.subject : null;
    if (other === null) continue;
    for (const w of namesIn(other, true)) if (same(w) !== first && same(w) !== same(last)) { relatives.add(same(w)); add('name', w); }
  }
  const household = (s: string) => isOwner(s) || words(s).some(w => relatives.has(same(w))) || /^(?:home|family|household|zuhause|familie|famille|maison)$/i.test(s.trim());
  for (const f of facts) {
    if (!household(f.subject)) continue;
    const p = predicate(f.predicate), o = f.object.trim();
    if (ADDRESS.has(p) || LIVES.has(p)) add('address', addressIn(o, LIVES.has(p)));
    else if (PHONE.has(p)) add('phone', phoneIn(o));
    else if (EMAIL.has(p)) { const m = /[^\s<>,;]+@[^\s<>,;]+\.[^\s<>,;]+/.exec(o)?.[0] ?? null; if (m && !/^(?:support|info|newsletter|billing|no-?reply|shop|service|kundenservice)@/i.test(m)) add('email', m); }
    else if (SCHOOL.has(p) || ATTENDS.has(p)) add('school', schoolIn(o, ATTENDS.has(p)));
  }
  return [...out.values()];
}

/** Why a value can't be put on the list, or null. */
export function privateValueProblem(kind: string, value: string): string | null {
  if (!(PRIVATE_KINDS as readonly string[]).includes(kind)) return 'Choose what kind of value it is.';
  const v = value.trim();
  if (v.length > 200) return 'Keep it under 200 characters.';
  if (!/[\p{L}\d]/u.test(v.normalize('NFKD').replace(/[\p{Default_Ignorable_Code_Point}\p{M}\u2800\u037A]/gu, ''))) return 'Write the value to keep private.';
  if (kind === 'phone' && (v.match(/\d/g) ?? []).length < 5) return 'A phone number needs at least 5 digits.';
  if (kind === 'email' && !/^\S+@\S+\.\S+$/.test(v)) return 'An e-mail address looks like name@example.org.';
  return null;
}

/** The whole list for the owner's page: where each value comes from, and whether it is on. */
export function privateList(store: MemoryStore, owner: string): (PrivateValue & { added: boolean; on: boolean })[] {
  const c = store.privateChoices(), added = new Set(c.added.map(key)), off = new Set(c.off.map(key));
  const known = knownPrivate(store.privateFacts(), owner).filter(v => !added.has(key(v)));
  const ends = (name: string) => { const w = ownerNames(name).map(same); return w.length > 1 ? `${w[0]} ${w[w.length - 1]}` : ''; }, mine = ends(owner);
  // what the owner said about a name counts; without that, their own full name is recognised
  const own = (v: PrivateValue) => v.kind === 'name' && (v.owner ?? (mine !== '' && ends(v.value) === mine));
  // the surname stood on this list by itself once: taken off then, the full name is off too
  const isOff = (v: PrivateValue) => off.has(key(v)) || (v.owner === true && off.has(key({ kind: 'name', value: ownerNames(v.value).pop() ?? '' })));
  return [...c.added.map(v => ({ ...v, added: true, on: true })), ...known.map(v => ({ ...v, added: false, on: !isOff(v) }))]
    .map(v => { const { owner: _, ...rest } = v; return own(v) ? { ...rest, owner: true } : rest; })
    .sort((a, b) => PRIVATE_KINDS.indexOf(a.kind) - PRIVATE_KINDS.indexOf(b.kind) || a.value.localeCompare(b.value));
}

/** The values to keep back: what the outgoing check asks for. */
export function privateValues(store: MemoryStore, owner: string): PrivateValue[] {
  return privateList(store, owner).filter(v => v.on).map(({ kind, value, owner: own }) => (own ? { kind, value, owner: true } : { kind, value }));
}

/**
 * The owner puts a value on the list or takes it off. `own`: this name is, or is not, the owner's own. Returns what is
 * wrong with it, or null when done.
 */
export function setPrivate(store: MemoryStore, kind: string, value: string, on: boolean, own?: boolean): string | null {
  const wrong = privateValueProblem(kind, value);
  if (wrong) return wrong;
  if (own && kind !== 'name') return 'Only a name can be your own name.';
  if (own && !isFullName(value)) return 'Write your first name and your surname: your first name alone may be sent.';
  const c = store.privateChoices(), k = key({ kind: kind as PrivateKind, value }), before = c.added.find(x => key(x) === k), mark = own ?? before?.owner;
  const v: PrivateValue = { kind: kind as PrivateKind, value: value.trim(), ...(mark === undefined ? {} : { owner: mark }) };
  const wasAdded = before !== undefined;
  const added = c.added.filter(x => key(x) !== k), off = c.off.filter(x => key(x) !== k);
  if (on) added.push(v); // kept from now on, whatever the records say later
  else if (!wasAdded || c.off.some(x => key(x) === k)) off.push(v);
  store.setPrivateChoices({ added, off });
  return null;
}
