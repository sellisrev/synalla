// SPDX-FileCopyrightText: 2026 Serge Versillé
// SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Synalla-Commercial

// The owner's screen: "Messages your agent wants to send". Served on this computer only. The owner sees what would be
// sent, word for word, and to whom; says yes or no; takes back what has not left; and sees what could not be sent.
//
// NEVER FOR AN AGENT. A yes on this page is the one thing an agent can't give itself. So the page's link, the tokens in
// it and the held messages must not be reachable by any tool a model can call, and must not be logged: the program
// around the member opens the link in the owner's browser and gives it to nobody else. owner_page.test.mjs checks that
// the tools offered to agents don't reach this file.
//
// Hardening as the memory's profile page: loopback only, Host header checked, a 128-bit secret in every path, no
// scripts, no outside resources. Stricter where a yes is at stake:
//   - A post must carry this page's own Origin, so a post without one, or with "null", is refused.
//   - The form carries one token and nothing else. What it stands for is in the home, and it is answered once.
//   - Every answer ends on a page of its own without any Send button. Otherwise the second click of a double click could
//     land on the next message, which has just moved to the same place.
//   - The token sits in the button, not in a hidden field: some browsers put old field values back on a reload, and the
//     form of one message would then carry the token of another.
//   - All text is foreign, whoever wrote it. It is escaped, and what can't be seen (direction marks, zero-width
//     characters, long gaps) is written out, because the owner approves what is sent, not what it looks like.

import { createServer, type IncomingMessage, type Server } from 'node:http';
import { createHash, randomBytes } from 'node:crypto';

import { KIND } from '../../../src/kinds.ts';
import { entryText, readAsk, readEntry, type EntryType } from '../../../src/entries.ts';
import { kindNames, type PrivateValue } from '../../../src/private_values.ts';
import type { Rumor } from '../../../src/seal.ts';
import type { Member, Outgoing } from './member.ts';

/** What the page needs: a member, and the owner's own names for people, where there are any. */
export interface OwnerView {
  member: Pick<Member, 'outgoing' | 'contacts' | 'held' | 'approve' | 'allowPrivate' | 'sendApproved' | 'noAtRisk'>;
  nameOf?: (pubkey: string) => string | null | undefined;
}

// ---- text ------------------------------------------------------------------------------------

const esc = (s: string) => s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] as string));

const NAMES: Readonly<Record<number, string>> = {
  0x09: 'tab', 0x0a: 'new line', 0x0d: 'carriage return', 0xa0: 'no-break space', 0xad: 'soft hyphen', 0x200b: 'zero-width space', 0x200c: 'zero-width non-joiner', 0x200d: 'zero-width joiner',
  0x200e: 'left-to-right mark', 0x200f: 'right-to-left mark', 0x061c: 'Arabic letter mark', 0x2028: 'line separator', 0x2029: 'paragraph separator', 0x202a: 'left-to-right embedding',
  0x202b: 'right-to-left embedding', 0x202c: 'end of direction change', 0x202d: 'left-to-right override', 0x202e: 'right-to-left override', 0x202f: 'narrow no-break space', 0x2060: 'word joiner',
  0x2066: 'left-to-right isolate', 0x2067: 'right-to-left isolate', 0x2068: 'direction isolate', 0x2069: 'end of isolate', 0xfeff: 'byte order mark',
};
/** Shows as nothing, as a gap, or differently on every computer. U+2800 is a braille pattern without dots, U+FFFC stands for an object that isn't there. */
const UNSEEN = /^[\p{Cc}\p{Cf}\p{Cs}\p{Co}\p{Cn}\p{Zl}\p{Zp}\p{Zs}\p{Default_Ignorable_Code_Point}\u2800\uFFFC]$/u;
/** A whole standard emoji: the joiners inside it are part of the picture and need no mark. Built here because the `v` flag is newer than the compile target. */
const EMOJI = new RegExp('\\p{RGI_Emoji}', 'vy');
/** Plain letters and single spaces, up to something that needs a look. */
const PLAIN = /(?:[!-~]| (?![ \n]))+(?![\uFE0F\u20E3\p{M}])/uy;
const GAP = /[ \n]+/y;
/** More accents than this on one letter are drawn over the lines around it. */
const MAX_ACCENTS = 4;
/** After this many frames in one text the rest is written without them: a page of a hundred thousand frames never finishes drawing. */
const MAX_MARKS = 200;
/** Letters written from right to left: they move the numbers and signs next to them. */
const RIGHT_TO_LEFT = /[\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFC\u{10800}-\u{10FFF}\u{1E800}-\u{1EFFF}]/u;

const mark = (words: string) => `<span class="mark">${words}</span>`;

/** Foreign text as HTML: escaped, with every character that can't be seen written out in a frame. */
export function visible(text: string): string {
  let out = '', accents = 0, marks = 0;
  const framed = (words: string) => ++marks <= MAX_MARKS ? mark(words) : `[${words.replace(/^(\d+ × )?.*(?=U\+)/, '$1')}]`;
  const at = (re: RegExp, i: number) => { re.lastIndex = i; return re.exec(text)?.[0]; };
  for (let i = 0; i < text.length;) {
    const run = at(PLAIN, i);
    if (run) { out += esc(run); i += run.length; accents = 0; continue; }
    const gap = at(GAP, i);
    if (gap) { // a long gap could push the rest out of sight
      const lines = gap.split('\n').length - 1, spaces = gap.length - lines;
      out += lines <= 3 && spaces <= 8 ? gap : !lines ? ` ${framed(`${spaces} spaces`)} ` : `\n${framed(spaces ? `a gap of ${lines} lines and ${spaces} spaces` : `${lines - 1} empty lines`)}\n`;
      i += gap.length; accents = 0;
      continue;
    }
    const cp = text.codePointAt(i) as number, c = String.fromCodePoint(cp);
    if (cp >= 0xa9 || /[\d#*]/.test(c)) {
      const e = at(EMOJI, i);
      if (e) { out += esc(e); i += e.length; accents = 0; continue; }
    }
    accents = /\p{M}/u.test(c) ? accents + 1 : 0;
    if (!UNSEEN.test(c) && accents <= MAX_ACCENTS) { out += esc(c); i += c.length; continue; }
    let n = 1;
    while (text.startsWith(c, i + n * c.length)) n++;
    const what = accents ? 'accent' : NAMES[cp] ?? (/\p{Zs}/u.test(c) ? 'special space' : 'invisible character');
    out += framed(`${n > 1 ? `${n} × ` : ''}${UNSEEN.test(c) && accents ? 'invisible character' : what} U+${cp.toString(16).toUpperCase().padStart(4, '0')}`);
    i += n * c.length;
  }
  return out;
}

const DATE = new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit' });
/** A message can be dated anything, also beyond what a calendar holds. */
const when = (s: number) => Math.abs(s) < 1e11 ? DATE.format(s * 1000) : `second ${s}`;
const SECONDS = new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeStyle: 'medium' });
/** For a time that is itself part of what is sent: to the second, as it is sent. */
const exactly = (s: number) => Math.abs(s) < 1e11 ? SECONDS.format(s * 1000) : `second ${s}`;
const count = (n: number, one: string, many = one + 's') => `${n.toLocaleString('en-GB')} ${n === 1 ? one : many}`;

// ---- one message -------------------------------------------------------------------------------

type Copy = Outgoing['copies'][number];
/** People as HTML. `in`: in a sentence, with a short key where the name alone doesn't say who it is. `bare`: the name only. */
interface Names {
  in(copies: readonly Copy[]): string;
  bare(c: Copy): string;
  /** A contact with a name no other contact or recipient has: the name is enough. */
  clear(c: Copy): boolean;
  /** What the owner must know about a recipient besides the name; empty for a clear contact. */
  warning(c: Copy): string;
}

const key = (k: string) => `<span class="keytext">${esc(k)}</span>`;
/** Both ends, so that a key made to look alike would have to match 64 bits. */
const shortKey = (k: string) => `${esc(k.slice(0, 8))}…${esc(k.slice(-8))}`;

const KNOWN: Record<Copy['known'], string> = { contact: '', vouched: 'Not one of your contacts, but you or people you trust vouch for them.', stranger: 'Not one of your contacts, and nobody you know vouches for them.' };
const ASKING: Record<EntryType, string> = { help: 'help', intro: 'an introduction', lend: 'something to borrow', recommend: 'a recommendation', offer: 'an offer' };
const GIVING: Record<EntryType, string> = { help: 'help', intro: 'an introduction', lend: 'something to lend', recommend: 'a recommendation', offer: 'an offer' };

const kindOf = ({ kind, listed }: Outgoing) => kind === KIND.REQUEST ? 'A question from you' : kind === KIND.OFFER ? (listed ? 'An answer from your list of things to share' : 'An answer. Its text is <strong>not</strong> on your list of things to share')
  : kind === 14 ? 'A text message' : `A message of type ${kind}`;

/**
 * A message in the form agents use, as fields a person can read. Null unless the fields show every part of it: it is read,
 * written again, and must come out the same to the byte. The version of the form, which can't vary, stands in the note below them.
 */
function inWords(r: Rumor): string | null {
  const row = (name: string, value: string) => `<dt>${name}</dt><dd>${value}</dd>`;
  const topic = (x: { topic: string; tags: string[] }) => row('Topic, as agents write it', visible(x.topic)) + (x.tags.length ? row('More about it, as agents write it', x.tags.map(t => `<span class="val">${visible(t)}</span>`).join(' ')) : '');
  const ask = r.kind === KIND.REQUEST ? readAsk(r.content) : null;
  if (ask && JSON.stringify({ v: ask.v, type: ask.type, topic: ask.topic, tags: ask.tags, at: ask.at }) === r.content) return `<dl>${row('You are looking for', ASKING[ask.type])}${topic(ask)}${row('Written', exactly(ask.at))}</dl>`;
  const e = r.kind === KIND.OFFER ? readEntry(r.content, 0) : null;
  if (e && entryText(e) === r.content) return `<p class="cap">Text</p>${framedText(e.text)}<dl>${row('You are offering', GIVING[e.type])}${topic(e)}${row('Short name, as agents write it', visible(e.id))}${row('Good until', exactly(e.expires))}</dl>`;
  return null;
}

/** One text in a frame. Each line has its own direction, so one foreign letter can't turn the others around. */
function framedText(t: string): string {
  const turned = RIGHT_TO_LEFT.test(t) ? `<p class="small"><strong>Part of this text runs from right to left.</strong> Numbers and signs beside it can appear in another order than the one they are sent in.</p><details><summary>Show it in the order it is sent</summary><div class="text sent" translate="no">${visible(t)}</div></details>` : '';
  return `<div class="text" translate="no">${t === '' ? mark('no text') : visible(t)}</div>${turned}`;
}

/** Everything about a message that the card itself only mentions. */
const details = (o: Outgoing, name: Names, more = '') => `<details class="tech"><summary>Technical details</summary><div class="small">${o.copies.map(c => `<p>Full key of ${name.bare(c)}: ${key(c.to)}</p>`).join('')}${o.rumor ? `<p>Your key, under which it is sent: ${key(o.rumor.pubkey)}</p>` : ''}
<p>Type of message: ${o.kind}.</p>${o.fp ? `<p>Fingerprint of this message and its recipients: ${key(o.fp)}</p>` : ''}</div>${more}</details>`;

function message(o: Outgoing, r: Rumor, name: Names): string {
  const lines = r.content.split('\n').length, words = inWords(r);
  const size = `(${count(r.content.length, 'character')}${lines > 1 ? `, ${count(lines, 'line')}` : ''})`;
  const value = (v: string) => `<span class="val">${v === '' ? mark('empty') : v.split('\n').map(visible).join(mark('new line'))}</span>`;
  const tags = r.tags.length ? `<p class="cap">Sent along with it</p><ul class="text tags" translate="no">${r.tags.map(t => `<li>${t.length ? t.map(value).join(' ') : mark('empty')}</li>`).join('')}</ul>` : '';
  // The number of the question an answer belongs to means nothing to a person, so its place is in the details.
  const [t] = r.tags, answers = words !== null && r.kind === KIND.OFFER && r.tags.length === 1 && t?.length === 2 && t[0] === 'e' && /^[0-9a-f]{64}$/.test(t[1] as string);
  const exact = `<p class="cap">Exactly as it is sent, ${words === null ? 'word for word' : 'in the form agents use'} ${size}</p>\n${framedText(r.content)}`;
  const note = words === null ? '' : `<p class="small">Your agent sends this in a form other agents read (circle/1). Everything in it is shown here; the exact form${answers ? `, and the full number of the question it answers (${shortKey(t![1] as string)}),` : ''} is under "Technical details".</p>`;
  return `${words ?? exact}${answers ? '' : tags}${note}
<p class="small">${kindOf(o)}, dated ${when(r.created_at)}.</p>
${details(o, name, (words === null ? '' : exact) + (answers ? tags : ''))}`;
}

const button = (base: string, action: string, token: string, words: string, about: string, main = false) =>
  `<form method="post" action="${base}/${action}" autocomplete="off"><button name="token" value="${esc(token)}" aria-describedby="${about}"${main ? ' class="main"' : ''}>${words}</button></form>`;

/** A no can still stop this copy. */
const live = (c: Copy) => c.due || (c.trying && (c.at === 'here' || c.at === 'maybe'));
const hours = (o: Outgoing) => `<p class="small">Waits for your answer until ${when(o.expires)}. Without an answer it isn't sent.</p>`;

function where(c: Copy, o: Outgoing): string {
  if (c.failed !== undefined && !c.trying && c.at !== 'received' && c.at !== 'stopped') return why(c);
  if (c.due && c.at === 'waiting') return o.state === 'expired' ? 'Not sent: the time ran out.' : 'Not sent yet. It is still on this computer.';
  switch (c.at) {
    case 'waiting': case 'here': return c.trying ? 'Not sent yet. It is still on this computer, which keeps trying to reach a relay.' : 'Not sent.';
    case 'maybe': return c.trying ? 'A relay was given it but has not confirmed. The relay may already have it.' : 'Not sent again. A relay may already have a copy, so it may still arrive.';
    case 'relay': return 'A relay has it. Their agent has not confirmed yet.';
    case 'received': return 'Arrived: their agent has confirmed it.';
    case 'stopped': return 'You took it back before it left.';
  }
}

function render(v: OwnerView, base: string): string {
  const all = v.member.outgoing(), name = namer(v, all), matched = new Map(v.member.held().map(c => [c.token, c.matched]));
  const single = (copies: Copy[]) => copies.length === 1;
  /** One person is named in the title of the card, several in a list under it. */
  const title = (copies: Copy[]) => single(copies) ? `To ${name.bare(copies[0] as Copy)}${copies[0]!.known === 'contact' ? ', your contact' : ''}` : `To ${count(copies.length, 'person', 'people')}`;
  const about = (c: Copy, note: string) => [name.warning(c), note].filter(Boolean);
  const list = (copies: Copy[], note: (c: Copy) => string) => `<ul class="people">${copies.map(c => `<li><strong>${name.bare(c)}</strong>${c.known === 'contact' ? ', your contact' : ''}${about(c, note(c)).map(x => `<br>${x}`).join('')}</li>`).join('')}</ul>`;
  const under = (copies: Copy[], note: (c: Copy) => string = () => '') => single(copies) ? about(copies[0] as Copy, note(copies[0] as Copy)).map(x => `<p>${x}</p>`).join('') : list(copies, note);
  const text = (o: Outgoing) => o.rumor ? message(o, o.rumor, name) : `<p class="small">${kindOf(o)}, sent by itself because you allow such answers. Its text is not kept after it has left.</p>${details(o, name)}`;
  let n = 0;
  const card = (o: Outgoing, title: string, body: string, acts = '', tone = '') => {
    const id = `m${++n}`;
    return `<li class="card${tone}"><h3 id="${id}">${title}</h3>${body}${acts ? `<div class="acts">${acts.replaceAll('$ID', id)}</div>` : ''}</li>`;
  };
  const act = (action: string, o: Outgoing, words: string, main = false) => button(base, action, o.token as string, words, '$ID', main);

  // A card with buttons names everyone its token acts on: those a yes sends to are its title, the others are listed below.
  const due = (o: Outgoing) => o.copies.filter(c => c.due);
  const people = (o: Outgoing) => {
    const to = due(o), others = o.copies.filter(c => !c.due);
    const note = (c: Copy) => c.at === 'waiting' ? '' : c.at === 'maybe' ? 'The same message was given to a relay before, which may have it.' : c.at === 'here' ? (c.trying ? 'The same message is on its way to them already.' : '') : `The same message went out to them before. ${where(c, o)}`;
    return `${under(to, note)}${others.length ? `<p class="cap">Your answer doesn't send it to</p>${list(others, c => where(c, o))}` : ''}`;
  };

  // The same message can have several approvals. An older one is left out when newer ones tell all of it already.
  const seen = new Set<string>(), rest: Outgoing[] = [], unsent: Outgoing[] = [];
  for (const a of all) {
    // After a no nothing more is sent; what a relay may have by then stays on the list.
    const o = a.state === 'no' ? { ...a, copies: a.copies.map(c => ({ ...c, due: false })) } : a;
    if (o.state === 'no' && !o.copies.some(c => c.at === 'maybe' || c.at === 'relay' || c.at === 'received')) continue;
    if (o.state === 'yes' && due(o).length) unsent.push(o);
    else if (o.state !== 'open' && o.state !== 'held' && o.copies.some(c => c.at !== 'stopped' && !seen.has(`${o.id}:${c.to}`))) rest.push(o);
    for (const c of o.copies) seen.add(`${o.id}:${c.to}`);
  }
  const gaveUp = (c: Copy) => c.failed !== undefined && !c.trying && c.at !== 'received' && c.at !== 'stopped';
  const failed = rest.filter(o => o.copies.some(gaveUp));
  const others = rest.filter(o => !o.copies.every(gaveUp));
  const lapsed = others.filter(o => o.state === 'expired' && !o.copies.some(c => c.trying) && o.copies.some(c => c.due || c.at === 'here' || c.at === 'maybe'));
  const moving = others.filter(o => !lapsed.includes(o));
  const there = moving.filter(o => o.copies.every(c => c.at === 'received' || c.at === 'stopped')), way = moving.filter(o => !there.includes(o));
  const canStop = (o: Outgoing) => o.token !== null && o.copies.some(c => live(c) && (c.trying || o.state === 'yes'));

  const openCard = (o: Outgoing) => card(o, title(due(o)), people(o) + text(o) + hours(o), act('send', o, 'Send', true) + act('dont', o, "Don't send"));
  const heldCard = (o: Outgoing) => {
    const found = matched.get(o.token as string) ?? [], maybe = o.copies.filter(c => c.due && c.at === 'maybe'), to = due(o).length;
    const other = o.kinds.filter(k => !found.some(f => f.kind === k));
    const value = (f: PrivateValue) => `<li>${esc(capital(kindNames([f.kind])))}: <strong translate="no">${visible(f.value)}</strong></li>`;
    return card(o, title(due(o)), `<div class="found"><p>Stopped because it contains private information: <strong>${esc(kindNames(o.kinds))}</strong>.</p>${found.length ? `<p class="cap">On your private list, and found in this message, perhaps written differently</p><ul>${found.map(value).join('')}</ul>` : ''}
${other.length ? `<p>Look in the text for: ${esc(kindNames(other))}.</p>` : ''}</div>${maybe.length ? `<p><strong>This message was already on its way when it was stopped. A relay may already have the copy for ${name.in(maybe)}.</strong></p>` : ''}${people(o)}${text(o)}
<p>"Allow this once" sends exactly this message, once, to ${to === 1 ? 'this person' : `these ${to} people`}. It allows nothing else: the next message with the same information is stopped again.</p>${hours(o)}`,
    act('allow', o, 'Allow this once', true) + act('dont', o, "Don't send"), ' stop');
  };
  const unsentCard = (o: Outgoing) => {
    const to = due(o), others = o.copies.filter(c => !c.due);
    return card(o, title(to), `<p>You said yes, but it has not gone out to ${to.length === 1 ? 'this person' : 'these people'}, for instance because your home was stopped in between. It can be sent until ${when(o.expires)}.</p>
${under(to, c => where(c, o))}${others.length ? `<p class="cap">"Send now" doesn't send it to these people. "Don't send" stops what has not left.</p>${list(others, c => where(c, o))}` : ''}${text(o)}`, act('resume', o, 'Send now', true) + act('dont', o, "Don't send"), ' stop');
  };
  const told = (o: Outgoing) => card(o, title(o.copies), under(o.copies, c => where(c, o)) + fold(text(o)));
  const wayCard = (o: Outgoing) => {
    const can = canStop(o), gone = o.copies.some(c => c.at === 'relay' || c.at === 'received'), maybe = o.copies.some(c => c.at === 'maybe');
    const words = !can ? (o.copies.some(c => c.at === 'relay') ? '<p class="small">This can no longer be taken back: a relay has it and passes it on when their agent asks for it.</p>' : '')
      : `<p class="small">${maybe ? 'Taking it back stops every further try. If a relay already has it, it can still arrive.' : gone ? 'Taking it back stops the copies that are still here.' : 'Nothing has left yet, so taking it back stops it completely.'}${gone ? ' Copies that a relay has, or that have arrived, stay out.' : ''}</p>`;
    return card(o, title(o.copies), `${under(o.copies, c => where(c, o))}${fold(text(o))}${words}`, can ? act('takeback', o, 'Take back') : '');
  };

  // Only what is shown is drawn: a long list of long messages must not keep the owner from answering.
  const section = (id: string, title: string, note: string, items: Outgoing[], draw: (o: Outgoing) => string, max = Infinity) => items.length ? `<section aria-labelledby="${id}"><h2 id="${id}">${title} <span class="n">${items.length}</span></h2>${note ? `<p class="note">${note}</p>` : ''}<ul class="cards">${items.slice(0, max).map(draw).join('\n')}</ul>${items.length > max ? `<p class="note">${count(items.length - max, 'older one')} not shown.</p>` : ''}</section>` : '';
  // Oldest first: a message that arrives while the page is open doesn't push the others down on the next visit.
  const open = all.filter(o => o.state === 'open').reverse(), held = all.filter(o => o.state === 'held').reverse();
  const waiting = open.length + held.length, stoppable = way.filter(canStop);
  return page('Messages your agent wants to send', `<h1>Messages your agent wants to send</h1>
${v.member.noAtRisk() ? '<p class="note" role="alert"><strong>A no you gave is not saved on this computer yet.</strong> It counts, and your home keeps trying to save it. But if your home stops before that works, the message may go out later. The disk may be full: make room, then load this page again.</p>\n' : ''}<p class="note">${waiting ? `<strong>${count(waiting, 'message')} ${waiting === 1 ? 'waits' : 'wait'} for your answer.</strong>` : '<strong>Nothing waits for your answer.</strong>'} Your agent writes them; only you can let them go. This page is on your computer only. <a href="${base}">Look again</a></p>
${section('open', 'Waiting for your yes', 'Read each one as if it were a letter with your name on it. The text in the frame is what the other side gets. A small frame inside it marks a character that would otherwise be invisible.', open, openCard)}
${section('held', 'Stopped: private information inside', 'These contain something you marked as private, or something that looks like a password or a bank, card or ID number.', held, heldCard)}
${section('unsent', 'Approved, but not sent', '', unsent, unsentCard)}
${section('failed', 'Could not be delivered', 'These are not tried again.', failed.map(o => ({ ...o, copies: o.copies.filter(gaveUp) })), told, MAX_SHOWN)}
${section('way', 'Sent or on the way', 'A relay is a server that keeps sealed messages until the other agent picks them up. It sees whom a message is for, but can\'t read it.', [...stoppable, ...way.filter(o => !canStop(o))], wayCard, Math.max(MAX_SHOWN, stoppable.length))}
${section('there', 'Arrived', '', there, told, MAX_SHOWN)}
${section('lapsed', 'Ran out of time', 'You didn\'t answer in time, or they could not be sent in time.', lapsed, told, MAX_SHOWN)}`);
}

/** Of messages that need no answer, at most this many per section are drawn, newest first. */
const MAX_SHOWN = 30;
const fold = (text: string) => `<details><summary>Show the message</summary>${text}</details>`;
const capital = (s: string) => s.replace(/^a /, '').replace(/^./, c => c.toUpperCase());

function why(c: Copy): string {
  if (/sealed/.test(c.failed ?? '')) return "It could not be locked for this person, because their key isn't valid. Nothing was sent. Check the key with them.";
  const tried = "Their agent didn't confirm it in time.";
  return c.at === 'here' ? 'No relay could be reached in time, or none is known for them. Nothing was sent.' : c.at === 'maybe' ? `${tried} A relay may have it, so it may still arrive.` : `${tried} A relay has it, so it may still arrive.`;
}

/** The owner's own name for a person, where there is one. A name can come from the person themselves, so it is foreign text too. */
function namer(v: OwnerView, all: readonly Outgoing[]): Names {
  const given = (pk: string) => {
    let n: string | null | undefined;
    try { n = v.nameOf?.(pk); } catch { /* no name, then */ }
    return typeof n === 'string' ? [...n.replace(/\s+/g, ' ').trim()].slice(0, 80).join('') : '';
  };
  // Names that look the same count as the same: capitals, accents, spaces and characters that can't be seen don't matter.
  const look = (n: string) => n.normalize('NFKD').replace(/[\p{M}\p{Cf}\p{Default_Ignorable_Code_Point}\s]/gu, '').toLowerCase();
  const owners = new Map<string, Set<string>>();
  for (const pk of new Set([...v.member.contacts(), ...all.flatMap(o => o.copies.map(c => c.to))])) { const n = look(given(pk)); if (n) owners.set(n, (owners.get(n) ?? new Set()).add(pk)); }
  const shared = (c: Copy) => (owners.get(look(given(c.to)))?.size ?? 0) > 1;
  const named = (c: Copy) => look(given(c.to)) !== '';
  const bare = (c: Copy) => named(c) ? `<bdi>${visible(given(c.to))}</bdi>` : 'someone without a name here';
  const clear = (c: Copy) => c.known === 'contact' && named(c) && !shared(c);
  const one = (c: Copy) => clear(c) ? bare(c) : `${bare(c)} (key ${shortKey(c.to)})`;
  return {
    bare, clear,
    in: copies => {
      const names = copies.slice(0, 3).map(one), more = copies.length - names.length;
      if (more) names.push(count(more, 'other'));
      return names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
    },
    warning: c => clear(c) ? '' : `<span class="${c.known === 'contact' ? 'warn' : `warn ${c.known}`}">${KNOWN[c.known]}${KNOWN[c.known] ? ' ' : ''}${shared(c) ? `Another contact or recipient has the same name. Compare the key: ${key(c.to)}` : `Key ${key(shortKey(c.to))}, in full under "Technical details".`}</span>`,
  };
}

// ---- the page ----------------------------------------------------------------------------------

const STYLE = `:root{--bg:#f7f8f6;--fg:#1b1f1d;--muted:#5a625e;--line:#d5dbd6;--card:#fff;--accent:#1f6f5c;--on:#fff;--stop:#9a5b00;--stopbg:#fdf4e3;color-scheme:light dark}
@media (prefers-color-scheme:dark){:root{--bg:#141716;--fg:#e8ece9;--muted:#a3aca7;--line:#363d39;--card:#1b1f1d;--accent:#5ec2a6;--on:#10201b;--stop:#e3a94f;--stopbg:#2a2418}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--fg);font:16px/1.55 system-ui,sans-serif}
main{max-width:720px;margin:0 auto;padding:32px 16px 64px}h1{font-size:24px;line-height:1.3;margin:0 0 6px}h2{font-size:18px;margin:32px 0 4px}h3{font-size:16px;margin:0 0 8px;overflow-wrap:anywhere}
a{color:var(--accent)}h2+ul{margin-top:10px}ul{padding:0;margin:0;list-style:none}.note{color:var(--muted);margin:0 0 14px}.note strong{color:var(--fg)}.n{color:var(--muted);font-weight:400}
.card{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:16px;margin:0 0 14px;overflow:clip}.card.stop{border-left:4px solid var(--stop)}.card p{margin:0 0 10px}
.found{background:var(--stopbg);border-radius:8px;padding:10px 12px;margin:0 0 12px;overflow-wrap:anywhere}.found p:last-child{margin:0}
.people{margin:0 0 12px}.people li{margin:0 0 8px;overflow-wrap:anywhere}.keytext{font:12px/1.5 ui-monospace,monospace;color:var(--muted);word-break:break-all}.warn{font-size:15px}.warn.stranger,.warn.vouched{color:var(--stop)}.warn.stranger{font-weight:600}
.card p.cap{font-size:13px;color:var(--muted);margin:0 0 4px}.small{font-size:14px;color:var(--muted)}
.text{white-space:pre-wrap;overflow-wrap:anywhere;unicode-bidi:plaintext;overflow:clip;border:1px solid var(--line);border-radius:8px;background:var(--bg);padding:12px;margin:0 0 10px}
.text.sent{unicode-bidi:bidi-override;direction:ltr}.tags li{margin:0 0 6px}.tags li:last-child{margin:0}.val{border:1px solid var(--line);border-radius:4px;padding:0 6px;unicode-bidi:isolate}
.mark{display:inline-block;font:12px/1.4 ui-monospace,monospace;color:var(--stop);background:var(--stopbg);border:1px solid var(--stop);border-radius:4px;padding:0 4px;margin:0 2px;unicode-bidi:isolate;direction:ltr;user-select:none}
dl{display:grid;grid-template-columns:max-content 1fr;gap:2px 14px;margin:0 0 10px}dt{color:var(--muted)}dd{margin:0;overflow-wrap:anywhere}
details{margin:0 0 10px}.card .tech p{margin:0 0 6px}summary{color:var(--muted);font-size:14px;cursor:pointer;padding:4px 0}
.acts{display:flex;flex-wrap:wrap;gap:12px;margin-top:14px}button,.back{display:inline-block;font:inherit;min-height:44px;padding:8px 20px;border-radius:8px;border:1px solid var(--muted);background:var(--card);color:var(--fg);cursor:pointer;text-decoration:none}
button.main{background:var(--accent);border-color:var(--accent);color:var(--on);font-weight:600}button:focus-visible,a:focus-visible,summary:focus-visible{outline:3px solid var(--accent);outline-offset:2px}
@media (max-width:480px){main{padding-top:20px}.acts form{flex:1}.acts button{width:100%;padding:8px 10px}dl{grid-template-columns:1fr}dd{margin:0 0 6px}}`;

const page = (title: string, body: string) => `<!doctype html><html lang="en" translate="no"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="same-origin"><meta name="google" content="notranslate"><meta name="format-detection" content="telephone=no, date=no, address=no, email=no"><title>${title}</title><style>${STYLE}</style></head><body><main>
${body}
</main></body></html>`;

const HEAD = { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'referrer-policy': 'same-origin', 'x-frame-options': 'DENY', 'cross-origin-opener-policy': 'same-origin', 'cross-origin-resource-policy': 'same-origin',
  'content-security-policy': `default-src 'none'; style-src 'sha256-${createHash('sha256').update(STYLE).digest('base64')}'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'` };

// ---- answers -----------------------------------------------------------------------------------

/** What an answer did, as HTML: a title and paragraphs. */
interface Told { title: string; lines: string[];
  /** Nothing was changed by it, so it isn't what is told when the same form comes again. */
  idle?: true }
const ACTIONS = ['send', 'allow', 'dont', 'resume', 'takeback'] as const;
type Action = (typeof ACTIONS)[number];

const GONE: Told = { idle: true, title: 'Nothing was done', lines: ['This message is no longer waiting here, or it has changed since the page was opened. Look at the list again.'] };

async function answer(v: OwnerView, action: Action, token: string, earlier: Told | undefined): Promise<Told> {
  const find = () => v.member.outgoing().find(o => o.token === token);
  const list = v.member.outgoing(), o = list.find(x => x.token === token), name = namer(v, list);
  const again = earlier && { idle: true as const, title: 'You had already answered this one', lines: ['Nothing was done a second time. This is what happened:', ...earlier.lines] };
  if (!o) return again ?? GONE;
  const who = name.in(o.copies.some(c => c.due) ? o.copies.filter(c => c.due) : o.copies);
  const fits = action === 'send' ? o.state === 'open' : action === 'allow' ? o.state === 'held' : action === 'resume' ? o.state === 'yes'
    : o.state === 'open' || o.state === 'held' ? action === 'dont' : o.state === 'yes' || ((o.state === 'used' || o.state === 'expired') && o.copies.some(c => live(c) && c.trying));
  if (!fits) {
    return again ?? { idle: true, title: 'Nothing was done', lines: [{ open: `The message to ${who} still waits for your answer.`, held: `The message to ${who} still waits for your answer.`, yes: `You had already said yes to the message to ${who}.`, used: `The message to ${who} had already been sent. It can't be stopped any more.`,
      no: `You had already said no to the message to ${who}. It isn't sent.`, expired: `The message to ${who} ran out of time. It isn't sent.` }[o.state as Exclude<Outgoing['state'], 'rule'>], 'Look at the list again.'] };
  }

  if (action === 'send' || action === 'allow' || action === 'resume') {
    const wait = 'Your yes still stands: the message is under "Approved, but not sent", where you can send it or stop it.';
    try {
      if (action === 'send') v.member.approve(token, true);
      else if (action === 'allow') v.member.allowPrivate(token, true);
      if (find()?.state === 'yes') {
        // Everything that can go wrong on this computer goes wrong before the first wait; reaching relays can take long and goes on by itself.
        let failed: unknown;
        void v.member.sendApproved(token).catch(e => { failed = e ?? new Error('not sent'); });
        await new Promise(r => setImmediate(r));
        if (failed) throw failed;
      }
    } catch {
      return { title: 'Not sent', lines: [`Your answer could not be saved on this computer, so nothing was sent to ${who}. The disk may be full.`, ...(find()?.state === 'yes' ? [wait] : [])] };
    }
    let now: Outgoing | undefined;
    try { now = find(); } catch { return { title: 'Your home stopped just now', lines: [`The message to ${who} may or may not have gone out. Open this page again from your home: the list says where the message is.`] }; }
    if (now?.state === 'held') return { title: 'Not sent', lines: ['Your list of private information could not be read just now, so the message could not be checked. Nothing was sent. Try again in a moment.'] };
    if (!now) return { title: 'Not sent yet', lines: [`The message to ${who} contains something else that is on your private list by now. It waits for you again, under "Stopped: private information inside".`] };
    const still = now.copies.filter(c => c.due), gone = now.copies.filter(c => !c.due && o.copies.some(b => b.to === c.to && b.due));
    if (now.state !== 'used' && !(now.state === 'yes' && gone.length)) return { title: 'Not sent', lines: [now.state === 'yes' ? `Nothing was sent to ${name.in(still)}. ${wait}` : `The message to ${who} was not sent.`] };
    return { title: still.length ? 'On its way, but not to everyone' : 'On its way', lines: [...(still.length ? [`Nothing was sent to ${name.in(still)}: the list says why. ${wait}`] : []), `Your message goes out to ${name.in(gone)} now. This home keeps trying until their agent confirms it or the time runs out.`, 'Until a relay has it, you can take it back under "Sent or on the way".'] };
  }

  // A no. Where each copy was is read before, and nothing else runs in between.
  const asked = o.state === 'open' || o.state === 'held';
  let state: string, saved = true;
  try { state = o.state === 'held' ? v.member.allowPrivate(token, false) : v.member.approve(token, false); } catch { saved = false; state = find()?.state ?? 'unknown'; }
  const at = (...where: Copy['at'][]) => o.copies.filter(c => where.includes(c.at));
  const lines: string[] = [], stopped = at('here', 'waiting'), maybe = at('maybe'), out = at('relay', 'received');
  if (state !== 'no') return { idle: true, title: 'Nothing was done', lines: [`The message to ${who} can't be stopped any more.`] };
  if (stopped.length) lines.push(`${asked ? 'Not sent' : 'Stopped'}: the message to ${name.in(stopped)} never left this computer, and it won't.`);
  if (maybe.length) lines.push(`Not sent again, but it may still arrive: a relay was given the copy for ${name.in(maybe)} and didn't confirm it.`);
  if (out.length) lines.push(`Too late for ${name.in(out)}: a relay already has that copy, or it has arrived.`);
  if (!saved) lines.push('Your no counts, but it could not be saved on this computer. The disk may be full. Make room before you switch this computer off, or the message may go out later.');
  return { title: asked && !maybe.length && !out.length ? 'Not sent' : maybe.length || out.length ? 'Taken back as far as possible' : 'Taken back', lines };
}

/** The one token of a form, or null for anything else: another field, two tokens, another type of body, too much of it. */
async function tokenOf(req: IncomingMessage): Promise<string | null> {
  let b = '';
  for await (const d of req) if (b.length <= 200) b += d;
  if (!/^application\/x-www-form-urlencoded(?:;|$)/i.test(req.headers['content-type'] ?? '')) return null;
  return /^token=([0-9a-f]{16})$/.exec(b)?.[1] ?? null;
}

/** Start the page on a free loopback port. The link holds the secret: open it in the owner's browser and show it to nobody else, no log and no agent either. */
export async function startOwnerPage(v: OwnerView): Promise<{ url: string; close(): void; lastSeen(): number }> {
  const base = `/o/${randomBytes(16).toString('hex')}`;
  const results = new Map<string, Told>(), answers = new Map<string, Told>(); // in memory only
  let host = '', seen = Date.now(), turn: Promise<unknown> = Promise.resolve();
  const keep = (m: Map<string, Told>, k: string, t: Told) => { m.delete(k); m.set(k, t); if (m.size > 200) m.delete(m.keys().next().value as string); };
  const told = (t: Told) => page(t.title, `<h1>${t.title}</h1><div role="status">${t.lines.map(l => `<p>${l}</p>`).join('')}</div><p><a class="back" href="${base}">Back to your messages</a></p>`);
  const OLD: Told = { idle: true, title: 'This page is out of date', lines: ['Your home was stopped or started again since this page was opened. Nothing was done here. Close this page and open it again from your home.'] };

  const server: Server = createServer((req, res) => {
    const path = req.url ?? '', site = req.headers['sec-fetch-site'];
    const html = (status: number, body: string) => { res.writeHead(status, { ...HEAD, 'content-type': 'text/html; charset=utf-8' }).end(body); };
    const no = (status: number, words: string) => { res.writeHead(status, { ...HEAD, 'content-type': 'text/plain; charset=utf-8', ...(status === 404 ? {} : { connection: 'close' }) }).end(words); };
    // This page's own forms send its own Origin (the referrer policy is same-origin, not none, for that reason).
    const ok = req.headers.host === host && (path === base || path.startsWith(base + '/'))
      && (req.method === 'GET' || (req.method === 'POST' && req.headers.origin === `http://${host}` && (site === undefined || site === 'same-origin')));
    if (!ok) { no(404, 'Not found.'); return; }
    seen = Date.now();
    const rest = path.slice(base.length + 1);
    if (req.method === 'GET') {
      const result = /^r\/[0-9a-f]{16}$/.test(rest) ? results.get(rest.slice(2)) : undefined;
      if (rest !== '' && !result) { no(404, 'Not found.'); return; }
      try { html(200, result ? told(result) : render(v, base)); } catch { html(503, told(OLD)); }
      return;
    }
    const action = ACTIONS.find(a => a === rest);
    if (!action) { no(404, 'Not found.'); return; }
    void (async () => {
      const token = await tokenOf(req);
      if (token === null) { no(400, 'This form was not understood. Nothing was done.'); return; }
      // One answer after the other, so that the second click of a double click is told what the first one did.
      const mine = turn.then(async () => {
        const t = await answer(v, action, token, answers.get(token)).catch(() => OLD);
        if (!t.idle) keep(answers, token, t);
        return t;
      });
      turn = mine;
      const t = await mine;
      const id = randomBytes(8).toString('hex'); // the result's own number: a token never stands in an address
      keep(results, id, t);
      res.writeHead(303, { ...HEAD, location: `${base}/r/${id}` }).end();
    })().catch(() => { if (!res.headersSent) no(400, 'Nothing was done.'); });
  });
  await new Promise<void>((done, fail) => { server.once('error', fail); server.listen(0, '127.0.0.1', () => done()); });
  host = `127.0.0.1:${(server.address() as { port: number }).port}`;
  return { url: `http://${host}${base}`, close: () => { server.close(); server.closeAllConnections(); }, lastSeen: () => seen };
}
