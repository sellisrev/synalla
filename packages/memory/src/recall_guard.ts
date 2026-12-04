// SPDX-FileCopyrightText: 2026 Serge Versillé
// SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Synalla-Commercial

// Bulk-pull pause: before an agent session is given more records, count the different
// records it was given in a rolling window; past the limit the answer waits until older pulls age out or the owner
// allows more. Contract and tests: software-factory/recall_guard. mcp.ts applies it with an hour and a day window.

export const LIMITS = Object.freeze({ windowMs: 3600000, maxItems: 300 });

export interface Pull { at: number; items: readonly string[] }
export interface Decision { allow: boolean; fresh: number; used: number; left: number; resumeAt: number | null }

const isTime = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
const isItem = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= 200;

function checkItems(v: unknown): string[] {
  if (!Array.isArray(v) || v.length > 1000) throw new TypeError('items must be an array of at most 1000');
  for (let i = 0; i < v.length; i++) if (!isItem(v[i])) throw new TypeError('items must be an array of 1 to 200 character strings, at most 1000');
  return v as string[];
}

export function decide(past: unknown, at: unknown, items: unknown, opts: unknown = {}): Decision {
  if (!isTime(at)) throw new TypeError('at must be a non-negative safe integer');
  const want = checkItems(items);
  if (!Array.isArray(past) || past.length > 100000) throw new TypeError('past must be an array of at most 100000 pulls');
  if (opts === null || typeof opts !== 'object' || Array.isArray(opts)) throw new TypeError('opts must be an object');
  const o = opts as Record<string, unknown>;
  const pick = (k: string, d: unknown) => (o[k] === undefined ? d : o[k]);
  const windowMs = pick('windowMs', LIMITS.windowMs), maxItems = pick('maxItems', LIMITS.maxItems), allowedUntil = pick('allowedUntil', null);
  if (!Number.isSafeInteger(windowMs) || (windowMs as number) < 1000) throw new TypeError('windowMs must be an integer of at least 1000');
  if (!Number.isSafeInteger(maxItems) || (maxItems as number) < 1) throw new TypeError('maxItems must be a positive integer');
  if (allowedUntil !== null && !isTime(allowedUntil)) throw new TypeError('allowedUntil must be null or a non-negative safe integer');
  const w = windowMs as number, max = maxItems as number;
  const last = new Map<string, number>();
  for (const p of past) {
    if (p === null || typeof p !== 'object' || Array.isArray(p)) throw new TypeError('each pull must be an object');
    const pa = (p as Pull).at;
    if (!isTime(pa) || pa > at) throw new TypeError('each pull needs an at no later than now');
    const its = checkItems((p as Pull).items);
    if (at - pa >= w) continue;
    for (const it of its) if ((last.get(it) ?? -1) < pa) last.set(it, pa);
  }
  const req = new Set(want);
  let fresh = 0;
  for (const it of req) if (!last.has(it)) fresh++;
  const used = last.size;
  const allowed = allowedUntil !== null && at < (allowedUntil as number);
  const allow = allowed || used + fresh <= max;
  const total = new Set([...last.keys(), ...req]).size;
  let resumeAt: number | null = null;
  if (!allow && req.size <= max) {
    const frees = [...last].filter(([it]) => !req.has(it)).map(([, t]) => t + w).sort((a, b) => a - b);
    resumeAt = frees[total - max - 1] as number;
  }
  const left = Math.max(0, max - used - (allow ? fresh : 0));
  return { allow, fresh, used, left, resumeAt };
}
