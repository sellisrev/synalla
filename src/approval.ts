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

import { eventId, randomHex, sha256Hex } from './event.ts';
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

export type ApprovalState = 'open' | 'yes' | 'no' | 'used' | 'expired';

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
}

function copyRumor(r: Rumor): Rumor {
  return Object.freeze({ ...r, tags: Object.freeze(r.tags.map(t => Object.freeze([...t]))) as unknown as string[][] }) as Rumor;
}

export class Approvals {
  private items = new Map<string, Approval>();
  private now: () => number;
  private ttl: number;

  /** ttl: seconds an open question waits for the owner before it counts as no (default 24 h). */
  constructor({ now = () => Math.floor(Date.now() / 1000), ttl = 86400, saved }: { now?: () => number; ttl?: number; saved?: Approval[] } = {}) {
    this.now = now; this.ttl = ttl;
    for (const a of saved ?? []) this.items.set(a.token, { ...a, to: [...a.to], left: [...a.left], rumor: copyRumor(a.rumor) });
  }

  /** Put a message to the owner. Returns the token their screen answers with. */
  ask(rumor: Rumor, to: string | readonly string[], summary: string): string {
    if (!isBareRumor(rumor)) throw new TypeError('only a bare rumor whose id matches its fields can be approved');
    const list = recipientList(to);
    const token = randomHex(8);
    const t = this.now();
    this.items.set(token, { token, fp: sendFingerprint(rumor, list), to: list, left: [...list], rumor: copyRumor(rumor), summary, created: t, expires: t + this.ttl, state: 'open' });
    return token;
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
  release(token: string): { rumor: Rumor; to: string[] } | null {
    const a = this.get(token);
    if (!a || a.state !== 'yes') return null;
    if (!this.intact(a)) { a.state = 'no'; return null; }
    a.state = 'used';
    const to = a.left; a.left = [];
    return { rumor: a.rumor, to };
  }

  /**
   * For a send path that built the message itself: true only if an approved, unexpired approval holds exactly this
   * message (same recomputed id) and this recipient has not had it yet under that approval. Each recipient once; the
   * approval is used up when all have had it.
   */
  consume(rumor: Rumor, to: string): boolean {
    if (!isBareRumor(rumor)) return false;
    const id = rumor.id;
    for (const a of this.items.values()) {
      if (a.rumor.id !== id || !a.left.includes(to)) continue;
      if (this.get(a.token)?.state !== 'yes' || !this.intact(a)) continue;
      a.left = a.left.filter(x => x !== to);
      if (!a.left.length) a.state = 'used';
      return true;
    }
    return false;
  }

  private intact(a: Approval): boolean {
    try {
      return isBareRumor(a.rumor) && sendFingerprint(a.rumor, a.to) === a.fp && a.left.every(x => a.to.includes(x));
    } catch { return false; }
  }

  /** Drop settled approvals older than `keepSeconds`. */
  prune(keepSeconds = 7 * 86400): void {
    const t = this.now();
    for (const [k, a] of this.items) if (a.state !== 'open' && a.state !== 'yes' && a.created < t - keepSeconds) this.items.delete(k);
  }

  saved(): Approval[] { return [...this.items.values()].map(a => ({ ...a, to: [...a.to], left: [...a.left] })); }

  private get(token: string): Approval | undefined {
    const a = this.items.get(token);
    if (a && (a.state === 'open' || a.state === 'yes') && this.now() >= a.expires) a.state = 'expired';
    return a;
  }
}

/** A standing rule: deterministic code the owner turned on. It sees the exact message and recipient, nothing else. */
export interface SendRule { name: string; allows(rumor: Rumor, to: string): boolean }

/** The outgoing gate: a standing rule, else a one-off approval of this exact message. */
export function permitSend(rumor: Rumor, to: string, rules: readonly SendRule[], approvals: Approvals): { ok: boolean; by: string } {
  if (!isBareRumor(rumor)) return { ok: false, by: 'not a bare rumor with a matching id' };
  for (const r of rules) if (r.allows(rumor, to)) return { ok: true, by: `rule:${r.name}` };
  if (approvals.consume(rumor, to)) return { ok: true, by: 'approval' };
  return { ok: false, by: 'no rule or approval' };
}
