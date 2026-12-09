// SPDX-FileCopyrightText: 2026 Serge Versillé
// SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Synalla-Commercial
//
// Before a run: make sure the three strfry relays in WSL are up (WSL stops its VM when idle, taking them down).
import { execFileSync } from 'node:child_process';

const sh = cmd => execFileSync('wsl', ['-d', 'Ubuntu-24.04', '--', 'bash', '/mnt/c/Claude/synalla/packages/net/sim/relays.sh', cmd], { encoding: 'utf8', env: { ...process.env, MSYS_NO_PATHCONV: '1' } });

export function relaysUp() {
  if (!/down/.test(sh('status'))) return;
  console.log('relays were down; starting them');
  sh('start');
  const st = sh('status');
  if (/down/.test(st)) throw new Error('relays did not start:\n' + st);
}
