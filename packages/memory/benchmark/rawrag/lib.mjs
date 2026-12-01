// SPDX-FileCopyrightText: 2026 Serge Versillé
// SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Synalla-Commercial

// Shared parts of the Raw-RAG comparison (Bao et al., arXiv 2610.30755): the stores the published runs built, the raw
// sessions serialized with message timestamps, ~256-token windows, the reranker, and the arms.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MemoryStore } from '../../src/store.ts';
import { httpEmbedder } from '../../src/embed.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
export const DIM = 1024, WIN = 1024, OVL = 128, RCAND = 128, TOP = 15;
const RERANK = 'http://127.0.0.1:5942';
const base = httpEmbedder({ url: 'http://127.0.0.1:5941', dim: DIM, timeoutMs: 60_000 });
/** Three tries per call: one request to a local server hung for an hour on 1 Dec, with no error. */
export async function retry(what, f) {
  for (let i = 1; ; i++) {
    try { return await f(); } catch (e) {
      if (i >= 3) throw e;
      process.stderr.write(`${what} failed (${e.message ?? e}), try ${i + 1} of 3\n`);
      await new Promise(r => setTimeout(r, 5000 * i));
    }
  }
}
export const embedder = { dim: DIM, embed: (t, k) => retry('embed', () => base.embed(t, k)) };

export const SETS = {
  life: { dir: join(HERE, '..', 'life-sessions'), keyPrefix: 'synalla-life-benchmark-' },
  agent: { dir: join(HERE, '..', 'agent-sessions'), keyPrefix: 'synalla-benchmark-' },
};
export const outDir = set => join(SETS[set].dir, 'out');

export function openStore(set, p) {
  const work = join(SETS[set].dir, 'work', 'synalla_v2');
  if (!existsSync(join(work, p, 'memory.db'))) throw new Error(`no store for ${p} at ${work}`);
  const key = new Uint8Array(createHash('sha256').update(SETS[set].keyPrefix + p).digest());
  return MemoryStore.open(join(work, p, 'memory.db'), { key, dim: DIM });
}

const textOf = c => typeof c === 'string' ? c : Array.isArray(c) ? c.filter(b => b?.type === 'text').map(b => b.text).join('\n') : '';
/** The raw sessions of a person, one line per message with its timestamp, as the paper serializes conversations. */
export function sessions(set, person) {
  const dir = join(outDir(set), person, 'sessions');
  return readdirSync(dir).filter(f => f.endsWith('.jsonl')).sort().map(f => {
    const n = Number(f.slice(0, 3)); let id = null, title = ''; const msgs = [];
    for (const l of readFileSync(join(dir, f), 'utf8').split('\n')) {
      if (!l.trim()) continue; const j = JSON.parse(l);
      id ??= j.sessionId ?? null;
      if (j.type === 'ai-title') title = j.aiTitle ?? '';
      if ((j.type === 'user' || j.type === 'assistant') && !j.isSidechain) {
        const t = textOf(j.message?.content).trim();
        if (t) msgs.push(`[${(j.timestamp ?? '').slice(0, 16).replace('T', ' ')}] ${j.type}: ${t}`);
      }
    }
    return { n, item: `claude-code:${id}`, title, msgs };
  });
}

/** Windows of WIN chars with OVL overlap over each session's messages; `expanded` is the whole messages a window touches. */
export function windows(sess) {
  const out = [];
  for (const s of sess) {
    const head = `Session ${s.n}: ${s.title}\n`;
    let pos = 0; const spans = s.msgs.map(m => { const a = pos; pos += m.length + 1; return [a, pos]; });
    const full = s.msgs.join('\n');
    for (let a = 0; a < full.length; a += WIN - OVL) {
      const b = Math.min(full.length, a + WIN);
      const touch = spans.map((sp, i) => (sp[0] < b && sp[1] > a ? i : -1)).filter(i => i >= 0);
      out.push({ item: s.item, n: s.n, text: head + full.slice(a, b), expanded: head + touch.map(i => s.msgs[i]).join('\n'), msgs: touch });
      if (b >= full.length) break;
    }
  }
  return out;
}

export async function embedMany(texts, kind) {
  const out = [];
  for (let i = 0; i < texts.length; i += 32) out.push(...await embedder.embed(texts.slice(i, i + 32), kind));
  return out;
}
const dot = (a, b) => { let s = 0; for (let i = 0; i < a.length; i++) s += a[i] * b[i]; return s; };

export const rerank = (query, docs, top) => retry('rerank', () => rerankOnce(query, docs, top));
async function rerankOnce(query, docs, top) {
  const r = await fetch(`${RERANK}/v1/rerank`, { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ query, documents: docs, top_n: docs.length }), signal: AbortSignal.timeout(120_000) });
  if (!r.ok) throw new Error(`reranker answered ${r.status}: ${(await r.text()).slice(0, 200)}`);
  const j = await r.json();
  const res = j.results ?? j;
  if (!Array.isArray(res) || res.length !== docs.length) throw new Error(`reranker returned ${Array.isArray(res) ? res.length : typeof res} for ${docs.length} documents`);
  return res.sort((x, y) => y.relevance_score - x.relevance_score).slice(0, top).map(x => x.index);
}

/** A person's retrieval context: their store, raw windows and window vectors. Call close() when done. */
export async function person(set, p) {
  const store = openStore(set, p);
  const sess = sessions(set, p);
  const stored = new Set([...store.items()].map(i => i.id));
  const missing = sess.filter(s => !stored.has(s.item)).length;
  if (missing) { store.close(); throw new Error(`${p}: ${missing} sessions not in the store`); }
  const wins = windows(sess);
  const wv = await embedMany(wins.map(w => w.text), 'passage');
  return { store, sess, wins, wv, sessByItem: new Map(sess.map(s => [s.item, s.n])), close: () => store.close() };
}

/** Passages ({item, text}) of every arm for one question. */
export async function arms(ctx, question, only = null) {
  const want = a => !only || only.includes(a);
  const qv = (await embedder.embed([question], 'query'))[0];
  const out = {};
  if (want('A25') || want('A15') || want('Arr15')) {
    const ch = ctx.store.chunks(ctx.store.search(question, qv, 50)).map(c => ({ item: c.item, text: c.text }));
    if (want('A25')) out.A25 = ch.slice(0, 25);
    if (want('A15')) out.A15 = ch.slice(0, 15);
    if (want('Arr15')) out.Arr15 = (await rerank(question, ch.map(c => c.text), TOP)).map(i => ch[i]);
  }
  if (want('R15') || want('Rd15')) {
    const dense = ctx.wv.map((v, i) => [dot(v, qv), i]).sort((a, b) => b[0] - a[0]).slice(0, RCAND).map(x => ctx.wins[x[1]]);
    if (want('Rd15')) out.Rd15 = dense.slice(0, TOP).map(w => ({ item: w.item, text: w.expanded }));
    if (want('R15')) out.R15 = (await rerank(question, dense.map(w => w.text), TOP)).map(i => ({ item: dense[i].item, text: dense[i].expanded }));
  }
  return out;
}
