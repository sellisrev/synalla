// SPDX-FileCopyrightText: 2026 Serge Versillé
// SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Synalla-Commercial

// Recomputes the published table of RESULTS.md ("Published 6") from the published grades in set/results: each
// answer is graded 1, 0.5 or 0 by two blind graders who saw letters, not system names (grading_key.json says which
// letter was which system); a system's score is the mean over questions and graders, in %. Node only, no model.
//   node benchmark/agent-sessions/score.mjs [results folder]
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = process.argv[2] ?? join(dirname(fileURLToPath(import.meta.url)), 'set', 'results');
const read = f => JSON.parse(readFileSync(join(dir, f), 'utf8'));
const key = read('grading_key.json');
const graders = ['grades_claude.json', 'grades_local_fast.json'].map(read);
const NAMES = { D: 'Synalla D', A: 'Synalla A', H: 'Hermes', O: 'OpenClaw' };
const sum = {}, n = {};
for (const [qid, letters] of Object.entries(key)) {
  for (const [letter, arm] of Object.entries(letters)) {
    for (const g of graders) {
      const v = g[qid]?.[letter];
      if (typeof v !== 'number') throw new Error(`no grade for ${qid} ${letter}`);
      sum[arm] = (sum[arm] ?? 0) + v; n[arm] = (n[arm] ?? 0) + 1;
    }
  }
}
console.log(`${Object.keys(key).length} questions, ${graders.length} graders pooled\n`);
console.log('| System | Score |\n|---|---:|');
for (const arm of Object.keys(NAMES)) console.log(`| ${NAMES[arm]} | ${(100 * sum[arm] / n[arm]).toFixed(1)} |`);
