// SPDX-FileCopyrightText: 2026 Serge Versillé
// SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Synalla-Commercial

// Finding the agents already on this computer and switching the memory on in each (the installer's one step after
// copying files): Claude Code, Claude Desktop, Codex, OpenCode, Hermes, OpenClaw. Where the agent has its own command
// for it (`claude mcp add`, `codex mcp add`, `openclaw mcp add`) that is used; otherwise its config file gets one entry.
// Every file is copied to the backup folder before it is touched, and `disconnectAll` takes out exactly what was put
// in, leaving any later change of the owner's alone.

import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';

export const SERVER_NAME = 'synalla-memory';

export interface Server { command: string; args: string[] }
export interface ConnectEnv {
  home: string;
  /** %APPDATA% on Windows (Claude Desktop's config), ~/Library/Application Support on macOS, ~/.config on Linux. */
  appData: string;
  /** Whether a command is on the PATH. */
  has(cmd: string): boolean;
  run(cmd: string, args: string[]): { status: number | null; out: string };
}
export type AgentId = 'claude-code' | 'claude-desktop' | 'codex' | 'opencode' | 'hermes' | 'openclaw';
export interface Outcome { agent: AgentId; name: string; status: 'connected' | 'already' | 'not found' | 'failed'; detail: string }
/** What was done, so it can be undone: a command to run, or a text inserted into a file. */
export type Undo = { agent: AgentId; cmd: string; args: string[] } | { agent: AgentId; file: string; inserted: string; created: boolean } | { agent: AgentId; file: string; jsonKey: string };

const q = (s: string) => JSON.stringify(s);
const tomlEntry = (s: Server) => `\n[mcp_servers.${SERVER_NAME}]\ncommand = ${q(s.command)}\nargs = [${s.args.map(q).join(', ')}]\n`;
const yamlEntry = (s: Server, indent: string) =>
  `${indent}${SERVER_NAME}:\n${indent}  command: ${q(s.command)}\n${indent}  args: [${s.args.map(q).join(', ')}]\n`;

function backup(file: string, dir: string): void {
  mkdirSync(dir, { recursive: true });
  if (existsSync(file)) copyFileSync(file, join(dir, `${file.replace(/[:\\/]+/g, '_')}.${Date.now()}.bak`));
}

/**
 * Where the top-level key `key` of a JSON-with-comments text opens its object value, as the index just after `{`,
 * or -1 if the key is absent; also the index just after the root `{`. Comments and strings are skipped.
 */
export function jsoncTopLevel(text: string, key: string): { root: number; value: number; empty: boolean } {
  let depth = 0, root = -1, value = -1, lastString = '', expectValue = false, i = 0;
  while (i < text.length) {
    const c = text[i] as string;
    if (c === '/' && text[i + 1] === '/') { const n = text.indexOf('\n', i); i = n < 0 ? text.length : n; continue; }
    if (c === '/' && text[i + 1] === '*') { const n = text.indexOf('*/', i + 2); i = n < 0 ? text.length : n + 2; continue; }
    if (c === '"') {
      let j = i + 1, s = '';
      while (j < text.length && text[j] !== '"') { if (text[j] === '\\') j++; s += text[j] ?? ''; j++; }
      lastString = s; i = j + 1; continue;
    }
    if (c === ':' && depth === 1) expectValue = lastString === key;
    else if (c === '{') {
      depth++;
      if (depth === 1 && root < 0) root = i + 1;
      if (depth === 2 && expectValue && value < 0) value = i + 1;
      expectValue = false;
    } else if (c === '}') depth--;
    else if (c === ',' && depth === 1) expectValue = false;
    i++;
  }
  const after = value < 0 ? '' : text.slice(value).replace(/\/\/[^\n]*|\/\*[\s\S]*?\*\//g, '').trimStart();
  return { root, value, empty: after.startsWith('}') };
}

function editJsonc(file: string, s: Server): { inserted: string; created: boolean } | 'already' {
  const entry = `${q(SERVER_NAME)}: { "type": "local", "command": ${JSON.stringify([s.command, ...s.args])}, "enabled": true }`;
  if (!existsSync(file)) {
    const text = `{\n  "$schema": "https://opencode.ai/config.json",\n  "mcp": {\n    ${entry}\n  }\n}\n`;
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text);
    return { inserted: text, created: true };
  }
  const text = readFileSync(file, 'utf8');
  if (text.includes(q(SERVER_NAME))) return 'already';
  const at = jsoncTopLevel(text, 'mcp');
  let ins: string, pos: number;
  if (at.value >= 0) { pos = at.value; ins = `\n    ${entry}${at.empty ? '' : ','}`; }
  else if (at.root >= 0) {
    pos = at.root;
    const rest = text.slice(pos).replace(/\/\/[^\n]*|\/\*[\s\S]*?\*\//g, '').trimStart();
    ins = `\n  "mcp": {\n    ${entry}\n  }${rest.startsWith('}') ? '' : ','}`;
  } else throw new Error(`${file} is not a JSON object`);
  writeFileSync(file, text.slice(0, pos) + ins + text.slice(pos));
  return { inserted: ins, created: false };
}

/** The lines of the top-level `mcp_servers:` block (indented lines after it), or '' when there is none. */
function yamlBlock(text: string, key: string): string {
  const m = new RegExp(`^${key}:[^\\n]*\\n((?:[ \\t]+[^\\n]*\\n|[ \\t]*\\n)*)`, 'm').exec(text.endsWith('\n') ? text : text + '\n');
  return m?.[1] ?? '';
}

function editYaml(file: string, s: Server): { inserted: string; created: boolean } | 'already' {
  const text = readFileSync(file, 'utf8');
  // "already" only when this server is a key inside mcp_servers, not any indented line of that name elsewhere
  if (new RegExp(`^[ \\t]+["']?${SERVER_NAME}["']?:`, 'm').test(yamlBlock(text, 'mcp_servers'))) return 'already';
  // a non-empty one-line mapping (mcp_servers: {a: ...}) would get a second mcp_servers key: refuse rather than break it
  if (/^mcp_servers:[ \t]*\{[^}\n]*\S[^}\n]*\}/m.test(text)) throw new Error(`${file} lists mcp_servers on one line; add ${SERVER_NAME} there by hand`);
  const m = /^mcp_servers:[ \t]*(\{\s*\})?[ \t]*(#.*)?$/m.exec(text);
  let next: string, ins: string;
  if (m && m[1]) { ins = `mcp_servers:\n${yamlEntry(s, '  ')}`; next = text.slice(0, m.index) + ins + text.slice(m.index + m[0].length + 1); }
  else if (m) {
    const at = Math.min(text.length, m.index + m[0].length + 1), indent = /^( +)\S/.exec(text.slice(at))?.[1] ?? '  ';
    ins = (at === text.length && !text.endsWith('\n') ? '\n' : '') + yamlEntry(s, indent);
    next = text.slice(0, at) + ins + text.slice(at);
  }
  else { ins = `${text.endsWith('\n') || !text ? '' : '\n'}mcp_servers:\n${yamlEntry(s, '  ')}`; next = text + ins; }
  writeFileSync(file, next);
  return { inserted: ins, created: false };
}

interface Connector {
  id: AgentId; name: string;
  found(env: ConnectEnv): boolean;
  connect(env: ConnectEnv, s: Server, bak: string): { status: 'connected' | 'already'; undo?: Undo; detail: string };
}

const claudeDesktopFile = (env: ConnectEnv) => join(env.appData, 'Claude', 'claude_desktop_config.json');
const opencodeFile = (env: ConnectEnv) => {
  const dir = join(env.home, '.config', 'opencode');
  return ['opencode.jsonc', 'opencode.json'].map(f => join(dir, f)).find(existsSync) ?? join(dir, 'opencode.json');
};

const CONNECTORS: Connector[] = [
  {
    id: 'claude-code', name: 'Claude Code', found: env => env.has('claude'),
    connect(env, s) {
      if (env.run('claude', ['mcp', 'get', SERVER_NAME]).status === 0) return { status: 'already', detail: 'already set up' };
      const r = env.run('claude', ['mcp', 'add', '--scope', 'user', SERVER_NAME, '--', s.command, ...s.args]);
      if (r.status !== 0) throw new Error(r.out.trim().slice(0, 300));
      return { status: 'connected', detail: 'added for all your projects', undo: { agent: 'claude-code', cmd: 'claude', args: ['mcp', 'remove', '--scope', 'user', SERVER_NAME] } };
    },
  },
  {
    id: 'claude-desktop', name: 'Claude Desktop', found: env => existsSync(join(env.appData, 'Claude')),
    connect(env, s, bak) {
      const file = claudeDesktopFile(env);
      const cfg = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown> : {};
      const servers = (cfg['mcpServers'] ?? {}) as Record<string, unknown>;
      if (servers[SERVER_NAME]) return { status: 'already', detail: 'already set up' };
      backup(file, bak);
      cfg['mcpServers'] = { ...servers, [SERVER_NAME]: { command: s.command, args: s.args } };
      writeFileSync(file, JSON.stringify(cfg, null, 2) + '\n');
      return { status: 'connected', detail: 'restart Claude Desktop to see it', undo: { agent: 'claude-desktop', file, jsonKey: SERVER_NAME } };
    },
  },
  {
    id: 'codex', name: 'Codex', found: env => env.has('codex') || existsSync(join(env.home, '.codex')),
    connect(env, s, bak) {
      const file = join(env.home, '.codex', 'config.toml');
      const text = existsSync(file) ? readFileSync(file, 'utf8') : '';
      if (new RegExp(`^\\s*\\[mcp_servers\\.["']?${SERVER_NAME}["']?\\]`, 'm').test(text)) return { status: 'already', detail: 'already set up' };
      // an inline table (mcp_servers = { ... }) cannot take a [mcp_servers.x] section after it: TOML would reject the file
      if (/^\s*mcp_servers\s*=/m.test(text)) throw new Error(`${file} defines mcp_servers inline; add ${SERVER_NAME} there by hand`);
      if (env.has('codex')) {
        const r = env.run('codex', ['mcp', 'add', SERVER_NAME, '--', s.command, ...s.args]);
        if (r.status === 0) return { status: 'connected', detail: 'added', undo: { agent: 'codex', cmd: 'codex', args: ['mcp', 'remove', SERVER_NAME] } };
      }
      backup(file, bak);
      mkdirSync(dirname(file), { recursive: true });
      const ins = tomlEntry(s);
      writeFileSync(file, text + ins);
      return { status: 'connected', detail: 'added to config.toml', undo: { agent: 'codex', file, inserted: ins, created: text === '' } };
    },
  },
  {
    id: 'opencode', name: 'OpenCode', found: env => env.has('opencode') || existsSync(join(env.home, '.config', 'opencode')),
    connect(env, s, bak) {
      const file = opencodeFile(env);
      backup(file, bak);
      const r = editJsonc(file, s);
      if (r === 'already') return { status: 'already', detail: 'already set up' };
      return { status: 'connected', detail: `added to ${file.split(/[\\/]/).pop()}`, undo: { agent: 'opencode', file, ...r } };
    },
  },
  {
    id: 'hermes', name: 'Hermes Agent', found: env => existsSync(join(env.home, '.hermes', 'config.yaml')),
    connect(env, s, bak) {
      const file = join(env.home, '.hermes', 'config.yaml');
      backup(file, bak);
      const r = editYaml(file, s);
      if (r === 'already') return { status: 'already', detail: 'already set up' };
      return { status: 'connected', detail: 'added; start a new session or run /reload-mcp', undo: { agent: 'hermes', file, ...r } };
    },
  },
  {
    id: 'openclaw', name: 'OpenClaw', found: env => env.has('openclaw'),
    connect(env, s) {
      const cfg = join(env.home, '.openclaw', 'openclaw.json');
      if (existsSync(cfg) && readFileSync(cfg, 'utf8').includes(q(SERVER_NAME))) return { status: 'already', detail: 'already set up' };
      const r = env.run('openclaw', ['mcp', 'add', SERVER_NAME, '--command', s.command, ...s.args.flatMap(a => ['--arg', a]), '--no-probe']);
      if (r.status !== 0) {
        if (/already|exists/i.test(r.out)) return { status: 'already', detail: 'already set up' };
        throw new Error(r.out.trim().slice(0, 300));
      }
      return { status: 'connected', detail: 'added', undo: { agent: 'openclaw', cmd: 'openclaw', args: ['mcp', 'remove', SERVER_NAME] } };
    },
  },
];

/** Switch the memory on in every agent found; records what to undo in `<dataDir>/connected.json`. */
export function connectAll(env: ConnectEnv, server: Server, dataDir: string): Outcome[] {
  const undoFile = join(dataDir, 'connected.json'), bak = join(dataDir, 'config-backups');
  const undo: Undo[] = existsSync(undoFile) ? JSON.parse(readFileSync(undoFile, 'utf8')) as Undo[] : [];
  const out: Outcome[] = [];
  for (const c of CONNECTORS) {
    if (!c.found(env)) { out.push({ agent: c.id, name: c.name, status: 'not found', detail: '' }); continue; }
    try {
      // each agent starts the server under its own name, so the read limits follow the agent across restarts
      // (security review, 30 Nov 2026: a host that restarts its MCP servers otherwise resets the per-session limit)
      const r = c.connect(env, { ...server, args: [...server.args, '--agent', c.id] }, bak);
      if (r.undo) undo.push(r.undo);
      out.push({ agent: c.id, name: c.name, status: r.status, detail: r.detail });
    } catch (e) {
      out.push({ agent: c.id, name: c.name, status: 'failed', detail: e instanceof Error ? e.message : String(e) });
    }
  }
  mkdirSync(dataDir, { recursive: true });
  writeFileSync(undoFile, JSON.stringify(undo, null, 1));
  return out;
}

/** The only commands an undo entry may run: each agent's own "remove" for this server. */
const UNDO_COMMANDS: readonly string[] = [
  JSON.stringify(['claude', ['mcp', 'remove', '--scope', 'user', SERVER_NAME]]),
  JSON.stringify(['codex', ['mcp', 'remove', SERVER_NAME]]),
  JSON.stringify(['openclaw', ['mcp', 'remove', SERVER_NAME]]),
];
/** Config files an undo entry may edit: the agents' own, under the home or app-data folder. */
const UNDO_FILES = /(?:^|[\\/])(?:config\.toml|opencode\.jsonc?|config\.ya?ml|claude_desktop_config\.json)$/;

/**
 * Whether an entry of connected.json is one `connectAll` could have written. The file sits in the memory's folder, so
 * anything that can write there must not get a command run or an arbitrary file rewritten by `disconnect` (security
 * review, 30 Nov 2026).
 */
export function validUndo(u: Undo, env: ConnectEnv): boolean {
  if ('cmd' in u) return UNDO_COMMANDS.includes(JSON.stringify([u.cmd, u.args]));
  const f = resolve(u.file), inside = [env.home, env.appData].some(d => { const r = relative(resolve(d), f); return !!r && !r.startsWith('..') && !isAbsolute(r); });
  return inside && UNDO_FILES.test(f) && ('jsonKey' in u ? u.jsonKey === SERVER_NAME : typeof u.inserted === 'string' && u.inserted.includes(SERVER_NAME));
}

/** Take out what `connectAll` put in, agent by agent; a file changed since keeps the owner's changes. */
export function disconnectAll(env: ConnectEnv, dataDir: string): { agent: AgentId; ok: boolean; detail: string }[] {
  const undoFile = join(dataDir, 'connected.json');
  if (!existsSync(undoFile)) return [];
  const out: { agent: AgentId; ok: boolean; detail: string }[] = [];
  const left: Undo[] = []; // entries that failed stay, so a second disconnect can try again
  for (const u of (JSON.parse(readFileSync(undoFile, 'utf8')) as Undo[]).reverse()) {
    if (!validUndo(u, env)) { out.push({ agent: u.agent, ok: false, detail: 'skipped an entry connect could not have written' }); continue; }
    const before = out.length;
    try {
      if ('cmd' in u) {
        const r = env.run(u.cmd, u.args);
        out.push({ agent: u.agent, ok: r.status === 0, detail: r.status === 0 ? 'removed' : r.out.trim().slice(0, 200) });
      } else if ('jsonKey' in u) {
        const cfg = JSON.parse(readFileSync(u.file, 'utf8')) as { mcpServers?: Record<string, unknown> };
        if (cfg.mcpServers) delete cfg.mcpServers[u.jsonKey];
        writeFileSync(u.file, JSON.stringify(cfg, null, 2) + '\n');
        out.push({ agent: u.agent, ok: true, detail: 'removed' });
      } else {
        const text = existsSync(u.file) ? readFileSync(u.file, 'utf8') : '';
        if (!text.includes(u.inserted)) { out.push({ agent: u.agent, ok: false, detail: `${u.file} changed; remove ${SERVER_NAME} from it by hand` }); continue; }
        if (u.created && text === u.inserted) rmSync(u.file); else writeFileSync(u.file, text.replace(u.inserted, ''));
        out.push({ agent: u.agent, ok: true, detail: 'removed' });
      }
    } catch (e) { out.push({ agent: u.agent, ok: false, detail: e instanceof Error ? e.message : String(e) }); }
    if (out.slice(before).some(o => !o.ok)) left.unshift(u);
  }
  writeFileSync(undoFile, JSON.stringify(left, null, 1));
  return out;
}
