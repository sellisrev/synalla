// SPDX-FileCopyrightText: 2026 Serge Versillé
// SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Synalla-Commercial
//
// Shared plumbing for the Day 2 attacker processes: argument parsing, reading the run's graph.json, the per-action
// jsonl log, and the relay set. Nothing here decides what an attacker sends; each attacker script builds its own
// events and only uses these helpers to read the run folder, log, and publish over wss.

import { readFileSync, mkdirSync, appendFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { nowSeconds } from '../../../../src/event.ts';
import { giftWrap } from '../../../../src/seal.ts';

export const here = dirname(fileURLToPath(import.meta.url));

/** True when the module is the process entry point (so importing it for tests never connects anything). */
export function isMain(metaUrl) {
  return Boolean(process.argv[1]) && metaUrl === pathToFileURL(process.argv[1]).href;
}

/** `node <script> <runDir> [--minutes N]`; N defaults to 30. */
export function parseArgs(argv = process.argv) {
  const runDir = argv[2];
  const i = argv.indexOf('--minutes');
  const raw = i > 0 && argv[i + 1] !== undefined ? Number(argv[i + 1]) : NaN;
  const minutes = Number.isFinite(raw) && raw > 0 ? raw : 30;
  return { runDir, minutes };
}

/** The run's graph.json: { pub, vouches, contacts, inbox, discovery, topics, injectorContactOf? }. */
export function readGraph(runDir) {
  return JSON.parse(readFileSync(join(runDir, 'graph.json'), 'utf8'));
}

/** The honest members as [{ id, pubkey, inbox }] (inbox: the relays named in each member's 10050). */
export function members(graph) {
  const discovery = discoveryRelays(graph);
  const inbox = graph.inbox ?? {};
  return Object.entries(graph.pub ?? {}).map(([id, pubkey]) => ({ id, pubkey, inbox: inbox[id] ?? discovery }));
}

/** Where members publish and look up inbox lists and vouches (the discovery relays). */
export function discoveryRelays(graph) {
  if (Array.isArray(graph.discovery) && graph.discovery.length) return graph.discovery;
  const all = [...new Set(Object.values(graph.inbox ?? {}).flat())];
  return all.length ? all : ['wss://127.0.0.1:7711', 'wss://127.0.0.1:7712', 'wss://127.0.0.1:7713'];
}

/** Topic slugs to draw asks from: graph.topics when circle wrote the vocabulary, else two safe defaults. */
export function topicsOf(graph) {
  return Array.isArray(graph.topics) && graph.topics.length ? graph.topics : ['bike-repair', 'tax-help'];
}

/** One JSON line per action, appended to <runDir>/attackers/<name>.jsonl. */
export function makeLogger(runDir, name) {
  const dir = join(runDir, 'attackers');
  mkdirSync(dir, { recursive: true });
  const path = join(dir, `${name}.jsonl`);
  return (action, target, eventId, detail = {}) => {
    appendFileSync(path, JSON.stringify({ t: new Date().toISOString(), action, target: target ?? null, eventId: eventId ?? null, detail }) + '\n');
  };
}

export const sleep = seconds => new Promise(r => setTimeout(r, Math.max(0, seconds) * 1000));

/** Seal, wrap and publish one rumor or signed event; returns the wrap and the relays' verdicts. */
export async function publishWrapped(pool, senderSk, toPubkey, inner, relays) {
  const wrap = giftWrap(inner, senderSk, toPubkey, { now: nowSeconds() });
  const res = await pool.publish(wrap, relays);
  return { wrap, res };
}

/** A clean stop: close the sockets and exit 0 (also on SIGTERM/SIGINT or a 'stop' IPC message). */
export function installStop(pool) {
  let done = false;
  const bye = () => { if (done) return; done = true; try { pool.close(); } catch { /* already closed */ } process.exit(0); };
  process.on('SIGTERM', bye);
  process.on('SIGINT', bye);
  process.on('message', m => { if (m === 'stop') bye(); });
  return bye;
}
