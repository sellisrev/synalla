// SPDX-FileCopyrightText: 2026 Serge Versillé
// SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Synalla-Commercial
//
// Long-lived connections to Nostr relays (NIP-01), as a member's daemon keeps them: one socket per relay, reconnect
// with backoff, subscriptions re-sent after every reconnect, publish with the relay's OK verdict. Uses the WebSocket
// client built into Node (22+), so it adds no dependency. Nothing here knows what is inside an event.

import type { NostrEvent } from '../../../src/event.ts';

export type Filter = Record<string, unknown>;
export interface PublishResult { relay: string; ok: boolean; message: string }
/** The verdict when `mayLeave` said no: the relay is not at fault. */
export const NOT_LEFT = 'stopped before it left';
export type PoolLog = (line: Record<string, unknown>) => void;

interface Sub { id: string; relays: Set<string>; filters: (relay: string) => Filter[]; onEvent: (e: NostrEvent, relay: string) => void; onEose?: (relay: string) => void;
  /** The relay refused or ended it. Without this, it is asked again after a minute. */
  onClosed?: () => void }

class RelayConn {
  url: string;
  ws: WebSocket | null = null;
  open = false;
  closed = false;
  backoff = 1000;
  /** Publish callbacks per event id (a list: the same event may be published twice before the first OK). */
  pending = new Map<string, ((r: { ok: boolean; message: string }) => void)[]>();
  /** Last time anything arrived; a connection silent too long is treated as dead (half-open sockets, review 8 Dec #7). */
  lastRx = 0;
  probe: ReturnType<typeof setInterval> | null = null;
  reqAgain = new Map<string, ReturnType<typeof setTimeout>>();
  waiters: ((open: boolean) => void)[] = [];
  pool: RelayPool;
  timer: ReturnType<typeof setTimeout> | null = null;
  openedAt = 0;

  constructor(url: string, pool: RelayPool) {
    this.url = url;
    this.pool = pool;
    this.connect();
  }

  connect(): void {
    if (this.closed || this.pool.closed) return;
    let ws: WebSocket;
    try { ws = new WebSocket(this.url); } catch (err) { this.retry(String(err)); return; }
    this.ws = ws;
    ws.onopen = () => {
      this.open = true;
      this.openedAt = this.lastRx = Date.now();
      this.startProbe(ws);
      this.pool.log({ ev: 'relay_open', relay: this.url });
      for (const s of this.pool.subs.values()) if (s.relays.has(this.url)) this.req(s);
      for (const w of this.waiters.splice(0)) w(true);
    };
    ws.onmessage = (m: MessageEvent) => this.onMessage(String(m.data));
    ws.onclose = () => this.down(ws, 'closed');
    ws.onerror = () => { /* onclose follows */ };
  }

  /** Tear down `ws` (once) and schedule a reconnect. */
  down(ws: WebSocket, why: string): void {
    if (ws !== this.ws) return;
    this.ws = null;
    ws.onopen = ws.onmessage = ws.onclose = ws.onerror = null;
    try { ws.close(); } catch { /* already gone */ }
    if (this.probe) { clearInterval(this.probe); this.probe = null; }
    for (const t of this.reqAgain.values()) clearTimeout(t);
    this.reqAgain.clear();
    const was = this.open;
    this.open = false;
    for (const cbs of this.pending.values()) for (const cb of cbs) cb({ ok: false, message: 'connection closed' });
    this.pending.clear();
    if (was) this.pool.log({ ev: 'relay_closed', relay: this.url, why });
    this.retry(why);
  }

  /** Every 30 s: after 60 s of silence send a tiny query (the relay answers EOSE at once); after 120 s, reconnect. */
  startProbe(ws: WebSocket): void {
    let n = 0;
    this.probe = setInterval(() => {
      const quiet = Date.now() - this.lastRx;
      if (quiet > 120_000) return this.down(ws, 'silent 120 s');
      if (quiet > 60_000) {
        const id = `hb${++n}`;
        try { ws.send(JSON.stringify(['REQ', id, { kinds: [0], limit: 0 }])); ws.send(JSON.stringify(['CLOSE', id])); } catch { this.down(ws, 'probe failed'); }
      }
    }, 30_000);
    (this.probe as { unref?: () => void }).unref?.();
  }

  retry(why: string): void {
    if (this.closed || this.timer) return;
    // Backoff resets only after a connection that held for a minute (a relay that accepts then drops must not be
    // hammered every second, review 8 Dec finding 4); jitter so many members don't reconnect in step.
    if (this.openedAt && Date.now() - this.openedAt > 60_000) this.backoff = 1000;
    this.openedAt = 0;
    const wait = Math.round(this.backoff * (0.75 + Math.random() * 0.5));
    this.backoff = Math.min(this.backoff * 2, this.pool.maxBackoffMs);
    this.timer = setTimeout(() => { this.timer = null; this.connect(); }, wait);
    this.pool.log({ ev: 'relay_retry', relay: this.url, inMs: wait, why });
  }

  req(s: Sub): void {
    if (!this.open || !this.ws) return;
    this.ws.send(JSON.stringify(['REQ', s.id, ...s.filters(this.url)]));
  }

  onMessage(raw: string): void {
    this.lastRx = Date.now();
    let m: unknown;
    try { m = JSON.parse(raw); } catch { return; }
    if (!Array.isArray(m)) return;
    if (m[0] === 'OK' && typeof m[1] === 'string') {
      const cbs = this.pending.get(m[1]);
      if (cbs) { this.pending.delete(m[1]); for (const cb of cbs) cb({ ok: m[2] === true, message: String(m[3] ?? '') }); }
    } else if (m[0] === 'EVENT' && typeof m[1] === 'string' && m[2] && typeof m[2] === 'object') {
      this.pool.subs.get(m[1])?.onEvent(m[2] as NostrEvent, this.url);
    } else if (m[0] === 'EOSE' && typeof m[1] === 'string') {
      this.pool.subs.get(m[1])?.onEose?.(this.url);
    } else if (m[0] === 'CLOSED' && typeof m[1] === 'string') {
      // The relay ended one of our subscriptions (restart, limits): ask again in a minute, unless we closed it.
      this.pool.log({ ev: 'relay_closed_sub', relay: this.url, sub: m[1], msg: String(m[2] ?? '').slice(0, 200) });
      const s = this.pool.subs.get(m[1]);
      if (s?.onClosed) s.onClosed();
      else if (s && s.relays.has(this.url) && !this.reqAgain.has(s.id)) {
        const t = setTimeout(() => { this.reqAgain.delete(s.id); if (this.pool.subs.has(s.id)) this.req(s); }, 60_000);
        (t as { unref?: () => void }).unref?.();
        this.reqAgain.set(s.id, t);
      }
    } else if (m[0] === 'NOTICE') {
      this.pool.log({ ev: 'relay_notice', relay: this.url, msg: String(m[m.length - 1]).slice(0, 200) });
    }
  }

  async whenOpen(timeoutMs: number): Promise<boolean> {
    if (this.open) return true;
    if (this.closed || this.pool.closed) return false;
    return new Promise(res => {
      const w = (open: boolean) => { clearTimeout(t); res(open); };
      const t = setTimeout(() => { const i = this.waiters.indexOf(w); if (i >= 0) this.waiters.splice(i, 1); res(false); }, timeoutMs);
      this.waiters.push(w);
    });
  }

  publish(e: NostrEvent, timeoutMs: number, mayLeave: () => boolean): Promise<{ ok: boolean; message: string }> {
    return new Promise(async res => {
      if (!(await this.whenOpen(timeoutMs))) return res({ ok: false, message: 'not connected' });
      if (!mayLeave()) return res({ ok: false, message: NOT_LEFT });
      const cb = (r: { ok: boolean; message: string }) => { clearTimeout(t); res(r); };
      const drop = () => { const l = this.pending.get(e.id)?.filter(x => x !== cb) ?? []; if (l.length) this.pending.set(e.id, l); else this.pending.delete(e.id); };
      const t = setTimeout(() => { drop(); res({ ok: false, message: 'timed out' }); }, timeoutMs);
      this.pending.set(e.id, [...(this.pending.get(e.id) ?? []), cb]);
      try { this.ws!.send(JSON.stringify(['EVENT', e])); } catch { drop(); cb({ ok: false, message: 'send failed' }); }
    });
  }

  close(): void {
    this.closed = true;
    if (this.timer) clearTimeout(this.timer);
    if (this.ws) this.down(this.ws, 'closed by us');
    for (const w of this.waiters.splice(0)) w(false);
  }
}

export class RelayPool {
  conns = new Map<string, RelayConn>();
  subs = new Map<string, Sub>();
  log: PoolLog;
  maxBackoffMs: number;
  /** Ends each open one-off query, so that close() leaves no timer behind. */
  private open = new Set<() => void>();
  /** After close() no relay is contacted any more. */
  closed = false;

  constructor({ log = () => {}, maxBackoffMs = 60_000 }: { log?: PoolLog; maxBackoffMs?: number } = {}) {
    this.log = log;
    this.maxBackoffMs = maxBackoffMs;
  }

  conn(url: string): RelayConn {
    let c = this.conns.get(url);
    if (!c) { c = new RelayConn(url, this); this.conns.set(url, c); }
    return c;
  }

  /** Publish to each relay; resolves with every relay's verdict. `mayLeave` (must not throw) is asked once per relay, right before the event is handed over. */
  async publish(e: NostrEvent, relays: string[], mayLeave: () => boolean = () => true, timeoutMs = 8000): Promise<PublishResult[]> {
    return Promise.all(relays.map(async relay => ({ relay, ...(await this.conn(relay).publish(e, timeoutMs, mayLeave)) })));
  }

  /** Keep a subscription open on `relays`; `filters` is re-evaluated for each relay on every (re)connect (for `since`). */
  subscribe(relays: string[], filters: Sub['filters'], onEvent: Sub['onEvent'], onEose?: Sub['onEose']): string {
    const id = 's' + Math.random().toString(36).slice(2, 10);
    const s: Sub = { id, relays: new Set(relays), filters, onEvent, ...(onEose ? { onEose } : {}) };
    this.subs.set(id, s);
    for (const r of relays) this.conn(r).req(s);
    return id;
  }

  /** Re-send a subscription with its current filters (a REQ with the same id replaces it on the relay). */
  refresh(id: string): void {
    const s = this.subs.get(id);
    if (s) for (const r of s.relays) this.conn(r).req(s);
  }

  /** One-off query: stored events matching `filter` from each relay until EOSE or timeout. A relay may leave some out (see readBack). */
  async query(relays: string[], filter: Filter, timeoutMs = 8000): Promise<NostrEvent[]> {
    const out = new Map<string, NostrEvent>();
    await Promise.all(relays.map(async relay => { for (const e of (await this.stored(relay, filter, timeoutMs)).events) out.set(e.id, e); }));
    return [...out.values()];
  }

  /** One answer is cut off after this long, or this many events or characters, however steadily it comes. */
  static readonly PAGE_SECONDS = 30;
  static readonly PAGE_EVENTS = 5000;
  static readonly PAGE_CHARS = 20_000_000;

  /**
   * What one relay returns for `filter`. `answered` is false if it did not get to the end: nothing came for `timeoutMs`
   * (counted from the last event, so a slow line is not taken for a silent relay), or one of the limits above was reached.
   */
  private async stored(relay: string, filter: Filter, timeoutMs: number): Promise<{ events: NostrEvent[]; answered: boolean }> {
    const c = this.conn(relay), out = new Map<string, NostrEvent>();
    if (!(await c.whenOpen(timeoutMs))) return { events: [], answered: false };
    const answered = await new Promise<boolean>(res => {
      const id = 'q' + Math.random().toString(36).slice(2, 10);
      let chars = 0;
      const done = (all: boolean) => { clearTimeout(quiet); clearTimeout(total); this.open.delete(end); this.subs.delete(id); try { c.ws?.send(JSON.stringify(['CLOSE', id])); } catch { /* */ } res(all); };
      const end = () => done(false);
      const total = setTimeout(end, RelayPool.PAGE_SECONDS * 1000);
      let quiet = setTimeout(end, timeoutMs);
      this.open.add(end);
      this.subs.set(id, { id, relays: new Set([relay]), filters: () => [filter], onClosed: end, onEose: () => done(true), onEvent: e => {
        out.set(e.id, e);
        chars += typeof e.content === 'string' ? e.content.length : 0;
        clearTimeout(quiet); quiet = setTimeout(end, timeoutMs);
        if (out.size >= RelayPool.PAGE_EVENTS || chars >= RelayPool.PAGE_CHARS) end();
      } });
      try { c.ws!.send(JSON.stringify(['REQ', id, filter])); } catch { end(); }
    });
    return { events: [...out.values()], answered };
  }

  /**
   * All stored events of one relay, from the newest back. A relay returns only so many per request (often 500) and
   * doesn't say that there are more, so this asks for older ones until an answer is empty. `until`: where to start (the
   * newest if left out). Returns null when everything was read, else the `until` to go on from: the relay didn't
   * answer, or `goOn` (asked before every request) said no.
   *
   * Where the next request starts is what decides whether mail is skipped. The oldest date of an answer can't be used:
   * some relays also send events that are published while they answer, and a stranger can give one an old date. Then
   * everything between would be skipped. Instead:
   *   - Go on from the date a quarter into the answer, counted from its oldest event. As long as no more than that
   *     quarter was slipped in, at least one event at or before that date came from the relay's own list.
   *   - If that is no step (most of the answer is from one second), go on from the oldest event that came twice: an
   *     event is published once, so it was slipped into at most one of the two answers.
   *   - If that is no step either, and at most a quarter is new, the relay has no more to give from this second: pass it.
   */
  async readBack(relay: string, filter: Filter, each: (e: NostrEvent) => void | Promise<void>, { until = Infinity, goOn = () => true, timeoutMs = 8000 }: { until?: number; goOn?: () => boolean; timeoutMs?: number } = {}): Promise<number | null> {
    const since = typeof filter.since === 'number' ? filter.since : 0;
    const known = new Map<string, number>(); // id -> date; only those that can come again
    let limit = 0; // 0: as many as the relay gives
    const read = async (f: Filter) => {
      const { events, answered } = await this.stored(relay, f, timeoutMs);
      const page = events.filter(e => Number.isSafeInteger(e.created_at) && e.created_at <= until);
      const fresh = page.filter(e => !known.has(e.id));
      for (const e of fresh) { known.set(e.id, e.created_at); await each(e); }
      return { page, fresh: new Set(fresh), answered };
    };
    while (goOn()) {
      const { page, fresh, answered } = await read({ ...filter, ...(Number.isFinite(until) ? { until } : {}), ...(limit ? { limit } : {}) });
      if (!answered) {
        // Cut off: which part is missing is not known, as the order of arrival proves nothing. Ask for fewer from the
        // same place; an answer that ends is what allows going on.
        if (!page.length || limit === 1) return until;
        limit = Math.max(1, page.length >> 1);
        continue;
      }
      if (!page.length) return null;
      const dates = page.map(e => e.created_at).sort((a, b) => a - b);
      let next = dates[Math.min(Math.ceil(dates.length / 4), dates.length - 1)]!;
      if (next >= until) next = page.reduce((t, e) => (fresh.has(e) ? t : Math.min(t, e.created_at)), until);
      if (next < until) until = next;
      else if (fresh.size <= page.length / 4) {
        if (limit) { // our own smaller limit must not hide part of it
          const { page: all, answered: ended } = await read({ ...filter, since: until, until });
          if (!ended && !all.length) return until;
        }
        until--; // what the relay itself leaves out of one second can't be asked for
      }
      if (until < since) return null;
      for (const [id, at] of known) if (at > until) known.delete(id);
    }
    return until;
  }

  close(): void {
    this.closed = true;
    for (const c of this.conns.values()) c.close();
    for (const end of [...this.open]) end();
  }
}
