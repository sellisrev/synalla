// SPDX-FileCopyrightText: 2026 Serge Versillé
// SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Synalla-Commercial

// End-to-end demo of the first-run page on synthetic data: a fresh memory in <home> (whose models/ folder already
// holds the built-in models), the published sessions of one synthetic person imported, then `profile`.
// Only the given sessions folder is read, never the real ~/.claude. Usage:
//   node benchmark/first_run/demo.mjs <home> <claude projects folder> <owner name> [--limit N]
import { main, defaultEnv } from '../../src/cli.ts';

const [home, projects, owner, ...rest] = process.argv.slice(2);
const env = { ...defaultEnv(), home, claudeProjects: projects, hermesDb: home + '/no-hermes.db', openclawDir: home + '/no-openclaw', userHome: home,
  codexHome: undefined, opencodeDb: undefined, piDir: undefined, // never the owner's real sessions
  connectEnv: { home, appData: home, has: () => false, run: () => ({ status: 1, out: '' }) }, openUrl: () => {} };
const run = async args => { const c = await main(args, env); if (c !== 0) throw new Error(`${args[0]} failed`); };
await run(['init', '--no-embed']);
await run(['import']);
const fs = await import('node:fs');
const c = JSON.parse(fs.readFileSync(home + '/config.json', 'utf8')); c.owner = owner; c.check = { builtin: 'gemma-4-e4b' };
fs.writeFileSync(home + '/config.json', JSON.stringify(c, null, 1));
await run(['profile', ...rest]);
