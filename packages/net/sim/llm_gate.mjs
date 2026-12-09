// SPDX-FileCopyrightText: 2026 Serge Versillé
// SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Synalla-Commercial
//
// A queue in front of llama-swap: at most MAX requests in flight, the rest wait in order. llama.cpp b12977 on this
// GPU crashes, without a message, when 4+ long prompts are processed at once (8 Dec 2026; 2 at once never failed).
// Also logs every call's wait and duration, so the GPU load of a run is known.
// Usage: node llm_gate.mjs <port=9091> <max=2> <log.jsonl>

import http from 'node:http';
import { appendFileSync } from 'node:fs';

const PORT = Number(process.argv[2] ?? 9091), MAX = Number(process.argv[3] ?? 2), LOG = process.argv[4];
const UP = { host: '127.0.0.1', port: 9090 };
let busy = 0; const queue = [];
const next = () => { while (busy < MAX && queue.length) { busy++; queue.shift()(); } };

http.createServer((req, res) => {
  const chunks = [];
  req.on('data', c => chunks.push(c));
  req.on('end', () => {
    const body = Buffer.concat(chunks), t0 = Date.now();
    // A caller that gave up must cost nothing: skipped if still queued, aborted if already running.
    let gone = false, up = null;
    res.on('close', () => { if (!res.writableEnded) { gone = true; up?.destroy(); } });
    queue.push(() => {
      const t1 = Date.now();
      if (gone) { busy--; if (LOG) appendFileSync(LOG, JSON.stringify({ t: new Date().toISOString(), status: 'caller_gone', waitMs: t1 - t0, queued: queue.length }) + '\n'); return next(); }
      up = http.request({ ...UP, path: req.url, method: req.method, headers: { ...req.headers, host: `${UP.host}:${UP.port}` } }, r => {
        res.writeHead(r.statusCode ?? 502, r.headers);
        r.pipe(res);
        r.on('end', () => { busy--; if (LOG) appendFileSync(LOG, JSON.stringify({ t: new Date().toISOString(), status: r.statusCode, waitMs: t1 - t0, runMs: Date.now() - t1, queued: queue.length }) + '\n'); next(); });
      });
      up.on('error', err => { busy--; if (gone) return next(); if (!res.headersSent) res.writeHead(502); res.end(String(err)); next(); });
      up.end(body);
    });
    next();
  });
}).listen(PORT, '127.0.0.1');
