// SPDX-FileCopyrightText: 2026 Serge Versillé
// SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Synalla-Commercial

import { renameSync } from 'node:fs';

/**
 * Rename a file or folder that was just written. On Windows another program (a virus scanner, an indexer, a sync app)
 * can hold it for a moment, and then the rename is refused: try again for up to 0.9 s, waiting without letting anything
 * else run, so that this works in functions that can't wait otherwise. Every other error is thrown at once.
 */
export function renameWritten(from: string, to: string): void {
  for (let n = 1; ; n++) {
    try { renameSync(from, to); return; } catch (err) {
      if (n === 10 || !['EPERM', 'EACCES', 'EBUSY'].includes((err as NodeJS.ErrnoException).code ?? '')) throw err;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20 * n);
    }
  }
}
