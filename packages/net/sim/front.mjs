// SPDX-FileCopyrightText: 2026 Serge Versillé
// SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Synalla-Commercial
//
// TLS fronts for the simulation's relays: wss://127.0.0.1:771N -> strfry on 127.0.0.1:770N (inside WSL).
// Members connect with wss:// as they would to a public relay (the local CA is passed with NODE_EXTRA_CA_CERTS).
// Faults come from a JSON file re-read every second, per relay:
//   {"r1": {"down": false, "latencyMs": 0, "dropPerHour": 0}}
// down: refuse and cut every connection (an operator outage). latencyMs: delay each chunk both ways.
// dropPerHour: cut each open connection at random at that rate (flaky network, relay restarts).
// Usage: node front.mjs <faults.json> <log.jsonl>

import tls from 'node:tls';
import net from 'node:net';
import { readFileSync, appendFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const faultsPath = process.argv[2] ?? join(here, 'state', 'faults.json');
const logPath = process.argv[3] ?? join(here, 'state', 'front.jsonl');
const key = readFileSync(join(here, 'tls', 'relay.key'));
const cert = readFileSync(join(here, 'tls', 'relay.pem'));
const RELAYS = [1, 2, 3].map(i => ({ name: `r${i}`, listen: 7710 + i, target: 7700 + i, socks: new Set() }));
let faults = {};

const log = o => appendFileSync(logPath, JSON.stringify({ t: new Date().toISOString(), ...o }) + '\n');
const f = r => faults[r.name] ?? {};

function readFaults() {
  try { faults = existsSync(faultsPath) ? JSON.parse(readFileSync(faultsPath, 'utf8')) : {}; } catch { /* keep last */ }
  for (const r of RELAYS) {
    if (f(r).down && r.socks.size) { log({ ev: 'cut_all', relay: r.name, n: r.socks.size }); for (const s of r.socks) s.destroy(); }
  }
}

function delayed(latency, write) {
  return latency > 0 ? chunk => setTimeout(() => write(chunk), latency) : write;
}

for (const r of RELAYS) {
  const server = tls.createServer({ key, cert }, client => {
    if (f(r).down) { client.destroy(); return; }
    const upstream = net.connect(r.target, '127.0.0.1');
    const pair = { client, upstream };
    r.socks.add(client);
    const lat = f(r).latencyMs ?? 0;
    client.on('data', delayed(lat, c => { if (!upstream.destroyed) upstream.write(c); }));
    upstream.on('data', delayed(lat, c => { if (!client.destroyed) client.write(c); }));
    const end = () => { r.socks.delete(client); client.destroy(); upstream.destroy(); };
    client.on('close', end); upstream.on('close', end);
    client.on('error', end); upstream.on('error', end);
    void pair;
  });
  server.on('tlsClientError', () => {});
  server.listen(r.listen, '127.0.0.1', () => log({ ev: 'listen', relay: r.name, port: r.listen }));
}

setInterval(readFaults, 1000);
// Random drops: checked every 10 s; probability per connection = rate * 10 / 3600.
setInterval(() => {
  for (const r of RELAYS) {
    const rate = f(r).dropPerHour ?? 0;
    if (!rate) continue;
    for (const s of r.socks) if (Math.random() < rate * 10 / 3600) { log({ ev: 'drop', relay: r.name }); s.destroy(); }
  }
}, 10_000);
setInterval(() => log({ ev: 'beat', open: Object.fromEntries(RELAYS.map(r => [r.name, r.socks.size])) }), 60_000);
readFaults();
