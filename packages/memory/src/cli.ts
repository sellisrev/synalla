// SPDX-FileCopyrightText: 2026 Serge Versillé
// SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Synalla-Commercial

// `synalla-memory`: one command for the memory package (pilot plan W1).
//   init [--gpu vulkan] [--no-embed] [--embed-url <url>]   create the store, its key and the backup key (shown once
//                            as a recovery code); --gpu vulkan runs the built-in embedder on the GPU
//   import                   import Claude Code sessions (and embed them if an embedding endpoint is set)
//   embed                    embed chunks and facts that have no vector yet
//   extract-with <url> <model> --owner <name> [--cloud-ok]   choose the chat model that extracts facts (API key, if
//                            any, read from stdin; a non-local endpoint needs --cloud-ok: records are sent to it)
//   extract [--limit N] [--agent-sessions]   extract facts from items not yet read (then embeds them); agent
//                            sessions are read only with --agent-sessions (the measured setting left their facts out)
//   recall <question>        search from the terminal
//   serve                    run the MCP server on stdio (configure your agent to start this)
//   access [<agent> all|everyday|default|custom --allow health,family]   what each agent may read (sensitive categories)
//   backup-to folder <path> | webdav <url> <user> | s3 <endpoint> <bucket> <region> <access key id>
//                            choose where backups go (WebDAV app password or S3 secret key read from stdin)
//   backup                   take a snapshot now
//   restore <dir> --from <place> [--before <date>]   (the recovery code on stdin, then a place's secret)
//   export --plain <dir>     write the readable copy to a folder
//   koofr-login-done         record that you logged in to Koofr (its inactivity rule)
//   status                   counts, last backup, reminders
// Settings live in <home>/config.json; keys live in the OS keychain.

import { randomBytes } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { MemoryStore } from './store.ts';
import { systemKeychain, type Keychain } from './keychain.ts';
import { toRecoveryCode, fromRecoveryCode } from './recovery_code.ts';
import { importClaudeCode } from './import_claude_code.ts';
import { readHermes, hermesDbPath } from './import_hermes.ts';
import { readOpenClaw, openclawStateDir } from './import_openclaw.ts';
import { readCodex, codexHome, readOpenCode, opencodeDbPath, readPi, piAgentDir, type SessionRead } from './import_sessions.ts';
import { readMbox, readNotes, type MailStats } from './import_mail.ts';
import { httpEmbedder, type Embedder } from './embed.ts';
import { ensureModels, startEmbedServer, startChatServer, ensureCheckModel, isCheckModelName, CHECK_MODELS, EMBED_MODEL,
  type CheckModelName } from './models.ts';
import { startRevealPage } from './reveal_page.ts';
import { McpServer, serveStdio } from './mcp.ts';
import { CATEGORIES, TRUSTED_BY_DEFAULT, blockedFor, defaultAccess, type AgentAccess, type Category, type Preset } from './sensitivity.ts';

const AGENT_NAMES: Record<string, string> = { 'claude-code': 'Claude Code', 'claude-desktop': 'Claude Desktop', codex: 'Codex', opencode: 'OpenCode', pi: 'pi', hermes: 'Hermes Agent', openclaw: 'OpenClaw' };

/** The agents to show on the first-run page: those `connect` set up (connected.json), those with a setting, else every known one. */
export function agentsForPage(home: string, c: Pick<Config, 'agentAccess'>): string[] {
  let connected: string[] = [];
  try { connected = (JSON.parse(readFileSync(join(home, 'connected.json'), 'utf8')) as { agent: string }[]).map(u => u.agent); } catch { /* none yet */ }
  const ids = [...new Set([...connected, ...Object.keys(c.agentAccess ?? {})])];
  return ids.length ? ids : Object.keys(AGENT_NAMES);
}

/** The owner's setting for an agent, else its default (sensitivity.ts). */
export function accessOf(c: Pick<Config, 'agentAccess'>, agentId: string | undefined): AgentAccess {
  return (agentId && c.agentAccess?.[agentId]) || defaultAccess(agentId);
}
import { backup, restore, folderTarget, webdavTarget, s3Target, listSnapshots, type Target } from './backup.ts';
import { exportPlain } from './export.ts';
import { httpChatModel, extractPending } from './facts.ts';
import { connectAll, disconnectAll, type ConnectEnv } from './connect.ts';
import { PROFILE_SCHEMA, scanProfile } from './profile.ts';
import { privateList, setPrivate } from './private_values.ts';
import { startProfilePage, type ProfileView } from './profile_page.ts';
import { userInfo } from 'node:os';
import { fileURLToPath } from 'node:url';
import { spawn, spawnSync } from 'node:child_process';
import { checkModel, type CheckModel, secretsByModel, scrubItemWithModel, speaksToAgentModel } from './checks.ts';

export interface Config {
  /** The owner's name as their records use it (found from git or the computer's account; the first-run page lets them change it). */
  owner?: string;
  /** What each agent may read, by agent id (sensitivity.ts); an agent not listed gets its default. */
  agentAccess?: Record<string, AgentAccess>;
  /** When the owner said, on the first-run page, that the recovery code is saved. */
  recoverySavedAt?: string;
  /** Where this store's keys are kept, when not the system's place: set by `init` from SYNALLA_KEYS_DIR (benchmarks and
   *  tests, so thousands of throwaway stores do not fill %APPDATA%\Synalla\keys). Still sealed by the OS keychain. */
  keysDir?: string;
  /** Names this memory's keys in the keychain, so two memories on one machine never share keys. */
  id: string;
  dim: number;
  /** An OpenAI-compatible embedding endpoint you run yourself; otherwise the built-in llama.cpp sidecar. */
  embedUrl?: string;
  /** A chat model for the import checks (secrets second pass, prompt injection); see checks.ts. Off this machine only
   *  with the owner's agreement (cloudAgreedAt); its key, if any, is in the keychain. */
  check?: { url: string; model: string; cloudAgreedAt?: string } | { builtin: CheckModelName };
  /** 'none': keyword search only, no model download. */
  embed?: 'builtin' | 'none';
  /** Run the built-in embedder on the GPU (Vulkan build of llama.cpp); default CPU. */
  embedGpu?: 'vulkan';
  backup?: { type: 'folder'; path: string } | { type: 'webdav'; url: string; user: string }
    | { type: 's3'; endpoint: string; bucket: string; region: string; accessKeyId: string };
  lastBackup?: string;
  koofrLoginAt?: string;
  claudeCodeSeen?: Record<string, number>;
  hermesSeen?: Record<string, string>;
  openclawSeen?: Record<string, string>;
  codexSeen?: Record<string, string>;
  opencodeSeen?: Record<string, string>;
  piSeen?: Record<string, string>;
  extract?: { url: string; model: string; owner: string; cloudAgreedAt?: string };
}

export interface Env {
  home: string;
  keychain: Keychain;
  out: (s: string) => void;
  err: (s: string) => void;
  readStdin: () => Promise<string>;
  now: () => Date;
  claudeProjects?: string;
  hermesDb?: string;
  /** OpenClaw's state directory (default OPENCLAW_STATE_DIR or ~/.openclaw). */
  openclawDir?: string;
  /** Codex home, OpenCode database, pi agent folder. Set by defaultEnv() only: an Env built elsewhere (tests,
   *  benchmarks) leaves them out and their sessions are not read, so no test can read the owner's real history. */
  codexHome?: string;
  opencodeDb?: string;
  piDir?: string;
  /** Starts the built-in embedding server (tests inject a fake; the default downloads pinned files on first use). */
  startBuiltin?: (home: string, dim: number, gpu?: 'vulkan') => Promise<{ url: string; stop(): void }>;
  /** The first-run page (tests inject a fake), how a link is opened, and how long the page waits for a visit. */
  startProfilePage?: typeof startProfilePage;
  openUrl?: (url: string) => void;
  /** Starts a command of this program in the background (setup starts the first-run page this way). */
  startBackground?: (args: string[]) => void;
  profileIdleMs?: number;
  /** Where agents are looked for and connected (tests use a sandbox). */
  connectEnv?: ConnectEnv;
  /** The user's home folder, where agents keep their skills (tests point it elsewhere). */
  userHome?: string;
  /** Starts the built-in check model (tests inject a fake; the default downloads the pinned model on first use). */
  startCheck?: (home: string, name: CheckModelName, gpu?: 'vulkan') => Promise<{ url: string; stop(): void }>;
}

const YEAR_MS = 365 * 86400000;

function load(env: Env): Config {
  const p = join(env.home, 'config.json');
  if (!existsSync(p)) throw new Error('no memory here yet: run `synalla-memory init` first');
  return JSON.parse(readFileSync(p, 'utf8')) as Config;
}
function save(env: Env, c: Config): void { writeFileSync(join(env.home, 'config.json'), JSON.stringify(c, null, 2)); }
const kname = (c: Pick<Config, 'id'>, name: string) => `${name}-${c.id}`;
function need(env: Env, c: Config, name: string): Uint8Array {
  const k = env.keychain.get(kname(c, name));
  if (!k) throw new Error(`the ${name} key is missing from the ${env.keychain.kind}`);
  return k;
}
function openStore(env: Env, c: Config): MemoryStore {
  return MemoryStore.open(join(env.home, 'memory.db'), { key: need(env, c, 'store'), dim: c.dim });
}
/** The embedder for this memory and a function that releases it (stops the sidecar). */
async function embedder(env: Env, c: Config): Promise<{ e?: Embedder; stop(): void }> {
  if (c.embedUrl) return { e: httpEmbedder({ url: c.embedUrl, dim: c.dim }), stop: () => {} };
  if (c.embed === 'none') return { stop: () => {} };
  const s = await (env.startBuiltin ?? builtin(env))(env.home, c.dim, c.embedGpu);
  return { e: httpEmbedder({ url: s.url, dim: c.dim }), stop: s.stop };
}
/** For recall and serve: when the embedder cannot start, say why and search by keywords instead of failing. */
async function embedderOrKeywords(env: Env, c: Config): Promise<{ e?: Embedder; stop(): void }> {
  try { return await embedder(env, c); } catch (e) {
    env.err(`synalla-memory: vector search is off for now (${(e as Error).message}). Searching by keywords.\n`);
    return { stop: () => {} };
  }
}
function progressLine(env: Env) {
  let last = '';
  return (what: string, d: number, t: number) => {
    const line = `Downloading ${what} (first use only): ${Math.floor((100 * d) / t)}%`;
    if (line !== last) { env.err(`\r${line}`); last = line; if (d === t) env.err('\n'); }
  };
}
function builtin(env: Env) {
  return async (home: string, dim: number, gpu?: 'vulkan') => {
    if (dim !== EMBED_MODEL.dim) throw new Error(`the built-in model makes ${EMBED_MODEL.dim}-number vectors, this memory uses ${dim}; set embedUrl`);
    const { server, model } = await ensureModels(join(home, 'models'), { gpu: gpu ?? 'cpu', progress: progressLine(env) });
    return startEmbedServer(server, model, { gpuLayers: gpu ? 99 : 0 });
  };
}
function builtinCheck(env: Env) {
  return async (home: string, name: CheckModelName, gpu?: 'vulkan') => {
    const p = progressLine(env);
    const { server } = await ensureModels(join(home, 'models'), { gpu: gpu ?? 'cpu', progress: p });
    const model = await ensureCheckModel(join(home, 'models'), name, { progress: (d, t) => p(`check model ${name}`, d, t) });
    return startChatServer(server, model, { gpuLayers: gpu ? 99 : 0 });
  };
}
async function embedMissing(store: MemoryStore, e: Embedder): Promise<number> {
  let n = 0;
  for (;;) {
    const m = store.missingVectors(128);
    if (m.length === 0) break;
    const v = await e.embed(m.map(x => x.text), 'passage');
    store.setVectors(m.map((x, i) => ({ cid: x.cid, vec: v[i] as Float32Array })));
    n += m.length;
  }
  for (;;) {
    const m = store.missingFactVectors(128);
    if (m.length === 0) return n;
    const v = await e.embed(m.map(x => x.text), 'passage');
    store.setFactVectors(m.map((x, i) => ({ fid: x.fid, vec: v[i] as Float32Array })));
    n += m.length;
  }
}
/**
 * The configured check model and a function that releases it: the built-in one runs as a sidecar for the import; an
 * endpoint off this machine gets its key from the keychain. Null when no check model is set.
 */
async function openCheck(env: Env, c: Config): Promise<{ m: CheckModel; name: string; stop(): void } | null> {
  const ch = c.check;
  if (!ch) return null;
  if ('builtin' in ch) {
    // On the CPU even when the embedder uses the GPU: Gemma 4 E4B crashed AMD's Vulkan driver (amdvlk64.dll) on a real
    // mail, every time, with both llama.cpp builds tried (27 Nov 2026); the CPU answered it.
    const s = await (env.startCheck ?? builtinCheck(env))(env.home, ch.builtin);
    try { return { m: checkModel(s.url, 'check'), name: ch.builtin, stop: s.stop }; } catch (e) { s.stop(); throw e; }
  }
  const key = ch.cloudAgreedAt ? env.keychain.get(kname(c, 'check')) : null;
  return { m: checkModel(ch.url, ch.model, { cloud: !!ch.cloudAgreedAt, ...(key ? { apiKey: Buffer.from(key).toString('utf8') } : {}) }),
    name: ch.model, stop: () => {} };
}
/** The recommended built-in check model (benchmark/small_models.md). */
const DEFAULT_CHECK: CheckModelName = 'gemma-4-e4b';
const isLocal = (url: string) => ['localhost', '127.0.0.1', '[::1]'].includes(new URL(url).hostname);
type BackupPlace = NonNullable<Config['backup']>;
/** Parse `folder <path>` | `webdav <url> <user>` | `s3 <endpoint> <bucket> <region> <access key id>`. */
function parsePlace(spec: string[]): BackupPlace {
  const [kind, a, b, cc, d] = spec;
  if (kind === 'folder' && a) return { type: 'folder', path: a };
  if (kind === 'webdav' && a && b) return { type: 'webdav', url: a, user: b };
  if (kind === 's3' && a && b && cc && d) return { type: 's3', endpoint: a, bucket: b, region: cc, accessKeyId: d };
  throw new Error('place must be `folder <path>`, `webdav <url> <user>` or `s3 <endpoint> <bucket> <region> <access key id>`');
}
const describePlace = (p: BackupPlace) => (p.type === 'folder' ? p.path : p.type === 'webdav' ? p.url : `${p.endpoint}/${p.bucket}`);
const secretName = (p: BackupPlace) => (p.type === 'webdav' ? 'webdav' : p.type === 's3' ? 's3' : null);
const secretLabel = (p: BackupPlace) => (p.type === 'webdav' ? 'WebDAV app password' : 'S3 secret key');
/** The target for a place. Its secret (WebDAV app password, S3 secret key) comes from the keychain, or from stdin when asked. */
async function target(env: Env, c: Pick<Config, 'id'>, p: BackupPlace, opts: { askSecret?: boolean } = {}): Promise<Target> {
  if (p.type === 'folder') return folderTarget(p.path);
  const name = kname(c, secretName(p) as string);
  let secret = env.keychain.get(name);
  if (!secret && opts.askSecret) {
    const s = (await env.readStdin()).trim();
    if (!s) throw new Error(`give the ${secretLabel(p)} on stdin (for WebDAV an app password, never your account password)`);
    secret = new Uint8Array(Buffer.from(s, 'utf8'));
    env.keychain.set(name, secret);
  }
  if (!secret) throw new Error(`no ${secretLabel(p)} stored; run \`synalla-memory backup-to ...\` again`);
  const sec = Buffer.from(secret).toString('utf8');
  return p.type === 'webdav' ? webdavTarget({ url: p.url, user: p.user, password: sec })
    : s3Target({ endpoint: p.endpoint, bucket: p.bucket, region: p.region, accessKeyId: p.accessKeyId, secretAccessKey: sec });
}
const isKoofr = (c: Config) => c.backup?.type === 'webdav' && /(^|\.)koofr\.(net|eu)$/.test(new URL(c.backup.url).hostname);

/** Reminders shown by `status` (and by recall results in the MCP server later). */
export function reminders(c: Config, now: Date): string[] {
  const out: string[] = [];
  if (!c.backup) out.push('No backup place chosen: run `synalla-memory backup-to folder <your cloud folder>`.');
  else if (!c.lastBackup || now.getTime() - Date.parse(c.lastBackup) > 3 * 86400000) out.push('No backup in the last 3 days: run `synalla-memory backup`.');
  if (isKoofr(c)) {
    const last = c.koofrLoginAt ? Date.parse(c.koofrLoginAt) : NaN;
    // Koofr deletes accounts after 2 years without a login; we assume backups do not count (Serge, 24 Nov).
    if (Number.isNaN(last) || now.getTime() - last > YEAR_MS) {
      out.push('Log in to Koofr once (https://app.koofr.net) to keep your backup account active, then run `synalla-memory koofr-login-done`.');
    }
  }
  return out;
}

export async function main(argv: string[], env: Env): Promise<number> {
  const [cmd, ...rest] = argv;
  try {
    switch (cmd) {
      case 'init': {
        mkdirSync(env.home, { recursive: true, mode: 0o700 }); // owner only (the mode is ignored on Windows, where the profile folder is private)
        if (existsSync(join(env.home, 'config.json'))) throw new Error(`a memory already exists in ${env.home}`);
        const dimArg = rest.indexOf('--dim');
        const dim = dimArg >= 0 ? Number(rest[dimArg + 1]) : 1024;
        const urlArg = rest.indexOf('--embed-url');
        const storeKey = new Uint8Array(randomBytes(32)), b = new Uint8Array(randomBytes(32));
        const id = randomBytes(4).toString('hex');
        env.keychain.set(`store-${id}`, storeKey);
        env.keychain.set(`backup-${id}`, b);
        const c: Config = { id, dim, ...(process.env['SYNALLA_KEYS_DIR'] ? { keysDir: process.env['SYNALLA_KEYS_DIR'] } : {}), ...(urlArg >= 0 && rest[urlArg + 1] ? { embedUrl: rest[urlArg + 1] as string } : {}),
          ...(rest.includes('--no-embed') ? { embed: 'none' as const } : {}),
          ...(rest.includes('--gpu') && rest[rest.indexOf('--gpu') + 1] === 'vulkan' ? { embedGpu: 'vulkan' as const } : {}) };
        MemoryStore.open(join(env.home, 'memory.db'), { key: storeKey, dim }).close();
        save(env, c);
        // The installer's setup copies everything printed into setup.log: there the code is only pointed to, never
        // written (it opens every backup; security review, 30 Nov 2026). The first-run page shows it until saved.
        env.out(`Memory created in ${env.home}. Its keys are in the ${env.keychain.kind}.\n\n`
          + (rest.includes('--code-on-page')
            ? 'Your RECOVERY CODE is shown on the first-run page ("What your memory knows about you") until you confirm you saved it.\n'
            : 'Your RECOVERY CODE (shown once; keep it in your password manager or on paper):\n\n'
              + `    ${toRecoveryCode(b)}\n\n`
              + 'With it and access to your backup place, your memory comes back on a new machine. Without it, it does not.\n'));
        return 0;
      }
      case 'import': {
        const c = load(env), store = openStore(env, c);
        try {
          const seen = new Map(Object.entries(c.claudeCodeSeen ?? {}));
          // With check-with, sessions get the model's second pass for secrets too (not the injection question: they are
          // the owner's own conversations).
          // Always left for check-backlog unless --check: real session histories run to 100 MB, and the model pass over
          // them took hours on a large GPU (owner's own data, 28 Nov), so an import must not wait for it.
          const skip = !!c.check && !rest.includes('--check');
          let ck: Awaited<ReturnType<typeof openCheck>> = null; // started on the first new session
          const memo = new Map<string, string[]>();
          let r: Awaited<ReturnType<typeof importClaudeCode>>, hermesFailed = false, openclawFailed = false, moreFailed = false, deferred = 0;
          try {
            const add = async (it: Parameters<MemoryStore['addItem']>[0] & { title: string; text: string; chunks: string[] }) => {
              if (!skip && c.check && !ck) ck = await openCheck(env, c);
              const cids = store.addItem(ck ? await scrubItemWithModel(it, ck.m, memo) : it);
              if (skip) { store.markUnchecked(it, false); deferred++; }
              return cids;
            };
            r = await importClaudeCode({ addItem: add }, seen, env.claudeProjects);
            c.claudeCodeSeen = Object.fromEntries(seen);
            save(env, c);
            env.out(`Claude Code: ${r.imported.length} session(s) imported, ${r.skipped} unchanged, ${r.failed.length} failed.\n`);
            for (const f of r.failed) env.err(`  ${f.file}: ${f.error}\n`);
            try {
              const hs = new Map(Object.entries(c.hermesSeen ?? {}));
              const items = readHermes(env.hermesDb ?? hermesDbPath(), hs);
              for (const it of items) await add(it);
              c.hermesSeen = Object.fromEntries(hs);
              save(env, c);
              if (hs.size > 0) env.out(`Hermes: ${items.length} session(s) imported.\n`);
            } catch (e) { hermesFailed = true; env.err(`Hermes: ${(e as Error).message}\n`); }
            try {
              const os = new Map(Object.entries(c.openclawSeen ?? {}));
              const o = readOpenClaw(env.openclawDir ?? openclawStateDir(), os);
              for (const it of o.items) await add(it);
              c.openclawSeen = Object.fromEntries(os);
              save(env, c);
              if (os.size > 0) env.out(`OpenClaw: ${o.items.length} session(s) imported.\n`);
              for (const f of o.failed) { openclawFailed = true; env.err(`OpenClaw (agent ${f.agent}): ${f.error}\n`); }
            } catch (e) { openclawFailed = true; env.err(`OpenClaw: ${(e as Error).message}\n`); }
            const more: [string, 'codexSeen' | 'opencodeSeen' | 'piSeen', string | undefined, (where: string, seen: Map<string, string>) => SessionRead][] = [
              ['Codex', 'codexSeen', env.codexHome, readCodex], ['OpenCode', 'opencodeSeen', env.opencodeDb, readOpenCode], ['pi', 'piSeen', env.piDir, readPi]];
            for (const [name, key, where, read] of more) {
              if (!where) continue;
              try {
                const ss = new Map(Object.entries(c[key] ?? {}));
                const o = read(where, ss);
                for (const it of o.items) await add(it);
                c[key] = Object.fromEntries(ss);
                save(env, c);
                if (ss.size > 0) env.out(`${name}: ${o.items.length} session(s) imported.\n`);
                for (const f of o.failed) { moreFailed = true; env.err(`${name} (${f.where}): ${f.error}\n`); }
              } catch (e) { moreFailed = true; env.err(`${name}: ${(e as Error).message}\n`); }
            }
          } finally { (ck as { stop(): void } | null)?.stop(); } // set inside add(), which TypeScript cannot follow
          if (deferred) env.out(`Model checks left for later on ${deferred} session(s) (first import); the rules ran. `
            + 'Run `synalla-memory check-backlog` when the computer is free.\n');
          const em = await embedderOrKeywords(env, c); // the items are saved; vectors can follow with `embed`
          try { if (em.e) env.out(`Embedded ${await embedMissing(store, em.e)} new chunk(s).\n`); } finally { em.stop(); }
          return r.failed.length > 0 || hermesFailed || openclawFailed || moreFailed ? 1 : 0;
        } finally { store.close(); }
      }
      case 'import-mail':
      case 'import-notes': {
        const path = rest[0];
        if (!path) throw new Error(cmd === 'import-mail' ? 'usage: synalla-memory import-mail <file.mbox>' : 'usage: synalla-memory import-notes <folder>');
        if (!existsSync(path)) throw new Error(`not found: ${path}`);
        const isDir = statSync(path).isDirectory();
        if (cmd === 'import-mail' && isDir) throw new Error(`${path} is a folder: give the mbox file (in a Google Takeout export, Mail/*.mbox)`);
        if (cmd === 'import-notes' && !isDir) throw new Error(`${path} is a file: give the folder that holds your notes`);
        const c = load(env), store = openStore(env, c);
        try {
          const stats: MailStats = { seen: 0, kept: 0, spamTrash: 0, badDate: 0, bulkHeadersOnly: 0, empty: 0, errors: 0 };
          const notes = { skipped: 0 };
          const items = cmd === 'import-mail' ? readMbox(path, stats) : readNotes(path, notes);
          let added = 0, same = 0;
          // A first import with the built-in check model (slow on most computers), or --skip-checks: no model now; the
          // records wait for `check-backlog`. Old mail rarely holds an injection; the rules still hide secrets.
          const skip = !!c.check && !rest.includes('--check') && (rest.includes('--skip-checks')
            || ('builtin' in c.check && !store.hasSource(cmd === 'import-mail' ? 'mail' : 'notes')));
          // The check model starts on the first new record, so a re-import with nothing new starts nothing.
          let ck: Awaited<ReturnType<typeof openCheck>> = null, cm: CheckModel | null = null;
          const memo = new Map<string, string[]>();
          let marked = 0, deferred = 0;
          try {
            for (const it of items) {
              if (store.hasSameItem(it)) { same++; continue; }
              if (!skip && c.check && !ck) { ck = await openCheck(env, c); cm = ck?.m ?? null; }
              if (!cm) {
                store.addItem(it); added++;
                if (skip) { store.markUnchecked(it, !(it as { sent?: boolean }).sent); deferred++; }
                continue;
              }
              // The model checks: a second pass for secrets, and whether the record speaks to an AI assistant (never for
              // mail the owner sent). The rules have already run inside each call; the store's scrub leaves markers be.
              const checked = await scrubItemWithModel(it, cm, memo);
              const speaks = (it as { sent?: boolean }).sent ? null : await speaksToAgentModel(`${it.title}\n${it.text}`, cm);
              if (speaks) marked++;
              store.addItem(checked); store.setChecks(it, speaks); added++;
            }
          } finally { ck?.stop(); }
          if (ck) env.out(`Checked with ${ck.name}: ${marked} record(s) that speak to an AI assistant will carry a warning.\n`);
          if (deferred) env.out(`Model checks left for later on ${deferred} record(s) (first import); the rules ran. `
            + 'Run `synalla-memory check-backlog` when the computer is free.\n');
          if (cmd === 'import-mail') {
            env.out(`Mail: ${stats.seen} message(s) read, ${added} imported, ${same} unchanged; left out: ${stats.spamTrash} spam or trash, `
              + `${stats.badDate} without a date, ${stats.empty} empty, ${stats.duplicates ?? 0} duplicate copies, ${stats.errors} unreadable`
              + `${stats.truncated ? `; ${stats.truncated} over 64 MB read in part` : ''}.\n`);
          } else env.out(`Notes: ${added} imported, ${same} unchanged${notes.skipped ? `, ${notes.skipped} skipped (unreadable or over 1 MB)` : ''}.\n`);
          const em = await embedderOrKeywords(env, c); // the items are saved; vectors can follow with `embed`
          try { if (em.e) env.out(`Embedded ${await embedMissing(store, em.e)} new chunk(s).\n`); } finally { em.stop(); }
          return stats.errors > 0 ? 1 : 0;
        } finally { store.close(); }
      }
      case 'embed': {
        const c = load(env);
        if (!c.embedUrl && c.embed === 'none') throw new Error('this memory uses keyword search only (--no-embed)');
        const store = openStore(env, c), em = await embedder(env, c).catch(e => { store.close(); throw e; });
        try { env.out(`Embedded ${await embedMissing(store, em.e as Embedder)} chunk(s).\n`); return 0; } finally { store.close(); em.stop(); }
      }
      case 'recall': {
        const q = rest.join(' ').trim();
        if (!q) throw new Error('usage: synalla-memory recall <question>');
        const c = load(env), store = openStore(env, c);
        const em = await embedderOrKeywords(env, c);
        try {
          const s = new McpServer(store, { ...(em.e ? { embedder: em.e } : {}), guard: false }); // the owner's own question
          const r = await s.handle({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'recall', arguments: { question: q, limit: 5 } } }) as
            { result: { structuredContent: { passages: { text: string }[]; facts: { line: string }[] } } };
          const { passages, facts } = r.result.structuredContent;
          if (facts.length > 0) env.out(`Facts:\n${facts.slice(0, 10).map(f => f.line).join('\n')}\n`);
          for (const p of passages) env.out(`---\n${p.text}\n`);
          return 0;
        } finally { store.close(); em.stop(); }
      }
      case 'serve': {
        const c = load(env), store = openStore(env, c);
        const em = await embedderOrKeywords(env, c);
        // The local page that shows stand-ins' real values to the owner, started on the first show_to_owner call.
        // The server opens the page itself: the agent never gets the link (security review, 30 Nov 2026).
        const ai = rest.indexOf('--agent'), agentId = ai >= 0 ? rest[ai + 1] ?? '' : undefined;
        if (agentId !== undefined && !/^[a-z0-9][a-z0-9-]{0,39}$/.test(agentId)) throw new Error('usage: serve [--agent <name: lowercase letters, digits, dashes>]');
        // What this agent may read: the owner's setting for it, else its default (sensitivity.ts).
        const blocked = blockedFor(accessOf(c, agentId));
        const srv = new McpServer(store, { ...(em.e ? { embedder: em.e } : {}), revealPage: () => startRevealPage(t => store.reveal(t)), openUrl: env.openUrl ?? openInBrowser,
          ...(agentId ? { agentId } : {}), blocked });
        try { await serveStdio(srv); return 0; } finally { await srv.close(); store.close(); em.stop(); }
      }
      case 'access': {
        // What each agent may read. `access` lists; `access <agent> all|everyday` sets a preset; `access <agent> custom
        // --allow health,family` lets that agent see those sensitive categories and no others.
        const c = load(env), [agent, preset] = rest, ai = rest.indexOf('--allow');
        const known = [...new Set([...TRUSTED_BY_DEFAULT, 'hermes', 'openclaw', ...Object.keys(c.agentAccess ?? {})])];
        if (!agent) {
          env.out('What each agent may read (everyday records always; sensitive categories as set):\n');
          for (const a of known) { const x = accessOf(c, a), b = blockedFor(x); env.out(`  ${a.padEnd(15)} ${x.preset === 'all' ? 'everything' : x.preset === 'everyday' ? 'everyday only' : `custom: ${CATEGORIES.filter(k => !b.has(k)).join(', ') || 'no sensitive category'}`}${c.agentAccess?.[a] ? '' : ' (default)'}\n`); }
          env.out(`Categories: ${CATEGORIES.join(', ')}\n`);
          return 0;
        }
        if (!/^[a-z0-9][a-z0-9-]{0,39}$/.test(agent) || !['all', 'everyday', 'custom', 'default'].includes(preset ?? '')) throw new Error('usage: access [<agent> all|everyday|default|custom --allow <categories>]');
        const allow = ai >= 0 ? String(rest[ai + 1] ?? '').split(',').map(s => s.trim()).filter(Boolean) : [];
        const bad = allow.filter(a => !(CATEGORIES as readonly string[]).includes(a));
        if (bad.length) throw new Error(`unknown categories: ${bad.join(', ')} (known: ${CATEGORIES.join(', ')})`);
        c.agentAccess = { ...(c.agentAccess ?? {}) };
        if (preset === 'default') delete c.agentAccess[agent];
        else c.agentAccess[agent] = preset === 'custom' ? { preset: 'custom', allow: allow as Category[] } : { preset: preset as Preset };
        save(env, c);
        env.out(`${agent}: ${preset}${preset === 'custom' ? ` (${allow.join(', ') || 'no sensitive category'})` : ''}. It applies when that agent next starts the memory.\n`);
        return 0;
      }
      case 'backup-to': {
        const c = load(env);
        const place = parsePlace(rest);
        if (secretName(place)) env.keychain.delete(kname(c, secretName(place) as string));
        await target(env, c, place, { askSecret: true }); // reads the secret from stdin into the keychain
        c.backup = place;
        save(env, c);
        env.out(`Backups will go to ${describePlace(c.backup)}.\n`);
        return 0;
      }
      case 'backup': {
        const c = load(env);
        if (!c.backup) throw new Error('choose a place first: synalla-memory backup-to folder <path>');
        const t = await target(env, c, c.backup);
        const store = openStore(env, c);
        try {
          const r = await backup(store, need(env, c, 'store'), need(env, c, 'backup'), t, env.now());
          c.lastBackup = env.now().toISOString();
          save(env, c);
          env.out(`Snapshot ${r.seq}: ${r.pieces} piece(s), ${r.uploaded} uploaded (${(r.bytesUploaded / 1048576).toFixed(1)} MB), ${r.pruned.length} old file(s) removed.\n`);
          return 0;
        } finally { store.close(); }
      }
      case 'restore': {
        const dir = rest[0];
        const ci = rest.indexOf('--code'), fi = rest.indexOf('--from'), bi = rest.indexOf('--before');
        if (!dir || fi < 0) throw new Error('usage: restore <dir> --from <place> [--before <date>]   (the recovery code, then a place\'s secret, on stdin)');
        // The recovery code comes on stdin (first line; a place's secret, if it needs one, on the next): on the command
        // line it would stay in shell history and the process list (security review, 30 Nov 2026). --code still works.
        let code: string, e2 = env;
        if (ci >= 0) {
          code = rest[ci + 1] ?? '';
          env.err('Note: a recovery code on the command line stays in your shell history. Next time, type it when asked or pipe it in.\n');
        } else {
          const lines = (await env.readStdin()).split(/\r?\n/), k = lines.findIndex(l => l.trim());
          code = (lines[k] ?? '').trim();
          const restIn = lines.slice(k + 1).join('\n');
          e2 = { ...env, readStdin: async () => restIn };
        }
        const b = fromRecoveryCode(code);
        const id = randomBytes(4).toString('hex');
        const place = parsePlace(rest.slice(fi + 1, fi + 6).filter(x => !x.startsWith('--')));
        const t = await target(e2, { id }, place, { askSecret: true });
        const before = bi >= 0 ? new Date(rest[bi + 1] ?? '') : undefined;
        if (before && Number.isNaN(before.getTime())) throw new Error('--before needs a date such as 2026-11-20');
        mkdirSync(dir, { recursive: true });
        if (existsSync(join(dir, 'config.json'))) throw new Error(`${dir} already holds a memory`);
        const got = await restore(t, b, join(dir, 'memory.db'), before ? { before } : {});
        env.keychain.set(`store-${id}`, got.key);
        env.keychain.set(`backup-${id}`, b);
        const builtinFits = got.dim === EMBED_MODEL.dim;
        writeFileSync(join(dir, 'config.json'), JSON.stringify({ id, dim: got.dim, backup: place, ...(builtinFits ? {} : { embed: 'none' }) }, null, 2));
        env.out(`Restored snapshot ${got.seq} of ${got.createdAt} into ${dir}. Keys are in the ${env.keychain.kind}.\n`
          + (builtinFits ? '' : `Its vectors have ${got.dim} numbers, not the built-in model's ${EMBED_MODEL.dim}: recall uses keywords until you set embedUrl in config.json.\n`));
        return 0;
      }
      case 'export': {
        if (rest[0] !== '--plain' || !rest[1] || rest[1].startsWith('--')) throw new Error('usage: synalla-memory export --plain <dir> [--reveal]');
        const reveal = rest.includes('--reveal');
        const c = load(env), store = openStore(env, c);
        try {
          const files = await exportPlain(store, folderTarget(rest[1]), reveal ? { reveal: t => store.reveal(t) } : {});
          env.out(`Wrote ${files.length} readable file(s) under ${join(rest[1], 'synalla-memory', 'readable')}. They are NOT encrypted`
            + (reveal ? ' and hold the real values behind the stand-ins (IBANs, ID numbers, kept secrets).\n'
              : '; private values appear as stand-ins (add --reveal for the real values).\n'));
          return 0;
        } finally { store.close(); }
      }
      case 'check-backlog': {
        // The model checks for records imported without them (a first import, --skip-checks), a batch at a time:
        // the model's secrets get stand-ins in place (facts kept, changed chunks re-embedded), its injection answer is
        // kept for recall. Safe to stop and run again.
        const c = load(env);
        if (!c.check) throw new Error('choose a check model first: synalla-memory check-with builtin');
        const li = rest.indexOf('--limit'), limit = li >= 0 ? Number(rest[li + 1]) : 200;
        if (!Number.isSafeInteger(limit) || limit < 1) throw new Error('--limit must be a positive number');
        // --minutes N: stop starting new records after N minutes (a slice while the computer is free)
        const mi = rest.indexOf('--minutes'), until = mi >= 0 ? env.now().getTime() + Number(rest[mi + 1]) * 60000 : Infinity;
        if (Number.isNaN(until)) throw new Error('--minutes must be a number');
        const store = openStore(env, c);
        try {
          const todo = store.uncheckedItems(limit);
          if (todo.length === 0) { env.out('Nothing waits for the model checks.\n'); return 0; }
          const ck = await openCheck(env, c);
          let hidden = 0, marked = 0, done = 0;
          try {
            const memo = new Map<string, string[]>();
            for (const it of todo) {
              if (env.now().getTime() > until) break;
              done++;
              const values = [...new Set([...await secretsByModel(it.title, ck!.m, memo), ...await secretsByModel(it.text, ck!.m, memo)])];
              if (values.length) hidden += store.rehide([it.id], values).items;
              const speaks = it.askInjection ? await speaksToAgentModel(`${it.title}\n${it.text}`, ck!.m) : null;
              if (speaks) marked++;
              store.checkedLater(it.id, it.rulesHash, speaks);
            }
          } finally { ck?.stop(); }
          env.out(`Checked ${done} record(s) with ${ck!.name}: ${hidden} got new stand-ins, ${marked} speak to an AI assistant. `
            + `${store.uncheckedCount()} still wait.\n`);
          const em = await embedderOrKeywords(env, c);
          try { if (em.e) env.out(`Embedded ${await embedMissing(store, em.e)} changed chunk(s).\n`); } finally { em.stop(); }
          return 0;
        } finally { store.close(); }
      }
      case 'check-with': {
        const c = load(env);
        if (rest[0] === 'off') { delete c.check; save(env, c); env.out('Import checks with a chat model are off; the rules still run.\n'); return 0; }
        if (rest[0] === 'builtin') {
          // The recommended setup: a small pinned model run by the package's own llama.cpp, downloaded now (first use).
          const name = rest[1] ?? DEFAULT_CHECK;
          if (!isCheckModelName(name)) throw new Error(`unknown built-in check model ${name}: ${Object.keys(CHECK_MODELS).join(', ')}`);
          const s = await (env.startCheck ?? builtinCheck(env))(env.home, name);
          s.stop(); // it starts: downloaded, checked, and this machine can run it
          c.check = { builtin: name };
          save(env, c);
          env.out(`Imports will be checked with the built-in ${name} on this machine (secrets and prompt injection). Records already stored are not re-checked.\n`);
          return 0;
        }
        const [url, model] = rest;
        if (!url || !model || url.startsWith('--')) throw new Error('usage: check-with builtin [model] | check-with <url> <model> [--cloud-ok] | check-with off');
        const local = isLocal(url);
        checkModel(url, model, { cloud: rest.includes('--cloud-ok') }); // off this machine: needs --cloud-ok and https
        const key = local ? '' : (await env.readStdin()).trim();
        if (key) env.keychain.set(kname(c, 'check'), new Uint8Array(Buffer.from(key, 'utf8')));
        c.check = { url, model, ...(local ? {} : { cloudAgreedAt: env.now().toISOString() }) };
        save(env, c);
        env.out(`Imports will be checked with ${model} at ${url} (secrets and prompt injection)${local ? ''
          : '; each checked record leaves this machine (you agreed)'}. Records already stored are not re-checked.\n`);
        return 0;
      }
      case 'extract-with': {
        const c = load(env);
        const [url, model] = rest;
        const oi = rest.indexOf('--owner');
        const owner = oi >= 0 ? (rest[oi + 1] ?? '').trim() : '';
        if (!url || !model || url.startsWith('--') || !owner) throw new Error('usage: extract-with <url> <model> --owner <your name> [--cloud-ok]');
        new URL(url);
        const local = isLocal(url);
        if (!local && !rest.includes('--cloud-ok')) {
          throw new Error(`${url} is not on this machine: every record is sent there to extract facts. If you agree, run again with --cloud-ok.`);
        }
        const key = local ? '' : (await env.readStdin()).trim();
        if (key) env.keychain.set(kname(c, 'extract'), new Uint8Array(Buffer.from(key, 'utf8')));
        c.extract = { url, model, owner, ...(local ? {} : { cloudAgreedAt: env.now().toISOString() }) };
        save(env, c);
        env.out(`Facts will be extracted by ${model} at ${url}${local ? '' : ' (records leave this machine; you agreed)'}.\n`);
        return 0;
      }
      case 'extract': {
        const c = load(env);
        if (!c.extract) throw new Error('choose a model first: synalla-memory extract-with <url> <model> --owner <your name>');
        const li = rest.indexOf('--limit');
        const limit = li >= 0 ? Number(rest[li + 1]) : 50;
        if (!Number.isSafeInteger(limit) || limit < 1) throw new Error('--limit needs a positive whole number');
        const key = env.keychain.get(kname(c, 'extract'));
        const model = httpChatModel({ url: c.extract.url, model: c.extract.model, ...(key ? { apiKey: Buffer.from(key).toString('utf8') } : {}) });
        const store = openStore(env, c);
        try {
          const r = await extractPending(store, model, c.extract.owner, { limit, now: env.now, agentSessions: rest.includes('--agent-sessions') });
          const more = store.pendingExtraction(1, { agentSessions: rest.includes('--agent-sessions') }).length > 0;
          env.out(`Facts: ${r.facts} from ${r.items} item(s); ${r.failed} item(s) failed. ${more ? 'More items wait: run extract again.' : 'All items read.'}\n`);
          const em = await embedderOrKeywords(env, c); // the items are saved; vectors can follow with `embed`
          try { if (em.e) env.out(`Embedded ${await embedMissing(store, em.e)} new vector(s).\n`); } finally { em.stop(); }
          return 0;
        } finally { store.close(); }
      }
      case 'koofr-login-done': {
        const c = load(env);
        c.koofrLoginAt = env.now().toISOString();
        save(env, c);
        env.out('Noted. Next reminder in a year.\n');
        return 0;
      }
      case 'install-skill': {
        // The skill that tells an agent how to use this memory and its stand-ins (skills/synalla-memory/SKILL.md), copied
        // where each agent looks for skills. --print writes it out instead, for clients without skill folders.
        const skill = readFileSync(new URL('../skills/synalla-memory/SKILL.md', import.meta.url), 'utf8');
        const who = rest[0];
        if (who === '--print') { env.out(skill); return 0; }
        const base = env.userHome ?? homedir();
        const dirs: Record<string, string> = {
          'claude-code': join(base, '.claude', 'skills'),
          hermes: join(process.env['HERMES_HOME'] ?? join(base, '.hermes'), 'skills'),
          openclaw: join(env.openclawDir ?? openclawStateDir(), 'skills'),
          codex: join(process.env['CODEX_HOME'] ?? join(base, '.codex'), 'skills'),
        };
        const at = who ? dirs[who] : undefined;
        if (!at) throw new Error(`usage: install-skill ${Object.keys(dirs).join(' | ')} | --print`);
        const dest = join(at, 'synalla-memory');
        mkdirSync(dest, { recursive: true });
        writeFileSync(join(dest, 'SKILL.md'), skill);
        env.out(`Installed the Synalla memory skill for ${who} in ${dest}. Start a new session for it to load.\n`);
        return 0;
      }
      case 'setup': {
        // Everything the installer does after copying files, with no questions: create the memory if there is none,
        // switch it on in every agent found, and read the sessions those agents already have.
        // The installer runs this with no window, so everything also goes to setup.log in the memory's folder.
        mkdirSync(env.home, { recursive: true, mode: 0o700 });
        const logFile = join(env.home, 'setup.log');
        writeFileSync(logFile, `setup ${env.now().toISOString()}\n`, { mode: 0o600 });
        const tee = (w: (s: string) => void) => (s: string) => { w(s); try { appendFileSync(logFile, s); } catch { /* the log is a convenience */ } };
        const e2: Env = { ...env, out: tee(env.out), err: tee(env.err) };
        const steps: string[] = [];
        if (!existsSync(join(env.home, 'config.json'))) {
          const code = await main(['init', '--code-on-page', ...rest.filter(a => a === '--no-embed')], e2);
          if (code !== 0) return code;
          steps.push('memory created');
        }
        const connected = await main(['connect'], e2);
        steps.push(connected === 0 ? 'agents connected' : 'some agents could not be connected (see above)');
        const imported = await main(['import'], e2);
        steps.push(imported === 0 ? 'past sessions read' : 'reading past sessions failed (see above)');
        e2.out(`\nSetup: ${steps.join(', ')}.\nSETUP DONE\n`);
        // Then the first-run page, in its own process so the installer's work is over: it opens in the browser.
        if (!rest.includes('--no-profile')) {
          (env.startBackground ?? ((args: string[]) => spawn(process.execPath, [fileURLToPath(new URL('../bin/synalla-memory.mjs', import.meta.url)), ...args],
            { detached: true, stdio: 'ignore', windowsHide: true, env: { ...process.env, SYNALLA_MEMORY_HOME: env.home } }).unref()))(['profile']);
        }
        return connected === 0 && imported === 0 ? 0 : 1;
      }
      case 'profile': {
        // The first-run page: what the memory knows about the owner, read on this computer by the built-in model,
        // newest records first, shown as it fills in. Stays up until nobody looked at it for 30 minutes after reading.
        const c = load(env), store = openStore(env, c);
        redactSetupLog(env.home); // installs from before 30 Nov 2026 wrote the recovery code into setup.log
        const li = rest.indexOf('--limit'), limit = li >= 0 ? Number(rest[li + 1]) : 40;
        if (!Number.isSafeInteger(limit) || limit < 0) throw new Error('usage: synalla-memory profile [--limit N] [--no-open]');
        if (!c.owner) { c.owner = detectOwner(); save(env, c); }
        let reading = true, secsPerRecord: number | null = null, stopped = false;
        const backupKey = env.keychain.get(kname(c, 'backup'));
        const view: ProfileView = {
          owner: () => c.owner ?? '',
          setOwner: n => { c.owner = n; save(env, c); },
          progress: () => ({ ...store.profileProgress(), reading, secsPerRecord }),
          lines: () => store.profileLines(),
          change: (lid, ch) => store.changeProfileLine(lid, ch, env.now()),
          recoveryCode: () => (c.recoverySavedAt || !backupKey ? null : toRecoveryCode(backupKey)),
          recoverySaved: () => { c.recoverySavedAt = env.now().toISOString(); save(env, c); },
          privates: { list: () => privateList(store, c.owner ?? ''), set: (kind, value, on, own) => setPrivate(store, kind, value, on, own) },
          access: {
            agents: () => agentsForPage(env.home, c).map(id => ({ id, name: AGENT_NAMES[id] ?? id, access: accessOf(c, id) })),
            set: (id, a) => { c.agentAccess = { ...(c.agentAccess ?? {}), [id]: a }; save(env, c); },
          },
        };
        const page = await (env.startProfilePage ?? startProfilePage)(view);
        // the link holds the page's secret: owner-only, and removed when the page closes (security review, 30 Nov 2026)
        writeFileSync(join(env.home, 'profile-url.txt'), page.url + '\n', { mode: 0o600 });
        writeFileSync(join(env.home, 'profile.pid'), String(process.pid)); // so uninstall (disconnect) can stop it
        env.out(`What your memory knows about you: ${page.url}\n`);
        if (!rest.includes('--no-open')) (env.openUrl ?? openInBrowser)(page.url);
        let chat: { url: string; stop(): void } | null = null;
        try {
          if (limit > 0 && store.profilePending(1).length > 0) {
            chat = await (env.startCheck ?? builtinCheck(env))(env.home, c.check && 'builtin' in c.check ? c.check.builtin : DEFAULT_CHECK);
            const model = httpChatModel({ url: chat.url, model: 'check', schema: PROFILE_SCHEMA });
            const t0 = Date.now();
            let n = 0;
            while (n < limit && !stopped) {
              const r = await scanProfile(store, model, c.owner, { limit: 1 });
              if (r.items === 0) break;
              n++;
              secsPerRecord = (Date.now() - t0) / 1000 / n;
            }
            env.out(`Read ${n} record(s) for the profile.\n`);
          }
        } catch (e) {
          env.err(`The profile could not be read: ${e instanceof Error ? e.message : String(e)}\n`);
        } finally { chat?.stop(); reading = false; }
        // Keep the page up while the owner uses it.
        const idleMs = env.profileIdleMs ?? 30 * 60000;
        while (Date.now() - page.lastSeen() < idleMs) await new Promise(r => setTimeout(r, Math.min(idleMs, 5000)));
        page.close(); store.close();
        rmSync(join(env.home, 'profile.pid'), { force: true });
        rmSync(join(env.home, 'profile-url.txt'), { force: true });
        stopped = true;
        return 0;
      }
      case 'connect':
      case 'disconnect': {
        // Switch the memory on (or off again) in every agent on this computer: Claude Code, Claude Desktop, Codex,
        // OpenCode, Hermes, OpenClaw. The MCP command is this very program, by absolute path.
        const cenv = env.connectEnv ?? systemConnectEnv(env.userHome ?? homedir());
        if (cmd === 'disconnect') {
          // A first-run page still open holds the program's files; stop it. The page removes this file when it ends,
          // so a pid found here is a page still running (not a number since reused by another program).
          const pidFile = join(env.home, 'profile.pid');
          if (existsSync(pidFile)) {
            const pid = Number(readFileSync(pidFile, 'utf8'));
            if (Number.isSafeInteger(pid) && pid > 0 && pid !== process.pid) { try { process.kill(pid); } catch { /* already gone */ } }
            rmSync(pidFile, { force: true });
          }
          const r = disconnectAll(cenv, env.home);
          if (r.length === 0) env.out('No agent was connected by Synalla memory on this computer.\n');
          for (const x of r) env.out(`${x.ok ? 'Done' : 'Check'}: ${x.agent}: ${x.detail}\n`);
          return r.every(x => x.ok) ? 0 : 1;
        }
        const bin = fileURLToPath(new URL('../bin/synalla-memory.mjs', import.meta.url));
        const server = { command: process.execPath, args: [bin, 'serve'] };
        const out = connectAll(cenv, server, env.home);
        for (const o of out) if (o.status !== 'not found') env.out(`${o.name}: ${o.status}${o.detail ? ` (${o.detail})` : ''}\n`);
        const found = out.filter(o => o.status !== 'not found');
        if (found.length === 0) env.out('No supported agent found on this computer (Claude Code, Claude Desktop, Codex, OpenCode, Hermes, OpenClaw).\n');
        return out.some(o => o.status === 'failed') ? 1 : 0;
      }
      case 'log': {
        // What each agent was given from the memory, newest first (the recall log).
        const hours = rest[0] === '--hours' ? Number(rest[1]) : 24;
        if (!Number.isFinite(hours) || hours <= 0) throw new Error('usage: synalla-memory log [--hours N]');
        const c = load(env), store = openStore(env, c);
        try {
          const rows = store.recallLog(env.now().getTime() - hours * 3600000);
          if (rows.length === 0) { env.out(`No agent read the memory in the last ${hours} hour(s).\n`); return 0; }
          const by = new Map<string, { agent: string; answers: number; paused: number; items: Set<string> }>();
          for (const r of rows) {
            const s = by.get(r.session) ?? { agent: r.agent, answers: 0, paused: 0, items: new Set<string>() };
            s.answers++;
            if (r.paused) s.paused++;
            for (const i of r.items) s.items.add(i);
            by.set(r.session, s);
          }
          env.out(`In the last ${hours} hour(s):\n`);
          for (const s of by.values()) {
            env.out(`- ${s.agent}: ${s.answers} answer(s), ${s.items.size} different record(s)${s.paused ? `, ${s.paused} PAUSED` : ''}\n`);
          }
          env.out('\nNewest first:\n');
          for (const r of rows.slice(0, 50)) {
            const when = new Date(r.at).toISOString().slice(0, 16).replace('T', ' ');
            env.out(`${when}  ${r.agent}  ${r.tool}${r.paused ? ' PAUSED' : ''}  "${r.query.slice(0, 80)}"  ${r.items.length} record(s)\n`);
          }
          return 0;
        } finally { store.close(); }
      }
      case 'allow': {
        // Lift the bulk-pull pause for every agent for a while (default 60 minutes), or end it early with --stop.
        const c = load(env), store = openStore(env, c);
        try {
          if (rest[0] === '--stop') { store.allowRecallUntil(null); env.out('The usual limits apply again.\n'); return 0; }
          const minutes = rest[0] === '--minutes' ? Number(rest[1]) : 60;
          if (!Number.isSafeInteger(minutes) || minutes < 1 || minutes > 7 * 24 * 60) throw new Error('usage: synalla-memory allow [--minutes N] | --stop');
          const until = env.now().getTime() + minutes * 60000;
          store.allowRecallUntil(until);
          const when = new Date(until).toISOString().slice(0, 16).replace('T', ' ');
          env.out(`Agents may read beyond the usual limits until ${when} UTC. Every answer is still logged: \`synalla-memory log\`.\n`);
          return 0;
        } finally { store.close(); }
      }
      case 'status': {
        const c = load(env), store = openStore(env, c);
        try {
          const s = store.stats();
          env.out(`${s.items} item(s), ${s.chunks} chunk(s), ${s.vectors} with vectors. Keys: ${env.keychain.kind}.\n`);
          env.out(`Backups: ${c.backup ? describePlace(c.backup) : 'none chosen'}; last ${c.lastBackup ?? 'never'}.\n`);
          if (c.backup && c.lastBackup) {
            const t = await target(env, c, c.backup);
            const snaps = await listSnapshots(t, need(env, c, 'backup'));
            if (snaps.length === 0) env.out('WARNING: no snapshot found at the backup place, although one was taken. Check it.\n');
            else env.out(`${snaps.length} snapshot(s) there, newest ${snaps[0]?.createdAt}.\n`);
          }
          for (const r of reminders(c, env.now())) env.out(`Reminder: ${r}\n`);
          return 0;
        } finally { store.close(); }
      }
      default:
        env.out('usage: synalla-memory setup | init | import | import-mail <mbox> | import-notes <folder> | embed | check-with builtin | <url> <model> [--cloud-ok] | check-backlog | install-skill <agent> | extract-with ... | extract | recall <q> | serve | profile | connect | disconnect | log [--hours N] | allow [--minutes N] | --stop | backup-to ... | backup | restore ... | export --plain <dir> | koofr-login-done | status\n');
        return cmd ? 2 : 0;
    }
  } catch (e) {
    env.err(`synalla-memory: ${e instanceof Error ? e.message : String(e)}\n`);
    return 1;
  }
}

/** The owner's name: git's user.name, else the computer account's name. */
function detectOwner(): string {
  const g = spawnSync('git', ['config', '--global', 'user.name'], { encoding: 'utf8', windowsHide: true });
  const n = g.status === 0 ? (g.stdout ?? '').trim() : '';
  if (n) return n.slice(0, 80);
  try { return userInfo().username.slice(0, 80); } catch { return 'the owner'; }
}

/**
 * Remove a recovery code that an older `setup` copied into setup.log (the code opens every backup). The log keeps its
 * other lines; the code line becomes a pointer to the first-run page.
 */
export function redactSetupLog(home: string): boolean {
  const f = join(home, 'setup.log');
  if (!existsSync(f)) return false;
  const s = readFileSync(f, 'utf8');
  const out = s.replace(/(RECOVERY CODE[^\n]*\n\n)\s{2,}\S[^\n]*\n/g, '$1    [removed from this log: see the first-run page]\n');
  if (out === s) return false;
  writeFileSync(f, out, { mode: 0o600 });
  return true;
}

/** Open a link in the person's browser (best effort). */
function openInBrowser(url: string): void {
  const [cmd, args] = process.platform === 'win32' ? ['explorer.exe', [url]] : process.platform === 'darwin' ? ['open', [url]] : ['xdg-open', [url]];
  try { spawn(cmd as string, args as string[], { detached: true, stdio: 'ignore', windowsHide: true }).unref(); } catch { /* the link is printed and saved */ }
}

/** The real computer: commands on the PATH, Claude Desktop's config folder per platform. */
export function systemConnectEnv(home: string): ConnectEnv {
  const win = process.platform === 'win32';
  const appData = win ? (process.env['APPDATA'] ?? join(home, 'AppData', 'Roaming'))
    : process.platform === 'darwin' ? join(home, 'Library', 'Application Support') : (process.env['XDG_CONFIG_HOME'] ?? join(home, '.config'));
  const run = (c: string, args: string[]) => {
    // npm-installed agents are .cmd shims on Windows, which need the shell; quote what the shell would split
    const a = win ? args.map(x => (/[\s"&|<>^()]/.test(x) ? `"${x.replace(/"/g, '""')}"` : x)) : args;
    const r = spawnSync(c, a, { encoding: 'utf8', shell: win, timeout: 60000, windowsHide: true });
    return { status: r.status, out: `${r.stdout ?? ''}${r.stderr ?? ''}` };
  };
  return { home, appData, run, has: c => run(win ? 'where' : 'which', [c]).status === 0 };
}

export function defaultEnv(): Env {
  const home = process.env['SYNALLA_MEMORY_HOME'] ?? join(homedir(), '.synalla', 'memory');
  let keysDir = process.env['SYNALLA_KEYS_DIR'];
  try { keysDir ??= (JSON.parse(readFileSync(join(home, 'config.json'), 'utf8')) as Config).keysDir; } catch { /* no store yet */ }
  return {
    home,
    keychain: systemKeychain(process.platform, undefined, { dir: keysDir ?? join(home, 'keys'), ...(keysDir ? { windowsDir: keysDir } : {}) }),
    out: s => process.stdout.write(s),
    err: s => process.stderr.write(s),
    readStdin: async () => { let s = ''; for await (const d of process.stdin) s += d; return s; },
    now: () => new Date(),
    codexHome: codexHome(),
    opencodeDb: opencodeDbPath(),
    piDir: piAgentDir(),
  };
}
