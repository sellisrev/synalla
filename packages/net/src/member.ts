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

import { mkdirSync, readFileSync, writeFileSync, renameSync, existsSync, appendFileSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { randomInt } from 'node:crypto';

import { generateSecretKey, getPublicKey, nowSeconds, randomHex, sha256Hex, verifyEvent, type NostrEvent } from '../../../src/event.ts';
import { giftWrap, unwrap, makeRumor, type Rumor } from '../../../src/seal.ts';
import { KIND } from '../../../src/kinds.ts';
import { createInboxList, readInboxList, deliveryPlan, INBOX_LIST_KIND } from '../../../src/inbox.ts';
import { VouchGraph, createVouch } from '../../../src/vouch.ts';
import { admissionTier, type Tier } from '../../../src/trust.ts';
import { Gate } from '../../../src/gate.ts';
import { askRumor, answerRumor, answerAllowed, readAsk, readEntry, candidates, entryText, type Ask, type Entry } from '../../../src/entries.ts';
import { Approvals, PrivateValueRefused, isBareRumor, permitSend, type Approval, type ApprovalState, type HeldCard, type Permit, type SendRule } from '../../../src/approval.ts';
import { PrivateCheckUnavailable, privateCheck, type FoundKind, type PrivateValue } from '../../../src/private_values.ts';
import { shapes } from './shapes.ts';

/** Seconds a rule-sent message's created_at may differ from now (no free bits to hide data in). */
const RULE_CLOCK_SLACK = 120;
import { originChain, makeParcel, type Parcel } from '../../../src/parcel.ts';
import { RelayPool, NOT_LEFT, type PublishResult } from './relay_pool.ts';
import { Lane } from './lane.ts';

/** A copy of the six fields the fingerprint covers, whatever else the object carries: later changes by the caller have no effect. */
const bare = (r: Rumor): Rumor => ({ id: r.id, pubkey: r.pubkey, created_at: r.created_at, kind: r.kind, tags: r.tags.map(t => [...t]), content: r.content });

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
  /** If set, wraps carry a NIP-40 expiration this many seconds after sealing, plus up to 2 days at random (relays delete them then). */
  wrapExpirySeconds?: number;
  /** Accept relays on this machine or a local network, in our own and peers' inbox lists. Test networks only. */
  allowPrivateRelays?: boolean;
}

/**
 * A message is handled again if the home ended before it was done, so after a crash onAsk, onAnswer and onOther can be
 * called a second time for the same message. Nothing is sent twice by that: what was already answered is saved with it.
 */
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
  /**
   * Anything else worth showing: knock cards ('knock'), a message given up on ('cannot_deliver'), a yes taken back
   * ('taken_back'), and at the start a message with a yes that has not gone out to everyone ('approved_not_sent') and a
   * message from someone that is given up because the process died each time it was handled ('handle_given_up').
   */
  onOther?: (what: string, detail: Record<string, unknown>) => void;
}

/** What the caller of prepareAsk may show its agent when a draft is refused: the kinds and an explanation, no token. */
export interface DraftRefused { refused: true; kinds: FoundKind[]; message: string }
export interface DraftReady { refused?: undefined; token: string; id: string; to: string[]; summary: string }

/**
 * Where one recipient's copy of a message is, as far as this home can know. 'waiting': not taken out yet; 'here': sealed,
 * certainly not left; 'maybe': handed to a relay that didn't confirm it; 'relay': a relay has it; 'received': acked;
 * 'stopped': the owner took it back before it left.
 */
export type CopyAt = 'waiting' | 'here' | 'maybe' | 'relay' | 'received' | 'stopped';

/** One message for the owner's screen (Member.outgoing). */
export interface Outgoing {
  /** What the owner's screen answers with; null for a message a standing rule sent, which has no approval. */
  token: string | null;
  state: ApprovalState | 'rule';
  id: string;
  /** The fingerprint the approval is bound to; empty without one. */
  fp: string;
  kind: number;
  /** The home's copy of the message; null for a rule's message that has left, as its text is not kept. */
  rumor: Rumor | null;
  summary: string;
  created: number;
  expires: number;
  kinds: FoundKind[];
  /** The content is, word for word, an entry the owner has on their list now. */
  listed: boolean;
  /** `due`: a yes to this approval would (still) send it to them. `known`: whether the recipient is a contact, trusted through contacts, or neither. `trying`: this home still tries to send it, or waits for the ack. `failed`: why it was given up on. */
  copies: { to: string; at: CopyAt; due: boolean; trying: boolean; known: 'contact' | 'vouched' | 'stranger'; failed?: string }[];
}

interface Pending { id: string; to: string; kind: number; wrap: NostrEvent; relays: string[]; first: number; last: number; attempts: number; until: number;
  /**
   * The message itself, until a relay has taken it: it is checked for private values again before every try. `tried`:
   * saved as true right before the first relay gets it, so false means that it certainly has not left.
   */
  unsent?: { rumor: Rumor; allowed: FoundKind[]; logged: boolean; tried?: boolean };
  /** When `wrap` was sealed, if that was later than `first`. */
  sealed?: number }

/** An accepted message that is not handled yet. `tries`: how often the process died while its hook had just begun. */
interface Todo { rumor: Rumor; sender: string; tier: Tier; size: number; tries: number; knock?: { action: string; reasons: string[] } }

interface State {
  version: 1;
  sk: string;
  seenWraps: Record<string, number>;
  /** wrap id -> inner id and sender, for re-acking a republished wrap. Pruned with seenWraps. `refused`: from someone not trusted then. */
  wrapInner: Record<string, { inner: string; sender: string; kind: number; lastAck: number; refused?: true }>;
  /** Inner ids we accepted, with the sender and re-ack count (only these may ever be acked). `owed`: the first ack was not tried yet. */
  acked: Record<string, { sender: string; first: number; lastAck: number; reacks: number; sent: number; owed?: true }>;
  /** Inner id -> an accepted message, saved before its ack leaves and kept until it is handled. */
  todo: Record<string, Todo>;
  /**
   * Asks we may answer under the standing answer rule: ask id -> sender, time, and hashes of the canonical texts that
   * matched the ask when it arrived (topic, place, not expired) and of those already sent. Saved together with each
   * answer, so that an ask handled again after a crash is not answered twice.
   */
  answerable: Record<string, { from: string; at: number; matching: string[]; sent: string[] }>;
  seenInner: Record<string, number>;
  /** Ids of messages dated before this may have been forgotten, whatever the replay window was then: such messages are refused. */
  forgotten?: number;
  /** Clean-up has treated time as having come this far (cleanUpTime). */
  cleanedTo?: number;
  pending: Record<string, Pending>;
  delivered: Record<string, { to: string; kind: number; first: number; ackedAt: number; attempts: number }>;
  /** Messages held because of a private value, sealed before that: a yes sends this same wrap, as a relay may already have it. */
  aside?: Record<string, Pending>;
  /** `handed`: whether a relay got it. */
  failed: Record<string, { to: string; kind: number; first: number; reason: string; handed?: 'no' | 'maybe' | 'yes' }>;
  /** Copies the owner took back. `handed` as in `failed`. */
  takenBack?: Record<string, { first: number; handed: 'no' | 'maybe' }>;
  /** Inbox relay -> all mail that had reached it by this time was read, except what docs/limits.md lists. */
  mailReadTo: Record<string, number>;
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
  /**
   * False from start() until a relay has given us the vouches, which are not kept on disk. Until then only contacts can
   * be told from strangers, so mail from anyone else waits.
   */
  private vouchesKnown = true;
  private waitingMail = new Map<string, { e: NostrEvent; relay: string }>();
  /** Mail as it comes in live, and when. */
  private incoming: { e: NostrEvent; relay: string; at: number }[] = [];
  private pumping = false;
  /** Reading each inbox relay's stored mail, begun anew at every connection. `missed`: there was no room for some of it, so it must be read again. `done`: everything stored was read; what comes now is new. */
  private catchUp = new Map<string, { since: number; reading: boolean; missed: boolean; done: boolean }>();
  private pauses = new Map<ReturnType<typeof setTimeout>, () => void>();
  /** Acks and handling run beside receiving, so that a slow relay or hook holds up neither other mail nor other people's. */
  private acks = new Lane();
  private handling = new Lane();
  /** Messages whose hook began less than Lane.PATIENCE_SECONDS ago: the ones to suspect if the process dies now. */
  private running = new Set<string>();
  /** Done once the vouches are known; what someone who isn't a contact may do depends on them. */
  private vouches: Promise<void> = Promise.resolve();
  /** Mail from people we trust that the clock (ours or theirs) made look too old or too new: wrap id -> date of the message. In memory only, as such a wrap doesn't count as seen. */
  private undated = new Map<string, number>();
  private acking = new Set<string>();
  /** Messages in `todo` whose sender was not trusted when their turn came: they wait for that to change (judgeAgain), or for prune(). */
  private parked = new Set<string>();
  /** Wraps of strangers with a date that doesn't fit: not opened again at every delivery. Emptied hourly, as the clock may have been wrong. */
  private strangeDates = new Set<string>();
  /** When the last clean-up was, by the clock that only goes forward; null before the first. */
  private cleaned: number | null = null;
  private readonly opened = performance.now();
  private unsaved: ((saved: boolean) => void)[] = [];
  private saveTimer: ReturnType<typeof setTimeout> | null = null;
  private saveMs = 0;
  private lastPause = 0;
  private judging: ReturnType<typeof setTimeout> | null = null;
  vouchTimer: ReturnType<typeof setTimeout> | null = null;
  /** Asks received per sender in the last 24 h (review 8 Dec #13). */
  askTimes = new Map<string, number[]>();
  approvals: Approvals;
  /** What had a yes but was not on its way when the folder was opened. */
  private leftOver: ReturnType<Approvals['notSent']>;
  /** Standing rules for sends that need no per-message yes. Everything else needs the owner's approval. */
  rules: SendRule[];
  /** Set by stop(), or when a newer Member has opened the folder: from then on this one writes and sends nothing. */
  private closed = false;
  /** Written to the folder when this Member opens it. */
  private readonly claim = randomHex(16);
  static readonly ASKS_PER_SENDER_PER_DAY = 20;
  static readonly VOUCHES_PER_AUTHOR = 500;
  static readonly MAX_WAITING_MAIL = 1000;
  static readonly MAX_INCOMING = 1000;
  static readonly MAX_UNDATED = 1000;
  static readonly LOOK_AGAIN_SECONDS = 60;
  /** Seconds a message may be dated ahead of our clock. */
  static readonly CLOCK_SLACK = 300;
  /**
   * Characters of accepted mail that may wait to be handled: from one sender, and from all. A message counts for at
   * least 1000. More is left on the relay and read again later. Someone with nothing waiting always gets one in.
   */
  static readonly TODO_EACH = 500_000;
  static readonly TODO_ALL = 5_000_000;
  /** When the process has died this often just as a message was being handled, it is given up: it may be the cause. */
  static readonly TODO_TRIES = 3;
  /** Once one lookup relay has given all vouches, the others get this many seconds more. */
  static readonly OTHER_LOOKUPS_SECONDS = 10;
  /** Pages of vouches read from one lookup relay in one round. */
  static readonly VOUCH_PAGES = 100;
  /** Acks that ever leave for one message, whoever asks for them: the first and three more. */
  static readonly ACKS_PER_MESSAGE = 4;

  constructor(cfg: MemberConfig, hooks: Hooks = {}) {
    // Unset options keep their defaults (an explicit undefined must not overwrite them).
    const given = Object.fromEntries(Object.entries(cfg).filter(([, v]) => v !== undefined)) as MemberConfig;
    this.cfg = { windowSeconds: 48 * 3600, retrySeconds: 600, replayTtlSeconds: 10 * 86400, wrapExpirySeconds: 0, allowPrivateRelays: false, ...given };
    mkdirSync(cfg.dir, { recursive: true });
    const before = existsSync(this.claimPath()) ? readFileSync(this.claimPath(), 'utf8') : null;
    writeFileSync(this.claimPath(), this.claim); // before reading, so that an older Member can't save after we read
    for (const f of readdirSync(cfg.dir)) if (/^state\.json\..*tmp$/.test(f)) rmSync(join(cfg.dir, f), { force: true }); // writes that were never finished
    try { this.st = this.load(); } catch (err) { // nothing was opened, so a home that is still running keeps the folder
      if (before !== null) writeFileSync(this.claimPath(), before);
      throw err;
    }
    this.pubkey = getPublicKey(this.st.sk);
    this.hooks = hooks;
    this.pool = new RelayPool({ log: l => this.log({ ...l }) });
    this.gate = new Gate({ owner: this.pubkey, contacts: this.st.contacts, graph: this.graph });
    this.approvals = new Approvals({ ttl: this.cfg.windowSeconds, saved: this.st.approvals ?? [],
      check: privateCheck({ values: () => this.hooks.privateValues ? this.hooks.privateValues() : [], shapes }) });
    this.leftOver = this.approvals.notSent();
    if (this.approvals.unreadable) this.log({ ev: 'approvals_unreadable', n: this.approvals.unreadable });
    if (!hooks.privateValues) this.log({ ev: 'private_values', connected: false });
    this.rules = [
      // An ack: empty, naming exactly one message this sender sent us and we accepted, a few times at most.
      { name: 'ack', allows: (r, to) => {
        if (r.pubkey !== this.pubkey || Math.abs(r.created_at - nowSeconds()) > RULE_CLOCK_SLACK || r.kind !== KIND.ACK || r.content !== '' || r.tags.length !== 1 || r.tags[0]!.length !== 2 || r.tags[0]![0] !== 'e') return false;
        const a = this.st.acked[r.tags[0]![1]!];
        if (a?.sender !== to || a.sent >= Member.ACKS_PER_MESSAGE) return false;
        a.sent++;
        return true;
      } },
      // An answer to an ask this recipient sent us: one stored entry, byte for byte (entries.ts answerAllowed), that
      // matched the ask when it arrived and has not expired, each entry once per ask.
      { name: 'answer', allows: (r, to) => {
        const askId = r.tags.length === 1 && r.tags[0]![0] === 'e' ? r.tags[0]![1]! : '';
        const a = this.st.answerable[askId], text = sha256Hex(r.content);
        if (r.pubkey !== this.pubkey || Math.abs(r.created_at - nowSeconds()) > RULE_CLOCK_SLACK) return false;
        if (!a || a.from !== to || !a.matching.includes(text) || a.sent.includes(text) || !answerAllowed(r, askId, this.st.entries.filter(e => e.expires > nowSeconds()))) return false;
        a.sent.push(text);
        return true;
      } },
    ];
  }

  // ---- persistence -------------------------------------------------------------------------

  private statePath() { return join(this.cfg.dir, 'state.json'); }

  // One folder, one open Member: two would send from two copies of the approvals. The newest wins, because its owner
  // has just started it; an older one finds another claim before its next save or send and stops. Refusing the newest
  // instead would need a lock, and one left behind by a crash would keep the home from starting.
  private claimPath() { return join(this.cfg.dir, 'open.claim'); }

  /** False once stopped or replaced. Throws if the folder can't be read just now. */
  private current(): boolean {
    if (this.closed) return false;
    if (readFileSync(this.claimPath(), 'utf8') === this.claim) return true;
    this.log({ ev: 'replaced', why: 'this folder was opened again by a newer process or object' });
    this.close();
    return false;
  }

  /** current(), for the moment before a handover to a relay: when in doubt, no. */
  private surelyCurrent(): boolean { try { return this.current(); } catch { return false; } }

  private mustBeCurrent() { if (!this.current()) throw new Error('this home was stopped, or its folder was opened again'); }

  private close() {
    this.closed = true;
    for (const t of this.timers) clearInterval(t);
    if (this.vouchTimer) clearTimeout(this.vouchTimer);
    if (this.judging) clearTimeout(this.judging);
    if (this.saveTimer) clearTimeout(this.saveTimer);
    for (const w of this.unsaved.splice(0)) w(false);
    this.acks.close(); this.handling.close();
    for (const [t, go] of this.pauses) { clearTimeout(t); go(); }
    this.pauses.clear();
    this.pool.close();
  }

  private load(): State {
    if (existsSync(this.statePath())) { const st = JSON.parse(readFileSync(this.statePath(), 'utf8')) as State, knowsTaken = st.acked !== undefined; st.wrapInner ??= {}; st.acked ??= {}; st.todo ??= {}; st.answerable ??= {}; for (const a of Object.values(st.acked)) a.sent ??= 1 + a.reacks;
      const { lastWrapAt } = st as { lastWrapAt?: number }; // one time for all relays, in states written before mailReadTo
      st.mailReadTo ??= lastWrapAt ? Object.fromEntries(this.cfg.inboxRelays.map(r => [r, lastWrapAt])) : {};
      delete (st as { lastWrapAt?: number }).lastWrapAt;
      // Older code neither marked what it refused nor let wrongly dated mail come again. Known by what is missing: a
      // message taken in is in `acked`, and one with a wrong date is not in `seenInner`.
      for (const [id, w] of knowsTaken ? Object.entries(st.wrapInner) : []) {
        if (w.kind === KIND.ACK || st.acked[w.inner]) continue;
        if (st.seenInner[w.inner] === undefined) { delete st.seenWraps[id]; delete st.wrapInner[id]; } else if (w.kind !== KIND.KNOCK) w.refused = true;
      }
      st.cleanedTo ??= Object.values(st.seenWraps).reduce((t, at) => Math.max(t, at), 0) || nowSeconds(); // before any new mail, which a wrong clock would date
      return st; }
    const st: State = { version: 1, cleanedTo: nowSeconds(), sk: generateSecretKey(), seenWraps: {}, wrapInner: {}, acked: {}, todo: {}, answerable: {}, seenInner: {}, pending: {}, delivered: {}, failed: {}, mailReadTo: {}, contacts: [], entries: [], myAsks: {} };
    this.writeState(st);
    return st;
  }

  // A file of its own, because it is written before every hook: the whole state would take too long. It lists what is
  // being handled, so that after a crash only that is suspected, and not everything that was still waiting.
  private runningPath() { return join(this.cfg.dir, 'handling.json'); }

  /** Without a flush: it has to outlive this process, not a power cut. If it can't be written, a crash just isn't counted. */
  private noteRunning() {
    if (this.surelyCurrent()) try { writeFileSync(this.runningPath(), JSON.stringify([...this.running])); } catch { /* */ }
  }

  /** At a start: count what the last process was handling when it died. */
  private countCrash() {
    let ids: unknown; const givenUp: { id: string; from: string; kind: number }[] = [];
    try { ids = JSON.parse(readFileSync(this.runningPath(), 'utf8')); } catch { return; }
    for (const id of Array.isArray(ids) ? ids : []) {
      const t = typeof id === 'string' ? this.st.todo[id] : undefined;
      if (t && ++t.tries >= Member.TODO_TRIES) { delete this.st.todo[id]; givenUp.push({ id, from: t.sender, kind: t.rumor.kind }); }
    }
    this.noteRunning(); // empties the list, so that no crash is counted twice
    // No hook begins before this is done, not even the one told here: should it end the process too, the next start is past this.
    void this.saved().then(ok => { if (ok) for (const g of givenUp) this.tell('handle_given_up', g); });
  }

  private writeState(st: State = this.st) {
    this.mustBeCurrent();
    if (this.approvals) st.approvals = this.approvals.saved();
    const tmp = `${this.statePath()}.${this.claim.slice(0, 8)}.tmp`;
    writeFileSync(tmp, JSON.stringify(st), { flush: true });
    // On Windows another program (a virus scanner, an indexer) can hold the file for a moment, and then it can't be
    // replaced. Wait without letting anything else run, as nothing may change between the write and the rename; 0.9 s in all.
    for (let n = 1; ; n++) {
      this.mustBeCurrent(); // after every wait: a newer Member may have opened the folder meanwhile
      try { renameSync(tmp, this.statePath()); break; } catch (err) {
        if (n === 10 || !['EPERM', 'EACCES', 'EBUSY'].includes((err as NodeJS.ErrnoException).code ?? '')) throw err;
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20 * n);
      }
    }
    this.mustBeCurrent(); // replaced during the write: the newer Member may have read the state before it, so this save doesn't count
  }

  save() {
    const t = performance.now();
    this.writeState();
    this.saveMs = performance.now() - t;
    this.noUnsaved = false;
    for (const w of this.unsaved.splice(0)) w(true);
  }

  /**
   * Resolves to true once everything changed up to now is on disk, to false if this Member stops before. One save
   * serves all who wait: the whole state is written each time, so saves are spaced to take about a tenth of the time.
   * While saving fails (a full disk), it is tried again and they go on waiting.
   */
  private saved(): Promise<boolean> {
    if (this.closed) return Promise.resolve(false);
    return new Promise(res => { this.unsaved.push(res); this.saveIn(Math.min(1000, Math.max(20, 10 * this.saveMs))); });
  }

  private saveIn(ms: number) {
    this.saveTimer ??= setTimeout(() => {
      this.saveTimer = null;
      if (this.closed || !this.unsaved.length) return;
      try { this.save(); } catch (err) { this.log({ ev: 'save_error', err: String(err) }); if (!this.closed) this.saveIn(5000); }
    }, ms);
  }

  /** Never throws: a log that can't be written must not break off a delivery halfway. */
  log(o: Record<string, unknown>) {
    try { appendFileSync(join(this.cfg.dir, 'events.jsonl'), JSON.stringify({ t: new Date().toISOString(), me: this.cfg.name, ...o }) + '\n'); } catch { /* a full disk also fails the next save, which does throw */ }
  }

  /** Something the owner should see: in the log and to the hook. No message text and no token in it. */
  private tell(what: string, detail: Record<string, unknown>) {
    this.log({ ev: what, ...detail });
    this.call(() => this.hooks.onOther?.(what, detail), { ev: 'on_other_error', what });
  }

  /** Call a hook that only shows something: whether it throws or its promise fails, nothing here stops. */
  private call(hook: () => unknown, failed: Record<string, unknown>) {
    try { Promise.resolve(hook()).catch(() => this.log(failed)); } catch { this.log(failed); }
  }

  /** Every plaintext this member sends, for the audit (a real daemon keeps this as its outgoing log). */
  private sent(o: Record<string, unknown>) {
    appendFileSync(join(this.cfg.dir, 'sent.jsonl'), JSON.stringify({ t: new Date().toISOString(), ...o }) + '\n');
  }

  setEntries(entries: Entry[]) { this.st.entries = structuredClone(entries); this.save(); }
  /** The owner's contacts, a copy. */
  contacts(): string[] { return [...this.st.contacts]; }

  setContacts(pubkeys: string[]) {
    this.st.contacts = [...new Set(pubkeys)];
    this.gate.contacts = new Set(this.st.contacts);
    this.save();
    if (this.vouchSub) this.pool.refresh(this.vouchSub);
    this.judgeSoon();
  }

  // ---- start and stop ----------------------------------------------------------------------

  async start(): Promise<void> {
    this.mustBeCurrent();
    const still = new Set(this.approvals.notSent().map(a => a.token));
    for (const { token, id, kind, to, expired } of this.leftOver.splice(0)) if (still.has(token) || this.approvals.view(token)?.state === 'expired') this.tell('approved_not_sent', { id, kind, to, expired });
    const now = nowSeconds();
    const list = createInboxList(this.st.sk, this.cfg.inboxRelays, { createdAt: now, allowPrivate: this.cfg.allowPrivateRelays });
    const where = [...new Set([...this.cfg.discoveryRelays, ...this.cfg.inboxRelays])];
    const r = await this.pool.publish(list as NostrEvent, where);
    this.log({ ev: 'inbox_list_published', ok: r.filter(x => x.ok).length, of: r.length });
    if (this.closed) return;

    // Vouches: only those that can change a tier for us (by us, our contacts, and the keys they vouched for: two hops,
    // the tier-B limit), not every vouch on the relay (review 8 Dec #5). The author list grows as vouches arrive.
    this.vouchSub = this.pool.subscribe(this.cfg.discoveryRelays, () => [{ kinds: [KIND.VOUCH, KIND.UNVOUCH], authors: this.vouchAuthors() }], e => this.addVouch(e));
    this.vouchesKnown = !this.cfg.discoveryRelays.length;
    this.vouches = this.vouchesKnown ? Promise.resolve() : this.learnVouches();

    this.countCrash();
    for (const [id, t] of Object.entries(this.st.todo)) { this.log({ ev: 'handle_again', id, from: t.sender, tries: t.tries }); void this.handle(id); }
    for (const [id, a] of Object.entries(this.st.acked)) if (a.owed) void this.firstAck(id); // the home ended before this ack left

    // Mail: wraps addressed to us. The subscription is for new mail (`limit` 1: some relays read 0 as "no limit"); what
    // is stored is read by readStoredMail, once the relay has said that new mail is on, so nothing falls in between.
    for (const r of Object.keys(this.st.mailReadTo)) if (!this.cfg.inboxRelays.includes(r)) delete this.st.mailReadTo[r];
    this.pool.subscribe(this.cfg.inboxRelays, relay => {
      const now = nowSeconds();
      // Noted while the clock was ahead: it says nothing, and would make us ask for mail from the future only.
      if (this.st.mailReadTo[relay]! > now) delete this.st.mailReadTo[relay];
      const readTo = this.st.mailReadTo[relay];
      const since = Math.max(now - this.cfg.replayTtlSeconds - 2 * 86400, readTo ? readTo - this.lookBack() : 0);
      this.catchUp.set(relay, { since, reading: false, missed: false, done: false });
      return [{ ...this.mailFilter(since), limit: 1 }];
    }, (e, relay) => {
      if (this.incoming.length < Member.MAX_INCOMING) this.incoming.push({ e, relay, at: nowSeconds() }); else this.noRoom(relay);
      void this.pump();
    }, relay => { void this.readStoredMail(relay); });

    this.timers.push(setInterval(() => { void this.retryPending(); }, Math.max(5, Math.min(this.cfg.retrySeconds, 60)) * 1000));
    this.timers.push(setInterval(() => { if (this.datesThatFit().length) this.judgeSoon(); this.oweAcks(); }, Member.LOOK_AGAIN_SECONDS * 1000));
    this.timers.push(setInterval(() => { try { this.prune(); } catch (err) { this.log({ ev: 'prune_error', err: String(err) }); } }, 3600_000));
    this.log({ ev: 'started', pubkey: this.pubkey, inbox: this.cfg.inboxRelays, pending: Object.keys(this.st.pending).length });
  }

  stop() {
    if (this.closed) return;
    this.running.clear(); // stopped, not died: nothing is to blame
    try { if (this.current()) { this.noteRunning(); this.save(); } } finally { this.close(); }
    this.log({ ev: 'stopped' });
  }

  /** Resolves after this time, or at once when this Member stops. */
  private pause(seconds: number): Promise<void> {
    if (this.closed) return Promise.resolve();
    return new Promise(res => { const t = setTimeout(() => { this.pauses.delete(t); res(); }, seconds * 1000); this.pauses.set(t, res); });
  }

  /** Opening a wrap takes several milliseconds of computing: after 25 of them, let timers and connections have their turn. */
  private async breathe(): Promise<void> {
    if (performance.now() - this.lastPause < 25) return;
    await new Promise(res => setImmediate(res));
    this.lastPause = performance.now();
  }

  // ---- catching up on mail -----------------------------------------------------------------

  private mailFilter(since: number) { return { kinds: [1059], '#p': [this.pubkey], since }; }

  /**
   * How long before it reaches a relay a wrap may be dated: up to 2 days at random, and the time it waited at the sender
   * (SEAL_WINDOWS, for a home with the same window as ours). Ten minutes for clocks.
   */
  private lookBack(): number { return 2 * 86400 + Member.SEAL_WINDOWS * this.cfg.windowSeconds + 600; }
  /**
   * A wrap that a relay may have is sent for at most this many windows after it was sealed: one until it is held for a
   * private value, one for the owner to answer, and one more to deliver it. A wrap that certainly never left is sealed
   * anew instead (freshWrap).
   */
  static readonly SEAL_WINDOWS = 3;

  /** Goes out with the next save: an older time only means reading more again. A time later than now is from when the clock was ahead. */
  private mailRead(relay: string, to: number) {
    const now = nowSeconds(), old = this.st.mailReadTo[relay] ?? 0;
    this.st.mailReadTo[relay] = Math.max(old > now ? 0 : old, Math.min(to, now));
  }

  /** There was no room for a piece of this relay's mail. It stays on the relay, so its mail does not count as read and is read again. */
  private noRoom(relay: string) {
    const c = this.catchUp.get(relay);
    if (!c) return;
    c.missed = true;
    if (c.done) { c.done = false; void this.readStoredMail(relay); }
  }

  /** Take in live mail, in the order it came. */
  private async pump(): Promise<void> {
    if (this.pumping) return;
    this.pumping = true;
    for (let next; !this.closed && (next = this.incoming.shift());) {
      void this.onWrap(next.e, next.relay);
      if (this.catchUp.get(next.relay)?.done) this.mailRead(next.relay, next.at);
      await this.breathe();
    }
    this.pumping = false;
  }

  /**
   * Read what a relay has stored, then note how far its mail was read. The note comes only when nothing is missing, so a
   * crash or a lost connection halfway means reading that part again, not losing it.
   */
  private async readStoredMail(relay: string): Promise<void> {
    const c = this.catchUp.get(relay);
    if (!c || c.reading) return;
    c.reading = true;
    const goOn = () => !this.closed && this.catchUp.get(relay) === c;
    for (let wait = 30; goOn(); wait = Math.min(2 * wait, 3600)) {
      const at = nowSeconds(), early = !this.vouchesKnown;
      c.missed = false;
      for (let until: number | null = Infinity, wait = 30; until !== null && goOn();) {
        const from: number = until;
        until = await this.pool.readBack(relay, this.mailFilter(c.since), async e => { void this.onWrap(e, relay); await this.breathe(); }, { until, goOn });
        if (until !== null && goOn()) { if (until < from) wait = 30; this.log({ ev: 'catch_up_waits', relay }); await this.pause(wait); wait = Math.min(2 * wait, 600); }
      }
      await this.vouches;
      if (!goOn()) return;
      if (!c.missed) { c.reading = false; c.done = true; this.mailRead(relay, at); void this.saved(); break; }
      if (!early) await this.pause(wait); // until there may be room again
    }
    this.judgeSoon();
  }

  /** Read the vouches, then take in the mail that had to wait for them. Goes on trying until a relay answers. */
  private async learnVouches(): Promise<void> {
    for (;;) {
      const tries = this.cfg.discoveryRelays.map(r => this.vouchesFrom(r).catch(() => false)), all = Promise.all(tries);
      // One slow relay must not hold up the mail. What it still brings later counts too (judgeAgain).
      if (await Promise.any(tries.map(async t => { if (!await t) throw new Error('no answer'); return true; })).catch(() => false)) { await Promise.race([all, this.pause(Member.OTHER_LOOKUPS_SECONDS)]); break; }
      if (this.closed) return;
      this.log({ ev: 'vouches_unavailable', waiting: this.waitingMail.size });
      await this.pause(10);
      if (this.closed) return;
    }
    this.vouchesKnown = true;
    for (const [id, { e, relay }] of this.waitingMail) {
      if (this.closed) return;
      this.waitingMail.delete(id);
      void this.onWrap(e, relay);
      await this.breathe();
    }
    this.judgeSoon();
  }

  /** The vouches of our contacts, then those of whoever they vouched for. True if the relay gave all it has, or as many pages as we read. */
  private async vouchesFrom(relay: string): Promise<boolean> {
    for (const asked = new Set<string>();;) {
      const authors = this.vouchAuthors().filter(a => !asked.has(a));
      if (!authors.length) return true;
      for (const a of authors) asked.add(a);
      let pages = 0;
      const goOn = () => !this.closed && pages++ < Member.VOUCH_PAGES;
      if (await this.pool.readBack(relay, { kinds: [KIND.VOUCH, KIND.UNVOUCH], authors }, async e => { this.addVouch(e); await this.breathe(); }, { goOn }) !== null && pages <= Member.VOUCH_PAGES) return false;
    }
  }

  /** Someone may have become trusted, or a date may fit now: look again at that mail, a little later, as vouches come in groups. */
  private judgeSoon() {
    if (this.closed || !this.vouchSub) return;
    this.judging ??= setTimeout(() => { this.judging = null; void this.judgeAgain().catch(err => this.log({ ev: 'judge_error', err: String(err) })); }, 1000);
  }

  /** Of such mail only the ids are kept, so the relays are asked for it. It comes in through onWrap like any other. */
  private async judgeAgain(): Promise<void> {
    if (!this.vouchesKnown) return;
    for (const id of this.parked) if (this.trusted(this.st.todo[id]!.sender)) { this.parked.delete(id); void this.handle(id); }
    const refused = () => {
      const maybe = new Set(this.st.contacts); // cheap to know, unlike trusted(); strangers can be many
      for (const e of this.vouchEvents.values()) for (const t of e.tags) if (t[0] === 'p' && t[1]) maybe.add(t[1]);
      return Object.entries(this.st.wrapInner).filter(([, w]) => w.refused && maybe.has(w.sender) && this.trusted(w.sender)).map(([id]) => id);
    };
    const dated = this.datesThatFit(), ids = [...refused(), ...dated];
    for (const id of dated) this.undated.delete(id); // once: if no relay has it now, a new connection may still bring it
    for (let i = 0; i < ids.length && !this.closed; i += 100) {
      const found = await this.pool.query(this.cfg.inboxRelays, { kinds: [1059], '#p': [this.pubkey], ids: ids.slice(i, i + 100) });
      for (const e of found) { void this.onWrap(e, this.cfg.inboxRelays[0]!); await this.breathe(); }
    }
    const left = refused().length;
    if (left && left < ids.length - dated.length) this.judgeSoon(); // a relay may give fewer than asked for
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
    this.judgeSoon();
    // A new second-hop author: widen the subscription (debounced).
    if (this.vouchSub && this.vouchAuthors().length !== authors.size && !this.vouchTimer) {
      this.vouchTimer = setTimeout(() => { this.vouchTimer = null; this.pool.refresh(this.vouchSub); }, 5000);
    }
  }

  async vouchFor(subject: string): Promise<PublishResult[]> {
    this.mustBeCurrent();
    const v = createVouch(this.st.sk, subject, { createdAt: nowSeconds() });
    this.addVouch(v);
    return this.pool.publish(v, this.cfg.discoveryRelays);
  }

  private trusted(sender: string): boolean { const { tier } = this.tierOf(sender); return tier === 'A' || tier === 'B'; }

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
   * otherwise refuse and log. It stays pending until acked (acks themselves are not tracked; a message the owner
   * approved always is).
   */
  async send(to: string, given: Rumor, { track = true }: { track?: boolean } = {}): Promise<boolean> {
    this.mustBeCurrent();
    const giveBack = this.approvals.checkpoint();
    const rumor = isBareRumor(given) ? bare(given) : null; // the copy is what is checked and sealed
    const p: Permit = rumor ? this.withCards(() => permitSend(rumor, to, this.rules, this.approvals)) : { ok: false, by: 'not a bare rumor with a matching id' };
    if (!rumor || !p.ok) {
      this.log({ ev: 'send_refused', to, kind: given?.kind, why: p.by, ...(!p.ok && p.kinds ? { kinds: p.kinds } : { id: given?.id }) });
      if (rumor && !p.ok && p.kinds) this.showHeld(this.approvals.hold(rumor, to, 'An answer from your shareable list', p.kinds, 'rule'));
      this.save();
      return false;
    }
    return this.deliver(to, rumor, track || rumor.kind !== KIND.ACK || p.by === 'approval', p.allowed, giveBack);
  }

  /** Give the owner's screen the card of a message just held. */
  private showHeld(token: string | null) {
    const card = token === null ? undefined : this.held().find(c => c.token === token);
    if (!card) return;
    this.call(() => this.hooks.onHeld?.(card), { ev: 'on_held_error' }); // its text may quote the card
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
    let tried = false;
    for (const t of to) { // the card takes their place
      const key = `${rumor.id}:${t}`, p = this.st.pending[key];
      if (!p?.unsent) continue;
      tried ||= p.unsent.tried !== false;
      (this.st.aside ??= {})[key] = p;
      delete this.st.pending[key];
    }
    this.withCards(() => this.approvals.hold(rumor, to, tried ? 'A message that was about to leave; a relay may already have it' : 'A message that was about to leave', kinds, 'stopped'));
    this.save();
    return 'held';
  }

  // From the owner's yes to the relay, and what a crash leaves at each point:
  //   1. queue(): in one step without a wait, the approval is taken, the message is sealed for every recipient, and
  //      both are written in one save. A crash or a failed save before that save is done: nothing has left and the
  //      approval is still good. After it: the approval is used, and the sealed messages wait in `pending`.
  //   2. tryOnce(): publishes only what is in `pending`, always the same wrap, now and on every retry. A crash here
  //      means that the same wrap may be published again, never another one.
  //   3. The ack, or the end of the window, takes a message out of `pending`; the second is told to the owner.
  // A computer that loses power may bring back a state older than the last save. Where sending twice and losing the
  // message can't both be ruled out, sending again wins: a lost message would go unseen, and the recipient's home
  // drops a second copy, whose inner id is the same.

  /** `allowed`: the kinds of private value the owner allowed in this exact message. Anything else found here stops it. */
  private async deliver(to: string, given: Rumor, track: boolean, allowed: readonly FoundKind[] = [], giveBack: (to: string[]) => void = () => {}): Promise<boolean> {
    const rumor = bare(given);
    if (track) {
      const [key] = this.queue([to], rumor, allowed, giveBack);
      return key !== undefined && await this.tryOnce(key);
    }
    if (this.stopped([to], rumor, allowed)) return false;
    if (!await this.saved()) return false; // an ack leaves only after its message, and that it was sent, are on disk
    const inbox = await this.inboxOf(to);
    if (!this.current()) return false;
    if (this.stopped([to], rumor, allowed)) return false; // the owner may have marked a value during the lookup
    this.logSent(to, rumor, allowed);
    const relays = deliveryPlan({ relays: inbox }, { copies: 3, failing: [...this.failing] });
    if (!relays.length) { this.log({ ev: 'ack_not_sent', to, kind: rumor.kind, id: rumor.id, why: 'no inbox list found' }); return false; }
    const wrap = this.seal(to, rumor);
    return this.published('sent', { to, kind: rumor.kind, id: rumor.id, wrap: wrap.id }, await this.pool.publish(wrap, relays, () => this.surelyCurrent()));
  }

  private seal(to: string, rumor: Rumor): NostrEvent {
    const now = nowSeconds();
    return giftWrap(rumor, this.st.sk, to, { now,
      // Up to 2 days longer, at random: the date is public, and an exact one would tell when the message was sent.
      expiration: this.cfg.wrapExpirySeconds ? now + this.cfg.wrapExpirySeconds + randomInt(2 * 86400) : undefined });
  }

  /** Log the relays' verdicts and remember which relays fail. True if one took the message. */
  private published(ev: string, about: Record<string, unknown>, res: PublishResult[]): boolean {
    for (const r of res) if (r.ok) this.failing.delete(r.relay); else if (r.message !== NOT_LEFT) this.failing.add(r.relay);
    const ok = res.filter(r => r.ok).length;
    this.log({ ev, ...about, ok, of: res.length, why: res.filter(r => !r.ok).map(r => r.message) });
    return ok > 0;
  }

  /**
   * Step 1 above. Returns the keys in `pending`. A recipient the message can't be sealed for doesn't stop the others:
   * it keeps its place in the approval and the owner is told. If saving fails, everything is as before and it throws.
   */
  private queue(to: string[], rumor: Rumor, allowed: readonly FoundKind[], giveBack: (to: string[]) => void): string[] {
    if (this.stopped(to, rumor, allowed) === 'held') return []; // unreadable: it waits in `pending`
    const now = nowSeconds(), keys: string[] = [], added: string[] = [], bad: string[] = [], reused: Record<string, Pending> = {};
    for (const t of to) {
      const key = `${rumor.id}:${t}`, old = this.st.pending[key];
      if (old) { // this message is already on its way to them: one wrap is enough
        if (old.unsent) old.unsent.allowed = [...new Set([...old.unsent.allowed, ...allowed])];
        keys.push(key);
        continue;
      }
      const aside = this.st.aside?.[key];
      if (aside?.unsent) { // sealed earlier: the same wrap goes out
        const until = now + this.cfg.windowSeconds;
        this.st.pending[key] = { ...aside, last: 0, attempts: 0, until: aside.unsent.tried === false ? until : Math.min(until, (aside.sealed ?? aside.first) + Member.SEAL_WINDOWS * this.cfg.windowSeconds), unsent: { ...aside.unsent, allowed: [...allowed] } };
        reused[key] = aside; delete this.st.aside![key];
        keys.push(key); added.push(key);
        continue;
      }
      let wrap: NostrEvent;
      try { wrap = this.seal(t, rumor); } catch { bad.push(t); continue; }
      this.st.pending[key] = { id: rumor.id, to: t, kind: rumor.kind, wrap, relays: [], first: now, last: 0, attempts: 0, until: now + this.cfg.windowSeconds, unsent: { rumor, allowed: [...allowed], logged: false, tried: false } };
      if (this.st.takenBack?.[key]?.handed === 'no') delete this.st.takenBack[key]; // it is on its way again
      keys.push(key); added.push(key);
    }
    giveBack(bad);
    const told = bad.map(t => this.fail({ id: rumor.id, to: t, kind: rumor.kind, first: now, attempts: 0, unsent: { rumor, allowed: [], logged: false, tried: false } }, 'it could not be sealed for this recipient'));
    try { this.save(); } catch (err) {
      for (const k of added) delete this.st.pending[k];
      Object.assign(this.st.aside ??= {}, reused);
      giveBack(to);
      throw err;
    }
    for (const tell of told) tell(); // a hook may call back into this member, so only once the step is complete
    return keys;
  }

  /** Record a message that will not be tried again. The caller calls the result, which tells the owner, once its own step is complete. */
  private fail(p: Pick<Pending, 'id' | 'to' | 'kind' | 'first' | 'attempts' | 'unsent'>, why: string): () => void {
    this.st.failed[`${p.id}:${p.to}`] = { to: p.to, kind: p.kind, first: p.first, reason: `${why} (${p.attempts} attempts)`, handed: !p.unsent ? 'yes' : p.unsent.tried === false ? 'no' : 'maybe' };
    return () => this.tell('cannot_deliver', { to: p.to, kind: p.kind, id: p.id, why, attempts: p.attempts });
  }

  /** Step 2 above: one try to publish a pending message. True if a relay took it. If the try fails, the message waits for the next. */
  private async tryOnce(key: string): Promise<boolean> {
    try { return await this.publishPending(key); } catch (err) { this.log({ ev: 'send_error', id: this.st.pending[key]?.id, err: String(err) }); return false; }
  }

  private async publishPending(key: string): Promise<boolean> {
    const p = this.st.pending[key];
    if (!p || this.closed) return false;
    p.last = nowSeconds(); p.attempts++;
    const waiting = () => !this.closed && this.st.pending[key] === p; // not acked, taken back or held meanwhile
    const inbox = await this.inboxOf(p.to);
    if (!this.current() || !waiting()) return false;
    if (p.unsent) {
      const same = Object.values(this.st.pending).filter(q => q.id === p.id && q.unsent).map(q => q.to);
      if (this.stopped(same, p.unsent.rumor, p.unsent.allowed)) return false;
      if (p.unsent.tried === false) this.freshWrap(p);
      if (!p.unsent.logged) { this.logSent(p.to, p.unsent.rumor, p.unsent.allowed); p.unsent.logged = true; }
    }
    const relays = deliveryPlan({ relays: inbox.length ? inbox : p.relays }, { copies: 3, failing: [...this.failing] });
    if (!relays.length) { this.log({ ev: 'no_inbox_yet', to: p.to, kind: p.kind, id: p.id, attempt: p.attempts }); return false; }
    p.relays = relays;
    const { wrap } = p; // a later try may seal it anew while this one still waits for a connection: only one of the two may leave
    const mayLeave = () => {
      if (!this.surelyCurrent() || !waiting() || p.wrap !== wrap) return false;
      if (!p.unsent) return true;
      // Connecting can take seconds: a value marked meanwhile stops the message here, and the next try puts it on a card.
      try { if (!this.approvals.privateKinds(p.unsent.rumor).every(k => p.unsent!.allowed.includes(k))) return false; } catch { return false; }
      if (p.unsent.tried) return true;
      p.unsent.tried = true;
      try { this.save(); return true; } catch { p.unsent.tried = false; this.log({ ev: 'save_error', id: p.id }); return false; }
    };
    // Same wrap, same ids: a receiver that already has it simply re-acks.
    const ok = this.published(p.attempts === 1 ? 'sent' : 'resent', { to: p.to, kind: p.kind, id: p.id, wrap: wrap.id, attempt: p.attempts }, await this.pool.publish(p.wrap, relays, mayLeave));
    if (ok && p.unsent && waiting()) {
      delete p.unsent;
      try { this.save(); } catch { this.log({ ev: 'save_error', id: p.id }); } // it has left; the next save records it
    }
    return ok;
  }

  /**
   * A wrap is dated when it is sealed, and recipients look back only so far (lookBack). One that waited here for more
   * than a day, and that no relay can have, is sealed anew. It is saved before it leaves, with `tried`, so a crash can't
   * bring the older one back once this one is out.
   */
  private freshWrap(p: Pending) {
    const now = nowSeconds();
    if (now - (p.sealed ?? p.first) < 86400) return;
    p.wrap = this.seal(p.to, p.unsent!.rumor);
    p.sealed = now;
  }

  /** The outgoing log can be read by an agent on this computer, so a value the owner allowed in one message is not copied there. */
  private logSent(to: string, rumor: Rumor, allowed: readonly FoundKind[]) {
    this.sent(allowed.length ? { to, kind: rumor.kind, id: rumor.id, private: allowed, content: '(not logged: private values the owner allowed)' }
      : { to, kind: rumor.kind, id: rumor.id, tags: rumor.tags, content: rumor.content });
  }

  private retrying = false;

  async retryPending(): Promise<void> {
    if (this.retrying || this.closed) return;
    this.retrying = true;
    try { await this.retryOnce(); } catch (err) { this.log({ ev: 'retry_error', err: String(err) }); } finally { this.retrying = false; }
  }

  private async retryOnce(): Promise<void> {
    const now = nowSeconds();
    for (const [key, p] of Object.entries(this.st.pending)) {
      if (this.closed) return;
      if (this.st.pending[key] !== p) continue; // acked, taken back, or held with another recipient's copy, meanwhile
      if (now > p.until) { delete this.st.pending[key]; this.fail(p, 'no ack in window')(); continue; }
      if (now - p.last < this.cfg.retrySeconds) continue;
      await this.tryOnce(key);
    }
    if (!this.closed) this.save();
  }

  // ---- receiving ---------------------------------------------------------------------------

  // Receiving has two parts. receive() opens a wrap, decides, and puts down what is to be done, all in one step without a
  // wait: messages are taken in the order they come, and nothing can come between. Then, once that is on disk, acks and
  // hooks run in their own lanes. What a crash leaves:
  //   before the save: nothing. No ack has left, and the wrap is still on the relay, unread as far as we know.
  //   after it: the message is in `todo` and its ack is `owed`; the next start does both.

  /** Take in one wrap. Resolves when everything that follows from it is done; nothing waits for that but tests. Never throws: a bad wrap from anyone must not stop the daemon (review 8 Dec, finding 1). */
  async onWrap(e: NostrEvent, relay: string): Promise<void> {
    try { await this.receive(e, relay); } catch (err) { this.log({ ev: 'wrap_error', relay, id: e?.id, err: String(err).slice(0, 300) }); }
  }

  /** Re-ack an accepted message at most 3 times, at most every 10 minutes, and only inside the window. */
  private async maybeReack(id: string, sender: string, now: number) {
    const a = this.st.acked[id];
    if (a?.owed && a.sender === sender && now - a.lastAck >= 600) return this.firstAck(id); // the sender still waits for it
    if (!a || a.sender !== sender || a.owed || a.reacks >= 3 || now - a.lastAck < 600 || now - a.first > this.cfg.windowSeconds) return;
    a.lastAck = now; a.reacks++;
    this.log({ ev: 'reack', to: sender, id, n: a.reacks });
    await this.acks.run(sender, async () => { await this.ack(id, sender); });
  }

  /** The first ack of a message. If no relay takes it, it stays owed, and is tried again (oweAcks) while the window and ACKS_PER_MESSAGE allow. */
  private async firstAck(id: string) {
    const a = this.st.acked[id];
    if (!a?.owed || this.acking.has(id)) return;
    this.acking.add(id);
    if (!await this.saved()) return;
    await this.acks.run(a.sender, async () => {
      const inTime = () => nowSeconds() - a.first <= this.cfg.windowSeconds && a.sent < Member.ACKS_PER_MESSAGE;
      let left = false;
      a.lastAck = nowSeconds();
      try { left = inTime() && await this.ack(id, a.sender); } catch (err) { this.log({ ev: 'ack_error', id, err: String(err) }); }
      this.acking.delete(id);
      if (!left && inTime()) return;
      delete a.owed; // if stop() cut it short, this is no longer saved, and the next start sends it
      void this.saved();
    });
  }

  /** After longer and longer waits: there are only ACKS_PER_MESSAGE, and a relay can be away for hours. */
  private oweAcks() {
    for (const [id, a] of Object.entries(this.st.acked)) if (a.owed && nowSeconds() - a.lastAck >= this.cfg.retrySeconds * 5 ** Math.max(0, a.sent - 1)) void this.firstAck(id);
  }

  /** Whether this message may wait here to be handled (TODO_EACH, TODO_ALL). */
  private room(sender: string, size: number): boolean {
    let own = 0, all = 0;
    for (const t of Object.values(this.st.todo)) { all += t.size; if (t.sender === sender) own += t.size; }
    return !own || (own + size <= Member.TODO_EACH && all + size <= Member.TODO_ALL);
  }

  private async receive(e: NostrEvent, relay: string): Promise<void> {
    const now = nowSeconds();
    if (this.closed || typeof e?.id !== 'string' || this.junkWraps.has(e.id) || this.strangeDates.has(e.id)) return;
    if (this.st.seenWraps[e.id] !== undefined) {
      // The same wrap again: an echo from another relay or a republish because our ack was lost.
      const w = this.st.wrapInner[e.id];
      if (!w?.refused || !this.trusted(w.sender)) return w && this.maybeReack(w.inner, w.sender, now);
    }
    let opened: ReturnType<typeof unwrap>;
    try { opened = unwrap(e, this.st.sk); } catch (err) {
      if (this.junkWraps.size >= 50_000) this.junkWraps.clear();
      if (verifyEvent(e)) this.junkWraps.add(e.id); // a damaged copy carries the same id as the real one, which may still come
      this.log({ ev: 'drop', relay, why: 'cannot open: ' + (err instanceof Error ? err.message : '?') });
      return;
    }
    const { sender, inner } = opened;
    if (!this.vouchesKnown && inner.kind !== KIND.ACK && !this.st.contacts.includes(sender)) {
      if (this.waitingMail.size < Member.MAX_WAITING_MAIL) this.waitingMail.set(e.id, { e, relay });
      else if (!this.waitingMail.has(e.id)) this.noRoom(relay);
      return;
    }
    const before = this.st.wrapInner[e.id]?.refused ? this.st.wrapInner[e.id] : undefined;
    if (before && !this.st.acked[inner.id]) delete this.st.seenInner[inner.id]; // vouched for since: handled as new, unless another wrap of it was
    this.st.seenWraps[e.id] = now;
    const shapeOk = Number.isSafeInteger(inner.kind) && Number.isSafeInteger(inner.created_at) && typeof inner.content === 'string'
      && Array.isArray(inner.tags) && inner.tags.every(t => Array.isArray(t) && t.every(x => typeof x === 'string'));
    if (!shapeOk) { this.log({ ev: 'drop', from: sender, why: 'malformed inner event' }); return this.noted(); }
    this.st.wrapInner[e.id] = { inner: inner.id, sender, kind: inner.kind, lastAck: now };
    if (inner.kind === KIND.ACK) { this.onAck(inner, sender); return this.noted(); }

    // Replay: an inner id already handled is not handled again; re-acked only if we accepted it the first time.
    if (this.st.seenInner[inner.id] !== undefined) {
      this.log({ ev: 'duplicate', from: sender, id: inner.id });
      await Promise.all([this.noted(), this.maybeReack(inner.id, sender, now)]);
      return;
    }
    if (inner.created_at < this.oldest()) { this.log({ ev: 'drop', from: sender, id: inner.id, why: 'too old' }); return this.notNow(e.id, sender, inner.created_at); }
    if (inner.created_at > now + Member.CLOCK_SLACK) { this.log({ ev: 'drop', from: sender, id: inner.id, why: 'dated in the future' }); return this.notNow(e.id, sender, inner.created_at); }

    const { tier, reasons } = this.tierOf(sender), trusted = tier === 'A' || tier === 'B', size = Math.max(1000, JSON.stringify(inner).length);
    if (inner.kind !== KIND.KNOCK && trusted && !this.room(sender, size)) { // as if it had not come
      if (before) { this.st.wrapInner[e.id] = before; this.st.seenInner[inner.id] = now; } else { delete this.st.seenWraps[e.id]; delete this.st.wrapInner[e.id]; }
      return this.noRoom(relay);
    }
    this.st.seenInner[inner.id] = now;
    this.log({ ev: 'received', from: sender, kind: inner.kind, id: inner.id, tier, relay });

    let knock: Todo['knock'];
    if (inner.kind === KIND.KNOCK) { // the gate's limits per day keep these few, so they need no room of their own
      const { action, tier: t, reasons: why } = this.gate.receive(inner, now);
      if (action === 'drop') { this.call(() => this.hooks.onOther?.('knock', { from: sender, action, tier: t, reasons: why }), { ev: 'on_other_error', what: 'knock' }); return this.noted(); }
      knock = { action, reasons: why };
    } else if (!trusted) { this.log({ ev: 'refused', from: sender, id: inner.id, tier, why: reasons }); this.st.wrapInner[e.id]!.refused = true; return this.noted(); }
    this.st.acked[inner.id] = { sender, first: now, lastAck: now, reacks: 0, sent: 0, owed: true };
    this.st.todo[inner.id] = { rumor: inner, sender, tier, size, tries: 0, ...(knock ? { knock } : {}) };
    await Promise.all([this.firstAck(inner.id), this.handle(inner.id)]);
  }

  /** Messages dated before this are refused: whether they were handled already may be forgotten. */
  private oldest(): number { return Math.max(nowSeconds() - this.cfg.replayTtlSeconds, this.st.forgotten ?? 0); }

  /** The date is wrong for now, but it may be a clock that is wrong, so the wrap must not count as seen. judgeAgain() fetches it when the date fits; a new connection brings it too. */
  private notNow(id: string, sender: string, at: number) {
    delete this.st.seenWraps[id]; delete this.st.wrapInner[id];
    if (!this.trusted(sender)) { if (this.strangeDates.size < 50_000) this.strangeDates.add(id); } else if (this.undated.size < Member.MAX_UNDATED) this.undated.set(id, at);
  }

  private datesThatFit(): string[] {
    const from = this.oldest(), to = nowSeconds() + Member.CLOCK_SLACK;
    return [...this.undated].filter(([, at]) => at >= from && at <= to).map(([id]) => id);
  }

  /** What was just put down is saved, together with whatever else comes in meanwhile. */
  private async noted(): Promise<void> { await this.saved(); }

  /**
   * Handle a message in `todo`, once it is on disk. It leaves `todo` when its hook is done or has failed. One that was
   * being handled when the process died is handled apart, one such message at a time: then only the one that is the
   * cause is there the next time. A hook that began a while ago is no longer suspected, as it may just wait for the owner.
   */
  private async handle(id: string): Promise<void> {
    const t = this.st.todo[id];
    if (!t || !await this.saved()) return;
    if (!this.st.contacts.includes(t.sender)) await this.vouches;
    const over = () => { if (this.running.delete(id)) this.noteRunning(); };
    await this.handling.run(t.tries ? 'after a crash' : t.sender, async () => {
      if (this.closed) return;
      const { rumor, sender, knock } = t;
      // Trust may have ended since the message came. A knock needs none: the gate let it in.
      const tier = knock ? t.tier : this.tierOf(sender).tier;
      // Or it isn't known yet, as the vouches are read again at every start. The message was acked, so it is kept.
      if (!knock && tier !== 'A' && tier !== 'B') { this.log({ ev: 'waits_for_trust', from: sender, id }); this.parked.add(id); return; }
      this.running.add(id); this.noteRunning();
      try {
        if (knock) await this.hooks.onOther?.('knock', { from: sender, action: knock.action, tier, reasons: knock.reasons });
        else if (rumor.kind === KIND.REQUEST) await this.onAskRumor(rumor, sender, tier);
        else if (rumor.kind === KIND.OFFER) await this.onAnswerRumor(rumor, sender);
        else await this.hooks.onOther?.('unknown_kind', { from: sender, kind: rumor.kind });
      } catch (err) { if (!this.closed) this.log({ ev: 'handle_error', id, err: String(err).slice(0, 300) }); }
      over();
      delete this.st.todo[id]; // if stop() cut it short, this is no longer saved, and the next start does it
      void this.saved();
    }, over);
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

  private async ack(id: string, to: string): Promise<boolean> {
    const r = makeRumor({ kind: KIND.ACK, created_at: nowSeconds(), tags: [['e', id]], content: '' }, this.pubkey);
    return this.send(to, r, { track: false });
  }

  private async onAskRumor(inner: Rumor, sender: string, tier: Tier) {
    const ask = readAsk(inner.content);
    if (!ask) { this.log({ ev: 'drop', from: sender, id: inner.id, why: 'not a circle/1 ask' }); return; }
    if (tier !== 'A') { this.log({ ev: 'ask_not_answered', from: sender, id: inner.id, tier }); return; }
    const now = nowSeconds();
    const known = this.st.answerable[inner.id]; // set if a crash cut the handling short
    if (!known) {
      const times = (this.askTimes.get(sender) ?? []).filter(t => t > now - 86400);
      if (times.length >= Member.ASKS_PER_SENDER_PER_DAY) { this.log({ ev: 'ask_not_answered', from: sender, id: inner.id, why: 'too many asks today' }); return; }
      times.push(now); this.askTimes.set(sender, times);
    }
    const cands = candidates(ask, this.st.entries, now);
    const { sent } = this.st.answerable[inner.id] ??= { from: sender, at: now, matching: cands.map(c => sha256Hex(entryText(c))), sent: [] };
    // The hook gets copies and only its choice counts, so it can't change what the owner stored.
    const offered = structuredClone(cands);
    const picked = cands.length ? await (this.hooks.onAsk?.(ask, sender, [...offered]) ?? []) : [];
    const chosen = picked.flatMap(e => cands[offered.indexOf(e)] ?? []);
    this.log({ ev: 'ask_handled', from: sender, id: inner.id, topic: ask.topic, candidates: cands.length, chosen: chosen.length });
    for (const e of chosen) {
      const text = sha256Hex(entryText(e));
      if (sent.includes(text)) continue; // before the crash
      if (this.tierOf(sender).tier !== 'A') { this.log({ ev: 'ask_not_answered', from: sender, id: inner.id, why: 'no longer trusted' }); return; } // choosing can take long
      const at = nowSeconds(); // choosing can take long: an answer is dated when it is sent, not when the ask came
      if (e.expires <= at) { this.log({ ev: 'ask_not_answered', from: sender, id: inner.id, why: 'the entry expired meanwhile' }); continue; }
      const r = answerRumor(inner.id, e, this.pubkey, at);
      if (!answerAllowed(r, inner.id, this.st.entries)) { this.log({ ev: 'outgoing_check_blocked', to: sender, ask: inner.id }); continue; }
      // The answer and the note in `sent` go to disk in one save, before the answer leaves. If that save fails neither
      // counts: wait until saving works again, then once more.
      try { await this.send(sender, r); } catch (err) {
        const i = sent.indexOf(text); if (i >= 0) sent.splice(i, 1);
        if (!await this.saved()) throw err;
        await this.send(sender, answerRumor(inner.id, e, this.pubkey, nowSeconds()));
      }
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
    this.log({ ev: 'approval_asked', id: r.id, kind: r.kind, to: recipients.length });
    return { token, id: r.id, to: [...recipients].sort(), summary };
  }

  /**
   * The owner's yes or no to a token. Only a boolean counts; the answer carries nothing else. A no after a yes stops
   * every copy that has not left: the result is 'no' if there was one, and hooks.onOther('taken_back') lists who is not
   * served, who may have been (a relay was given the message but didn't confirm it) and who was. 'used': all had left.
   */
  approve(token: unknown, yes: unknown): string {
    if (yes === false && this.approvals.current(token) !== token) return this.allowPrivate(token, false);
    if (yes === false) this.takeBack(token);
    const s = this.approvals.answer(token, yes);
    this.saveAnswer(yes === false);
    this.log({ ev: 'approval_answer', state: s }); // never the token: an agent on this computer may read the log
    return s;
  }

  /** What a no did, kept until it is saved. */
  private untold: (() => void)[] = [];

  /** Save, then tell the owner what a no did. If the save fails it throws, the answer holds in memory, and it is saved again until that works; only then the owner is told. */
  private saveAnswer(no: boolean) {
    const tell = () => { for (const t of this.untold.splice(0)) t(); };
    try { this.save(); } catch (err) {
      this.noUnsaved ||= no;
      void this.saved().then(ok => { if (ok) tell(); }); // tried again until it works
      throw err;
    }
    tell();
  }

  /** The owner said no and it is not on disk yet. If the process ends before a save works, that no is forgotten. */
  noAtRisk(): boolean { return this.noUnsaved; }
  private noUnsaved = false;

  /**
   * The no to a message that may already be on its way, by this approval or by another one of the same message: judge
   * every recipient by where the message is now, and stop each copy that can be stopped. A plain no needs none of this.
   */
  private takeBack(token: unknown, card = false) {
    const a = this.approvals.approved(token);
    if (!a || (a.state === 'held') !== card) return;
    const stopped: string[] = [], mayHaveLeft: string[] = [], left: string[] = [], copies: string[] = [];
    for (const t of a.to) {
      const key = `${a.id}:${t}`, { at, sealed } = this.copyAt(a.id, t, a.left);
      if (sealed) copies.push(key);
      (at === 'here' || at === 'waiting' || at === 'stopped' ? stopped : at === 'maybe' ? mayHaveLeft : left).push(t);
    }
    const other = this.approvals.elsewhere(token as string);
    // A question that is over (answered with no, or expired unused) has nothing of its own to stop, but a later yes to the same message may have.
    const over = a.state === 'no' || (a.state === 'expired' && a.left.length === a.to.length);
    if (over ? !copies.length && !other : a.state === 'open' || card ? !mayHaveLeft.length && !copies.length && !other : a.state !== 'yes' && !stopped.length && !mayHaveLeft.length && !other) return;
    for (const k of copies) { delete this.st.pending[k]; delete this.st.aside?.[k]; }
    for (const [list, handed] of [[stopped, 'no'], [mayHaveLeft, 'maybe']] as const) for (const t of list) (this.st.takenBack ??= {})[`${a.id}:${t}`] = { first: nowSeconds(), handed };
    this.approvals.takeBack(token as string);
    this.untold.push(() => this.tell('taken_back', { id: a.id, stopped, mayHaveLeft, left }));
  }

  /** Where the copy for `t` is. `sealed`: it is still kept here and can be stopped. Used by a no and by the owner's screen alike. */
  private copyAt(id: string, t: string, notTaken: readonly string[]): { at: CopyAt; sealed: boolean } {
    const key = `${id}:${t}`, p = this.st.pending[key], copy = p?.unsent ? p : this.st.aside?.[key], f = this.st.failed[key], b = this.st.takenBack?.[key];
    if (copy?.unsent) return { at: copy.unsent.tried === false && b?.handed !== 'maybe' ? 'here' : 'maybe', sealed: true }; // an earlier copy may have left
    const at = this.st.delivered[key] ? 'received' : p || f?.handed === 'yes' ? 'relay' : (f && f.handed !== 'no') || b?.handed === 'maybe' ? 'maybe' : notTaken.includes(t) ? 'waiting' : b ? 'stopped' : f ? 'here' : 'maybe';
    return { at, sealed: false };
  }

  /**
   * For the owner's screen only, and it changes nothing: every message with an approval, and those a standing rule sent,
   * newest first. It holds texts and tokens: never offer it to a model as a tool, and never log it. Throws once this home
   * was stopped or replaced, since what it knows may then be out of date.
   */
  outgoing(): Outgoing[] {
    this.mustBeCurrent();
    const copy = (id: string, to: string, notTaken: readonly string[]): Outgoing['copies'][number] => {
      const failed = this.st.failed[`${id}:${to}`]?.reason, tier = this.tierOf(to).tier;
      return { to, at: this.copyAt(id, to, notTaken).at, due: notTaken.includes(to), trying: this.st.pending[`${id}:${to}`] !== undefined, known: this.st.contacts.includes(to) ? 'contact' : tier === 'A' || tier === 'B' ? 'vouched' : 'stranger', ...(failed === undefined ? {} : { failed }) };
    };
    const list = new Set(this.st.entries.map(entryText));
    const out: Outgoing[] = this.approvals.saved().reverse().map(a => ({ token: a.token, state: this.approvals.view(a.token)?.state ?? a.state, id: a.rumor.id, fp: a.fp, kind: a.rumor.kind, rumor: a.rumor,
      summary: a.summary, created: a.created, expires: a.expires, kinds: [...(a.kinds ?? [])], listed: list.has(a.rumor.content), copies: a.to.map(t => copy(a.rumor.id, t, a.left)) }));
    const approved = new Set(out.flatMap(o => o.copies.map(c => `${o.id}:${c.to}`)));
    const byRule = Object.entries({ ...this.st.failed, ...this.st.delivered, ...this.st.pending }).filter(([key]) => !approved.has(key)).sort(([, a], [, b]) => b.first - a.first);
    for (const [key, p] of byRule) {
      const id = key.slice(0, 64), unsent = this.st.pending[key]?.unsent;
      out.push({ token: null, state: 'rule', id, fp: '', kind: p.kind, rumor: unsent ? bare(unsent.rumor) : null, summary: 'Sent by a standing rule', created: p.first, expires: 0, kinds: [], listed: true, copies: [copy(id, p.to, [])] });
    }
    return out;
  }

  /** For the owner's screen only: messages held because of a private value. Never offer this to a model as a tool. */
  held(): HeldCard[] { return this.approvals.held(); }

  /** For the owner's screen only: approved messages that have not gone out to everyone. sendApproved sends the rest. */
  notSent() { return this.approvals.notSent(); }

  /**
   * For the owner's screen only: the owner's yes or no to a held message, private values included. sendApproved then
   * sends it, once. A no after the yes works as in approve(). Never offer this to a model as a tool.
   */
  allowPrivate(token: unknown, yes: unknown): string {
    if (yes === false) { token = this.approvals.current(token); this.takeBack(token); this.takeBack(token, true); }
    const s = this.withCards(() => this.approvals.allowPrivate(token, yes));
    this.saveAnswer(yes === false);
    this.log({ ev: 'private_answer', state: s });
    return s;
  }

  /**
   * Send what the owner approved: the home's stored copy, to the approved recipients, once. Null if nothing is on its
   * way; throws if it could not be saved, and then the approval is still good.
   */
  async sendApproved(token: string): Promise<string | null> {
    this.mustBeCurrent();
    const giveBack = this.approvals.checkpoint();
    const out = this.withCards(() => this.approvals.release(token));
    if (!out) { this.log({ ev: 'send_refused', why: 'not approved, used, expired, changed, or holds a private value' }); this.save(); return null; }
    const { rumor, to, allowed } = out;
    if (rumor.kind === KIND.REQUEST) {
      const ask = readAsk(rumor.content);
      if (ask) this.st.myAsks[rumor.id] = { ...ask, to: [...new Set([...this.st.myAsks[rumor.id]?.to ?? [], ...to])] };
    }
    const keys = this.queue(to, rumor, allowed ?? [], giveBack);
    if (!keys.length) return null;
    if (rumor.kind === KIND.REQUEST) this.log({ ev: 'ask_sent', id: rumor.id, to: keys.length });
    for (const key of keys) { // if one is held, its card covers the rest, which are then no longer pending
      if (this.st.pending[key]?.attempts === 0) await this.tryOnce(key);
    }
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

  /**
   * How far time has certainly come, for forgetting things. If the clock is ahead, forgetting by it would drop ids that
   * are still needed and then refuse all mail until real time has caught up. So this goes on by the time this process
   * has run, and at most one day for the time it was off. Being a day too far does no harm, as ids are kept two days
   * longer than the replay window; being behind only keeps things longer.
   */
  private cleanUpTime(): number {
    const now = nowSeconds(), ran = (performance.now() - (this.cleaned ?? this.opened)) / 1000;
    const to = Math.min(now, Math.floor((this.st.cleanedTo ?? now) + ran) + (this.cleaned === null ? 86400 : 0));
    this.cleaned = performance.now();
    return this.st.cleanedTo = to;
  }

  prune() {
    const now = this.cleanUpTime();
    const keep = this.cfg.replayTtlSeconds + 2 * 86400;
    this.strangeDates.clear();
    for (const id of this.parked) if ((this.st.acked[id]?.first ?? 0) < now - this.cfg.replayTtlSeconds) {
      this.log({ ev: 'drop', from: this.st.todo[id]?.sender, id, why: 'not trusted in all this time' });
      this.parked.delete(id); delete this.st.todo[id];
    }
    for (const [k, at] of Object.entries(this.st.seenWraps)) if (at < now - keep) delete this.st.seenWraps[k];
    for (const [k, at] of Object.entries(this.st.seenInner)) if (at < now - keep) {
      delete this.st.seenInner[k];
      this.st.forgotten = Math.max(this.st.forgotten ?? 0, at + Member.CLOCK_SLACK + 1); // a message can be dated that much later than it was seen
    }
    for (const k of Object.keys(this.st.wrapInner)) if (this.st.seenWraps[k] === undefined) delete this.st.wrapInner[k];
    for (const [k, a] of Object.entries(this.st.acked)) if (a.first < now - keep) delete this.st.acked[k];
    // Delivery records and our own asks: kept a week past their window (review 8 Dec #12).
    const done = now - this.cfg.windowSeconds - 7 * 86400;
    for (const [k, p] of Object.entries(this.st.aside ?? {})) if (p.first < done - this.cfg.windowSeconds) delete this.st.aside![k]; // a card can wait one more window
    for (const [k, a] of Object.entries(this.st.myAsks)) if (a.at < done) delete this.st.myAsks[k];
    for (const [k, c] of this.inboxCache) if (c.at < now - 3600) this.inboxCache.delete(k);
    for (const [k, t] of this.askTimes) if (!t.some(x => x > now - 86400)) this.askTimes.delete(k);
    for (const [k, a] of Object.entries(this.st.answerable)) if (a.at < now - 86400 && !this.st.todo[k]) delete this.st.answerable[k];
    const ids = () => new Set(this.approvals.saved().map(a => a.rumor.id)), before = ids();
    // Longer than a copy can wait, and never while one still may leave (the window may have been longer when it was sealed): a no must find it.
    this.approvals.prune(2 * this.cfg.windowSeconds + 7 * 86400 + nowSeconds() - now, new Set(Object.values({ ...this.st.pending, ...this.st.aside }).map(p => p.id)));
    // What became of a message is kept as long as its approval and no longer: without it the home could not say where the
    // message is, and without the approval not who let it go.
    const after = ids();
    for (const m of [this.st.delivered, this.st.failed, this.st.takenBack ?? {}]) for (const [k, d] of Object.entries(m)) {
      const id = k.slice(0, 64);
      if (!after.has(id) && (before.has(id) || d.first < done)) delete m[k];
    }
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
