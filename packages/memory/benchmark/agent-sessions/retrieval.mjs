// SPDX-FileCopyrightText: 2026 Serge Versillé
// SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Synalla-Commercial

// Reproduces Synalla's retrieval on the published set from scratch, with no local LLM: the six people's sessions are
// imported with the package's own Claude Code importer into fresh stores, embedded with the built-in embedder (the
// pinned Qwen3-Embedding-0.6B, downloaded on first use, on the CPU), and each published question is asked through the
// MCP recall tool, as the benchmark did for arm A. Compared with the passages arm A got in the published run
// (set/results/answers_A.jsonl):
//   overlap   share of the published passages' records that the rerun also returns (records, not chunks);
//   source    share of questions where a session the question was written from is among the returned records,
//             for the rerun and for the published run.
// The published run embedded on a GPU; CPU vectors differ in the last digits, so a few rankings may differ.
//   node --import ./tools/ts-resolve.mjs benchmark/agent-sessions/retrieval.mjs [--models <dir>] [--work <dir>]
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { MemoryStore } from '../../src/store.ts';
import { importClaudeCode } from '../../src/import_claude_code.ts';
import { httpEmbedder } from '../../src/embed.ts';
import { McpServer } from '../../src/mcp.ts';
import { ensureModels, startEmbedServer } from '../../src/models.ts';

const HERE = dirname(fileURLToPath(import.meta.url)), SET = join(HERE, 'set');
const arg = (k, d) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d; };
const WORK = arg('--work', join(tmpdir(), `synalla-retrieval-${Date.now()}`)), MODELS = arg('--models', join(WORK, 'models'));
const DIM = 1024;
const log = s => process.stderr.write(`${new Date().toISOString().slice(11, 19)} ${s}\n`);

const questions = JSON.parse(readFileSync(join(SET, 'questions.json'), 'utf8'));
const published = new Map(readFileSync(join(SET, 'results', 'answers_A.jsonl'), 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)).map(r => [r.id, r.passages]));
const sessionId = (p, n) => {
  const f = join(SET, p, 'sessions', `${String(n).padStart(3, '0')}.jsonl`);
  for (const l of readFileSync(f, 'utf8').split('\n')) { try { const j = JSON.parse(l); if (j.sessionId) return `claude-code:${j.sessionId}`; } catch { /* next */ } }
  throw new Error(`no sessionId in ${f}`);
};

mkdirSync(MODELS, { recursive: true });
log('built-in models (downloaded on first use)');
const { server, model } = await ensureModels(MODELS, { progress: (w, d, t) => { if (t && d === t) log(`${w}: done`); } });
const side = await startEmbedServer(server, model);
const embedder = httpEmbedder({ url: side.url, dim: DIM });
const rows = [];
try {
  for (const p of readdirSync(SET).filter(d => /^P\d$/.test(d))) {
    const dir = join(WORK, p); mkdirSync(dir, { recursive: true });
    const store = MemoryStore.open(join(dir, 'memory.db'), { key: new Uint8Array(32).fill(7), dim: DIM });
    try {
      const r = await importClaudeCode(store, new Map(), join(SET, p));
      if (r.failed.length) throw new Error(`${p}: ${r.failed[0].error}`);
      let n = 0;
      for (let m; (m = store.missingVectors(64)).length;) {
        const v = await embedder.embed(m.map(x => x.text), 'passage');
        store.setVectors(m.map((x, i) => ({ cid: x.cid, vec: v[i] }))); n += m.length;
      }
      log(`${p}: ${r.imported.length} sessions, ${n} passages embedded`);
      const mcp = new McpServer(store, { embedder, guard: false });
      for (const q of questions.filter(x => x.persona === p)) {
        const res = await mcp.handle({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'recall', arguments: { question: q.question } } });
        const got = new Set(res.result.structuredContent.passages.map(x => x.item)), pub = new Set(published.get(q.id) ?? []);
        const src = q.sessions.map(n => sessionId(p, n));
        rows.push({ id: q.id, overlap: pub.size ? [...pub].filter(x => got.has(x)).length / pub.size : null,
          sourceRerun: src.some(s => got.has(s)), sourcePublished: src.some(s => pub.has(s)) });
      }
    } finally { store.close(); }
  }
} finally { side.stop(); }

const mean = a => a.reduce((x, y) => x + y, 0) / a.length;
const pct = x => `${(100 * x).toFixed(1)}%`;
const ov = rows.map(r => r.overlap).filter(x => x !== null);
const summary = { questions: rows.length, overlap: pct(mean(ov)), identicalRecordSets: rows.filter(r => r.overlap === 1).length,
  sourceFoundRerun: pct(mean(rows.map(r => +r.sourceRerun))), sourceFoundPublished: pct(mean(rows.map(r => +r.sourcePublished))) };
writeFileSync(join(WORK, 'retrieval.json'), JSON.stringify({ summary, rows }, null, 1));
console.log(JSON.stringify(summary, null, 1));
