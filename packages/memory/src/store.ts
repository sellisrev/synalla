// SPDX-FileCopyrightText: 2026 Serge Versillé
// SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Synalla-Commercial

// The encrypted memory store (pilot plan W1). One SQLite file, encrypted with SQLCipher (better-sqlite3-multiple-
// ciphers, cipher set explicitly), holding items, their chunks, an FTS5 index for keyword search (BM25) and one
// embedding vector per chunk (float32 in the file), and the facts extracted from items with their own keyword and
// vector index. Vector search is brute force over an int8 copy held in RAM (about 1 KB per vector at 1024 dimensions,
// so 200k chunks fit in about 200 MB), which is the measured CPU default's scale.
//
// Every text has its secrets and its money and ID numbers replaced by typed stand-ins before it is written
// (pseudonyms.ts): "⟦IBAN 2⟧". The values are kept in the encrypted table `pseudonyms` (keys in a provider's format are
// dropped), so text read from the store, by an agent or an extraction model, carries only stand-ins. The key is 32 random bytes held by the caller (the OS keychain in the CLI); a wrong key
// fails at open.

import { createRequire } from 'node:module';
import { createHash, createHmac, randomBytes } from 'node:crypto';
import type { PrivateChoices } from './private_values.ts';
import { scrub } from './scrub.ts';
import { speaksToAgent } from './speaks_to_agent.ts';
import { pseudonymize, reveal, standIn, STAND_IN, type Vault } from './pseudonyms.ts';
import { ftsQuery, fuse, CANDIDATES, DEFAULT_TOP } from './fusion.ts';

const require = createRequire(import.meta.url);
// eslint-disable-next-line @typescript-eslint/no-require-imports
const Database = require('better-sqlite3-multiple-ciphers') as new (path: string, opts?: object) => Db;

interface Stmt {
  run(...a: unknown[]): { lastInsertRowid: number | bigint; changes: number }; get(...a: unknown[]): unknown; all(...a: unknown[]): unknown[];
  iterate(...a: unknown[]): Iterable<unknown>;
}
interface Db {
  pragma(s: string, o?: { simple?: boolean }): unknown;
  exec(s: string): void;
  prepare(s: string): Stmt;
  transaction<A extends unknown[], R>(fn: (...a: A) => R): (...a: A) => R;
  close(): void;
}

export const SCHEMA_VERSION = 1;
/** Candidates taken from the int8 cache before exact rescoring. */
export const RESCORE = 200;

export interface Item {
  id: string; date: string; source: string; title?: string; chunks: readonly string[];
  /** The whole text, for the readable export (chunks overlap and carry headers). */
  text?: string;
  /** Further values to hide wherever they occur (the check model's second pass). */
  hidden?: readonly string[];
  /**
   * Hide values with new stand-ins that never look up existing ones (text an agent writes): otherwise an agent could
   * write guesses and learn from the stand-in numbers which guess is a kept value (security review, 30 Nov 2026).
   */
  freshStandIns?: boolean;
}
export interface StoredItem { id: string; date: string; source: string; title: string; text: string }
export interface Chunk { cid: number; item: string; n: number; date: string; source: string; text: string }
/** A fact as the extraction model gives it (memory_ab/extract.py SCHEMA). */
export interface FactInput {
  subject: string; predicate: string; object: string;
  valid_from: string | null; valid_to: string | null; mentioned_at: string; quote: string;
  /** Extraction v2: the subject has one value of this at a time, so a later value replaces it (null: not said). */
  one_value?: boolean | null;
  /** Extraction v2: 'true', 'considered' (thought about, not decided) or 'what_if' (imagined); null: not said. */
  status?: FactStatus | null;
}
export type FactStatus = 'true' | 'considered' | 'what_if';
export const FACT_STATUSES: readonly FactStatus[] = Object.freeze(['true', 'considered', 'what_if']);
export interface Fact {
  fid: number; item: string; subject: string; predicate: string; object: string; valid_from: string | null;
  /** The end date the record itself gave. */
  valid_to: string | null;
  /** Set when a later fact for the same subject and predicate has another value. */
  superseded_on: string | null;
  mentioned_at: string; quote: string;
  one_value: boolean | null; status: FactStatus | null;
}
/** A need, want or problem of the owner that someone on their network could help with (wants.ts). */
export interface WantInput { what: string; topic: string; confidence: number; quote: string }
export interface Want extends WantInput {
  wid: number; item: string; opened_at: string; closed_at: string | null; closed_by: string | null; closed_quote: string | null;
}

export interface StoreOptions {
  /** 32-byte key. */
  key: Uint8Array;
  /** Embedding size (Qwen3-Embedding-0.6B: 1024). */
  dim: number;
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS meta(k TEXT PRIMARY KEY, v TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS items(id TEXT PRIMARY KEY, date TEXT NOT NULL, source TEXT NOT NULL, title TEXT NOT NULL,
  text TEXT NOT NULL DEFAULT '');
CREATE TABLE IF NOT EXISTS pseudonyms(token TEXT PRIMARY KEY, label TEXT NOT NULL, n INTEGER NOT NULL,
  mac TEXT NOT NULL UNIQUE, value TEXT);
CREATE TABLE IF NOT EXISTS pending_checks(item TEXT PRIMARY KEY REFERENCES items(id) ON DELETE CASCADE,
  rules_hash TEXT NOT NULL, ask_injection INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS item_checks(item TEXT PRIMARY KEY REFERENCES items(id) ON DELETE CASCADE,
  rules_hash TEXT NOT NULL, speaks_to_agent INTEGER);
CREATE TABLE IF NOT EXISTS chunks(cid INTEGER PRIMARY KEY, item TEXT NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  n INTEGER NOT NULL, date TEXT NOT NULL, source TEXT NOT NULL, text TEXT NOT NULL, vec BLOB);
CREATE INDEX IF NOT EXISTS chunks_item ON chunks(item);
CREATE VIRTUAL TABLE IF NOT EXISTS fts USING fts5(text, content='chunks', content_rowid='cid',
  tokenize='unicode61 remove_diacritics 2');
CREATE TRIGGER IF NOT EXISTS chunks_ai AFTER INSERT ON chunks BEGIN
  INSERT INTO fts(rowid, text) VALUES (new.cid, new.text); END;
CREATE TRIGGER IF NOT EXISTS chunks_au AFTER UPDATE OF text ON chunks BEGIN
  INSERT INTO fts(fts, rowid, text) VALUES ('delete', old.cid, old.text); INSERT INTO fts(rowid, text) VALUES (new.cid, new.text); END;
CREATE TRIGGER IF NOT EXISTS chunks_ad AFTER DELETE ON chunks BEGIN
  INSERT INTO fts(fts, rowid, text) VALUES ('delete', old.cid, old.text); END;
CREATE TABLE IF NOT EXISTS facts(fid INTEGER PRIMARY KEY, item TEXT NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  subject TEXT NOT NULL, predicate TEXT NOT NULL, object TEXT NOT NULL, valid_from TEXT, valid_to TEXT,
  superseded_on TEXT, mentioned_at TEXT NOT NULL, quote TEXT NOT NULL, item_date TEXT NOT NULL, gkey TEXT NOT NULL, vec BLOB,
  one_value INTEGER, status TEXT);
CREATE INDEX IF NOT EXISTS facts_item ON facts(item);
CREATE INDEX IF NOT EXISTS facts_gkey ON facts(gkey);
CREATE VIRTUAL TABLE IF NOT EXISTS facts_fts USING fts5(body, tokenize='unicode61 remove_diacritics 2');
CREATE TRIGGER IF NOT EXISTS facts_ai AFTER INSERT ON facts BEGIN
  INSERT INTO facts_fts(rowid, body) VALUES (new.fid, new.subject || ' | ' || new.predicate || ' | ' || new.object || ' ' || new.quote); END;
CREATE TRIGGER IF NOT EXISTS facts_au AFTER UPDATE OF subject, predicate, object, quote ON facts BEGIN
  DELETE FROM facts_fts WHERE rowid = old.fid;
  INSERT INTO facts_fts(rowid, body) VALUES (new.fid, new.subject || ' | ' || new.predicate || ' | ' || new.object || ' ' || new.quote); END;
CREATE TRIGGER IF NOT EXISTS facts_ad AFTER DELETE ON facts BEGIN
  DELETE FROM facts_fts WHERE rowid = old.fid; END;
CREATE TABLE IF NOT EXISTS extracted(item TEXT PRIMARY KEY REFERENCES items(id) ON DELETE CASCADE, at TEXT NOT NULL,
  facts INTEGER NOT NULL, error TEXT);
CREATE TABLE IF NOT EXISTS wants(wid INTEGER PRIMARY KEY, item TEXT NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  what TEXT NOT NULL, topic TEXT NOT NULL, confidence REAL NOT NULL, quote TEXT NOT NULL, opened_at TEXT NOT NULL,
  closed_at TEXT, closed_by TEXT, closed_quote TEXT);
CREATE TABLE IF NOT EXISTS want_scans(item TEXT PRIMARY KEY REFERENCES items(id) ON DELETE CASCADE, at TEXT NOT NULL,
  opened INTEGER NOT NULL, closed INTEGER NOT NULL, error TEXT);
CREATE TABLE IF NOT EXISTS recall_log(id INTEGER PRIMARY KEY, at INTEGER NOT NULL, session TEXT NOT NULL, agent TEXT NOT NULL,
  tool TEXT NOT NULL, query TEXT NOT NULL, items TEXT NOT NULL, paused INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS recall_log_at ON recall_log(at);
CREATE INDEX IF NOT EXISTS recall_log_session ON recall_log(session, at);
CREATE TABLE IF NOT EXISTS profile_scans(item TEXT PRIMARY KEY REFERENCES items(id) ON DELETE CASCADE, at TEXT NOT NULL,
  lines INTEGER NOT NULL, error TEXT);
CREATE TABLE IF NOT EXISTS profile_lines(lid INTEGER PRIMARY KEY, item TEXT NOT NULL REFERENCES items(id) ON DELETE CASCADE,
  text TEXT NOT NULL, quote TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'shown', correction TEXT, changed_at TEXT);
CREATE INDEX IF NOT EXISTS profile_lines_item ON profile_lines(item);
`;

/** One line of the recall log: an answer given to an agent (or paused), and which records were in it. */
export interface RecallLogEntry { at: number; session: string; agent: string; tool: string; query: string; items: string[]; paused: boolean }

/** Normalise to unit length, then quantise to int8 (round(x * 127)). Dot products of these rank like cosine. */
export function quantize(v: Float32Array): Int8Array {
  let n = 0;
  for (const x of v) n += x * x;
  const s = n > 0 ? 127 / Math.sqrt(n) : 0;
  const q = new Int8Array(v.length);
  for (let i = 0; i < v.length; i++) q[i] = Math.max(-127, Math.min(127, Math.round((v[i] as number) * s)));
  return q;
}

const norm = (x: string) => x.replace(/\s+/g, ' ').trim().toLowerCase();

/** Predicates that hold one value at a time (memory_ab/extract.py FUNCTIONAL and functional()). */
export const FUNCTIONAL = Object.freeze(['lives_in', 'works_for', 'employer', 'role', 'job_title', 'title', 'salary', 'status',
  'has_partner', 'address', 'price', 'current_price', 'located_in', 'is_based_in', 'phone', 'plan', 'subscription', 'balance', 'stage']);
export function isFunctional(predicate: string): boolean {
  const p = norm(predicate).replace(/ /g, '_');
  return FUNCTIONAL.includes(p) || p.startsWith('current_') || p.endsWith('_status');
}

/** Sources of agent sessions. Their facts were left out of the measured setting (work notes were the main noise). */
export const AGENT_SESSION_SOURCES = Object.freeze(['claude-code', 'hermes']);
const f32 = (b: Buffer) => new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength));

/** int8 RAM cache over one table's float32 vectors, with exact rescoring from the file. */
class VectorIndex {
  #ids: number[] = [];
  #mat = new Int8Array(0);
  #pos = new Map<number, number>();
  private readonly db: Db;
  private readonly table: string;
  private readonly idCol: string;
  private readonly dim: number;
  constructor(db: Db, table: string, idCol: string, dim: number) { this.db = db; this.table = table; this.idCol = idCol; this.dim = dim; }

  get size(): number { return this.#ids.length; }

  load(): void {
    const rows = this.db.prepare(`SELECT ${this.idCol} AS id, vec FROM ${this.table} WHERE vec IS NOT NULL ORDER BY ${this.idCol}`).all() as { id: number; vec: Buffer }[];
    this.#ids = rows.map(r => r.id);
    this.#mat = new Int8Array(rows.length * this.dim);
    this.#pos = new Map();
    rows.forEach((r, i) => { this.#mat.set(quantize(f32(r.vec)), i * this.dim); this.#pos.set(r.id, i); });
  }

  drop(ids: Iterable<number>): void {
    const drop = new Set([...ids].filter(id => this.#pos.has(id)));
    if (drop.size === 0) return;
    const keep = this.#ids.map((id, i) => [id, i] as const).filter(([id]) => !drop.has(id));
    const mat = new Int8Array(keep.length * this.dim);
    keep.forEach(([, i], j) => mat.set(this.#mat.subarray(i * this.dim, (i + 1) * this.dim), j * this.dim));
    this.#ids = keep.map(([id]) => id);
    this.#mat = mat;
    this.#pos = new Map(this.#ids.map((id, j) => [id, j]));
  }

  set(vectors: readonly { id: number; vec: Float32Array }[], what: string): void {
    for (const { vec } of vectors) {
      if (!(vec instanceof Float32Array) || vec.length !== this.dim) throw new TypeError(`vectors must be Float32Array(${this.dim})`);
    }
    const upd = this.db.prepare(`UPDATE ${this.table} SET vec = ? WHERE ${this.idCol} = ?`);
    this.db.transaction(() => {
      for (const { id, vec } of vectors) {
        if (upd.run(Buffer.from(vec.buffer, vec.byteOffset, vec.byteLength), id).changes !== 1) throw new RangeError(`no ${what} ${id}`);
      }
    })();
    const add = [...new Set(vectors.map(v => v.id))].filter(id => !this.#pos.has(id));
    if (add.length > 0) {
      const mat = new Int8Array((this.#ids.length + add.length) * this.dim);
      mat.set(this.#mat);
      this.#mat = mat;
      for (const id of add) { this.#pos.set(id, this.#ids.length); this.#ids.push(id); }
    }
    for (const { id, vec } of vectors) this.#mat.set(quantize(vec), (this.#pos.get(id) as number) * this.dim);
  }

  search(query: Float32Array, k: number): number[] {
    if (!(query instanceof Float32Array) || query.length !== this.dim) throw new TypeError(`query must be Float32Array(${this.dim})`);
    const q = quantize(query), d = this.dim, n = this.#ids.length;
    const scores = new Int32Array(n);
    for (let i = 0; i < n; i++) {
      let s = 0;
      const off = i * d;
      for (let j = 0; j < d; j++) s += (this.#mat[off + j] as number) * (q[j] as number);
      scores[i] = s;
    }
    const order = Array.from({ length: n }, (_, i) => i);
    order.sort((a, b) => (scores[b] as number) - (scores[a] as number) || (this.#ids[a] as number) - (this.#ids[b] as number));
    const cand = order.slice(0, Math.max(RESCORE, 4 * k)).map(i => this.#ids[i] as number);
    if (cand.length === 0) return [];
    const rows = this.db.prepare(`SELECT ${this.idCol} AS id, vec FROM ${this.table} WHERE ${this.idCol} IN (${cand.map(() => '?').join(',')})`).all(...cand) as { id: number; vec: Buffer }[];
    let qn = 0;
    for (const x of query) qn += x * x;
    qn = Math.sqrt(qn) || 1;
    const exact = rows.map(r => {
      const f = f32(r.vec);
      let dot = 0, nn = 0;
      for (let j = 0; j < d; j++) { dot += (f[j] as number) * (query[j] as number); nn += (f[j] as number) ** 2; }
      return { id: r.id, s: nn > 0 ? dot / (Math.sqrt(nn) * qn) : 0 };
    });
    exact.sort((a, b) => b.s - a.s || a.id - b.id);
    return exact.slice(0, k).map(x => x.id);
  }
}

export class MemoryStore {
  readonly dim: number;
  readonly path: string;
  #db: Db;
  #chunkVecs: VectorIndex;
  #factVecs: VectorIndex;
  #vault: Vault;
  /** Like #vault, but every value gets a new stand-in and nothing is looked up (Item.freshStandIns). */
  #freshVault: Vault;
  #kept: string[] | null = null;
  /** Keyed hash of a hidden value, so the same value finds its stand-in again and the table has no plain index. */
  #mac: (v: string) => string;

  private constructor(db: Db, dim: number, path: string, key: Uint8Array) {
    this.#db = db; this.dim = dim; this.path = path;
    const macKey = createHmac('sha256', Buffer.from(key)).update('synalla pseudonyms').digest();
    this.#mac = v => createHmac('sha256', macKey).update(v).digest('hex');
    this.#vault = {
      standInFor: (value, label, keep, allocate) => {
        const m = this.#mac(value);
        const r = db.prepare('SELECT token FROM pseudonyms WHERE mac = ?').get(m) as { token: string } | undefined;
        if (r) return r.token;
        if (!allocate) return null;
        const n = ((db.prepare('SELECT max(n) AS n FROM pseudonyms WHERE label = ?').get(label) as { n: number | null }).n ?? 0) + 1;
        const token = standIn(label, n);
        db.prepare('INSERT INTO pseudonyms(token, label, n, mac, value) VALUES (?, ?, ?, ?, ?)').run(token, label, n, m, keep ? value : null);
        this.#kept = null;
        return token;
      },
      valueOf: t => {
        const r = db.prepare('SELECT value FROM pseudonyms WHERE token = ?').get(t) as { value: string | null } | undefined;
        return r ? r.value : undefined;
      },
    };
    this.#freshVault = {
      standInFor: (value, label, keep) => {
        const n = ((db.prepare('SELECT max(n) AS n FROM pseudonyms WHERE label = ?').get(label) as { n: number | null }).n ?? 0) + 1;
        const token = standIn(label, n);
        // a mac that no lookup can match: this value must not lead to, or from, another stand-in
        db.prepare('INSERT INTO pseudonyms(token, label, n, mac, value) VALUES (?, ?, ?, ?, ?)').run(token, label, n, `fresh:${randomBytes(16).toString('hex')}`, keep ? value : null);
        this.#kept = null;
        return token;
      },
      valueOf: t => this.#vault.valueOf(t),
    };
    this.#chunkVecs = new VectorIndex(db, 'chunks', 'cid', dim);
    this.#factVecs = new VectorIndex(db, 'facts', 'fid', dim);
  }

  /** Open or create the store at `path` (':memory:' for tests). Throws if the key is wrong. */
  static open(path: string, { key, dim }: StoreOptions): MemoryStore {
    if (!(key instanceof Uint8Array) || key.length !== 32) throw new TypeError('key must be 32 bytes');
    if (!Number.isSafeInteger(dim) || dim < 1) throw new TypeError('dim must be a positive integer');
    const db = new Database(path);
    try {
      if (path !== ':memory:') { // an in-memory database never reaches disk, and SQLCipher refuses a key for it
        db.pragma(`cipher='sqlcipher'`);
        db.pragma('legacy=4');
        db.pragma(`key="x'${Buffer.from(key).toString('hex')}'"`);
      }
      db.prepare('SELECT count(*) FROM sqlite_master').get(); // fails here on a wrong key
      db.pragma('journal_mode=WAL');
      db.pragma('foreign_keys=ON');
      db.exec(SCHEMA);
      // stores made before extraction v2 get its two fact columns (null: not said, read as before)
      const cols = new Set((db.prepare('PRAGMA table_info(facts)').all() as { name: string }[]).map(c => c.name));
      if (!cols.has('one_value')) db.exec('ALTER TABLE facts ADD COLUMN one_value INTEGER');
      if (!cols.has('status')) db.exec('ALTER TABLE facts ADD COLUMN status TEXT');
      const row = db.prepare(`SELECT v FROM meta WHERE k='dim'`).get() as { v: string } | undefined;
      if (row && Number(row.v) !== dim) throw new RangeError(`store was built with dim ${row.v}, not ${dim}`);
      if (!row) {
        db.prepare(`INSERT INTO meta(k, v) VALUES ('dim', ?), ('schema', ?)`).run(String(dim), String(SCHEMA_VERSION));
      }
    } catch (e) {
      db.close();
      if (e instanceof Error && /not a database|file is (encrypted|not a database)/i.test(e.message)) {
        throw new Error('cannot open the memory store: wrong key or not a Synalla store', { cause: e });
      }
      throw e;
    }
    const store = new MemoryStore(db, dim, path, key);
    store.#chunkVecs.load();
    store.#factVecs.load();
    // Stores made before stand-ins: their money and ID numbers get stand-ins in place, once (old [secret:...] markers stay).
    if (!db.prepare(`SELECT v FROM meta WHERE k = 'pseudonyms'`).get()) {
      store.rehide();
      db.prepare(`INSERT INTO meta(k, v) VALUES ('pseudonyms', '1')`).run();
    }
    return store;
  }

  /**
   * Hide values in text already stored, in place: the stand-in rules on every text of these items (all items when
   * `items` is omitted), plus `extra` values (a later check model's finds). Facts, wants and checks are kept; a chunk
   * or fact whose text changed loses its vector, so the next `embed` redoes only those. Returns what changed.
   */
  rehide(items?: readonly string[], extra: readonly string[] = []): { items: number; chunks: number; facts: number } {
    const db = this.#db, out = { items: 0, chunks: 0, facts: 0 };
    const h = (t: string | null) => (t === null ? null : this.#hide(t, extra));
    const ids = items ?? (db.prepare('SELECT id FROM items').all() as { id: string }[]).map(r => r.id);
    const run = db.transaction(() => {
      const dropChunks: number[] = [], dropFacts: number[] = [];
      for (const id of ids) {
        const it = db.prepare('SELECT title, text FROM items WHERE id = ?').get(id) as { title: string; text: string } | undefined;
        if (!it) continue;
        let changed = false;
        const title = h(it.title) as string, text = h(it.text) as string;
        if (title !== it.title || text !== it.text) { db.prepare('UPDATE items SET title = ?, text = ? WHERE id = ?').run(title, text, id); changed = true; }
        for (const c of db.prepare('SELECT cid, text FROM chunks WHERE item = ?').all(id) as { cid: number; text: string }[]) {
          const t = h(c.text) as string;
          if (t === c.text) continue;
          db.prepare('UPDATE chunks SET text = ?, vec = NULL WHERE cid = ?').run(t, c.cid);
          dropChunks.push(c.cid); out.chunks++; changed = true;
        }
        const keys = new Set<string>();
        for (const f of db.prepare('SELECT fid, subject, predicate, object, quote, gkey FROM facts WHERE item = ?').all(id) as
          { fid: number; subject: string; predicate: string; object: string; quote: string; gkey: string }[]) {
          const s = h(f.subject) as string, p = h(f.predicate) as string, o = h(f.object) as string, q = h(f.quote) as string;
          if (s === f.subject && p === f.predicate && o === f.object && q === f.quote) continue;
          const gkey = norm(s) + '\u0000' + norm(p);
          db.prepare('UPDATE facts SET subject = ?, predicate = ?, object = ?, quote = ?, gkey = ?, vec = NULL WHERE fid = ?').run(s, p, o, q, gkey, f.fid);
          keys.add(f.gkey); keys.add(gkey); dropFacts.push(f.fid); out.facts++; changed = true;
        }
        for (const w of db.prepare('SELECT wid, what, quote, closed_quote FROM wants WHERE item = ?').all(id) as
          { wid: number; what: string; quote: string; closed_quote: string | null }[]) {
          const a = h(w.what), b = h(w.quote), c = h(w.closed_quote);
          if (a !== w.what || b !== w.quote || c !== w.closed_quote) { db.prepare('UPDATE wants SET what = ?, quote = ?, closed_quote = ? WHERE wid = ?').run(a, b, c, w.wid); changed = true; }
        }
        if (keys.size) this.#resupersede(keys);
        if (changed) out.items++;
      }
      return { dropChunks, dropFacts };
    });
    const { dropChunks, dropFacts } = run();
    this.#chunkVecs.drop(dropChunks);
    this.#factVecs.drop(dropFacts);
    return out;
  }

  /** The kept hidden values, longest first (cached until a new one is added). */
  #keptValues(): string[] {
    this.#kept ??= (this.#db.prepare('SELECT value FROM pseudonyms WHERE value IS NOT NULL AND length(value) >= 4 ORDER BY length(value) DESC')
      .all() as { value: string }[]).map(r => r.value);
    return this.#kept;
  }

  /** Records imported without the model checks (a first import on a slow computer), for check-backlog. */
  markUnchecked(item: { id: string; date?: string; title?: string; text?: string }, askInjection: boolean): void {
    this.#db.prepare('INSERT INTO pending_checks(item, rules_hash, ask_injection) VALUES (?, ?, ?) ON CONFLICT(item) DO UPDATE SET '
      + 'rules_hash = excluded.rules_hash, ask_injection = excluded.ask_injection').run(item.id, rulesHash(item), Number(askInjection));
  }

  /** Up to `limit` records still waiting for the model checks, oldest first, as stored (stand-ins in place). */
  uncheckedItems(limit = 200): (StoredItem & { askInjection: boolean; rulesHash: string })[] {
    return (this.#db.prepare(`SELECT i.id, i.date, i.source, i.title, i.text, p.ask_injection, p.rules_hash FROM pending_checks p
      JOIN items i ON i.id = p.item ORDER BY i.date LIMIT ?`).all(limit) as (StoredItem & { ask_injection: number; rules_hash: string })[])
      .map(({ ask_injection, rules_hash, ...r }) => ({ ...r, askInjection: ask_injection === 1, rulesHash: rules_hash }));
  }

  /** Whether any record from this source is stored (a first import has none). */
  hasSource(source: string): boolean { return !!this.#db.prepare('SELECT 1 FROM items WHERE source = ? LIMIT 1').get(source); }

  /** How many records still wait for the model checks. */
  uncheckedCount(): number { return (this.#db.prepare('SELECT count(*) AS n FROM pending_checks').get() as { n: number }).n; }

  /** A waiting record was checked: its injection answer is kept, it leaves the queue. */
  checkedLater(item: string, rulesHash: string, speaksToAgent: boolean | null): void {
    this.#db.transaction(() => {
      this.#db.prepare('INSERT INTO item_checks(item, rules_hash, speaks_to_agent) VALUES (?, ?, ?) ON CONFLICT(item) DO UPDATE SET '
        + 'rules_hash = excluded.rules_hash, speaks_to_agent = excluded.speaks_to_agent').run(item, rulesHash, speaksToAgent === null ? null : Number(speaksToAgent));
      this.#db.prepare('DELETE FROM pending_checks WHERE item = ?').run(item);
    })();
  }

  /** Text as stored: secrets and money and ID numbers replaced by their stand-ins (see the header). */
  #hide(text: string, extra: readonly string[] = [], fresh = false): string {
    // broken UTF-16 (a lone surrogate from a damaged file) becomes U+FFFD, so stored text is always valid Unicode
    const ok = text.replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '�');
    return pseudonymize(ok, fresh ? this.#freshVault : this.#vault, extra) as string;
  }

  /** `text` with its stand-ins replaced by the kept values. For this machine only: never return it to an agent. */
  reveal(text: string): string { return reveal(text, this.#vault); }

  /**
   * A query with any hidden value it contains replaced by that value's stand-in, so that an owner who types a real
   * number finds the records that hold it. Kept values are found in the text; dropped ones word by word.
   */
  queryStandIns(q: string): string {
    let out = q;
    const kept = this.#db.prepare('SELECT token, value FROM pseudonyms WHERE value IS NOT NULL ORDER BY length(value) DESC').all() as { token: string; value: string }[];
    for (const r of kept) if (r.value.length >= 4 && out.includes(r.value)) out = out.split(r.value).join(r.token);
    return out.replace(/\S{8,}/g, w => {
      const r = this.#db.prepare('SELECT token FROM pseudonyms WHERE mac = ?').get(this.#mac(w)) as { token: string } | undefined;
      return r ? r.token : w;
    });
  }

  /** The stand-ins in `text` that this store knows. */
  standInsIn(text: string): string[] { return [...new Set([...text.matchAll(STAND_IN)].map(m => m[0]))].filter(t => this.#vault.valueOf(t) !== undefined); }

  /** Add (or replace) an item with its chunks, values hidden. Returns the new chunk ids, in order. */
  addItem(item: Item): number[] {
    if (!item || typeof item.id !== 'string' || item.id === '') throw new TypeError('item id must be a non-empty string');
    if (!Array.isArray(item.chunks) || item.chunks.some(c => typeof c !== 'string')) throw new TypeError('chunks must be strings');
    if (item.text !== undefined && typeof item.text !== 'string') throw new TypeError('text must be a string');
    const date = String(item.date ?? ''), source = String(item.source ?? '');
    const run = this.#db.transaction(() => {
      this.#removeItem(item.id);
      this.#db.prepare('INSERT INTO items(id, date, source, title, text) VALUES (?, ?, ?, ?, ?)')
        .run(item.id, date, source, this.#hide(item.title ?? '', item.hidden, item.freshStandIns), this.#hide(item.text ?? '', item.hidden, item.freshStandIns));
      const ins = this.#db.prepare('INSERT INTO chunks(item, n, date, source, text) VALUES (?, ?, ?, ?, ?)');
      return item.chunks.map((text, n) => Number(ins.run(item.id, n, date, source, this.#hide(text, item.hidden, item.freshStandIns)).lastInsertRowid));
    });
    return run();
  }

  #removeItem(id: string): number {
    const cids = (this.#db.prepare('SELECT cid FROM chunks WHERE item = ?').all(id) as { cid: number }[]).map(r => r.cid);
    const fids = this.#db.prepare('SELECT fid, gkey FROM facts WHERE item = ?').all(id) as { fid: number; gkey: string }[];
    this.#db.prepare('DELETE FROM chunks WHERE item = ?').run(id);
    this.#db.prepare('DELETE FROM facts WHERE item = ?').run(id);
    const n = this.#db.prepare('DELETE FROM items WHERE id = ?').run(id).changes;
    this.#chunkVecs.drop(cids);
    this.#factVecs.drop(fids.map(f => f.fid));
    this.#resupersede(new Set(fids.map(f => f.gkey)));
    return n;
  }

  /** Whether this item is stored with the same date, title and text (as scrubbed), so a re-import can skip it and keep
   *  its vectors and facts. */
  hasSameItem(item: { id: string; date?: string; title?: string; text?: string }): boolean {
    const r = this.#db.prepare('SELECT date, title, text FROM items WHERE id = ?').get(item.id) as { date: string; title: string; text: string } | undefined;
    if (!r) return false;
    if (r.date === String(item.date ?? '') && r.title === pseudonymize(item.title ?? '', this.#vault, [], false)
      && r.text === pseudonymize(item.text ?? '', this.#vault, [], false)) return true;
    // Stored before stand-ins: secrets as [secret:kind] markers, money and ID numbers given stand-ins by the migration.
    const legacy = (t: string) => pseudonymize(scrub(t).text, this.#vault, [], false);
    if (r.date === String(item.date ?? '') && r.title === legacy(item.title ?? '') && r.text === legacy(item.text ?? '')) return true;
    // Rewritten later with a check model's values (check-backlog): hide every kept value the raw text holds.
    const kept = (t: string) => this.#keptValues().filter(v => t.includes(v));
    const later = (t: string) => pseudonymize(t, this.#vault, kept(t), false);
    if (r.date === String(item.date ?? '') && r.title === later(item.title ?? '') && r.text === later(item.text ?? '')) return true;
    // Stored after the model checks: its text differs from the rules' result, so compare the rules' result by hash.
    const c = this.#db.prepare('SELECT rules_hash FROM item_checks WHERE item = ?').get(item.id) as { rules_hash: string } | undefined;
    return !!c && c.rules_hash === rulesHash(item);
  }

  /** Records that an item went through the model checks: the hash of its rules-only form and the injection answer. */
  setChecks(item: { id: string; date?: string; title?: string; text?: string }, speaksToAgent: boolean | null): void {
    this.#db.prepare('INSERT INTO item_checks(item, rules_hash, speaks_to_agent) VALUES (?, ?, ?) ON CONFLICT(item) DO UPDATE SET '
      + 'rules_hash = excluded.rules_hash, speaks_to_agent = excluded.speaks_to_agent')
      .run(item.id, rulesHash(item), speaksToAgent === null ? null : Number(speaksToAgent));
  }

  /** The model's injection answer per item, for the items it was asked about (true: speaks to an AI assistant). */
  agentChecks(items: readonly string[]): Map<string, boolean> {
    if (items.length === 0) return new Map();
    const rows = this.#db.prepare(`SELECT item, speaks_to_agent FROM item_checks WHERE speaks_to_agent IS NOT NULL AND item IN (${items.map(() => '?').join(',')})`)
      .all(...items) as { item: string; speaks_to_agent: number }[];
    return new Map(rows.map(r => [r.item, r.speaks_to_agent === 1]));
  }

  /** Delete an item and its chunks. Returns whether it existed. */
  deleteItem(id: string): boolean {
    return this.#db.transaction(() => this.#removeItem(id))() > 0;
  }

  /** Store embeddings for chunks (float32 in the file, int8 in the RAM cache). */
  setVectors(vectors: readonly { cid: number; vec: Float32Array }[]): void {
    this.#chunkVecs.set(vectors.map(v => ({ id: v.cid, vec: v.vec })), 'chunk');
  }

  /** Chunk ids for the question by BM25, best first. */
  keywordSearch(question: string, k = CANDIDATES): number[] {
    const rows = this.#db.prepare('SELECT rowid FROM fts WHERE fts MATCH ? ORDER BY bm25(fts) LIMIT ?').all(ftsQuery(question), k) as { rowid: number }[];
    return rows.map(r => r.rowid);
  }

  /**
   * Chunk ids nearest to the query vector by cosine, best first; ties by lower id. The int8 cache picks
   * max(200, 4k) candidates, which are then rescored exactly from the float32 vectors in the file. On the private
   * index (18,736 chunks, 150 questions) this returned exactly the float32 top 50 every time; the int8 cache alone
   * kept 95.6% of it on average (82% at worst).
   */
  vectorSearch(query: Float32Array, k = CANDIDATES): number[] {
    return this.#chunkVecs.search(query, k);
  }

  /** The measured CPU default: keyword and vector candidates fused by reciprocal rank, top 25. */
  search(question: string, query: Float32Array, top = DEFAULT_TOP): number[] {
    return fuse([this.keywordSearch(question), this.vectorSearch(query)], top);
  }

  /** The chunks for these ids, in the order given; unknown ids are skipped. */
  chunks(cids: readonly number[]): Chunk[] {
    if (cids.length === 0) return [];
    const rows = this.#db.prepare(`SELECT cid, item, n, date, source, text FROM chunks WHERE cid IN (${cids.map(() => '?').join(',')})`).all(...cids) as Chunk[];
    const by = new Map(rows.map(r => [r.cid, r]));
    return cids.flatMap(c => (by.has(c) ? [by.get(c) as Chunk] : []));
  }

  /** Every item, oldest first (for the readable export). */
  *items(): Generator<StoredItem> {
    yield* this.#db.prepare('SELECT id, date, source, title, text FROM items ORDER BY date, id').iterate() as Iterable<StoredItem>;
  }

  /** Chunks that still need an embedding. */
  missingVectors(limit = 256): { cid: number; text: string }[] {
    return this.#db.prepare('SELECT cid, text FROM chunks WHERE vec IS NULL ORDER BY cid LIMIT ?').all(limit) as { cid: number; text: string }[];
  }

  stats(): { items: number; chunks: number; vectors: number; facts: number; factVectors: number } {
    const one = (sql: string) => (this.#db.prepare(sql).get() as { n: number }).n;
    return { items: one('SELECT count(*) n FROM items'), chunks: one('SELECT count(*) n FROM chunks'), vectors: this.#chunkVecs.size,
      facts: one('SELECT count(*) n FROM facts'), factVectors: this.#factVecs.size };
  }

  // ---- facts (pilot plan W1: the fact layer; measured as arm B in memory_ab) ----

  /**
   * Replace the facts of an item with these (already checked against the item's text by the extractor), scrubbed,
   * and record the item as extracted. Then recompute, for every subject and single-valued predicate touched (as
   * measured: `extract.py load --functional-only`), which facts a later value superseded: sorted by (valid_from or
   * mentioned_at or the item's date, mentioned_at), each fact whose value differs from the next one's, and which has
   * no end date of its own, ends where the next one starts. Other predicates (prefers, owns, bought...) accumulate.
   */
  setFacts(item: string, facts: readonly FactInput[], at: Date = new Date(), error: string | null = null): number[] {
    const it = this.#db.prepare('SELECT date FROM items WHERE id = ?').get(item) as { date: string } | undefined;
    if (!it) throw new RangeError(`no item ${item}`);
    for (const f of facts) {
      if (!f || typeof f.subject !== 'string' || typeof f.predicate !== 'string' || typeof f.object !== 'string'
        || typeof f.quote !== 'string' || typeof f.mentioned_at !== 'string'
        || (f.valid_from !== null && typeof f.valid_from !== 'string') || (f.valid_to !== null && typeof f.valid_to !== 'string')
        || (f.one_value != null && typeof f.one_value !== 'boolean') || (f.status != null && !FACT_STATUSES.includes(f.status))) {
        throw new TypeError('bad fact shape');
      }
    }
    return this.#db.transaction(() => {
      const old = this.#db.prepare('SELECT fid, gkey FROM facts WHERE item = ?').all(item) as { fid: number; gkey: string }[];
      this.#db.prepare('DELETE FROM facts WHERE item = ?').run(item);
      this.#factVecs.drop(old.map(o => o.fid));
      const ins = this.#db.prepare(`INSERT INTO facts(item, subject, predicate, object, valid_from, valid_to, mentioned_at, quote, item_date, gkey, one_value, status)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
      const keys = new Set(old.map(o => o.gkey));
      const fids = facts.map(f => {
        const subject = this.#hide(f.subject), predicate = this.#hide(f.predicate);
        const gkey = norm(subject) + '\u0000' + norm(predicate);
        keys.add(gkey);
        return Number(ins.run(item, subject, predicate, this.#hide(f.object), f.valid_from || null, f.valid_to || null,
          f.mentioned_at, this.#hide(f.quote), (it.date || '').slice(0, 10), gkey,
          f.one_value == null ? null : f.one_value ? 1 : 0, f.status ?? null).lastInsertRowid);
      });
      this.#db.prepare('INSERT OR REPLACE INTO extracted(item, at, facts, error) VALUES (?, ?, ?, ?)').run(item, at.toISOString(), fids.length, error);
      this.#resupersede(keys);
      return fids;
    })();
  }

  #resupersede(keys: Set<string>): void {
    const sel = this.#db.prepare('SELECT fid, object, valid_from, valid_to, mentioned_at, item_date, one_value, status FROM facts WHERE gkey = ? ORDER BY fid');
    const upd = this.#db.prepare('UPDATE facts SET superseded_on = ? WHERE fid = ?');
    for (const k of keys) {
      const all = sel.all(k) as { fid: number; object: string; valid_from: string | null; valid_to: string | null; mentioned_at: string; item_date: string; one_value: number | null; status: string | null }[];
      // something only considered or imagined never replaces a value, and is never replaced (it was never the value)
      const rows = all.filter(r => r.status === null || r.status === 'true');
      for (const r of all) if (!rows.includes(r)) upd.run(null, r.fid);
      const key = (r: typeof rows[number]) => [r.valid_from || r.mentioned_at || r.item_date || '', r.mentioned_at || ''] as const;
      const sorted = rows.map((r, i) => ({ r, i })).sort((a, b) => {
        const [a1, a2] = key(a.r), [b1, b2] = key(b.r);
        return a1 < b1 ? -1 : a1 > b1 ? 1 : a2 < b2 ? -1 : a2 > b2 ? 1 : a.i - b.i;
      }).map(x => x.r);
      const sup = new Map<number, string | null>(rows.map(r => [r.fid, null]));
      // one value at a time: a predicate known to be (the measured list), or one the extraction model said is (v2)
      const single = isFunctional(k.slice(k.indexOf('\u0000') + 1)) || rows.some(r => r.one_value === 1);
      for (let i = 1; single && i < sorted.length; i++) {
        const prev = sorted[i - 1] as typeof rows[number], cur = sorted[i] as typeof rows[number];
        if (norm(prev.object) !== norm(cur.object) && !prev.valid_to && sup.get(prev.fid) === null) sup.set(prev.fid, cur.valid_from || cur.mentioned_at);
      }
      for (const [fid, v] of sup) upd.run(v, fid);
    }
  }

  /** Items not yet read for wants (oldest first); agent sessions only when asked, as for facts. */
  pendingWantScan(limit = 50, opts: { agentSessions?: boolean } = {}): StoredItem[] {
    const skip = opts.agentSessions ? [] : [...AGENT_SESSION_SOURCES];
    return this.#trustedOnly('want_scans', () => this.#db.prepare(`SELECT id, date, source, title, text FROM items WHERE id NOT IN (SELECT item FROM want_scans)
      AND source NOT IN (${skip.map(() => '?').join(',') || "''"}) ORDER BY date, id LIMIT ?`).all(...skip, limit) as StoredItem[]);
  }

  /**
   * Leave out of facts and wants what must not become the owner's own word (security review, 30 Nov 2026): notes an
   * agent wrote (source `agent-note`, unconfirmed by the owner) and mail or notes that speak to an AI assistant (the
   * check model said so, or, where it was not asked, the rules). Those are recorded as skipped, so they do not stay
   * pending; the batch is read again until no row in it was skipped.
   */
  #trustedOnly(table: 'extracted' | 'want_scans', batch: () => StoredItem[]): StoredItem[] {
    for (;;) {
      const rows = batch(), model = this.agentChecks(rows.map(r => r.id)), keep: StoredItem[] = [];
      const at = new Date().toISOString();
      for (const r of rows) {
        const asked = model.get(r.id);
        const why = r.source === 'agent-note' ? 'agent note, not confirmed by the owner'
          : (r.source === 'mail' || r.source === 'notes') && (asked === true || (asked === undefined && speaksToAgent(r.text))) ? 'speaks to an AI assistant' : null;
        if (!why) { keep.push(r); continue; }
        if (table === 'extracted') this.#db.prepare('INSERT OR REPLACE INTO extracted(item, at, facts, error) VALUES (?, ?, 0, ?)').run(r.id, at, `skipped: ${why}`);
        else this.#db.prepare('INSERT OR REPLACE INTO want_scans(item, at, opened, closed, error) VALUES (?, ?, 0, 0, ?)').run(r.id, at, `skipped: ${why}`);
      }
      if (keep.length > 0 || rows.length === 0) return keep; // a batch skipped whole is read again
    }
  }

  /** Wants not closed yet, oldest first. */
  openWants(): Want[] {
    return this.#db.prepare('SELECT * FROM wants WHERE closed_at IS NULL ORDER BY opened_at, wid').all() as Want[];
  }

  /** Every want, open or closed, oldest first. */
  allWants(): Want[] {
    return this.#db.prepare('SELECT * FROM wants ORDER BY opened_at, wid').all() as Want[];
  }

  /**
   * What reading one item for wants found: new wants (opened on the item's date) and open wants it shows as met
   * (closed on the item's date, with the quote). Records the item as read; closing a want that is not open is ignored.
   */
  recordWants(item: string, opened: readonly WantInput[], closed: readonly { wid: number; quote: string }[],
    at: Date = new Date(), error: string | null = null): number[] {
    const it = this.#db.prepare('SELECT date FROM items WHERE id = ?').get(item) as { date: string } | undefined;
    if (!it) throw new RangeError(`no item ${item}`);
    for (const w of opened) {
      if (!w || typeof w.what !== 'string' || typeof w.topic !== 'string' || typeof w.quote !== 'string'
        || typeof w.confidence !== 'number' || !(w.confidence >= 0 && w.confidence <= 1)) throw new TypeError('bad want shape');
    }
    const day = (it.date || '').slice(0, 10);
    return this.#db.transaction(() => {
      const ins = this.#db.prepare('INSERT INTO wants(item, what, topic, confidence, quote, opened_at) VALUES (?, ?, ?, ?, ?, ?)');
      const wids = opened.map(w => Number(ins.run(item, this.#hide(w.what), w.topic, w.confidence, this.#hide(w.quote), day).lastInsertRowid));
      const close = this.#db.prepare('UPDATE wants SET closed_at = ?, closed_by = ?, closed_quote = ? WHERE wid = ? AND closed_at IS NULL');
      let n = 0;
      for (const c of closed) n += close.run(day, item, this.#hide(c.quote), c.wid).changes;
      this.#db.prepare('INSERT OR REPLACE INTO want_scans(item, at, opened, closed, error) VALUES (?, ?, ?, ?, ?)')
        .run(item, at.toISOString(), wids.length, n, error);
      return wids;
    })();
  }

  /** Items whose facts were not extracted yet (oldest first). */
  pendingExtraction(limit = 50, opts: { agentSessions?: boolean } = {}): StoredItem[] {
    const skip = opts.agentSessions ? [] : [...AGENT_SESSION_SOURCES];
    return this.#trustedOnly('extracted', () => this.#db.prepare(`SELECT id, date, source, title, text FROM items WHERE id NOT IN (SELECT item FROM extracted)
      AND source NOT IN (${skip.map(() => '?').join(',') || "''"}) ORDER BY date, id LIMIT ?`).all(...skip, limit) as StoredItem[]);
  }

  setFactVectors(vectors: readonly { fid: number; vec: Float32Array }[]): void {
    this.#factVecs.set(vectors.map(v => ({ id: v.fid, vec: v.vec })), 'fact');
  }

  /** Facts that still need an embedding, with the text that is embedded ("subject | predicate | object"). */
  missingFactVectors(limit = 256): { fid: number; text: string }[] {
    return this.#db.prepare(`SELECT fid, subject || ' | ' || predicate || ' | ' || object AS text FROM facts WHERE vec IS NULL
      ORDER BY fid LIMIT ?`).all(limit) as { fid: number; text: string }[];
  }

  /** The measured fact retrieval: keyword and vector candidates (50 each) fused, top 20. */
  searchFacts(question: string, query: Float32Array | null, top = 20): number[] {
    const kw = (this.#db.prepare('SELECT rowid FROM facts_fts WHERE facts_fts MATCH ? ORDER BY bm25(facts_fts) LIMIT ?')
      .all(ftsQuery(question), CANDIDATES) as { rowid: number }[]).map(r => r.rowid);
    return fuse(query ? [kw, this.#factVecs.search(query, CANDIDATES)] : [kw], top);
  }

  facts(fids: readonly number[]): Fact[] {
    if (fids.length === 0) return [];
    const rows = (this.#db.prepare(`SELECT fid, item, subject, predicate, object, valid_from, valid_to, superseded_on, mentioned_at, quote, one_value, status
      FROM facts WHERE fid IN (${fids.map(() => '?').join(',')})`).all(...fids) as (Omit<Fact, 'one_value'> & { one_value: number | null })[])
      .map(r => ({ ...r, one_value: r.one_value === null ? null : r.one_value === 1 }));
    const by = new Map(rows.map(r => [r.fid, r]));
    return fids.flatMap(f => (by.has(f) ? [by.get(f) as Fact] : []));
  }

  /** Every fact about a subject (case and spacing ignored), oldest first. */
  factsAbout(subject: string): Fact[] {
    const ids = (this.#db.prepare(`SELECT fid FROM facts WHERE gkey >= ? AND gkey < ? ORDER BY coalesce(valid_from, mentioned_at), fid`)
      .all(norm(subject) + '\u0000', norm(subject) + '\u0001') as { fid: number }[]).map(r => r.fid);
    return this.facts(ids);
  }

  /** Facts mentioned, starting, ending or superseded on or after `since` (YYYY-MM-DD), newest first. */
  changedSince(since: string, limit = 100): Fact[] {
    const ids = (this.#db.prepare(`SELECT fid FROM facts WHERE mentioned_at >= @since OR valid_from >= @since OR valid_to >= @since
      OR superseded_on >= @since ORDER BY max(mentioned_at, coalesce(valid_from, ''), coalesce(superseded_on, '')) DESC, fid DESC
      LIMIT @limit`).all({ since, limit }) as { fid: number }[]).map(r => r.fid);
    return this.facts(ids);
  }

  /** One answer an agent was given, or refused (paused), with the records in it: the owner's recall log. */
  logRecall(e: RecallLogEntry): void {
    this.#db.prepare(`INSERT INTO recall_log(at, session, agent, tool, query, items, paused) VALUES (?, ?, ?, ?, ?, ?, ?)`)
      .run(e.at, e.session, e.agent, e.tool, e.query.slice(0, 2000), JSON.stringify(e.items), e.paused ? 1 : 0);
  }

  /**
   * The answers that gave records to one agent session (or to every session, `session` null) since `since` (ms),
   * oldest first: what the bulk-pull pause counts. Answers that gave nothing are left out.
   */
  recallPulls(session: string | null, since: number): { at: number; items: string[] }[] {
    return (this.#db.prepare(`SELECT at, items FROM recall_log WHERE (@session IS NULL OR session = @session) AND at >= @since
      AND paused = 0 AND items != '[]' ORDER BY at, id`).all({ session, since }) as { at: number; items: string }[])
      .map(r => ({ at: r.at, items: JSON.parse(r.items) as string[] }));
  }

  /** The recall log since `since` (ms), newest first, for the owner. */
  recallLog(since: number, limit = 500): RecallLogEntry[] {
    return (this.#db.prepare(`SELECT at, session, agent, tool, query, items, paused FROM recall_log WHERE at >= ? ORDER BY at DESC, id DESC
      LIMIT ?`).all(since, limit) as (Omit<RecallLogEntry, 'items' | 'paused'> & { items: string; paused: number })[])
      .map(r => ({ ...r, items: JSON.parse(r.items) as string[], paused: r.paused === 1 }));
  }

  /** Until when (ms) the owner lifted the bulk-pull pause for every agent, or null. */
  recallAllowedUntil(): number | null {
    const r = this.#db.prepare(`SELECT v FROM meta WHERE k = 'recall_allowed_until'`).get() as { v: string } | undefined;
    return r ? Number(r.v) : null;
  }

  /** Records not read for the profile yet, newest first (profile.ts). */
  profilePending(limit = 20): { id: string; date: string; source: string; title: string; text: string }[] {
    return this.#db.prepare(`SELECT id, date, source, title, text FROM items WHERE id NOT IN (SELECT item FROM profile_scans)
      AND source NOT IN ('remember', 'agent-note') ORDER BY date DESC, id LIMIT ?`).all(limit) as { id: string; date: string; source: string; title: string; text: string }[];
  }

  /** Keep the profile lines read from one record (values hidden as everywhere), or the reason none could be read. */
  setProfile(item: string, lines: readonly { text: string; quote: string }[], error: string | null = null): void {
    const db = this.#db;
    db.transaction(() => {
      db.prepare('DELETE FROM profile_lines WHERE item = ?').run(item);
      for (const l of lines) db.prepare('INSERT INTO profile_lines(item, text, quote) VALUES (?, ?, ?)').run(item, this.#hide(l.text), this.#hide(l.quote));
      db.prepare('INSERT INTO profile_scans(item, at, lines, error) VALUES (?, ?, ?, ?) ON CONFLICT(item) DO UPDATE SET at = excluded.at, lines = excluded.lines, error = excluded.error')
        .run(item, new Date().toISOString(), lines.length, error);
    })();
  }

  /** How many records were read for the profile, out of how many. */
  profileProgress(): { read: number; total: number } {
    const read = (this.#db.prepare('SELECT count(*) AS n FROM profile_scans').get() as { n: number }).n;
    const total = (this.#db.prepare(`SELECT count(*) AS n FROM items WHERE source NOT IN ('remember', 'agent-note')`).get() as { n: number }).n;
    return { read, total };
  }

  /** The profile lines the owner has not forgotten, newest record first. */
  profileLines(): { lid: number; item: string; date: string; source: string; text: string; quote: string; status: string; correction: string | null }[] {
    return this.#db.prepare(`SELECT l.lid, l.item, i.date, i.source, l.text, l.quote, l.status, l.correction FROM profile_lines l
      JOIN items i ON i.id = l.item WHERE l.status != 'forgotten' ORDER BY i.date DESC, l.lid`).all() as
      { lid: number; item: string; date: string; source: string; text: string; quote: string; status: string; correction: string | null }[];
  }

  /** The owner forgets a line, or corrects it; a correction is also remembered, so agents recall it. */
  changeProfileLine(lid: number, change: { forget: true } | { done: true } | { correction: string }, at: Date = new Date()): boolean {
    const row = this.#db.prepare('SELECT text FROM profile_lines WHERE lid = ?').get(lid) as { text: string } | undefined;
    if (!row) return false;
    if ('done' in change) { // a loose end the owner has dealt with: it stays in the profile, off the loose-ends list
      this.#db.prepare(`UPDATE profile_lines SET status = 'done', changed_at = ? WHERE lid = ?`).run(at.toISOString(), lid);
      return true;
    }
    if ('forget' in change) {
      this.#db.prepare(`UPDATE profile_lines SET status = 'forgotten', changed_at = ? WHERE lid = ?`).run(at.toISOString(), lid);
      return true;
    }
    const c = change.correction.trim().slice(0, 500);
    if (!c) return false;
    this.#db.prepare(`UPDATE profile_lines SET status = 'corrected', correction = ?, changed_at = ? WHERE lid = ?`).run(this.#hide(c), at.toISOString(), lid);
    const id = `remember:${at.toISOString()}:profile-${lid}`, text = `Correction from the owner: ${c} (my memory had said: "${row.text}")`;
    this.addItem({ id, date: at.toISOString(), source: 'remember', title: 'Correction', chunks: [text], text });
    return true;
  }

  /**
   * Facts for the list of private values (private_values.ts), those that hold now first. Replaced ones are included: the
   * address before the last move is private too, and a wrong new fact must not take the real value off the list.
   */
  privateFacts(): Pick<Fact, 'subject' | 'predicate' | 'object'>[] {
    return this.#db.prepare(`SELECT subject, predicate, object FROM facts WHERE status IS NULL OR status = 'true' ORDER BY superseded_on IS NOT NULL, fid`).all() as Pick<Fact, 'subject' | 'predicate' | 'object'>[];
  }

  /** What the owner added to, or took off, the list of private values. Throws when it can't be read. */
  privateChoices(): PrivateChoices {
    const r = this.#db.prepare(`SELECT v FROM meta WHERE k = 'private_values'`).get() as { v: string } | undefined;
    return r ? JSON.parse(r.v) as PrivateChoices : { added: [], off: [] };
  }
  setPrivateChoices(c: PrivateChoices): void {
    this.#db.prepare(`INSERT INTO meta(k, v) VALUES ('private_values', ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v`).run(JSON.stringify(c));
  }

  allowRecallUntil(until: number | null): void {
    if (until === null) this.#db.prepare(`DELETE FROM meta WHERE k = 'recall_allowed_until'`).run();
    else this.#db.prepare(`INSERT INTO meta(k, v) VALUES ('recall_allowed_until', ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v`).run(String(until));
  }

  /**
   * Copy the store file, still encrypted with the store key, to `dest` as a consistent snapshot: the write-ahead log
   * is folded into the file, then the file is copied while this connection holds the write lock, so no other writer
   * can change it. Pages that did not change keep their exact bytes, which lets backups skip them. One process owns
   * the store (the daemon or the CLI), so the fold normally succeeds; if another connection keeps the log busy this
   * throws and the caller retries later.
   */
  snapshotTo(dest: string): void {
    if (this.path === ':memory:') throw new Error('an in-memory store has no file to snapshot');
    const fs = require('node:fs') as typeof import('node:fs');
    const [ck] = this.#db.pragma('wal_checkpoint(TRUNCATE)') as { busy: number; log: number }[];
    if (!ck || ck.busy !== 0) throw new Error('store is busy; snapshot not taken');
    this.#db.exec('BEGIN IMMEDIATE');
    try {
      const wal = `${this.path}-wal`;
      if (fs.existsSync(wal) && fs.statSync(wal).size > 0) throw new Error('store changed during snapshot; not taken');
      fs.copyFileSync(this.path, dest);
    } finally {
      this.#db.exec('COMMIT');
    }
  }

  close(): void { this.#db.close(); }
}

/** Hash of an item's date, title and text as the rules alone scrub them. */
function rulesHash(item: { date?: string; title?: string; text?: string }): string {
  return createHash('sha256').update(String(item.date ?? '') + '\0' + scrub(item.title ?? '').text + '\0' + scrub(item.text ?? '').text).digest('hex');
}
