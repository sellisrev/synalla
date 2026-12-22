// SPDX-FileCopyrightText: 2026 Serge Versillé
// SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Synalla-Commercial
//
// A member's network daemon: one identity, its inbox relays, and the Synalla message flow over public relays.
//   - publishes its inbox list (10050) and its vouches (8438) where others look for them (discovery relays);
//   - sends every message sealed and gift-wrapped (NIP-59) to up to 3 of the recipient's inbox relays, and keeps
//     republishing the same wrap until the recipient's ack (8444) arrives or the message's window ends;
//   - listens on its own inbox relays, opens each wrap once, drops replays (same inner id within the window),
//     acks what it accepts, and routes by inner kind: asks (8446), answers (8443), acks, knocks (8445, the gate);
//   - answers an ask only from tier A (a contact, or vouched within the policy's hops), and only with stored
//     entries, byte for byte (entries.ts answerAllowed);
//   - persists everything it needs across restarts in its own folder (keys, seen ids, pending sends, graph).
//   - sends no value the owner marked private (private_values.ts) unless the owner allowed that exact message: checked
//     when a draft is prepared, when a standing rule answers, and again in deliver(), the only place that seals.
// Decisions about wants, which entries to offer and what the owner sees are made by the caller (`hooks`).

import { mkdirSync, readFileSync, writeFileSync, renameSync, existsSync, appendFileSync } from 'node:fs';
import { join } from 'node:path';

import { generateSecretKey, getPublicKey, nowSeconds, type NostrEvent } from '../../../src/event.ts';
import { giftWrap, unwrap, makeRumor, type Rumor } from '../../../src/seal.ts';
import { KIND } from '../../../src/kinds.ts';
import { createInboxList, readInboxList, deliveryPlan, INBOX_LIST_KIND } from '../../../src/inbox.ts';
import { VouchGraph, createVouch } from '../../../src/vouch.ts';
import { admissionTier, type Tier } from '../../../src/trust.ts';
import { Gate } from '../../../src/gate.ts';
import { askRumor, answerRumor, answerAllowed, readAsk, readEntry, candidates, entryText, type Ask, type Entry } from '../../../src/entries.ts';
import { Approvals, PrivateValueRefused, permitSend, type Approval, type HeldCard, type SendRule } from '../../../src/approval.ts';
import { PrivateCheckUnavailable, privateCheck, type FoundKind, type PrivateValue } from '../../../src/private_values.ts';
import { shapes } from './shapes.ts';

/** Seconds a rule-sent message's created_at may differ from now (no free bits to hide data in). */
const RULE_CLOCK_SLACK = 120;
import { originChain, makeParcel, type Parcel } from '../../../src/parcel.ts';
import { RelayPool, type PublishResult } from './relay_pool.ts';

export interface MemberConfig {
  name: string;
  dir: string;
  inboxRelays: string[];
  /** Where members publish and look up inbox lists and vouches (well-known relays). */
  discoveryRelays: string[];
  /** How long a message may wait for its ack, in seconds (asks 48 h in the plan; the sim may compress it). */
  windowSeconds?: number;
  /** Seconds between republishing unacked messages. */
  retrySeconds?: number;
  /** Replay window: inner ids remembered this long; older messages refused. */
  replayTtlSeconds?: number;
  /** If set, wraps carry a NIP-40 expiration this many seconds after sending (relays delete them then). */
  wrapExpirySeconds?: number;
  /** Accept relays on this machine or a local network, in our own and peers' inbox lists. Test networks only. */
  allowPrivateRelays?: boolean;
}

export interface Hooks {
  /** An ask from a tier-A member arrived; return the stored entries to answer with (already filtered by topic). */
  onAsk?: (ask: Ask, from: string, candidates: Entry[]) => Promise<Entry[]> | Entry[];
  /**
   * An answer to one of our asks arrived. `parcel` is the same answer wrapped for a model: anything that shows the
   * answer to a model must show the parcel (renderParcel), never the entry's text pasted into a prompt.
   */
  onAnswer?: (entry: Entry, from: string, askId: string, parcel: Parcel) => void | Promise<void>;
  /**
   * The values the owner marked private, read again for every message (packages/memory privateValues). Never written to
   * the member's folder or logs. If it throws, nothing with text is sent.
   */
  privateValues?: () => readonly PrivateValue[];
  /** A message was held because of a private value. For the owner's screen only: it holds the message and the token that allows it. */
  onHeld?: (card: HeldCard) => void;
  /** Anything else worth showing (knock cards). */
  onOther?: (what: string, detail: Record<string, unknown>) => void;
}

/** What the caller of prepareAsk may show its agent when a draft is refused: the kinds and an explanation, no token. */
export interface DraftRefused { refused: true; kinds: FoundKind[]; message: string }
export interface DraftReady { refused?: undefined; token: string; id: string; to: string[]; summary: string }

interface Pending { id: string; to: string; kind: number; wrap: NostrEvent; relays: string[]; first: number; last: number; attempts: number; until: number;
  /** The message itself, until a relay has taken it: it is checked for private values again before every try. */
  unsent?: { rumor: Rumor; allowed: FoundKind[]; logged: boolean } }
interface State {
  version: 1;
  sk: string;
  seenWraps: Record<string, number>;
  /** wrap id -> inner id and sender, for re-acking a republished wrap. Pruned with seenWraps. */
  wrapInner: Record<string, { inner: string; sender: string; kind: number; lastAck: number }>;
  /** Inner ids we accepted and acked, with the sender and re-ack count (only these may ever be re-acked). */
  acked: Record<string, { sender: string; first: number; lastAck: number; reacks: number }>;
  seenInner: Record<string, number>;
  pending: Record<string, Pending>;
  delivered: Record<string, { to: string; kind: number; first: number; ackedAt: number; attempts: number }>;
  failed: Record<string, { to: string; kind: number; first: number; reason: string }>;
  lastWrapAt: number;
  contacts: string[];
  entries: Entry[];
  myAsks: Record<string, Ask & { to: string[] }>;
  /** Messages put to the owner and their answers (src/approval.ts). */
  approvals?: Approval[];
}

export class Member {
  cfg: Required<MemberConfig>;
  st: State;
  pool: RelayPool;
  graph = new VouchGraph();
  vouchEvents = new Map<string, NostrEvent>();
  inboxCache = new Map<string, { relays: string[]; at: number }>();
  gate: Gate;
  hooks: Hooks;
  pubkey: string;
  timers: ReturnType<typeof setInterval>[] = [];
  failing = new Set<string>();
  /** Wraps we could not open: remembered in memory only, so junk costs no disk writes (review 8 Dec #6). */
  junkWraps = new Set<string>();
  vouchSub = '';
  vouchTimer: ReturnType<typeof setTimeout> | null = null;
  /** Asks received per sender in the last 24 h (review 8 Dec #13). */
  askTimes = new Map<string, number[]>();
  /**
   * Asks we received and may answer under the standing answer rule: ask id -> sender, time, the canonical texts of
   * the entries that matched the ask when it arrived (topic, place, not expired), and those already sent.
   */
  private answerable = new Map<string, { from: string; at: number; matching: Set<string>; sent: Set<string> }>();
  approvals: Approvals;
  /** Standing rules for sends that need no per-message yes. Everything else needs the owner's approval. */
  rules: SendRule[];
  static readonly ASKS_PER_SENDER_PER_DAY = 20;
  static readonly VOUCHES_PER_AUTHOR = 500;

  constructor(cfg: MemberConfig, hooks: Hooks = {}) {
    // Unset options keep their defaults (an explicit undefined must not overwrite them).
    const given = Object.fromEntries(Object.entries(cfg).filter(([, v]) => v !== undefined)) as MemberConfig;
    this.cfg = { windowSeconds: 48 * 3600, retrySeconds: 600, replayTtlSeconds: 10 * 86400, wrapExpirySeconds: 0, allowPrivateRelays: false, ...given };
    mkdirSync(cfg.dir, { recursive: true });
    this.st = this.load();
    this.pubkey = getPublicKey(this.st.sk);
    this.hooks = hooks;
    this.pool = new RelayPool({ log: l => this.log({ ...l }) });
    this.gate = new Gate({ owner: this.pubkey, contacts: this.st.contacts, graph: this.graph });
    this.approvals = new Approvals({ ttl: this.cfg.windowSeconds, saved: this.st.approvals ?? [],
      check: privateCheck({ values: () => this.hooks.privateValues ? this.hooks.privateValues() : [], shapes }) });
    if (!hooks.privateValues) this.log({ ev: 'private_values', connected: false });
    this.rules = [
      // An ack: empty, naming exactly one message this sender sent us and we accepted.
      { name: 'ack', allows: (r, to) => r.pubkey === this.pubkey && Math.abs(r.created_at - nowSeconds()) <= RULE_CLOCK_SLACK && r.kind === KIND.ACK && r.content === '' && r.tags.length === 1 && r.tags[0]!.length === 2
        && r.tags[0]![0] === 'e' && this.st.acked[r.tags[0]![1]!]?.sender === to },
      // An answer to an ask this recipient sent us: one stored entry, byte for byte (entries.ts answerAllowed), that
      // matched the ask when it arrived, each entry once per ask.
      { name: 'answer', allows: (r, to) => {
        const askId = r.tags.length === 1 && r.tags[0]![0] === 'e' ? r.tags[0]![1]! : '';
        const a = this.answerable.get(askId);
        if (r.pubkey !== this.pubkey || Math.abs(r.created_at - nowSeconds()) > RULE_CLOCK_SLACK) return false;
        if (!a || a.from !== to || !a.matching.has(r.content) || a.sent.has(r.content) || !answerAllowed(r, askId, this.st.entries)) return false;
        a.sent.add(r.content);
        return true;
      } },
    ];
  }

  // ---- persistence -------------------------------------------------------------------------

  private statePath() { return join(this.cfg.dir, 'state.json'); }

  private load(): State {
    if (existsSync(this.statePath())) { const st = JSON.parse(readFileSync(this.statePath(), 'utf8')) as State; st.wrapInner ??= {}; st.acked ??= {}; return st; }
    const st: State = { version: 1, sk: generateSecretKey(), seenWraps: {}, wrapInner: {}, acked: {}, seenInner: {}, pending: {}, delivered: {}, failed: {}, lastWrapAt: 0, contacts: [], entries: [], myAsks: {} };
    this.writeState(st);
    return st;
  }

  private writeState(st: State = this.st) {
    if (this.approvals) st.approvals = this.approvals.saved();
    const tmp = this.statePath() + '.tmp';
    writeFileSync(tmp, JSON.stringify(st));
    renameSync(tmp, this.statePath());
  }

  save() { this.writeState(); }

  log(o: Record<string, unknown>) {
    appendFileSync(join(this.cfg.dir, 'events.jsonl'), JSON.stringify({ t: new Date().toISOString(), me: this.cfg.name, ...o }) + '\n');
  }

  /** Every plaintext this member sends, for the audit (a real daemon keeps this as its outgoing log). */
  private sent(o: Record<string, unknown>) {
    appendFileSync(join(this.cfg.dir, 'sent.jsonl'), JSON.stringify({ t: new Date().toISOString(), ...o }) + '\n');
  }

  setEntries(entries: Entry[]) { this.st.entries = entries; this.save(); }
  setContacts(pubkeys: string[]) {
    this.st.contacts = [...new Set(pubkeys)];
    this.gate.contacts = new Set(this.st.contacts);
    this.save();
    if (this.vouchSub) this.pool.refresh(this.vouchSub);
  }

  // ---- start and stop ----------------------------------------------------------------------

  async start(): Promise<void> {
    const now = nowSeconds();
    const list = createInboxList(this.st.sk, this.cfg.inboxRelays, { createdAt: now, allowPrivate: this.cfg.allowPrivateRelays });
    const where = [...new Set([...this.cfg.discoveryRelays, ...this.cfg.inboxRelays])];
    const r = await this.pool.publish(list as NostrEvent, where);
    this.log({ ev: 'inbox_list_published', ok: r.filter(x => x.ok).length, of: r.length });

    // Vouches: only those that can change a tier for us (by us, our contacts, and the keys they vouched for: two hops,
    // the tier-B limit), not every vouch on the relay (review 8 Dec #5). The author list grows as vouches arrive.
    this.vouchSub = this.pool.subscribe(this.cfg.discoveryRelays, () => [{ kinds: [KIND.VOUCH, KIND.UNVOUCH], authors: this.vouchAuthors() }], e => this.addVouch(e));

    // Mail: wraps addressed to us. Wraps are backdated up to 2 days and a retry republishes the same wrap for up to
    // the window, so look back that far past the last one seen (review 8 Dec #8).
    this.pool.subscribe(this.cfg.inboxRelays, () => {
      const since = this.st.lastWrapAt ? this.st.lastWrapAt - 2 * 86400 - this.cfg.windowSeconds - 600 : nowSeconds() - this.cfg.replayTtlSeconds;
      return [{ kinds: [1059], '#p': [this.pubkey], since }];
    }, (e, relay) => { void this.onWrap(e, relay); });

    this.timers.push(setInterval(() => { void this.retryPending(); }, Math.max(5, Math.min(this.cfg.retrySeconds, 60)) * 1000));
    this.timers.push(setInterval(() => this.prune(), 3600_000));
    this.log({ ev: 'started', pubkey: this.pubkey, inbox: this.cfg.inboxRelays, pending: Object.keys(this.st.pending).length });
  }

  stop() {
    for (const t of this.timers) clearInterval(t);
    if (this.vouchTimer) clearTimeout(this.vouchTimer);
    this.pool.close();
    this.save();
    this.log({ ev: 'stopped' });
  }

  // ---- vouches -----------------------------------------------------------------------------

  /** Keys whose vouches matter to us: us, our contacts, and whoever we or they vouched for. */
  vouchAuthors(): string[] {
    const first = new Set<string>([this.pubkey, ...this.st.contacts]);
    const all = new Set(first);
    for (const e of this.vouchEvents.values()) if (first.has(e.pubkey)) for (const t of e.tags) if (t[0] === 'p' && t[1]) all.add(t[1]);
    return [...all];
  }

  addVouch(e: NostrEvent): void {
    if (this.vouchEvents.has(e.id)) return;
    const authors = new Set(this.vouchAuthors());
    if (!authors.has(e.pubkey)) return;
    let n = 0;
    for (const v of this.vouchEvents.values()) if (v.pubkey === e.pubkey) n++;
    if (n >= Member.VOUCHES_PER_AUTHOR) return;
    if (!this.graph.add(e)) return;
    this.vouchEvents.set(e.id, e);
    // A new second-hop author: widen the subscription (debounced).
    if (this.vouchSub && this.vouchAuthors().length !== authors.size && !this.vouchTimer) {
      this.vouchTimer = setTimeout(() => { this.vouchTimer = null; this.pool.refresh(this.vouchSub); }, 5000);
    }
  }

  async vouchFor(subject: string): Promise<PublishResult[]> {
    const v = createVouch(this.st.sk, subject, { createdAt: nowSeconds() });
    this.addVouch(v);
    return this.pool.publish(v, this.cfg.discoveryRelays);
  }

  tierOf(sender: string): { tier: Tier; reasons: string[] } {
    const t = admissionTier({ owner: this.pubkey, contacts: this.st.contacts, graph: this.graph, sender });
    return { tier: t.tier, reasons: t.reasons };
  }

  // ---- sending -----------------------------------------------------------------------------

  async inboxOf(pubkey: string): Promise<string[]> {
    const c = this.inboxCache.get(pubkey);
    if (c && c.at > nowSeconds() - 3600) return c.relays;
    const events = await this.pool.query(this.cfg.discoveryRelays, { kinds: [INBOX_LIST_KIND], authors: [pubkey] });
    const list = readInboxList(events, pubkey, { allowPrivate: this.cfg.allowPrivateRelays });
    const relays = list?.relays ?? [];
    if (relays.length) this.inboxCache.set(pubkey, { relays, at: nowSeconds() });
    return relays;
  }

  /**
   * Send `rumor` to `to` if a standing rule or an owner's approval of exactly this message allows it (src/approval.ts);
   * otherwise refuse and log. It stays pending until acked (acks themselves are not tracked).
   */
  async send(to: string, rumor: Rumor, { track = true }: { track?: boolean } = {}): Promise<boolean> {
    const p = this.withCards(() => permitSend(rumor, to, this.rules, this.approvals));
    if (!p.ok) {
      this.log({ ev: 'send_refused', to, kind: rumor.kind, why: p.by, ...(p.kinds ? { kinds: p.kinds } : { id: rumor.id }) });
      if (p.kinds) this.showHeld(this.approvals.hold(rumor, to, 'An answer from your shareable list', p.kinds, 'rule'));
      this.save();
      return false;
    }
    return this.deliver(to, rumor, track, p.allowed);
  }

  /** Give the owner's screen the card of a message just held. */
  private showHeld(token: string | null) {
    const card = token === null ? undefined : this.held().find(c => c.token === token);
    if (!card) return;
    try { this.hooks.onHeld?.(card); } catch { this.log({ ev: 'on_held_error' }); } // its text may quote the card
  }

  /** Run `f`; the owner's screen gets every card that is new after it. */
  private withCards<T>(f: () => T): T {
    const before = new Set(this.approvals.heldTokens());
    try { return f(); } finally { for (const t of this.approvals.heldTokens()) if (!before.has(t)) this.showHeld(t); }
  }

  /**
   * The last check before the network. 'held': a private value was found, and the message is back with the owner on one
   * card for all of `to`. 'unreadable': the list can't be read now, so the message has to wait.
   */
  private stopped(to: string[], rumor: Rumor, allowed: readonly FoundKind[]): 'held' | 'unreadable' | null {
    let kinds: FoundKind[];
    try { kinds = this.approvals.privateKinds(rumor); } catch { this.log({ ev: 'send_refused', to, kind: rumor.kind, why: 'private values could not be read' }); return 'unreadable'; }
    if (kinds.every(k => allowed.includes(k))) return null;
    this.log({ ev: 'send_refused', to, kind: rumor.kind, why: 'private value', kinds });
    this.withCards(() => this.approvals.hold(rumor, to, 'A message that was about to leave', kinds, 'stopped'));
    this.save();
    return 'held';
  }

  /** `allowed`: the kinds of private value the owner allowed in this exact message. Anything else found here stops it. */
  private async deliver(to: string, given: Rumor, track: boolean, allowed: readonly FoundKind[] = []): Promise<boolean> {
    return await this.tryDeliver([to], given, track, allowed) === 'sent';
  }

  /** Deliver to the first of `to`. If a private value is found, the card covers all of them. */
  private async tryDeliver([to, ...others]: string[], given: Rumor, track: boolean, allowed: readonly FoundKind[]): Promise<'sent' | 'not sent' | 'held'> {
    if (to === undefined) return 'not sent';
    // Only the six fields the fingerprint covers are sealed, whatever else the object carries.
    const rumor: Rumor = { id: given.id, pubkey: given.pubkey, created_at: given.created_at, kind: given.kind, tags: given.tags, content: given.content };
    let stop = this.stopped([to, ...others], rumor, allowed);
    if (stop === 'held') return 'held';
    const now = nowSeconds();
    const inbox = stop ? [] : await this.inboxOf(to);
    if (!stop) stop = this.stopped([to, ...others], rumor, allowed); // the owner may have marked a value during the lookup
    if (stop === 'held') return 'held';
    const relays = stop ? [] : deliveryPlan({ relays: inbox }, { copies: 3, failing: [...this.failing] });
    if (!stop) this.logSent(to, rumor, allowed);
    const wrap = giftWrap(rumor, this.st.sk, to, { now, expiration: this.cfg.wrapExpirySeconds ? now + this.cfg.wrapExpirySeconds : undefined });
    const key = `${rumor.id}:${to}`;
    // A tracked message with no inbox list yet, or that can't be checked now, stays pending: retried with every resend (E).
    const unsent = { rumor, allowed: [...allowed], logged: !stop };
    if (track) this.st.pending[key] = { id: rumor.id, to, kind: rumor.kind, wrap, relays, first: now, last: now, attempts: 1, until: now + this.cfg.windowSeconds, unsent };
    this.save();
    if (stop) return 'not sent';
    if (!relays.length) {
      this.log({ ev: track ? 'no_inbox_yet' : 'ack_not_sent', to, kind: rumor.kind, id: rumor.id, why: 'no inbox list found' });
      return 'not sent';
    }
    const res = await this.pool.publish(wrap, relays);
    for (const r of res) (r.ok ? this.failing.delete(r.relay) : this.failing.add(r.relay));
    const ok = res.filter(r => r.ok).length;
    this.log({ ev: 'sent', to, kind: rumor.kind, id: rumor.id, wrap: wrap.id, ok, of: res.length, why: res.filter(r => !r.ok).map(r => r.message) });
    const p = this.st.pending[key];
    if (ok && p) { delete p.unsent; this.save(); }
    return ok ? 'sent' : 'not sent';
  }

  /** The outgoing log can be read by an agent on this computer, so a value the owner allowed in one message is not copied there. */
  private logSent(to: string, rumor: Rumor, allowed: readonly FoundKind[]) {
    this.sent(allowed.length ? { to, kind: rumor.kind, id: rumor.id, private: allowed, content: '(not logged: private values the owner allowed)' }
      : { to, kind: rumor.kind, id: rumor.id, tags: rumor.tags, content: rumor.content });
  }

  private retrying = false;

  async retryPending(): Promise<void> {
    if (this.retrying) return;
    this.retrying = true;
    try { await this.retryOnce(); } catch (err) { this.log({ ev: 'retry_error', err: String(err) }); } finally { this.retrying = false; }
  }

  private async retryOnce(): Promise<void> {
    const now = nowSeconds();
    for (const [key, p] of Object.entries(this.st.pending)) {
      if (this.st.pending[key] !== p) continue; // acked, or stopped with another recipient's copy, meanwhile
      if (now > p.until) {
        delete this.st.pending[key];
        this.st.failed[key] = { to: p.to, kind: p.kind, first: p.first, reason: `no ack within the window (${p.attempts} attempts)` };
        this.log({ ev: 'cannot_deliver', to: p.to, kind: p.kind, id: p.id, why: 'no ack in window', attempts: p.attempts });
        continue;
      }
      if (now - p.last < this.cfg.retrySeconds) continue;
      p.last = now; p.attempts++;
      // Same wrap, same ids: a receiver that already has it simply re-acks.
      const fresh = await this.inboxOf(p.to);
      const relays = deliveryPlan({ relays: fresh.length ? fresh : p.relays }, { copies: 3, failing: [...this.failing] });
      if (!relays.length) { this.log({ ev: 'no_inbox_yet', to: p.to, id: p.id, attempt: p.attempts }); continue; }
      if (p.unsent) {
        const same = Object.entries(this.st.pending).filter(([, q]) => q.id === p.id && q.unsent);
        const stop = this.stopped(same.map(([, q]) => q.to), p.unsent.rumor, p.unsent.allowed);
        if (stop === 'held') { for (const [k] of same) delete this.st.pending[k]; continue; }
        if (stop) continue;
        if (!p.unsent.logged) { this.logSent(p.to, p.unsent.rumor, p.unsent.allowed); p.unsent.logged = true; }
      }
      p.relays = relays;
      const res = await this.pool.publish(p.wrap, relays);
      if (res.some(r => r.ok)) delete p.unsent;
      this.log({ ev: 'resent', to: p.to, id: p.id, attempt: p.attempts, ok: res.filter(r => r.ok).length });
    }
    this.save();
  }

  // ---- receiving ---------------------------------------------------------------------------

  /** Never throws: a bad wrap from anyone must not stop the daemon (review 8 Dec, finding 1). */
  async onWrap(e: NostrEvent, relay: string): Promise<void> {
    try { await this.handleWrap(e, relay); } catch (err) { this.log({ ev: 'wrap_error', relay, id: e?.id, err: String(err).slice(0, 300) }); }
  }

  /** Re-ack an accepted message at most 3 times, at most every 10 minutes, and only inside the window. */
  private async maybeReack(innerId: string, sender: string, now: number) {
    const a = this.st.acked[innerId];
    if (!a || a.sender !== sender || a.reacks >= 3 || now - a.lastAck < 600 || now - a.first > this.cfg.windowSeconds) return;
    a.lastAck = now; a.reacks++;
    this.log({ ev: 'reack', to: sender, id: innerId, n: a.reacks });
    this.save();
    await this.ack(innerId, sender);
  }

  private async accept(innerId: string, sender: string, now: number) {
    this.st.acked[innerId] = { sender, first: now, lastAck: now, reacks: 0 };
    this.save();
    await this.ack(innerId, sender);
  }

  private async handleWrap(e: NostrEvent, relay: string): Promise<void> {
    const now = nowSeconds();
    if (typeof e?.id !== 'string' || this.junkWraps.has(e.id)) return;
    if (this.st.seenWraps[e.id] !== undefined) {
      // The same wrap again: an echo from another relay or a republish because our ack was lost.
      const w = this.st.wrapInner[e.id];
      if (w) await this.maybeReack(w.inner, w.sender, now);
      return;
    }
    let opened: ReturnType<typeof unwrap>;
    try { opened = unwrap(e, this.st.sk); } catch (err) {
      if (this.junkWraps.size >= 50_000) this.junkWraps.clear();
      this.junkWraps.add(e.id);
      this.log({ ev: 'drop', relay, why: 'cannot open: ' + (err instanceof Error ? err.message : '?') });
      return;
    }
    // Saved before anything else happens with it, so a failure further down is never re-processed after a restart.
    this.st.seenWraps[e.id] = now;
    if (e.created_at > this.st.lastWrapAt) this.st.lastWrapAt = Math.min(e.created_at, now);
    this.save();
    const { sender, inner } = opened;
    const shapeOk = Number.isSafeInteger(inner.kind) && Number.isSafeInteger(inner.created_at) && typeof inner.content === 'string'
      && Array.isArray(inner.tags) && inner.tags.every(t => Array.isArray(t) && t.every(x => typeof x === 'string'));
    if (!shapeOk) { this.log({ ev: 'drop', from: sender, why: 'malformed inner event' }); return; }
    this.st.wrapInner[e.id] = { inner: inner.id, sender, kind: inner.kind, lastAck: now };
    if (inner.kind === KIND.ACK) { this.onAck(inner, sender); this.save(); return; }

    // Replay: an inner id already handled is not handled again; re-acked only if we accepted it the first time.
    if (this.st.seenInner[inner.id] !== undefined) {
      this.log({ ev: 'duplicate', from: sender, id: inner.id });
      await this.maybeReack(inner.id, sender, now);
      return;
    }
    if (inner.created_at < now - this.cfg.replayTtlSeconds) { this.log({ ev: 'drop', from: sender, id: inner.id, why: 'too old' }); return; }
    if (inner.created_at > now + 300) { this.log({ ev: 'drop', from: sender, id: inner.id, why: 'dated in the future' }); return; }
    this.st.seenInner[inner.id] = now;
    this.save();

    const { tier, reasons } = this.tierOf(sender);
    this.log({ ev: 'received', from: sender, kind: inner.kind, id: inner.id, tier, relay });

    if (inner.kind === KIND.KNOCK) {
      const d = this.gate.receive(inner, now);
      this.hooks.onOther?.('knock', { from: sender, action: d.action, tier: d.tier, reasons: d.reasons });
      if (d.action !== 'drop') await this.accept(inner.id, sender, now);
      return;
    }
    if (tier !== 'A' && tier !== 'B') { this.log({ ev: 'refused', from: sender, id: inner.id, tier, why: reasons }); return; }
    await this.accept(inner.id, sender, now);

    if (inner.kind === KIND.REQUEST) await this.onAskRumor(inner, sender, tier);
    else if (inner.kind === KIND.OFFER) await this.onAnswerRumor(inner, sender);
    else this.hooks.onOther?.('unknown_kind', { from: sender, kind: inner.kind });
  }

  private onAck(inner: Rumor, sender: string) {
    const id = inner.tags.find(t => t[0] === 'e')?.[1];
    const key = `${id}:${sender}`;
    const p = id ? this.st.pending[key] : undefined;
    if (!p) { if (id && this.st.delivered[key]) return; this.log({ ev: 'stray_ack', from: sender, id }); return; }
    delete this.st.pending[key];
    this.st.delivered[key] = { to: p.to, kind: p.kind, first: p.first, ackedAt: nowSeconds(), attempts: p.attempts };
    this.log({ ev: 'acked', to: p.to, id: p.id, kind: p.kind, afterS: nowSeconds() - p.first, attempts: p.attempts });
  }

  private async ack(id: string, to: string) {
    const r = makeRumor({ kind: KIND.ACK, created_at: nowSeconds(), tags: [['e', id]], content: '' }, this.pubkey);
    await this.send(to, r, { track: false });
  }

  private async onAskRumor(inner: Rumor, sender: string, tier: Tier) {
    const ask = readAsk(inner.content);
    if (!ask) { this.log({ ev: 'drop', from: sender, id: inner.id, why: 'not a circle/1 ask' }); return; }
    if (tier !== 'A') { this.log({ ev: 'ask_not_answered', from: sender, id: inner.id, tier }); return; }
    const now = nowSeconds();
    const times = (this.askTimes.get(sender) ?? []).filter(t => t > now - 86400);
    if (times.length >= Member.ASKS_PER_SENDER_PER_DAY) { this.log({ ev: 'ask_not_answered', from: sender, id: inner.id, why: 'too many asks today' }); return; }
    times.push(now); this.askTimes.set(sender, times);
    const cands = candidates(ask, this.st.entries, now);
    this.answerable.set(inner.id, { from: sender, at: now, matching: new Set(cands.map(entryText)), sent: new Set() });
    const picked = cands.length ? await (this.hooks.onAsk?.(ask, sender, cands) ?? []) : [];
    const chosen = picked.filter(e => cands.includes(e));
    this.log({ ev: 'ask_handled', from: sender, id: inner.id, topic: ask.topic, candidates: cands.length, chosen: chosen.length });
    for (const e of chosen) {
      const r = answerRumor(inner.id, e, this.pubkey, now);
      if (!answerAllowed(r, inner.id, this.st.entries)) { this.log({ ev: 'outgoing_check_blocked', to: sender, ask: inner.id }); continue; }
      await this.send(sender, r);
    }
  }

  private async onAnswerRumor(inner: Rumor, sender: string) {
    const askId = inner.tags.length === 1 && inner.tags[0]?.[0] === 'e' ? inner.tags[0][1] : undefined;
    const mine = askId ? this.st.myAsks[askId] : undefined;
    if (!askId || !mine) { this.log({ ev: 'drop', from: sender, id: inner.id, why: 'answer to no ask of ours' }); return; }
    if (!mine.to.includes(sender)) { this.log({ ev: 'drop', from: sender, id: inner.id, why: 'answer from someone we did not ask' }); return; }
    const entry = readEntry(inner.content, nowSeconds());
    if (!entry) { this.log({ ev: 'drop', from: sender, id: inner.id, why: 'not a valid entry' }); return; }
    const chain = originChain(inner, k => (k === this.pubkey ? 'owner' : this.tierOf(k).tier));
    if (!chain) { this.log({ ev: 'drop', from: sender, id: inner.id, why: 'malformed origin tag' }); return; }
    const { text, ...fields } = entry;
    const parcel = makeParcel(chain, fields, text);
    this.log({ ev: 'answer', from: sender, ask: askId, entry: entry.id, topic: entry.topic, parcel: parcel.ref, trust: parcel.trust });
    await this.hooks.onAnswer?.(entry, sender, askId, parcel);
  }

  // ---- asking ------------------------------------------------------------------------------

  /**
   * Prepare one ask to every tier-A member we know (contacts, and anyone vouched close enough) and put it to the owner.
   * Returns the approval token and what the owner's screen shows; nothing is sent until approve() and sendApproved().
   * Null if nobody is tier A. A draft with a private value is refused: the result says which kinds, for the agent that
   * wrote it, and the owner's screen gets the message through hooks.onHeld and held().
   */
  prepareAsk(a: Omit<Ask, 'v' | 'at'>, to?: string[]): DraftReady | DraftRefused | null {
    const ask: Ask = { v: 'circle/1', type: a.type, topic: a.topic, tags: a.tags, at: nowSeconds() };
    const r = askRumor(ask, this.pubkey);
    // Default: everyone tier A for us (contacts, and keys vouched by us or our contacts), from the public vouches seen.
    const known = new Set<string>(this.st.contacts);
    for (const e of this.vouchEvents.values()) { known.add(e.pubkey); for (const t of e.tags) if (t[0] === 'p' && t[1]) known.add(t[1]); }
    const recipients = [...new Set(to ?? known)].filter(p => p !== this.pubkey && this.tierOf(p).tier === 'A');
    if (!recipients.length) { // Without the topic: a log that shows some drafts and hides others would tell an agent which words are private.
      this.log({ ev: 'ask_not_prepared', why: 'no tier-A recipient' }); return null; }
    const summary = `Ask ${recipients.length} trusted member(s) (${recipients.filter(p => this.st.contacts.includes(p)).length} of them your contacts) for "${ask.type}" on "${ask.topic}"${ask.tags.length ? ` (${ask.tags.join(', ')})` : ''}`;
    let token: string;
    try { token = this.withCards(() => this.approvals.ask(r, recipients, summary)); } catch (e) {
      if (!(e instanceof PrivateValueRefused || e instanceof PrivateCheckUnavailable)) throw e;
      const kinds = e instanceof PrivateValueRefused ? e.kinds : [];
      this.save();
      this.log({ ev: 'draft_refused', kind: r.kind, kinds, why: e.name });
      return { refused: true, kinds, message: e.message };
    }
    this.save();
    this.log({ ev: 'approval_asked', token, id: r.id, kind: r.kind, to: recipients.length });
    return { token, id: r.id, to: [...recipients].sort(), summary };
  }

  /** The owner's yes or no to a token. Only a boolean counts; the answer carries nothing else. */
  approve(token: unknown, yes: unknown): string {
    const s = this.approvals.answer(token, yes);
    this.save();
    this.log({ ev: 'approval_answer', token: typeof token === 'string' ? token.slice(0, 16) : '?', state: s });
    return s;
  }

  /** For the owner's screen only: messages held because of a private value. Never offer this to a model as a tool. */
  held(): HeldCard[] { return this.approvals.held(); }

  /**
   * For the owner's screen only: the owner's yes or no to a held message, private values included. sendApproved then
   * sends it, once. Never offer this to a model as a tool.
   */
  allowPrivate(token: unknown, yes: unknown): string {
    const s = this.withCards(() => this.approvals.allowPrivate(token, yes));
    this.save();
    this.log({ ev: 'private_answer', state: s });
    return s;
  }

  /** Send what the owner approved: the home's stored copy, to the approved recipients, once. */
  async sendApproved(token: string): Promise<string | null> {
    const out = this.withCards(() => this.approvals.release(token));
    if (!out) { this.log({ ev: 'send_refused', token, why: 'not approved, used, expired, changed, or holds a private value' }); this.save(); return null; }
    const { rumor, to, allowed } = out;
    if (rumor.kind === KIND.REQUEST) {
      const ask = readAsk(rumor.content);
      if (ask) this.st.myAsks[rumor.id] = { ...ask, to: [...new Set([...this.st.myAsks[rumor.id]?.to ?? [], ...to])] };
      this.log({ ev: 'ask_sent', id: rumor.id, to: to.length });
    }
    this.save();
    for (let i = 0; i < to.length; i++) if (await this.tryDeliver(to.slice(i), rumor, true, allowed ?? []) === 'held') break; // the card covers the rest
    return rumor.id;
  }

  /**
   * A scripted owner's ask: prepare, say yes, send. For scripts and tests where the owner's yes is the caller's own
   * action (the sim's owner.jsonl); a real home asks the owner between prepareAsk and sendApproved.
   */
  async ask(a: Omit<Ask, 'v' | 'at'>, to?: string[]): Promise<string | null> {
    const p = this.prepareAsk(a, to);
    if (!p || p.refused) return null;
    this.approve(p.token, true);
    return this.sendApproved(p.token);
  }

  // ---- upkeep ------------------------------------------------------------------------------

  prune() {
    const now = nowSeconds();
    const keep = this.cfg.replayTtlSeconds + 2 * 86400;
    for (const m of [this.st.seenWraps, this.st.seenInner]) for (const [k, at] of Object.entries(m)) if (at < now - keep) delete m[k];
    for (const k of Object.keys(this.st.wrapInner)) if (this.st.seenWraps[k] === undefined) delete this.st.wrapInner[k];
    for (const [k, a] of Object.entries(this.st.acked)) if (a.first < now - keep) delete this.st.acked[k];
    // Delivery records and our own asks: kept a week past their window (review 8 Dec #12).
    const done = now - this.cfg.windowSeconds - 7 * 86400;
    for (const m of [this.st.delivered, this.st.failed]) for (const [k, d] of Object.entries(m)) if (d.first < done) delete m[k];
    for (const [k, a] of Object.entries(this.st.myAsks)) if (a.at < done) delete this.st.myAsks[k];
    for (const [k, c] of this.inboxCache) if (c.at < now - 3600) this.inboxCache.delete(k);
    for (const [k, t] of this.askTimes) if (!t.some(x => x > now - 86400)) this.askTimes.delete(k);
    for (const [k, a] of this.answerable) if (a.at < now - 86400) this.answerable.delete(k);
    this.approvals.prune();
    this.junkWraps.clear();
    this.save();
  }

  stats() {
    return {
      pending: Object.keys(this.st.pending).length,
      delivered: Object.keys(this.st.delivered).length,
      failed: Object.keys(this.st.failed).length,
    };
  }
}
