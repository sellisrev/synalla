// SPDX-FileCopyrightText: 2026 Serge Versillé
// SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Synalla-Commercial

// The owner's private values: home address, phone, e-mail, names and school. The network side compares every outgoing
// message with this list and holds back a message that contains one (src/private_values.ts at the root of this
// repository; its member daemon reads the list through hooks.privateValues).
//
// The list starts from what the memory knows about the owner's household: facts about the owner or a relative that
// hold an address, a phone number, an e-mail address or a school, the relatives' names, and the owner's surname. Other
// people's details are left out, and so is the owner's own first name, which they sign with. On the first-run page the
// owner adds a value or takes one off. Their choices are kept in the encrypted store, never in config.json; the MCP
// server has no tool that reads or changes them.

import type { Fact, MemoryStore } from './store.ts';

export const PRIVATE_KINDS = ['address', 'phone', 'email', 'name', 'school'] as const;
export type PrivateKind = (typeof PRIVATE_KINDS)[number];
export interface PrivateValue { kind: PrivateKind; value: string }
export const PRIVATE_KIND_NAMES: Record<PrivateKind, string> = { address: 'Home address', phone: 'Phone', email: 'E-mail', name: 'Name', school: 'School' };

/** The owner's choices: values added by hand, and values from the records they took off. */
export interface PrivateChoices { added: PrivateValue[]; off: PrivateValue[] }

const KIN = new Set(['child', 'children', 'son', 'sons', 'daughter', 'daughters', 'kid', 'kids', 'baby', 'parent', 'parents', 'mother', 'father', 'mum', 'mom', 'dad', 'spouse', 'wife', 'husband', 'partner',
  'sibling', 'brother', 'sister', 'grandson', 'granddaughter', 'grandchild', 'grandmother', 'grandfather', 'niece', 'nephew', 'family']);
/** Words that start a predicate without changing whose relative it is: has_partner, is_married_to, child_of. */
const LINK = new Set(['has', 'is', 'of', 'to', 'name', 'names', 'member', 'first', 'eldest', 'youngest', 'older', 'younger', 'married', 'called', 'named', 'relation']);
const PHONE = new Set(['phone', 'mobile', 'telephone', 'tel', 'cell', 'cellphone', 'handy', 'number', 'home', 'work', 'has', 'contact']);
const SCHOOL = new Set(['school', 'kindergarten', 'nursery', 'daycare', 'preschool', 'attends', 'enrolled', 'goes', 'starts', 'in', 'at', 'to', 'name', 'student', 'pupil', 'of', 'current']);
const NOT_A_NAME = /^(?:The|And|Kids?|Children|Child|Family|Son|Daughter|Sister|Brother|Mother|Father|Wife|Husband|Partner|Baby|Twins?|Two|Three|None|Unknown|His|Her|Their|My|Our|Tochter|Sohn|Kinder|Kind|Frau|Mann|Mutter|Vater|Oma|Opa|Bruder|Schwester|Familie|Fille|Fils|Enfants?|Dr|Mr|Mrs|Ms|Herr|User|Owner|Yes|No|January|February|March|April|May|June|July|August|September|October|November|December)$/;
const words = (s: string) => s.split(/[^\p{L}\p{M}'’-]+/u).filter(Boolean);
const nameWords = (s: string) => words(s).filter(w => /^\p{Lu}[\p{Ll}\p{M}]/u.test(w) && !NOT_A_NAME.test(w));
const key = (v: PrivateValue) => `${v.kind}\n${v.value.normalize('NFC').replace(/\s+/g, ' ').trim().toLowerCase()}`;
const same = (s: string) => s.normalize('NFC').toLowerCase().trim();

/** The owner's list as the records suggest it, before the owner's own choices. */
export function knownPrivate(facts: readonly Pick<Fact, 'subject' | 'predicate' | 'object'>[], owner: string): PrivateValue[] {
  const out = new Map<string, PrivateValue>();
  const add = (kind: PrivateKind, value: string) => { const v = { kind, value: value.trim() }; if (privateValueProblem(kind, v.value) === null && !out.has(key(v))) out.set(key(v), v); };
  const mine = words(owner), first = same(mine[0] ?? '');
  if (mine.length > 1) add('name', mine[mine.length - 1] as string);
  const isOwner = (s: string) => { const w = words(s).map(same); return w.length > 0 && (/^(?:owner|user|the owner|the user|me|i)$/.test(same(s)) || (first !== '' && w[0] === first && w.every(x => mine.some(m => same(m) === x)))); };
  const tokens = (p: string) => p.toLowerCase().split(/[^\p{L}]+/u).filter(Boolean);
  const only = (p: string[], set: Set<string>, must: RegExp) => p.some(w => must.test(w)) && p.every(w => set.has(w));

  // Relatives first: facts about them count as the household's.
  const relatives = new Set<string>();
  for (const f of facts) {
    const p = tokens(f.predicate);
    if (!p.some(w => KIN.has(w)) || !p.every(w => KIN.has(w) || LINK.has(w))) continue;
    // one side of the fact is the owner, the other the relative
    const other = isOwner(f.subject) ? f.object : isOwner(f.object) ? f.subject : null;
    if (other === null) continue;
    for (const w of nameWords(other)) if (!mine.some(m => same(m) === same(w))) { relatives.add(same(w)); add('name', w); }
  }
  const household = (s: string) => isOwner(s) || words(s).some(w => relatives.has(same(w))) || /^(?:home|family|household|zuhause|familie|famille|maison)$/i.test(s.trim());
  for (const f of facts) {
    if (!household(f.subject)) continue;
    const p = tokens(f.predicate), o = f.object.trim();
    if (p.some(w => /^(?:address|adresse|lives|residence|home|anschrift|domicile)$/.test(w)) && !p.some(w => /^(?:email|mail|work|office|ip|web)$/.test(w)) && /\p{L}{3}/u.test(o) && /(?<!\d)\d{1,4}(?!\d)/.test(o) && !/@|\d{4}-\d{2}/.test(o)) add('address', o);
    if (only(p, PHONE, /^(?:phone|mobile|telephone|tel|cell|cellphone|handy)$/) && (o.match(/\d/g) ?? []).length >= 7) add('phone', /\+?[\d(][\d\s()./-]{5,}\d/.exec(o)?.[0] ?? '');
    if (p.some(w => /^(?:email|mail|e)$/.test(w))) { const m = /[^\s<>,;]+@[^\s<>,;]+\.[^\s<>,;]+/.exec(o); if (m) add('email', m[0]); }
    if (only(p, SCHOOL, /^(?:school|kindergarten|nursery|daycare|preschool|attends)$/) && nameWords(o).length > 0 && !/\d{4}/.test(o) && o.length <= 80) add('school', o);
  }
  return [...out.values()];
}

/** Why a value can't be put on the list, or null. */
export function privateValueProblem(kind: string, value: string): string | null {
  if (!(PRIVATE_KINDS as readonly string[]).includes(kind)) return 'Choose what kind of value it is.';
  const v = value.trim();
  if (v.length > 200) return 'Keep it under 200 characters.';
  if (!/[\p{L}\d]/u.test(v)) return 'Write the value to keep private.';
  if (kind === 'phone' && (v.match(/\d/g) ?? []).length < 5) return 'A phone number needs at least 5 digits.';
  if (kind === 'email' && !/^\S+@\S+\.\S+$/.test(v)) return 'An e-mail address looks like name@example.org.';
  return null;
}

/** The whole list for the owner's page: where each value comes from, and whether it is on. */
export function privateList(store: MemoryStore, owner: string): (PrivateValue & { added: boolean; on: boolean })[] {
  const c = store.privateChoices(), added = new Set(c.added.map(key)), off = new Set(c.off.map(key));
  const known = knownPrivate(store.currentFacts(), owner).filter(v => !added.has(key(v)));
  return [...c.added.map(v => ({ ...v, added: true, on: true })), ...known.map(v => ({ ...v, added: false, on: !off.has(key(v)) }))]
    .sort((a, b) => PRIVATE_KINDS.indexOf(a.kind) - PRIVATE_KINDS.indexOf(b.kind) || a.value.localeCompare(b.value));
}

/** The values to keep back: what the outgoing check asks for. */
export function privateValues(store: MemoryStore, owner: string): PrivateValue[] {
  return privateList(store, owner).filter(v => v.on).map(({ kind, value }) => ({ kind, value }));
}

/** The owner puts a value on the list or takes it off. Returns what is wrong with it, or null when done. */
export function setPrivate(store: MemoryStore, kind: string, value: string, on: boolean): string | null {
  const wrong = privateValueProblem(kind, value);
  if (wrong) return wrong;
  const v = { kind: kind as PrivateKind, value: value.trim() }, k = key(v), c = store.privateChoices();
  const wasAdded = c.added.some(x => key(x) === k), wasOff = c.off.some(x => key(x) === k);
  const added = c.added.filter(x => key(x) !== k), off = c.off.filter(x => key(x) !== k);
  if (on && !wasOff) added.push(v); // one taken off earlier comes back as it was
  if (!on && !wasAdded) off.push(v);
  store.setPrivateChoices({ added, off });
  return null;
}
