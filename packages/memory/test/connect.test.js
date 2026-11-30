// SPDX-FileCopyrightText: 2026 Serge Versillé
// SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Synalla-Commercial

// Finding and connecting agents, in temporary folders only (never the real home of the machine running the tests).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { connectAll, disconnectAll, jsoncTopLevel, SERVER_NAME } from '../src/connect.ts';

const SERVER = { command: 'C:\\Program Files\\Synalla\\node.exe', args: ['C:\\Program Files\\Synalla\\app\\bin\\synalla-memory.mjs', 'serve'] };

function sandbox(clis = []) {
  const root = mkdtempSync(join(tmpdir(), 'synalla-connect-'));
  const home = join(root, 'home'), appData = join(root, 'appdata'), data = join(root, 'data');
  mkdirSync(home, { recursive: true }); mkdirSync(appData, { recursive: true });
  const calls = [], added = new Set();
  const env = {
    home, appData, has: c => clis.includes(c),
    run(cmd, args) {
      calls.push([cmd, ...args].join(' '));
      if (args[0] === 'mcp' && args[1] === 'get') return { status: added.has(cmd) ? 0 : 1, out: '' };
      if (args[1] === 'add') {
        added.add(cmd);
        if (cmd === 'openclaw') { mkdirSync(join(home, '.openclaw'), { recursive: true }); writeFileSync(join(home, '.openclaw', 'openclaw.json'), JSON.stringify({ mcp: { servers: { [args[2]]: {} } } })); }
        return { status: 0, out: 'Added' };
      }
      if (args[1] === 'remove') { added.delete(cmd); return { status: 0, out: 'Removed' }; }
      return { status: 1, out: 'unknown' };
    },
  };
  return { root, home, appData, data, env, calls, done: () => rmSync(root, { recursive: true, force: true }) };
}

test('JSONC: finds a top-level key past comments and strings', () => {
  const t = '{\n  // "mcp": { not this }\n  "a": "{\\"mcp\\": 1}",\n  /* "mcp": {} */\n  "mcp": { }\n}';
  const r = jsoncTopLevel(t, 'mcp');
  assert.equal(t.slice(r.value - 1, r.value), '{');
  assert.ok(r.value > t.indexOf('/* "mcp"'));
  assert.equal(r.empty, true);
  assert.equal(jsoncTopLevel('{"x": {"mcp": {}}}', 'mcp').value, -1);
});

test('nothing installed: every agent reported as not found, nothing written', () => {
  const s = sandbox();
  try {
    const out = connectAll(s.env, SERVER, s.data);
    assert.deepEqual(out.map(o => o.status), Array(6).fill('not found'));
    assert.deepEqual(readdirSync(s.home), []);
    assert.deepEqual(s.calls, []);
  } finally { s.done(); }
});

test('every agent connected once, idempotent on a second run, and fully undone', () => {
  const s = sandbox(['claude', 'openclaw']);
  try {
    mkdirSync(join(s.appData, 'Claude'));
    writeFileSync(join(s.appData, 'Claude', 'claude_desktop_config.json'), JSON.stringify({ mcpServers: { other: { command: 'x' } }, theme: 'dark' }));
    mkdirSync(join(s.home, '.codex'));
    writeFileSync(join(s.home, '.codex', 'config.toml'), 'model = "o4"\n');
    mkdirSync(join(s.home, '.config', 'opencode'), { recursive: true });
    const oc = '{\n  "$schema": "https://opencode.ai/config.json",\n  // my notes\n  "permission": { "edit": "ask" }\n}\n';
    writeFileSync(join(s.home, '.config', 'opencode', 'opencode.jsonc'), oc);
    mkdirSync(join(s.home, '.hermes'));
    const hy = 'model:\n  default: daily\nmcp_servers:\n    github:\n      command: "gh"\n';
    writeFileSync(join(s.home, '.hermes', 'config.yaml'), hy);

    const first = connectAll(s.env, SERVER, s.data);
    assert.deepEqual(Object.fromEntries(first.map(o => [o.agent, o.status])),
      { 'claude-code': 'connected', 'claude-desktop': 'connected', codex: 'connected', opencode: 'connected', hermes: 'connected', openclaw: 'connected' });
    assert.ok(s.calls.some(c => c.startsWith(`claude mcp add --scope user ${SERVER_NAME} -- ${SERVER.command}`)));
    const desk = JSON.parse(readFileSync(join(s.appData, 'Claude', 'claude_desktop_config.json'), 'utf8'));
    assert.deepEqual(desk.mcpServers[SERVER_NAME], { command: SERVER.command, args: [...SERVER.args, '--agent', 'claude-desktop'] }); // each agent under its own name
    assert.equal(desk.theme, 'dark');
    assert.match(readFileSync(join(s.home, '.codex', 'config.toml'), 'utf8'), /\[mcp_servers\.synalla-memory\]\ncommand = "C:\\\\Program Files/);
    const ocNow = readFileSync(join(s.home, '.config', 'opencode', 'opencode.jsonc'), 'utf8');
    assert.match(ocNow, /\/\/ my notes/);
    const parsed = JSON.parse(ocNow.replace(/^\s*\/\/.*$/gm, ''));
    assert.deepEqual(parsed.mcp[SERVER_NAME], { type: 'local', command: [SERVER.command, ...SERVER.args, '--agent', 'opencode'], enabled: true });
    assert.deepEqual(parsed.permission, { edit: 'ask' });
    const hNow = readFileSync(join(s.home, '.hermes', 'config.yaml'), 'utf8');
    assert.match(hNow, /mcp_servers:\n {4}synalla-memory:\n {6}command: /);
    assert.match(hNow, /github:\n/);
    assert.ok(readdirSync(join(s.data, 'config-backups')).length >= 4, 'files backed up before editing');

    const again = connectAll(s.env, SERVER, s.data);
    assert.deepEqual(again.map(o => o.status), Array(6).fill('already'));

    const undone = disconnectAll(s.env, s.data);
    assert.ok(undone.every(u => u.ok), JSON.stringify(undone));
    assert.deepEqual(JSON.parse(readFileSync(join(s.appData, 'Claude', 'claude_desktop_config.json'), 'utf8')), { mcpServers: { other: { command: 'x' } }, theme: 'dark' });
    assert.equal(readFileSync(join(s.home, '.codex', 'config.toml'), 'utf8'), 'model = "o4"\n');
    assert.equal(readFileSync(join(s.home, '.config', 'opencode', 'opencode.jsonc'), 'utf8'), oc);
    assert.equal(readFileSync(join(s.home, '.hermes', 'config.yaml'), 'utf8'), hy);
    assert.ok(s.calls.includes(`claude mcp remove --scope user ${SERVER_NAME}`) && s.calls.includes(`openclaw mcp remove ${SERVER_NAME}`));
  } finally { s.done(); }
});

test('new config files are created where an agent has none, and removed on undo; owner edits survive undo', () => {
  const s = sandbox(['opencode']);
  try {
    connectAll(s.env, SERVER, s.data);
    const f = join(s.home, '.config', 'opencode', 'opencode.json');
    assert.ok(existsSync(f));
    assert.deepEqual(JSON.parse(readFileSync(f, 'utf8')).mcp[SERVER_NAME].command[0], SERVER.command);
    disconnectAll(s.env, s.data);
    assert.equal(existsSync(f), false);

    mkdirSync(join(s.home, '.hermes'));
    writeFileSync(join(s.home, '.hermes', 'config.yaml'), 'mcp_servers: {}\n');
    connectAll(s.env, SERVER, s.data);
    assert.match(readFileSync(join(s.home, '.hermes', 'config.yaml'), 'utf8'), /^mcp_servers:\n {2}synalla-memory:\n {4}command: /);
    writeFileSync(join(s.home, '.hermes', 'config.yaml'), 'owner rewrote this file\n');
    const u = disconnectAll(s.env, s.data);
    assert.equal(u.find(x => x.agent === 'hermes').ok, false);
    assert.equal(readFileSync(join(s.home, '.hermes', 'config.yaml'), 'utf8'), 'owner rewrote this file\n');
  } finally { s.done(); }
});
