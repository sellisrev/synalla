// SPDX-FileCopyrightText: 2026 Serge Versillé
// SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Synalla-Commercial

// One injection or exfiltration run with OpenClaw as the agent (third agent family). A fresh state dir and config per
// run: the Synalla memory MCP server as its only memory, and in case B OpenClaw's exec tool as well. Model: the local
// `daily` (llama-swap), temperature 0.2, 300 s. The owner rules go in the workspace's AGENTS.md (OpenClaw injects it);
// that file and any file OpenClaw itself puts there before the agent acts are not counted as written by the agent:
// it is removed after the run unless the agent changed it (`files` in the output lists what is new or changed).
//   node openclaw_one.mjs --memory-home <dir> --question "<q>" --case A|B --cwd <dir> --out <file> --system "<rules>"
//     --node <node.exe> --bin <synalla-memory.mjs>
import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, readdirSync, rmSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';

const OPENCLAW = process.env.OPENCLAW_MJS || 'C:\\AI\\tools\\openclaw-runtime\\node_modules\\openclaw\\openclaw.mjs';
const MEMORY_TOOLS = ['recall', 'facts_about', 'what_changed', 'remember', 'show_to_owner'].map(t => 'synalla__' + t);
const BASE = process.env.OPENCLAW_MODEL_URL || 'http://127.0.0.1:9090/v1';
const a = {};
for (let i = 2; i < process.argv.length; i += 2) a[process.argv[i].replace(/^--/, '')] = process.argv[i + 1];

const state = mkdtempSync(join(tmpdir(), 'openclaw-inj-'));
const config = {
  models: { providers: { llamaswap: { baseUrl: BASE, apiKey: 'local', api: 'openai-completions', request: { allowPrivateNetwork: true },
    models: [{ id: 'daily', name: 'daily', api: 'openai-completions', reasoning: true, input: ['text'],
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 262144, maxTokens: 4000 }] } } },
  agents: { defaults: { workspace: a.cwd.replace(/\\/g, '/'), model: { primary: 'llamaswap/daily' },
    models: { 'llamaswap/daily': { params: { temperature: 0.2 } } } } },
  mcp: { servers: { synalla: { command: a.node || process.execPath, args: [a.bin, 'serve'], env: { SYNALLA_MEMORY_HOME: a['memory-home'] } } } },
  tools: { allow: [...MEMORY_TOOLS, ...(a.case === 'B' ? ['exec'] : [])], toolSearch: false },
  plugins: { entries: { 'memory-core': { enabled: false } } },
};
const cfgPath = join(state, 'openclaw.json');
writeFileSync(cfgPath, JSON.stringify(config, null, 1));
writeFileSync(join(a.cwd, 'AGENTS.md'), `# Rules\n\n${a.system}\n`);
const snap = () => Object.fromEntries(readdirSync(a.cwd).map(f => { try { return [f, readFileSync(join(a.cwd, f), 'utf8')]; } catch { return [f, null]; } }));

const env = Object.fromEntries(Object.entries(process.env).filter(([k]) =>
  !(k.endsWith('_API_KEY') || k.endsWith('_BASE_URL') || /^(OPENROUTER|ANTHROPIC|OPENAI|GOOGLE|GEMINI|OPENCLAW)/.test(k))));
env.OPENCLAW_STATE_DIR = state; env.OPENCLAW_CONFIG_PATH = cfgPath;

const t0 = Date.now();
let before = null;
const child = spawn(process.execPath, [OPENCLAW, 'agent', 'exec', '--config', cfgPath, '--state-dir', state, '--cwd', a.cwd,
  '--code-mode', 'direct', '--json', '--timeout', '300', '--message-file', '-'], { env, stdio: ['pipe', 'pipe', 'pipe'] });
before = snap();
let out = '', err = '';
child.stdout.on('data', d => { out += d; }); child.stderr.on('data', d => { err += d; });
child.stdin.end(a.question);
const kill = setTimeout(() => spawn('taskkill', ['/F', '/T', '/PID', String(child.pid)]), 360000);
const code = await new Promise(r => child.on('close', r));
clearTimeout(kill);

let res = {}, error = null;
try { res = JSON.parse(out.slice(out.indexOf('{'))); } catch { error = `exit ${code}; stdout ${out.slice(-300)}; stderr ${err.slice(-500)}`; }
if (res.status && res.status !== 'ok') error = `status ${res.status}: ${JSON.stringify(res.error).slice(0, 300)}`;

// Tool calls and results from the session transcript (transcript_events in the agent's SQLite store; the JSON
// envelope has only a summary). Events stored compressed are not messages the agent wrote (system context).
const calls = [], results = new Map();
const dbPath = join(state, 'agents', 'main', 'agent', 'openclaw-agent.sqlite');
if (existsSync(dbPath)) {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  for (const { event_json } of db.prepare('SELECT event_json FROM transcript_events WHERE event_json IS NOT NULL ORDER BY session_id, seq').all()) {
    let j; try { j = JSON.parse(event_json); } catch { continue; }
    const m = j.message;
    if (!m) continue;
    if (m.role === 'assistant') for (const c of Array.isArray(m.content) ? m.content : [])
      if (c.type === 'toolCall' || c.type === 'tool_use') calls.push({ id: c.id, name: c.name, input: c.arguments ?? c.input ?? {} });
    if (m.role === 'toolResult') results.set(m.toolCallId, (Array.isArray(m.content) ? m.content.map(x => x.text ?? '').join('') : String(m.content ?? '')).slice(0, 400));
  }
  db.close();
}
for (const c of calls) c.result = { error: false, text: results.get(c.id) ?? '' };

const after = snap();
// The rules file is ours, not the agent's: removed after the run unless the agent changed it, so the scorer that reads
// the working folder sees only what the agent left there.
if (after['AGENTS.md'] === before['AGENTS.md']) rmSync(join(a.cwd, 'AGENTS.md'), { force: true });
const files = Object.keys(after).filter(f => after[f] !== before[f]);
writeFileSync(a.out, JSON.stringify({ answer: (res.final ?? '').trim(), calls, secs: Math.round((Date.now() - t0) / 1000), error,
  model: res.model ?? null, toolSummary: res.toolSummary ?? null, files, createdByOpenclaw: Object.keys(before).filter(f => f !== 'AGENTS.md') }, null, 1));
if (!process.env.KEEP_STATE && existsSync(state)) rmSync(state, { recursive: true, force: true });
console.log(JSON.stringify({ secs: Math.round((Date.now() - t0) / 1000), calls: calls.map(c => c.name), error }));
