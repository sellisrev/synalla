// SPDX-FileCopyrightText: 2026 Serge Versillé
// SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Synalla-Commercial

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs, { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { renameWritten } from '../src/rename.ts';
import { folderTarget } from '../src/backup.ts';
import { passphraseKeychain } from '../src/keychain.ts';
import { download } from '../src/models.ts';

/** Run `f` in a new folder while renaming fails with the code `fail(n)` gives for the n-th try; undefined lets it through. Returns the number of tries. */
async function renaming(fail, f) {
  const dir = mkdtempSync(join(tmpdir(), 'rename-')), real = fs.renameSync; let n = 0;
  fs.renameSync = (...x) => { const code = fail(++n); if (code) throw Object.assign(new Error(code), { code }); return real(...x); }; syncBuiltinESMExports();
  try { await f(dir); } finally { fs.renameSync = real; syncBuiltinESMExports(); rmSync(dir, { recursive: true, force: true }); }
  return n;
}
const held = n => n < 3 ? 'EPERM' : undefined;

test('a rename that another program holds up is tried again, ten times at most; any other error is thrown at once', async () => {
  const go = dir => { writeFileSync(join(dir, 'a'), 'x'); renameWritten(join(dir, 'a'), join(dir, 'b')); assert.ok(existsSync(join(dir, 'b'))); };
  for (const code of ['EPERM', 'EACCES', 'EBUSY']) assert.equal(await renaming(n => n < 3 ? code : undefined, go), 3);
  assert.equal(await renaming(() => 'EBUSY', dir => assert.throws(() => go(dir), /EBUSY/)), 10);
  assert.equal(await renaming(() => 'ENOSPC', dir => assert.throws(() => go(dir), /ENOSPC/)), 1);
});

test('a backup piece, a key file and a download each survive a file that is held for a moment', async () => {
  const data = new Uint8Array([1, 2, 3]);
  assert.equal(await renaming(held, async dir => { const t = folderTarget(dir); await t.put('p/x', data); assert.deepEqual(await t.get('p/x'), data); }), 3);
  assert.equal(await renaming(held, dir => { const k = passphraseKeychain(dir, () => 'a long enough passphrase'); k.set('store', data); assert.deepEqual(k.get('store'), data); }), 3);
  assert.equal(await renaming(held, async dir => {
    const asset = { url: 'https://huggingface.co/x/y', size: 3, sha256: createHash('sha256').update(data).digest('hex') };
    await download(asset, join(dir, 'm'), { fetch: async () => new Response(data) }); assert.deepEqual(new Uint8Array(readFileSync(join(dir, 'm'))), data);
  }), 3);
});
