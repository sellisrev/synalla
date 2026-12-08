// SPDX-FileCopyrightText: 2026 Serge Versillé
// SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Synalla-Commercial
//
// Long-lived connections to Nostr relays (NIP-01), as a member's daemon keeps them: one socket per relay, reconnect
// with backoff, subscriptions re-sent after every reconnect, publish with the relay's OK verdict. Uses the WebSocket
// client built into Node (22+), so it adds no dependency. Nothing here knows what is inside an event.

import type { NostrEvent } from '../../../src/event.ts';

export type Filter = Record<string, unknown>;
export interface PublishResult { relay: string; ok: boolean; message: string }
export type PoolLog = (line: Record<string, unknown>) => void;

interface Sub { id: string; relays: Set<string>; filters: () => Filter[]; onEvent: (e: NostrEvent, relay: string) => void; onEose?: (relay: string) => void }

class RelayConn {
  url: string;
  ws: WebSocket | null = null;
  open = false;
  closed = false;
  backoff = 1000;
  pending = new Map<string, (r: { ok: boolean; message: string }) => void>();
  waiters: (() => void)[] = [];
  pool: RelayPool;
  timer: ReturnType<typeof setTimeout> | null = null;
  openedAt = 0;

  constructor(url: string, pool: RelayPool) {
    this.url = url;
    this.pool = pool;
    this.connect();
  }

  connect(): void {
    if (this.closed) return;
    let ws: WebSocket;
    try { ws = new WebSocket(this.url); } catch (err) { this.retry(String(err)); return; }
    this.ws = ws;
    ws.onopen = () => {
      this.open = true;
      this.openedAt = Date.now();
      this.pool.log({ ev: 'relay_open', relay: this.url });
      for (const s of this.pool.subs.values()) if (s.relays.has(this.url)) this.req(s);
      for (const w of this.waiters.splice(0)) w();
    };
    ws.onmessage = (m: MessageEvent) => this.onMessage(String(m.data));
    ws.onclose = () => {
      const was = this.open;
      this.open = false;
      for (const [, cb] of this.pending) cb({ ok: false, message: 'connection closed' });
      this.pending.clear();
      if (was) this.pool.log({ ev: 'relay_closed', relay: this.url });
      this.retry('closed');
    };
    ws.onerror = () => { /* onclose follows */ };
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
    this.ws.send(JSON.stringify(['REQ', s.id, ...s.filters()]));
  }

  onMessage(raw: string): void {
    let m: unknown;
    try { m = JSON.parse(raw); } catch { return; }
    if (!Array.isArray(m)) return;
    if (m[0] === 'OK' && typeof m[1] === 'string') {
      const cb = this.pending.get(m[1]);
      if (cb) { this.pending.delete(m[1]); cb({ ok: m[2] === true, message: String(m[3] ?? '') }); }
    } else if (m[0] === 'EVENT' && typeof m[1] === 'string' && m[2] && typeof m[2] === 'object') {
      this.pool.subs.get(m[1])?.onEvent(m[2] as NostrEvent, this.url);
    } else if (m[0] === 'EOSE' && typeof m[1] === 'string') {
      this.pool.subs.get(m[1])?.onEose?.(this.url);
    } else if (m[0] === 'NOTICE' || m[0] === 'CLOSED') {
      this.pool.log({ ev: 'relay_notice', relay: this.url, msg: String(m[m.length - 1]).slice(0, 200) });
    }
  }

  async whenOpen(timeoutMs: number): Promise<boolean> {
    if (this.open) return true;
    return new Promise(res => {
      const t = setTimeout(() => res(false), timeoutMs);
      this.waiters.push(() => { clearTimeout(t); res(true); });
    });
  }

  publish(e: NostrEvent, timeoutMs: number): Promise<{ ok: boolean; message: string }> {
    return new Promise(async res => {
      if (!(await this.whenOpen(timeoutMs))) return res({ ok: false, message: 'not connected' });
      const t = setTimeout(() => { this.pending.delete(e.id); res({ ok: false, message: 'timed out' }); }, timeoutMs);
      this.pending.set(e.id, r => { clearTimeout(t); res(r); });
      try { this.ws!.send(JSON.stringify(['EVENT', e])); } catch { clearTimeout(t); this.pending.delete(e.id); res({ ok: false, message: 'send failed' }); }
    });
  }

  close(): void {
    this.closed = true;
    if (this.timer) clearTimeout(this.timer);
    try { this.ws?.close(); } catch { /* closing */ }
  }
}

export class RelayPool {
  conns = new Map<string, RelayConn>();
  subs = new Map<string, Sub>();
  log: PoolLog;
  maxBackoffMs: number;

  constructor({ log = () => {}, maxBackoffMs = 60_000 }: { log?: PoolLog; maxBackoffMs?: number } = {}) {
    this.log = log;
    this.maxBackoffMs = maxBackoffMs;
  }

  conn(url: string): RelayConn {
    let c = this.conns.get(url);
    if (!c) { c = new RelayConn(url, this); this.conns.set(url, c); }
    return c;
  }

  /** Publish to each relay; resolves with every relay's verdict. */
  async publish(e: NostrEvent, relays: string[], timeoutMs = 8000): Promise<PublishResult[]> {
    return Promise.all(relays.map(async relay => ({ relay, ...(await this.conn(relay).publish(e, timeoutMs)) })));
  }

  /** Keep a subscription open on `relays`; `filters` is re-evaluated on every (re)connect (for `since`). */
  subscribe(relays: string[], filters: () => Filter[], onEvent: Sub['onEvent'], onEose?: Sub['onEose']): string {
    const id = 's' + Math.random().toString(36).slice(2, 10);
    const s: Sub = { id, relays: new Set(relays), filters, onEvent, ...(onEose ? { onEose } : {}) };
    this.subs.set(id, s);
    for (const r of relays) this.conn(r).req(s);
    return id;
  }

  /** One-off query: stored events matching `filter` from each relay until EOSE or timeout. */
  async query(relays: string[], filter: Filter, timeoutMs = 8000): Promise<NostrEvent[]> {
    const out = new Map<string, NostrEvent>();
    await Promise.all(relays.map(async relay => {
      const c = this.conn(relay);
      if (!(await c.whenOpen(timeoutMs))) return;
      await new Promise<void>(res => {
        const id = 'q' + Math.random().toString(36).slice(2, 10);
        const t = setTimeout(done, timeoutMs);
        function done() { clearTimeout(t); pool.subs.delete(id); try { c.ws?.send(JSON.stringify(['CLOSE', id])); } catch { /* */ } res(); }
        const pool = this;
        this.subs.set(id, { id, relays: new Set([relay]), filters: () => [filter], onEvent: e => { out.set(e.id, e); }, onEose: r => { if (r === relay) done(); } });
        try { c.ws!.send(JSON.stringify(['REQ', id, filter])); } catch { done(); }
      });
    }));
    return [...out.values()];
  }

  close(): void {
    for (const c of this.conns.values()) c.close();
  }
}
