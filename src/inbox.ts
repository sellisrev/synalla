// SPDX-FileCopyrightText: 2026 Serge Versillé
// SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Synalla-Commercial

// Where to reach an agent: its signed inbox list (NIP-17, kind 10050).
//
// The address is the public key and never changes. The inbox list names the relays that hold
// sealed mail for that key; when a relay dies, the owner signs a new list and the address still
// works. Senders drop each message at several listed relays, because retention is only a promise.

import { signEvent, verifyEvent } from './event.ts';
import type { NostrEvent } from './event.ts';

export interface InboxList { relays: string[]; listId: string; at: number }

export const INBOX_LIST_KIND = 10050;
const MAX_RELAYS = 8;

/** Options for relay addresses. allowPrivate: a test network on this machine or a LAN (never for real peers). */
export interface RelayOptions { allowPrivate?: boolean | undefined }

function v4Private(a: number[]): boolean {
  const [x, y] = a as [number, number];
  return x === 0 || x === 10 || x === 127 || x >= 224 // this network, private, loopback, multicast and reserved
    || (x === 100 && y >= 64 && y <= 127) || (x === 169 && y === 254) || (x === 172 && y >= 16 && y <= 31)
    || (x === 192 && y === 168) || (x === 192 && y === 0 && a[2] === 0) || (x === 198 && (y === 18 || y === 19));
}

/** The 8 groups of an IPv6 address (without brackets), or null. */
function v6Groups(h: string): number[] | null {
  let s = h;
  const v4 = /(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(s);
  if (v4) {
    const b = v4.slice(1).map(Number);
    s = s.slice(0, v4.index) + `${((b[0]! << 8) | b[1]!).toString(16)}:${((b[2]! << 8) | b[3]!).toString(16)}`;
  }
  const halves = s.split('::');
  if (halves.length > 2) return null;
  const part = (x: string) => (x ? x.split(':').map(g => parseInt(g, 16)) : []);
  const head = part(halves[0]!), tail = halves.length === 2 ? part(halves[1]!) : [];
  const fill = 8 - head.length - tail.length;
  if (fill < 0 || (halves.length === 1 && fill !== 0)) return null;
  const g = [...head, ...Array(halves.length === 2 ? fill : 0).fill(0), ...tail];
  return g.length === 8 && g.every(n => Number.isInteger(n) && n >= 0 && n <= 0xffff) ? g : null;
}

/**
 * True for an address a peer must not be able to point us at: this machine, the local network, link-local and
 * cloud-metadata addresses, and names that only resolve locally. The URL parser has already turned disguised IPv4
 * forms (2130706433, 0x7f.1, 0177.0.0.1, 127.1) into dotted quads. A public name could still resolve to a private
 * address; that check belongs to the connection, not to the list.
 */
export function isPrivateHost(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/\.$/, '');
  if (h.startsWith('[')) {
    const g = v6Groups(h.slice(1, -1));
    if (!g) return true;
    if (g.every(x => x === 0)) return true; // ::
    if (g.slice(0, 7).every(x => x === 0) && g[7] === 1) return true; // ::1
    if ((g[0]! & 0xfe00) === 0xfc00 || (g[0]! & 0xffc0) === 0xfe80 || (g[0]! & 0xff00) === 0xff00) return true; // ULA, link-local, multicast
    const mapped = g.slice(0, 5).every(x => x === 0) && g[5] === 0xffff; // ::ffff:a.b.c.d
    const nat64 = g[0] === 0x64 && g[1] === 0xff9b && g.slice(2, 6).every(x => x === 0); // 64:ff9b::a.b.c.d
    if (mapped || nat64) return v4Private([g[6]! >> 8, g[6]! & 0xff, g[7]! >> 8, g[7]! & 0xff]);
    return false;
  }
  const q = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(h);
  if (q) return v4Private(q.slice(1).map(Number));
  if (!h.includes('.')) return true; // localhost, intranet: names with no dot only resolve locally
  return /(^|\.)(localhost|local|lan|home\.arpa|internal|intranet|corp|localdomain)$/.test(h);
}

function normaliseRelay(url: string, { allowPrivate = false }: RelayOptions = {}): string {
  let u: URL;
  try { u = new URL(url); } catch { throw new Error(`not a URL: ${url}`); }
  if (u.protocol !== 'wss:') throw new Error(`inbox relays must use wss:// (${url})`);
  if (u.username || u.password) throw new Error('relay URLs must not carry credentials');
  if (!allowPrivate && isPrivateHost(u.hostname)) throw new Error(`relay is on this machine or a local network (${url})`);
  u.hash = '';
  return u.toString().replace(/\/$/, '');
}

export function createInboxList(sk: string, relays: string[], { createdAt, allowPrivate }: { createdAt?: number | undefined } & RelayOptions = {}): NostrEvent {
  const list = [...new Set(relays.map(r => normaliseRelay(r, { allowPrivate })))];
  if (list.length === 0) throw new Error('at least one relay');
  if (list.length > MAX_RELAYS) throw new Error(`at most ${MAX_RELAYS} relays`);
  return signEvent({ kind: INBOX_LIST_KIND, created_at: createdAt, tags: list.map(r => ['relay', r]), content: '' }, sk);
}

/**
 * The newest valid inbox list signed by `pubkey` among `events`, as relay URLs (or null). Relays on this machine or a
 * local network are dropped unless allowPrivate (a peer must not make us connect there).
 */
export function readInboxList(events: Iterable<unknown>, pubkey: string, { allowPrivate }: RelayOptions = {}): InboxList | null {
  let best: NostrEvent | null = null;
  for (const e of events) {
    const x = e as { kind?: unknown; pubkey?: unknown } | null | undefined;
    if (x?.kind !== INBOX_LIST_KIND || x.pubkey !== pubkey || !verifyEvent(e)) continue;
    if (!best || e.created_at > best.created_at || (e.created_at === best.created_at && e.id > best.id)) best = e;
  }
  if (!best) return null;
  const relays: string[] = [];
  for (const t of best.tags) {
    if (t[0] !== 'relay') continue;
    try { relays.push(normaliseRelay(t[1] as string, { allowPrivate })); } catch { /* skip bad entries */ }
  }
  return { relays: [...new Set(relays)].slice(0, MAX_RELAYS), listId: best.id, at: best.created_at };
}

/** Pick the relays a sender writes to: up to `copies`, avoiding ones the sender has seen fail. */
export function deliveryPlan(inbox: Pick<InboxList, 'relays'> | null | undefined, { copies = 3, failing = [] }: { copies?: number; failing?: string[] } = {}): string[] {
  if (!inbox?.relays?.length) return [];
  const bad = new Set(failing.map(r => { try { return normaliseRelay(r, { allowPrivate: true }); } catch { return r; } }));
  const good = inbox.relays.filter(r => !bad.has(r));
  return [...good, ...inbox.relays.filter(r => bad.has(r))].slice(0, Math.max(2, copies));
}
