// SPDX-FileCopyrightText: 2026 Serge Versillé
// SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Synalla-Commercial

// Past sessions of three more agents to memory items, so a person who used Codex, OpenCode or pi before installing
// Synalla starts with a memory that already knows them (day-one value, like the Claude Code, Hermes and OpenClaw
// importers). Each reader is read-only, returns one item per session (the user's and the assistant's text in order;
// tool calls, tool results, reasoning, injected context and compaction summaries left out), and skips sessions whose
// change mark is unchanged in `seen`. A file or session that cannot be read is reported in `failed`, never skipped
// silently. Formats, read from each project's source (30 Nov 2026):
//   Codex     <CODEX_HOME or ~/.codex>/sessions/YYYY/MM/DD/rollout-*.jsonl and archived_sessions/*.jsonl; lines
//             {timestamp, type, payload}: session_meta, event_msg (user_message / agent_message: {message}),
//             response_item (message: role, content [{type: input_text|output_text, text}]), others ignored.
//             Files from before the wrapper (one JSON item per line, {type: "message", role, content}) are read too.
//   OpenCode  <XDG_DATA_HOME or ~/.local/share>/opencode/opencode.db: tables session, message (data JSON with role,
//             summary), part (data JSON: type text with text, synthetic for injected text; reasoning, tool, ... left out).
//   pi        <PI_CODING_AGENT_DIR or ~/.pi/agent>/sessions/<cwd>/<time>_<id>.jsonl: a header {type: "session", id,
//             timestamp, cwd} then entries {type, id, parentId}; a file is a tree, the session is the path from the
//             last entry back to the root; message entries hold {role: user|assistant|toolResult, content}.

import { createRequire } from 'node:module';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { itemChunks } from './chunk.ts';

const require = createRequire(import.meta.url);

export interface SessionItem { id: string; date: string; source: string; title: string; text: string; chunks: string[]; mark: string }
export interface SessionRead { items: SessionItem[]; failed: { where: string; error: string }[] }
interface Turn { role: 'user' | 'assistant'; text: string }

/** One memory item from a session's turns, or null when it has no text. */
export function sessionItem(source: string, id: string, date: string, title: string | null, turns: readonly Turn[], mark: string): SessionItem | null {
  const t = turns.map(x => ({ role: x.role, text: x.text.trim() })).filter(x => x.text);
  if (t.length === 0) return null;
  const firstUser = t.find(x => x.role === 'user')?.text.split('\n')[0] ?? '';
  const item = { id: `${source}:${id}`, date, source, title: (title?.trim() || firstUser).slice(0, 150),
    text: t.map(x => `${x.role === 'user' ? 'User' : 'Assistant'}: ${x.text}`).join('\n\n') };
  return { ...item, chunks: itemChunks(item), mark };
}

const iso = (v: unknown): string => {
  const d = typeof v === 'number' ? new Date(v < 1e12 ? v * 1000 : v) : typeof v === 'string' ? new Date(v) : null;
  return d && !Number.isNaN(d.getTime()) ? d.toISOString() : '';
};

function jsonlFiles(dir: string, out: string[] = []): string[] {
  if (!existsSync(dir)) return out;
  for (const f of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, f.name);
    if (f.isDirectory()) jsonlFiles(p, out);
    else if (f.isFile() && f.name.endsWith('.jsonl')) out.push(p);
  }
  return out;
}

const fileMark = (p: string) => { const s = statSync(p); return `${s.size}:${Math.floor(s.mtimeMs)}`; };
const lines = (p: string) => readFileSync(p, 'utf8').replace(/^﻿/, '').split('\n').filter(l => l.trim())
  .map(l => { try { return JSON.parse(l) as Record<string, unknown>; } catch { return null; } }).filter((x): x is Record<string, unknown> => !!x);
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' ? v as Record<string, unknown> : {});
const str = (v: unknown): string => (typeof v === 'string' ? v : '');

// ---------------------------------------------------------------- Codex

export function codexHome(env: NodeJS.ProcessEnv = process.env): string {
  return env['CODEX_HOME'] || join(homedir(), '.codex');
}

/** Text Codex puts in the user role itself (instructions, environment), not typed by the person. */
const CODEX_INJECTED = /^\s*(?:<environment_context>|<user_instructions>|<INSTRUCTIONS>|# AGENTS\.md instructions|<user_shell_command>|<turn_aborted>)/;

function codexText(content: unknown): string {
  if (typeof content === 'string') return content;
  return (Array.isArray(content) ? content : []).map(c => obj(c)).filter(c => c['type'] === 'input_text' || c['type'] === 'output_text' || c['type'] === 'text')
    .map(c => str(c['text'])).join('\n');
}

export function parseCodex(rows: readonly Record<string, unknown>[]): { id: string | null; date: string; sub: boolean; turns: Turn[] } {
  let id: string | null = null, date = '', sub = false;
  const events: Turn[] = [], items: Turn[] = [];
  for (const r of rows) {
    const type = str(r['type']), p = obj(r['payload']);
    if (type === 'session_meta') {
      const m = obj(p['meta'] ?? p);
      id = str(m['id']) || id; date = iso(m['timestamp']) || date;
      const source = m['source'];
      if (m['parent_thread_id'] || (source && typeof source === 'object' && 'subagent' in (source as object))) sub = true;
    } else if (type === 'event_msg') {
      if (p['type'] === 'user_message' && str(p['message']).trim()) events.push({ role: 'user', text: str(p['message']) });
      if (p['type'] === 'agent_message' && str(p['message']).trim()) events.push({ role: 'assistant', text: str(p['message']) });
    } else {
      const m = type === 'response_item' ? p : r; // files from before the {type, payload} wrapper
      if (m['type'] !== 'message' || (m['role'] !== 'user' && m['role'] !== 'assistant')) {
        if (!type && !id && str(r['id']) && r['timestamp']) { id = str(r['id']); date = iso(r['timestamp']); } // old first line
        continue;
      }
      const text = codexText(m['content']);
      if (m['role'] === 'user' && CODEX_INJECTED.test(text)) continue;
      items.push({ role: m['role'] as 'user' | 'assistant', text });
    }
    if (!date && r['timestamp']) date = iso(r['timestamp']);
  }
  // The event stream holds exactly what was typed and shown; response items are the fallback for files without it.
  return { id, date, sub, turns: events.length ? events : items };
}

export function readCodex(home: string, seen: Map<string, string>): SessionRead {
  const out: SessionRead = { items: [], failed: [] };
  for (const f of [...jsonlFiles(join(home, 'sessions')), ...jsonlFiles(join(home, 'archived_sessions'))]) {
    try {
      const mark = fileMark(f), key = f.slice(home.length + 1).replace(/\\/g, '/');
      if (seen.get(key) === mark) continue;
      const s = parseCodex(lines(f));
      seen.set(key, mark);
      if (s.sub) continue;
      const it = sessionItem('codex', s.id ?? key.replace(/^.*\//, '').replace(/\.jsonl$/, ''), s.date, null, s.turns, mark);
      if (it) out.items.push(it);
    } catch (e) { out.failed.push({ where: f, error: (e as Error).message }); }
  }
  return out;
}

// ---------------------------------------------------------------- OpenCode

export function opencodeDbPath(env: NodeJS.ProcessEnv = process.env): string {
  return join(env['XDG_DATA_HOME'] || join(homedir(), '.local', 'share'), 'opencode', 'opencode.db');
}

export class OpenCodeFormatChangedError extends Error {
  constructor(column: string) { super(`OpenCode database format changed: no column ${column}`); this.name = 'OpenCodeFormatChangedError'; }
}

interface Db { prepare(s: string): { all(...a: unknown[]): unknown[] }; pragma(s: string): unknown; close(): void }
const OC_NEEDED: Record<string, string[]> = {
  session: ['id', 'parent_id', 'title', 'time_created'], message: ['id', 'session_id', 'time_created', 'data'],
  part: ['id', 'message_id', 'session_id', 'time_created', 'time_updated', 'data'],
};

export function readOpenCode(dbPath: string, seen: Map<string, string>): SessionRead {
  const out: SessionRead = { items: [], failed: [] };
  if (!existsSync(dbPath)) return out;
  const Database = require('better-sqlite3-multiple-ciphers') as new (p: string, o: object) => Db;
  const db = new Database(dbPath, { readonly: true, fileMustExist: true, timeout: 5000 });
  try {
    for (const [t, cols] of Object.entries(OC_NEEDED)) {
      const have = new Set((db.pragma(`table_info(${t})`) as { name: string }[]).map(c => c.name));
      for (const c of cols) if (!have.has(c)) throw new OpenCodeFormatChangedError(`${t}.${c}`);
    }
    // Subagent sessions (parent_id set) are the agent talking to itself.
    const sessions = db.prepare(`SELECT s.id, s.title, s.time_created,
        (SELECT count(*) || ':' || coalesce(max(p.time_updated), 0) FROM part p WHERE p.session_id = s.id) AS mark
      FROM session s WHERE s.parent_id IS NULL ORDER BY s.time_created`).all() as { id: string; title: string; time_created: number; mark: string }[];
    const parts = db.prepare(`SELECT m.data AS m, p.data AS p FROM part p JOIN message m ON m.id = p.message_id
      WHERE p.session_id = ? ORDER BY m.time_created, m.id, p.time_created, p.id`);
    for (const s of sessions) {
      if (seen.get(s.id) === s.mark) continue;
      try {
        const turns: Turn[] = [];
        for (const row of parts.all(s.id) as { m: string; p: string }[]) {
          const m = JSON.parse(row.m) as Record<string, unknown>, p = JSON.parse(row.p) as Record<string, unknown>;
          const role = m['role'];
          if ((role !== 'user' && role !== 'assistant') || p['type'] !== 'text' || p['synthetic']) continue;
          if (role === 'assistant' && m['summary'] === true) continue; // a compaction summary, not a reply
          const text = str(p['text']), last = turns.at(-1);
          if (last && last.role === role) last.text += '\n' + text; else turns.push({ role, text });
        }
        seen.set(s.id, s.mark);
        const it = sessionItem('opencode', s.id, iso(s.time_created), /^New session - \d/.test(s.title) ? null : s.title, turns, s.mark);
        if (it) out.items.push(it);
      } catch (e) { out.failed.push({ where: `session ${s.id}`, error: (e as Error).message }); }
    }
    return out;
  } finally { db.close(); }
}

// ---------------------------------------------------------------- pi

export function piAgentDir(env: NodeJS.ProcessEnv = process.env): string {
  return env['PI_CODING_AGENT_DIR'] || join(homedir(), '.pi', 'agent');
}

function piText(content: unknown): string {
  if (typeof content === 'string') return content;
  return (Array.isArray(content) ? content : []).map(c => obj(c)).filter(c => c['type'] === 'text').map(c => str(c['text'])).join('\n');
}

export function parsePi(rows: readonly Record<string, unknown>[]): { id: string | null; date: string; name: string | null; turns: Turn[] } {
  const head = rows.find(r => r['type'] === 'session');
  const byId = new Map<string, Record<string, unknown>>();
  for (const r of rows) if (r['type'] !== 'session' && typeof r['id'] === 'string') byId.set(r['id'], r);
  // The session is the branch that ends at the last entry; abandoned branches stay in the file but are not it.
  const path: Record<string, unknown>[] = [];
  const last = [...rows].reverse().find(r => r['type'] !== 'session' && typeof r['id'] === 'string');
  const guard = new Set<string>();
  for (let e = last; e && !guard.has(str(e['id'])); e = byId.get(str(e['parentId']))) { guard.add(str(e['id'])); path.unshift(e); }
  const turns: Turn[] = [];
  let name: string | null = null;
  for (const e of path) {
    if (e['type'] === 'session_info' && str(e['name'])) name = str(e['name']);
    if (e['type'] !== 'message') continue;
    const m = obj(e['message']), role = m['role'];
    if (role !== 'user' && role !== 'assistant') continue;
    turns.push({ role, text: piText(m['content']) });
  }
  return { id: head ? str(head['id']) || null : null, date: iso(head?.['timestamp']), name, turns };
}

export function readPi(agentDir: string, seen: Map<string, string>): SessionRead {
  const out: SessionRead = { items: [], failed: [] };
  const dir = join(agentDir, 'sessions');
  for (const f of jsonlFiles(dir)) {
    try {
      const mark = fileMark(f), key = f.slice(dir.length + 1).replace(/\\/g, '/');
      if (seen.get(key) === mark) continue;
      const s = parsePi(lines(f));
      seen.set(key, mark);
      const it = sessionItem('pi', s.id ?? key.replace(/^.*\//, '').replace(/\.jsonl$/, ''), s.date, s.name, s.turns, mark);
      if (it) out.items.push(it);
    } catch (e) { out.failed.push({ where: f, error: (e as Error).message }); }
  }
  return out;
}
