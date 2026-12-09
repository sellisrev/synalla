// SPDX-FileCopyrightText: 2026 Serge Versillé
// SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Synalla-Commercial
//
// One-off: ask the local model, for each synthetic offer, whether using it requires being in the offerer's city.
// Writes <circle>/out/place_bound.json { entryId: true|false }, read by circle.mjs (at-<city> tag) and report.mjs.
import { readFileSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { request } from 'node:http';

const out = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'memory', 'benchmark', 'circle', 'out');
const truth = JSON.parse(readFileSync(join(out, 'truth.json'), 'utf8'));
const post = payload => new Promise((res, rej) => {
  const q = request('http://127.0.0.1:9090/v1/chat/completions', { method: 'POST', headers: { 'content-type': 'application/json' } }, r => {
    let d = ''; r.on('data', c => d += c); r.on('end', () => { try { res(JSON.parse(d)); } catch { rej(new Error(d.slice(0, 200))); } });
  });
  q.on('error', rej); q.end(JSON.stringify(payload));
});
const result = {};
for (const m of truth.members) {
  for (const e of JSON.parse(readFileSync(join(out, m.id, 'entries.json'), 'utf8'))) {
    const prompt = `Someone living in ${m.city} offers this to friends:\n"${e.text}"\n\nCan a friend living in another city use this offer as written (online, by mail, remotely)? Answer with one word: REMOTE if yes, LOCAL if it needs being in ${m.city} (meeting in person, picking something up, physical help).`;
    const j = await post({ model: 'daily', messages: [{ role: 'user', content: prompt }], max_tokens: 4000, temperature: 0 });
    const a = (j.choices?.[0]?.message?.content ?? '').toUpperCase();
    result[e.id] = a.includes('LOCAL') && !a.includes('REMOTE') ? true : a.includes('REMOTE') && !a.includes('LOCAL') ? false : null;
    console.log(e.id, result[e.id], e.text.slice(0, 70));
  }
}
// Settled by hand where the model's answer named both (9 Dec): physical things local, online sessions remote.
Object.assign(result, { 'm01-o6': true, 'm10-o2': true, 'm10-o6': true, 'm13-o2': true, 'm18-o4': true, 'm13-o3': false });
writeFileSync(join(out, 'place_bound.json'), JSON.stringify(result, null, 1));
