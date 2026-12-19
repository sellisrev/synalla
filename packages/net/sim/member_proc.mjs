// SPDX-FileCopyrightText: 2026 Serge Versillé
// SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Synalla-Commercial
//
// One simulated member = one OS process with its own folder, as on its own computer. It shares nothing with the
// other members: the only way out is the network (wss:// to the relays). The owner's own actions (adding a contact
// from a QR code, vouching, asking) arrive as lines in <dir>/owner.jsonl, read as they are appended.
// The brain (which entries to offer, wants from sessions) is loaded from <dir>/config.json "brain" (a module path),
// default: offer every candidate entry.
// Usage: node member_proc.mjs <dir>

import { readFileSync, writeFileSync, existsSync, statSync, openSync, readSync, closeSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Member } from '../src/member.ts';

const dir = process.argv[2];
const cfg = JSON.parse(readFileSync(join(dir, 'config.json'), 'utf8'));
let brain = { onAsk: (_ask, _from, cands) => cands.slice(0, 2), onAnswer: () => {} };
if (cfg.brain) brain = { ...brain, ...(await import(pathToFileURL(cfg.brain).href)).makeBrain(cfg, dir) };

const m = new Member({ name: cfg.name, dir, inboxRelays: cfg.inboxRelays, discoveryRelays: cfg.discoveryRelays, allowPrivateRelays: true, // the sim's relays run on this machine
  retrySeconds: cfg.retrySeconds, windowSeconds: cfg.windowSeconds, replayTtlSeconds: cfg.replayTtlSeconds }, {
  onAsk: (ask, from, cands) => brain.onAsk(ask, from, cands, m),
  onAnswer: (entry, from, askId, parcel) => brain.onAnswer(entry, from, askId, m, parcel),
  onOther: (what, d) => m.log({ ev: what === 'knock' ? 'knock_decided' : 'other', what, ...d }),
});
writeFileSync(join(dir, 'pubkey.txt'), m.pubkey);
if (cfg.entries) m.setEntries(cfg.entries);
await m.start();
brain.started?.(m);

// Owner actions: tail owner.jsonl from the last offset handled (kept in owner.offset across restarts).
const ownerPath = join(dir, 'owner.jsonl'), offPath = join(dir, 'owner.offset');
let offset = existsSync(offPath) ? Number(readFileSync(offPath, 'utf8')) : 0;
let busy = false;
setInterval(async () => {
  if (busy || !existsSync(ownerPath)) return;
  const size = statSync(ownerPath).size;
  if (size <= offset) return;
  busy = true;
  const fd = openSync(ownerPath, 'r'); const buf = Buffer.alloc(size - offset); readSync(fd, buf, 0, buf.length, offset); closeSync(fd);
  const text = buf.toString('utf8'); const lastNl = text.lastIndexOf('\n');
  if (lastNl >= 0) {
    for (const line of text.slice(0, lastNl).split('\n').filter(Boolean)) {
      let a; try { a = JSON.parse(line); } catch { continue; }
      try {
        if (a.do === 'contacts') m.setContacts(a.pubkeys);
        else if (a.do === 'vouch') await m.vouchFor(a.pubkey);
        else if (a.do === 'ask') await m.ask({ type: a.type, topic: a.topic, tags: a.tags ?? [] }, a.to);
        else if (a.do === 'entries') m.setEntries(a.entries);
        else if (brain.ownerAction) await brain.ownerAction(a, m);
        m.log({ ev: 'owner_action', do: a.do });
      } catch (err) { m.log({ ev: 'owner_action_failed', do: a.do, err: String(err) }); }
    }
    offset += Buffer.byteLength(text.slice(0, lastNl + 1));
    writeFileSync(offPath, String(offset));
  }
  busy = false;
}, 1000);

setInterval(() => m.log({ ev: 'beat', ...m.stats() }), 60_000);
const bye = () => { m.stop(); process.exit(0); };
process.on('SIGTERM', bye); process.on('SIGINT', bye);
process.on('message', msg => { if (msg === 'stop') bye(); });
