// SPDX-FileCopyrightText: 2026 Serge Versillé
// SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Synalla-Commercial

// "What I know about you": short lines about the owner's life and work (decisions, people, plans, purchases,
// preferences), read from their records newest first by a local model, each with the exact words it came from. The
// first-run page (profile_page.ts) shows them; the owner corrects or forgets any line. Probe and choice of prompt:
// benchmark/first_run/PROBES.md (the fact layer's prompt gave mostly code details on agent sessions).
// A line is kept only when its quote is really in the record, so the page never shows something the owner did not say.

import type { ChatModel } from './facts.ts';

export const PROFILE_PROMPT = (owner: string) => `Below is one record from ${owner}'s memory (a conversation with an AI assistant, a mail or a note).
List what it tells about ${owner}'s life and work that a good personal assistant should remember: decisions taken,
people and how they relate to ${owner}, plans and appointments with their dates, purchases, preferences, places, and
changes of mind. Skip code, file names, commit messages, branch names, error messages and technical details unless they
are a decision ${owner} took (for example "chose Rust over Go for the ledger").
Give at most 8 lines. Each line is a short complete sentence about ${owner} with the concrete values (names, dates,
amounts, places), and "quote" holds the exact words from the record that show it. If there is nothing, give no lines.

Record:
`;

export const PROFILE_SCHEMA = {
  name: 'profile',
  schema: {
    type: 'object', additionalProperties: false, required: ['lines'],
    properties: { lines: { type: 'array', maxItems: 8, items: { type: 'object', additionalProperties: false, required: ['text', 'quote'],
      properties: { text: { type: 'string' }, quote: { type: 'string' } } } } },
  },
};

const MAX_CHARS = 12000;
const squash = (s: string) => s.toLowerCase().replace(/[\s ]+/g, ' ').replace(/[‘’`]/g, "'").replace(/[“”]/g, '"').trim();

/**
 * Code details the prompt asks to skip but a small model still writes (probe on a demo store, 30 Nov: commit
 * messages, file paths, endpoints, function names were a fifth of the lines): code spans, paths and file names,
 * commits, branches, endpoints, versions.
 */
export function codeDetail(text: string): boolean {
  return /`|\b[\w-]+\/[\w./-]*\.\w{1,5}\b|\bsrc\/|\b\w+\.(?:rs|ts|js|py|go|java|json|ya?ml|toml|sql|mjs|tsx)\b|\bcommit(?:s|ted)?\b|\bbranch\b|\bPR\b|\bpull request\b|\bendpoint\b|\bv\d+\.\d+(?:\.\d+)?\b|\b\w+_\w+\(|\bfunction named\b/i.test(text);
}

/**
 * A loose end: a line that says the owner still has to do something (a plan, a promise, a need, a reminder), as
 * opposed to something done or a fact. The first-run page lists these first, each with a "Done" button.
 */
export function looseEnd(text: string): boolean {
  text = text.replace(/\s*\(["“].*$/, ''); // a quotation the model appended is not the line itself
  return /\b(?:needs? to|has to|have to|must|plans? to|planning to|is planning|intends? to|wants? to|will|promised|reminder|remind(?:s|ed)? (?:her|him|them|me)|to-do|todo|still (?:has|needs|wants))\b/i.test(text)
    && !/\b(?:completed|finished|done|bought|purchased|booked|paid|sent|decided|chose)\b/i.test(text);
}

/**
 * A work line (meetings, team, code, systems, deadlines at work) as opposed to the owner's own life (people, plans,
 * purchases, places, health, hobbies). The first-run page shows life first: it is what an assistant usually forgets
 * and what makes the page feel personal. Words only, no model; on the P1 demo it split all 35 lines as a reader would.
 */
export function workDetail(text: string): boolean {
  return /\b(?:deploy(?:ment|ed|ing)?|api|service|database|compliance|pci-dss|incident|playbook|runtime|librar(?:y|ies)|unit tests?|tests?|migrat(?:e|ion|ing)|endpoints?|cluster|redis|sprint|backlog|integration|stand-?up|sync|engineering|architecture|ledger|transactions?|timestamps?|backoff|goroutines?|code|coding|bug|fix|errors?|staging|production|release|repo|server|queries|schema|throughput|latency|on-?call|ticket|team|offsite|meeting|client|customer|workshop|review|node)\b/i.test(text);
}

/** Lines whose quote is in the record (spacing, case and curly quotes aside), at most 8, no duplicates. */
export function keepLines(raw: string, record: string): { text: string; quote: string }[] {
  let parsed: unknown;
  try { parsed = JSON.parse(raw); } catch { return []; }
  const lines = (parsed as { lines?: unknown }).lines;
  if (!Array.isArray(lines)) return [];
  const hay = squash(record), seen = new Set<string>(), out: { text: string; quote: string }[] = [];
  for (const l of lines) {
    const text = typeof l?.text === 'string' ? l.text.trim() : '', quote = typeof l?.quote === 'string' ? l.quote.trim() : '';
    if (text.length < 8 || text.length > 300 || quote.length < 6 || quote.length > 600) continue;
    if (!hay.includes(squash(quote)) || seen.has(squash(text)) || codeDetail(text)) continue;
    seen.add(squash(text));
    out.push({ text, quote });
    if (out.length === 8) break;
  }
  return out;
}

export interface ProfileStore {
  profilePending(limit: number): { id: string; date: string; source: string; title: string; text: string }[];
  setProfile(item: string, lines: readonly { text: string; quote: string }[], error?: string | null): void;
}

/** Read up to `limit` records not read yet, newest first. Returns how many were read and how many lines were kept. */
export async function scanProfile(store: ProfileStore, model: ChatModel, owner: string,
  opts: { limit?: number; onItem?: (id: string, kept: number, error?: string) => void; stop?: () => boolean } = {}): Promise<{ items: number; lines: number }> {
  let items = 0, kept = 0;
  for (const it of store.profilePending(opts.limit ?? 20)) {
    if (opts.stop?.()) break;
    try {
      const record = `${it.title ? it.title + '\n' : ''}${it.text}`.slice(0, MAX_CHARS);
      const lines = keepLines(await model.complete(PROFILE_PROMPT(owner) + record), record);
      store.setProfile(it.id, lines);
      kept += lines.length;
      opts.onItem?.(it.id, lines.length);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      store.setProfile(it.id, [], msg);
      opts.onItem?.(it.id, 0, msg);
    }
    items++;
  }
  return { items, lines: kept };
}
