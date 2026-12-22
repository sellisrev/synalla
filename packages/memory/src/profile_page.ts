// SPDX-FileCopyrightText: 2026 Serge Versillé
// SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Synalla-Commercial

// The first-run page: "What your memory knows about you". Served on this computer only, while the profile is read in
// the background; the owner sees each line with where it came from and can forget or correct it in one click. Also
// shows the recovery code once, until the owner says it is saved (the installer has no window to show it in).
// Hardening as the reveal page: loopback only, Host header checked, a 128-bit secret in every path, no scripts, no
// outside resources, forms post to this page only. Plain HTML forms, so it works without JavaScript.

import { createServer, type IncomingMessage, type Server } from 'node:http';
import { randomBytes } from 'node:crypto';
import { looseEnd, workDetail } from './profile.ts';
import { PRIVATE_KINDS, PRIVATE_KIND_NAMES, isFullName, type PrivateValue } from './private_values.ts';
import { CATEGORIES, CATEGORY_NAMES, type AgentAccess, type Category, type Preset } from './sensitivity.ts';

export interface ProfileView {
  owner(): string;
  setOwner(name: string): void;
  progress(): { read: number; total: number; reading: boolean; secsPerRecord: number | null };
  lines(): { lid: number; date: string; source: string; text: string; quote: string; status: string; correction: string | null }[];
  change(lid: number, change: { forget: true } | { done: true } | { correction: string }): boolean;
  /** The recovery code while the owner has not confirmed saving it, else null. */
  recoveryCode(): string | null;
  recoverySaved(): void;
  /** What each agent may read (sensitivity.ts): a preset in two clicks, categories one by one for those who want. */
  access?: { agents(): { id: string; name: string; access: AgentAccess }[]; set(id: string, a: AgentAccess): void };
  /** The owner's private values (private_values.ts). `set` returns what is wrong with the value, or null; `own` says whether a name is the owner's own. */
  privates?: { list(): (PrivateValue & { added: boolean; on: boolean })[]; set(kind: string, value: string, on: boolean, own?: boolean): string | null };
}

function privateSection(v: ProfileView, base: string, problem: string | null): string {
  if (!v.privates) return '';
  const hidden = (name: string, value: string | number) => `<input type="hidden" name="${name}" value="${value}">`;
  // whose name it is, for names that have a first name and a surname
  const whose = (x: PrivateValue & { on: boolean }) => x.kind !== 'name' || !x.on || !isFullName(x.value) ? '' : `
<form method="post" action="${base}/private" class="acts">${hidden('kind', 'name')}${hidden('value', esc(x.value))}${hidden('on', 1)}${hidden('own', x.owner ? 0 : 1)}<button>${x.owner ? 'My first name is private too' : 'This is my own name'}</button></form>`;
  const row = (x: ReturnType<NonNullable<ProfileView['privates']>['list']>[number]) => `<li><p class="line">${esc(x.value)} <span class="tag">${x.owner ? 'Your own name: your first name alone may be sent' : esc(PRIVATE_KIND_NAMES[x.kind])}${x.on ? '' : ', may be sent'}</span></p>
<form method="post" action="${base}/private" class="acts"><input type="hidden" name="kind" value="${x.kind}"><input type="hidden" name="value" value="${esc(x.value)}"><input type="hidden" name="on" value="${x.on ? 0 : 1}"><button>${x.added ? 'Remove' : x.on ? 'Not private' : 'Keep private'}</button></form>${whose(x)}</li>`;
  return `<h2 id="private">Never sent without asking you</h2><p class="note">If a message your agent wants to send to someone contains one of these, it is stopped and you are asked first. Other spellings and phone formats are recognised; a description in other words is not. A name that is also a word (Rose, Koch) counts only where it is used as a name. You can sign with your own first name; your surname is stopped, and so is the first name of anyone else on the list. Your memory filled in what it knows; add what is missing.</p>
${problem ? `<p class="note" role="alert"><strong>${esc(problem)}</strong></p>` : ''}<ul>${v.privates.list().map(row).join('\n')}</ul>
<form method="post" action="${base}/private" class="who"><label>Kind <select name="kind">${PRIVATE_KINDS.map(k => `<option value="${k}">${PRIVATE_KIND_NAMES[k]}</option>${k === 'name' ? '<option value="own_name">My own name</option>' : ''}`).join('')}</select></label><input name="value" aria-label="Value to keep private" placeholder="Value to keep private" maxlength="200"><input type="hidden" name="on" value="1"><button>Add</button></form>`;
}

const PRESET_WORDS: Record<Preset, string> = { all: 'Everything', everyday: 'Everyday records only', custom: 'Everyday records, plus the categories ticked below' };
function accessSection(v: ProfileView, base: string): string {
  const agents = v.access?.agents() ?? [];
  if (!agents.length) return '';
  const row = (a: (typeof agents)[number]) => {
    const allowed = new Set(a.access.preset === 'all' ? CATEGORIES : a.access.preset === 'custom' ? (a.access.allow ?? []) : []);
    return `<li><form method="post" action="${base}/access/${esc(a.id)}"><p class="line">${esc(a.name)}</p>
<div class="acts">${(['all', 'everyday', 'custom'] as Preset[]).map(p => `<label><input type="radio" name="preset" value="${p}"${a.access.preset === p ? ' checked' : ''}> ${PRESET_WORDS[p]}</label>`).join(' ')}</div>
<details><summary>Choose categories</summary><div class="acts">${CATEGORIES.map(c => `<label><input type="checkbox" name="allow" value="${c}"${allowed.has(c) ? ' checked' : ''}> ${esc(CATEGORY_NAMES[c])}</label>`).join(' ')}</div></details>
<div class="acts"><button>Save</button></div></form></li>`;
  };
  return `<h2>What each agent can see</h2><p class="note">Every agent sees your everyday records. Health, money, family, love life, beliefs and legal matters go only to the agents you allow. Agents that can be reached from public chats start with everyday records only. Synalla spots these topics by their words and by your relatives' names: in tests, "everyday records only" kept 96 in 100 such passages away; keeping back a single topic catches about 60 to 85 in 100.</p><ul>${agents.map(row).join('\n')}</ul>`;
}

const esc = (s: string) => s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] as string));
const SOURCES: Record<string, string> = { 'claude-code': 'a Claude Code session', hermes: 'a Hermes session', openclaw: 'an OpenClaw session', mail: 'a mail', notes: 'a note' };

function render(v: ProfileView, base: string, problem: string | null = null): string {
  const p = v.progress(), lines = v.lines(), code = v.recoveryCode();
  const left = p.total - p.read;
  const eta = p.reading && p.secsPerRecord && left > 0 ? ` About ${Math.max(1, Math.round(left * p.secsPerRecord / 60))} minutes left; you can close this page and come back.` : '';
  const status = p.total === 0 ? 'No records yet. Use your agents as usual; this page fills in as your memory grows.'
    : p.reading ? `Reading your records on this computer: ${p.read} of ${p.total} done, newest first.${eta}`
    : `Read ${p.read} of ${p.total} records.`;
  const rec = code ? `<section class="key"><h2>Your recovery code</h2><p>With this code and your backup, your memory comes back on a new computer. Without it, it does not. Keep it in your password manager or on paper.</p>
<p class="code">${esc(code)}</p><form method="post" action="${base}/recovery-saved"><button>I have saved it</button></form></section>` : '';
  const card = (l: (typeof lines)[number], loose: boolean) => `<li><p class="line">${esc(l.status === 'corrected' && l.correction ? l.correction : l.text)}${l.status === 'corrected' ? ' <span class="tag">corrected</span>' : l.status === 'done' ? ' <span class="tag">done</span>' : ''}</p>
<details><summary>${esc(l.date.slice(0, 10))}, from ${esc(SOURCES[l.source] ?? l.source)}</summary><blockquote>${esc(l.quote)}</blockquote></details>
<div class="acts">${loose ? `<form method="post" action="${base}/done/${l.lid}"><button>Done</button></form>` : ''}<form method="post" action="${base}/forget/${l.lid}"><button>Forget this</button></form>
<form method="post" action="${base}/correct/${l.lid}" class="fix"><input name="text" aria-label="Correct it" placeholder="Correct it: write what is true" maxlength="500"><button>Save</button></form></div></li>`;
  // Loose ends first, then the owner's life, then work: newest first within each (the store's order).
  const open = lines.filter(l => l.status === 'shown' && looseEnd(l.text));
  const rest = lines.filter(l => !open.includes(l));
  const life = rest.filter(l => !workDetail(l.text)), work = rest.filter(l => workDetail(l.text));
  const section = (title: string, note: string, ls: typeof lines, loose: boolean) => ls.length
    ? `<h2>${title}</h2>${note ? `<p class="note">${note}</p>` : ''}<ul>${ls.map(l => card(l, loose)).join('\n')}</ul>` : '';
  const items = section('Loose ends', 'Things you said you would do or still need. Mark them done when they are.', open, true)
    + section('Your life', '', life, false) + section('Your work', '', work, false);
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer">${p.reading ? '<meta http-equiv="refresh" content="30">' : ''}<title>What your memory knows about you</title><style>
:root{--bg:#f7f8f6;--fg:#1b1f1d;--muted:#5f6763;--line:#dde2de;--card:#fff;--accent:#1f6f5c}
@media (prefers-color-scheme:dark){:root{--bg:#141716;--fg:#e8ece9;--muted:#9aa39e;--line:#2b312e;--card:#1b1f1d;--accent:#5ec2a6}}
body{margin:0;background:var(--bg);color:var(--fg);font:16px/1.55 system-ui,sans-serif}
main{max-width:720px;margin:0 auto;padding:32px 16px 64px}h1{font-size:24px;margin:0 0 6px}h2{font-size:17px;margin:20px 0 6px}
p.note{color:var(--muted);margin:0 0 20px}ul{list-style:none;padding:0;margin:0}li{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:14px 16px;margin:0 0 10px}
.line{margin:0 0 6px;font-weight:500}details{color:var(--muted);font-size:14px}blockquote{margin:6px 0 0;padding-left:10px;border-left:3px solid var(--line)}
.acts{display:flex;flex-wrap:wrap;gap:8px;margin-top:8px}.fix{display:flex;gap:6px;flex:1;min-width:240px}input{flex:1;min-width:0;font:inherit;padding:4px 8px;border:1px solid var(--line);border-radius:6px;background:var(--bg);color:var(--fg)}
button{font:inherit;font-size:14px;padding:4px 12px;border-radius:6px;border:1px solid var(--line);background:var(--bg);color:var(--fg);cursor:pointer}button:focus-visible,input:focus-visible{outline:2px solid var(--accent)}
.tag{font-size:12px;color:var(--accent);font-weight:400}.key{border:2px solid var(--accent);border-radius:10px;padding:14px 16px;margin:0 0 24px}.code{font:18px ui-monospace,monospace;letter-spacing:.04em;word-break:break-all}
.who{display:flex;flex-wrap:wrap;gap:6px;align-items:center;margin:0 0 20px}
</style></head><body><main>
<h1>What your memory knows about you</h1>
<p class="note">A small model read these on this computer; nothing here left it. Each line shows the words it came from. Forget or correct anything that is wrong: your agents see the correction too.</p>
${rec}
<form method="post" action="${base}/name" class="who"><label for="owner">Your name, as your records use it:</label><input id="owner" name="name" value="${esc(v.owner())}" maxlength="80"><button>Save</button></form>
<p class="note">${esc(status)}</p>
${items}
${privateSection(v, base, problem)}
${accessSection(v, base)}
</main></body></html>`;
}

async function body(req: IncomingMessage): Promise<URLSearchParams> {
  let b = '';
  for await (const d of req) { b += d; if (b.length > 4000) break; }
  return new URLSearchParams(b);
}

/** Start the page on a free loopback port; returns its link (with the secret) and a way to stop it. */
export async function startProfilePage(v: ProfileView): Promise<{ url: string; close(): void; lastSeen(): number }> {
  const secret = randomBytes(16).toString('hex'), base = `/p/${secret}`;
  let host = '', seen = Date.now(), problem: string | null = null;
  const head = { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'x-frame-options': 'DENY',
    'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'" };
  const server: Server = createServer((req, res) => {
    const path = (req.url ?? '').split('?')[0] ?? '';
    const origin = req.headers.origin, site = req.headers['sec-fetch-site'];
    // The page's own forms post with Origin "null" (it sends no referrer), so "null" alone cannot tell them from a
    // sandboxed frame on another site; browsers also say where a request comes from, and only same-origin posts pass
    // (security review, 30 Nov 2026). The secret path still guards clients that send neither header.
    const ok = req.headers.host === host && (path === base || path.startsWith(base + '/'))
      && (req.method === 'GET' || (req.method === 'POST' && (origin === undefined || origin === `http://${host}` || origin === 'null')
        && (site === undefined || site === 'same-origin')));
    if (!ok) { res.writeHead(404, { ...head, 'content-type': 'text/plain; charset=utf-8' }).end('Not found.'); return; }
    seen = Date.now();
    if (req.method === 'GET') { res.writeHead(200, { ...head, 'content-type': 'text/html; charset=utf-8' }).end(render(v, base, problem)); problem = null; return; }
    void body(req).then(f => {
      const rest = path.slice(base.length);
      const m = /^\/(forget|done|correct)\/(\d{1,12})$/.exec(rest);
      if (m) v.change(Number(m[2]), m[1] === 'forget' ? { forget: true } : m[1] === 'done' ? { done: true } : { correction: f.get('text') ?? '' });
      else if (rest === '/name') { const n = (f.get('name') ?? '').trim(); if (n) v.setOwner(n.slice(0, 80)); }
      else if (rest === '/recovery-saved') v.recoverySaved();
      else if (rest === '/private' && v.privates) {
        const kind = f.get('kind') ?? '', own = kind === 'own_name' || f.get('own') === '1' ? true : f.get('own') === '0' ? false : undefined;
        problem = v.privates.set(kind === 'own_name' ? 'name' : kind, f.get('value') ?? '', f.get('on') === '1', own);
      }
      else if (/^\/access\/[a-z0-9][a-z0-9-]{0,39}$/.test(rest) && v.access) {
        const p = f.get('preset'), allow = f.getAll('allow').filter(c => (CATEGORIES as readonly string[]).includes(c)) as Category[];
        // the choice decides; the boxes count only under the third choice (boxes ticked by an earlier "everything" must
        // not keep everything when the owner switches to everyday records only)
        const preset: Preset = p === 'custom' ? 'custom' : p === 'all' ? 'all' : 'everyday';
        v.access.set(rest.slice('/access/'.length), preset === 'custom' ? { preset, allow } : { preset });
      }
      res.writeHead(303, { ...head, location: base }).end();
    }).catch(() => { res.writeHead(400, head).end(); });
  });
  await new Promise<void>((done, fail) => { server.once('error', fail); server.listen(0, '127.0.0.1', () => done()); });
  host = `127.0.0.1:${(server.address() as { port: number }).port}`;
  return { url: `http://${host}${base}`, close: () => server.close(), lastSeen: () => seen };
}
