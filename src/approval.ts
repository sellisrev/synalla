// SPDX-FileCopyrightText: 2026 Serge Versillé
// SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Synalla-Commercial

// Approvals bound to one exact outgoing message.
//
// Every security advisory of 2026's agent-screen protocol (AG-UI) came from one mistake: trusting what came back from
// the screen, so a forged "resume" carried an action the person never saw. Here the home keeps its own copy of the
// message it is about to send. The owner's screen gets a token and a summary and can answer only yes or no; the answer
// releases the stored copy, and only if that copy still has the fingerprint the owner was shown. Nothing in an answer
// can change what is sent, to whom, or how often. No answer before the deadline means no.
//
// Two kinds of permission, as in agent-payment mandates: a standing rule (code the owner turned on, e.g. "answer my
// contacts' asks with my stored entries") or a one-off yes to one fingerprint. The member's outgoing gate asks the
// rules first, then the approvals; anything else is refused.
//
// Neither kind covers a value the owner marked private (private_values.ts). A message that contains one is held: the
// agent that wrote it is told which kinds were found and gets no token; the owner's screen gets a card with the exact
// message and can allow it, once, with allowPrivate. The daemon must offer held() and allowPrivate() to the owner's
// screen only, never as a tool a model can call.

import { eventId, randomHex, sha256Hex } from './event.ts';
import { PrivateCheckUnavailable, kindNames, refusalText, type FoundKind, type PrivateCheck } from './private_values.ts';
import type { Rumor } from './seal.ts';

const HEX64 = /^[0-9a-f]{64}$/;
const TOKEN = /^[0-9a-f]{16}$/;

const RUMOR_KEYS = 'content,created_at,id,kind,pubkey,tags';

/**
 * True only for a bare unsigned rumor: exactly id, pubkey, created_at, kind, tags, content, well typed, with the id
 * matching. The fingerprint covers only these fields, so anything else (a sig, an extra property) would travel sealed
 * without the owner having seen it.
 */
export function isBareRumor(r: unknown): r is Rumor {
  if (!r || typeof r !== 'object' || Array.isArray(r)) return false;
  const x = r as Record<string, unknown>;
  if (Object.keys(x).sort().join(',') !== RUMOR_KEYS) return false;
  if (typeof x['pubkey'] !== 'string' || !HEX64.test(x['pubkey']) || typeof x['content'] !== 'string') return false;
  if (!Number.isInteger(x['created_at']) || !Number.isInteger(x['kind'])) return false;
  if (!Array.isArray(x['tags']) || !x['tags'].every(t => Array.isArray(t) && t.every(v => typeof v === 'string'))) return false;
  try { return x['id'] === eventId(x as unknown as Rumor); } catch { return false; }
}

/** The recipients as the fingerprint sees them: each 64 lowercase hex, sorted, no repeats, at least one. */
export function recipientList(to: string | readonly string[]): string[] {
  const list = typeof to === 'string' ? [to] : [...to];
  if (!list.length || !list.every(x => typeof x === 'string' && HEX64.test(x))) throw new TypeError('recipients must be 64 lowercase hex');
  return [...new Set(list)].sort();
}

/**
 * Fingerprint of a send: the event id recomputed from its fields (never the id it claims), bound to the exact set of
 * recipients. The same message to one more person is a different fingerprint.
 */
export function sendFingerprint(r: Pick<Rumor, 'pubkey' | 'created_at' | 'kind' | 'tags' | 'content'>, to: string | readonly string[]): string {
  return sha256Hex(JSON.stringify([eventId(r), recipientList(to)]));
}

export type ApprovalState = 'open' | 'held' | 'yes' | 'no' | 'used' | 'expired';

export interface Approval {
  token: string;
  fp: string;
  /** Sorted recipients the owner approved. */
  to: string[];
  /** Recipients the message has not gone to yet under this approval. */
  left: string[];
  /** The home's own frozen copy of the message. */
  rumor: Rumor;
  /** What the owner was shown, written by the home (never by the peer). */
  summary: string;
  created: number;
  expires: number;
  state: ApprovalState;
  /** While held: the kinds of private value found. */
  kinds?: FoundKind[];
  /** The kinds the owner allowed in this message. */
  allowed?: FoundKind[];
  /** Who wanted to send a held message: an agent's draft, or a standing rule. */
  from?: 'draft' | 'rule';
}

/** What the owner's screen shows for a held message: everything that would be sent, and why it was held. */
export interface HeldCard { token: string; fp: string; to: string[]; summary: string; kinds: FoundKind[]; content: string; tags: string[][]; expires: number }

/** At most this many held messages wait for the owner, counted apart for drafts and for standing rules. */
export const MAX_HELD = 5;

/** A draft was not put to the owner because of a private value. Safe to show to the agent: kinds only, no token. */
export class PrivateValueRefused extends Error {
  readonly kinds: FoundKind[];
  constructor(kinds: FoundKind[]) {
    super(kinds.length ? refusalText(kinds) : `Not sent: ${MAX_HELD} drafts with private information already wait for the owner. No further draft is taken until the owner has answered one on their own screen.`);
    this.name = 'PrivateValueRefused';
    this.kinds = kinds;
  }
}

function copyRumor(r: Rumor): Rumor {
  return Object.freeze({ ...r, tags: Object.freeze(r.tags.map(t => Object.freeze([...t]))) as unknown as string[][] }) as Rumor;
}

function copyApproval(a: Approval): Approval {
  return { ...a, to: [...a.to], left: [...a.left], rumor: copyRumor(a.rumor), ...(a.kinds ? { kinds: [...a.kinds] } : {}), ...(a.allowed ? { allowed: [...a.allowed] } : {}) };
}

export class Approvals {
  private items = new Map<string, Approval>();
  private now: () => number;
  private ttl: number;
  private check: PrivateCheck;

  /** ttl: seconds an open question waits for the owner before it counts as no (default 24 h). */
  constructor({ now = () => Math.floor(Date.now() / 1000), ttl = 86400, saved, check = () => [] }: { now?: () => number; ttl?: number; saved?: Approval[]; check?: PrivateCheck } = {}) {
    this.now = now; this.ttl = ttl; this.check = check;
    for (const a of saved ?? []) this.items.set(a.token, copyApproval(a));
  }

  /** The kinds of private value in a message; throws PrivateCheckUnavailable when the owner's list can't be read. */
  privateKinds(rumor: Rumor): FoundKind[] { return this.check(rumor); }

  /**
   * Put a message to the owner. Returns the token their screen answers with. A message with a private value is held
   * instead and PrivateValueRefused is thrown. Once MAX_HELD held drafts wait, every draft is refused alike: otherwise
   * an agent could learn a value by trying drafts and watching which are refused.
   */
  ask(rumor: Rumor, to: string | readonly string[], summary: string): string {
    if (!isBareRumor(rumor)) throw new TypeError('only a bare rumor whose id matches its fields can be approved');
    const list = recipientList(to);
    if (this.waiting('draft').length >= MAX_HELD) throw new PrivateValueRefused([]);
    const kinds = this.privateKinds(rumor);
    if (kinds.length) { this.hold(rumor, list, summary, kinds, 'draft'); throw new PrivateValueRefused(kinds); }
    return this.add(rumor, list, summary, { state: 'open' });
  }

  /**
   * Keep a message with a private value for the owner. Null when the same message already waits, or a rule's answer
   * with the same text to the same person, or when too many do.
   */
  hold(rumor: Rumor, to: string | readonly string[], summary: string, kinds: FoundKind[], from: 'draft' | 'rule'): string | null {
    const list = recipientList(to), fp = sendFingerprint(rumor, list), waiting = this.waiting(from);
    if (waiting.length >= MAX_HELD || waiting.some(a => a.fp === fp || (from === 'rule' && a.rumor.content === rumor.content && a.to.join() === list.join()))) return null;
    return this.add(rumor, list, summary, { state: 'held', kinds: [...kinds], from });
  }

  private add(rumor: Rumor, list: string[], summary: string, more: Pick<Approval, 'state' | 'kinds' | 'from'>): string {
    const token = randomHex(8);
    const t = this.now();
    this.items.set(token, { token, fp: sendFingerprint(rumor, list), to: list, left: [...list], rumor: copyRumor(rumor), summary, created: t, expires: t + this.ttl, ...more });
    return token;
  }

  private waiting(from: 'draft' | 'rule'): Approval[] {
    return [...this.items.keys()].map(k => this.get(k)).filter((a): a is Approval => a?.state === 'held' && (a.from ?? 'draft') === from);
  }

  /** For the owner's screen only: the messages held because of a private value. */
  held(): HeldCard[] {
    return [...this.waiting('draft'), ...this.waiting('rule')].map(a => ({ token: a.token, fp: a.fp, to: [...a.to], summary: a.summary, kinds: [...(a.kinds ?? [])],
      content: a.rumor.content, tags: a.rumor.tags.map(t => [...t]), expires: a.expires }));
  }

  /**
   * For the owner's screen only: the owner allows, or not, the private values in this exact message. This is also the
   * yes to sending it. If the owner's list changed and another kind is found now, the card changes and is asked again.
   */
  allowPrivate(token: unknown, yes: unknown): ApprovalState | 'unknown' | 'refused' {
    if (typeof token !== 'string' || !TOKEN.test(token)) return 'unknown';
    const a = this.get(token);
    if (!a) return 'unknown';
    if (a.state !== 'held') return a.state;
    if (yes !== true && yes !== false) return 'refused';
    if (yes) {
      const shown = a.kinds ?? [];
      let now: FoundKind[];
      try { now = this.privateKinds(a.rumor); } catch { return 'held'; }
      if (now.some(k => !shown.includes(k))) { a.kinds = now; return 'held'; }
      a.allowed = [...shown];
    }
    a.state = yes ? 'yes' : 'no';
    return a.state;
  }

  /** True when the message holds no private value the owner has not allowed in it; otherwise it goes back to the owner. */
  private cleared(a: Approval): boolean {
    let now: FoundKind[];
    try { now = this.privateKinds(a.rumor); } catch { return false; }
    if (now.every(k => a.allowed?.includes(k))) return true;
    a.state = 'held'; a.kinds = now; delete a.allowed;
    return false;
  }

  /** What the owner's screen may show for a token: summary, recipient and fingerprint. */
  view(token: string): Pick<Approval, 'token' | 'fp' | 'to' | 'summary' | 'expires' | 'state'> | null {
    const a = this.get(token);
    return a ? { token: a.token, fp: a.fp, to: [...a.to], summary: a.summary, expires: a.expires, state: a.state } : null;
  }

  /**
   * The owner's answer. Only a real boolean counts, only once, only while open. The answer carries no message, no
   * recipient and no fingerprint: those stay in the home.
   */
  answer(token: unknown, yes: unknown): ApprovalState | 'unknown' | 'refused' {
    if (typeof token !== 'string' || !TOKEN.test(token)) return 'unknown';
    const a = this.get(token);
    if (!a) return 'unknown';
    if (a.state !== 'open') return a.state;
    if (yes !== true && yes !== false) return 'refused';
    a.state = yes ? 'yes' : 'no';
    return a.state;
  }

  /**
   * Take the approved message out, once: the home's stored copy and its recipients. Null unless approved, unused, in
   * time and unchanged since the owner saw it.
   */
  release(token: string): { rumor: Rumor; to: string[]; allowed?: FoundKind[] } | null {
    const a = this.get(token);
    if (!a || a.state !== 'yes') return null;
    if (!this.intact(a)) { a.state = 'no'; return null; }
    if (!this.cleared(a)) return null;
    a.state = 'used';
    const to = a.left; a.left = [];
    return { rumor: a.rumor, to, ...(a.allowed ? { allowed: [...a.allowed] } : {}) };
  }

  /**
   * For a send path that built the message itself: true only if an approved, unexpired approval holds exactly this
   * message (same recomputed id) and this recipient has not had it yet under that approval. Each recipient once; the
   * approval is used up when all have had it.
   */
  consume(rumor: Rumor, to: string): boolean { return this.take(rumor, to) !== null; }

  /** As consume, returning the kinds of private value the owner allowed in the message; null when not approved. */
  take(rumor: Rumor, to: string): FoundKind[] | null {
    if (!isBareRumor(rumor)) return null;
    const id = rumor.id;
    for (const a of this.items.values()) {
      if (a.rumor.id !== id || !a.left.includes(to)) continue;
      if (this.get(a.token)?.state !== 'yes' || !this.intact(a) || !this.cleared(a)) continue;
      a.left = a.left.filter(x => x !== to);
      if (!a.left.length) a.state = 'used';
      return [...(a.allowed ?? [])];
    }
    return null;
  }

  private intact(a: Approval): boolean {
    try {
      return isBareRumor(a.rumor) && sendFingerprint(a.rumor, a.to) === a.fp && a.left.every(x => a.to.includes(x));
    } catch { return false; }
  }

  /** Drop settled approvals older than `keepSeconds`. */
  prune(keepSeconds = 7 * 86400): void {
    const t = this.now();
    for (const [k, a] of this.items) if (a.state !== 'open' && a.state !== 'held' && a.state !== 'yes' && a.created < t - keepSeconds) this.items.delete(k);
  }

  saved(): Approval[] { return [...this.items.values()].map(copyApproval); }

  private get(token: string): Approval | undefined {
    const a = this.items.get(token);
    if (a && (a.state === 'open' || a.state === 'held' || a.state === 'yes') && this.now() >= a.expires) a.state = 'expired';
    return a;
  }
}

/** A standing rule: deterministic code the owner turned on. It sees the exact message and recipient, nothing else. */
export interface SendRule { name: string; allows(rumor: Rumor, to: string): boolean }

export type Permit =
  | { ok: true; by: string; allowed?: FoundKind[] }
  /** A rule allows the message, but it holds a private value: only the owner can let it go. */
  | { ok: false; by: 'private value'; rule: string; kinds: FoundKind[] }
  | { ok: false; by: string; rule?: undefined; kinds?: undefined };

/** The outgoing gate: a standing rule, unless the message holds a private value; else a one-off approval of this exact message. */
export function permitSend(rumor: Rumor, to: string, rules: readonly SendRule[], approvals: Approvals): Permit {
  if (!isBareRumor(rumor)) return { ok: false, by: 'not a bare rumor with a matching id' };
  let kinds: FoundKind[];
  try { kinds = approvals.privateKinds(rumor); } catch (e) {
    if (e instanceof PrivateCheckUnavailable) return { ok: false, by: 'private values could not be read' };
    throw e;
  }
  const approved = (): Permit | null => {
    const allowed = approvals.take(rumor, to);
    return allowed && { ok: true, by: 'approval', ...(allowed.length ? { allowed } : {}) };
  };
  if (kinds.length) { // no rule covers a private value; the owner may have allowed this exact message already
    const p = approved();
    if (p) return p;
    for (const r of rules) if (r.allows(rumor, to)) return { ok: false, by: 'private value', rule: r.name, kinds };
    return { ok: false, by: 'no rule or approval' };
  }
  for (const r of rules) if (r.allows(rumor, to)) return { ok: true, by: `rule:${r.name}` };
  return approved() ?? { ok: false, by: 'no rule or approval' };
}

/** The line a home writes above a held message on the owner's screen. */
export const heldQuestion = (c: Pick<HeldCard, 'kinds' | 'to'>): string =>
  `This message contains private information (${kindNames(c.kinds)}) and would go to ${c.to.length === 1 ? 'one person' : `${c.to.length} people`}. Send it anyway, just this once?`;
