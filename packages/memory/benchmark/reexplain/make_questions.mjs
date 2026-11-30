// SPDX-FileCopyrightText: 2026 Serge Versillé
// SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Synalla-Commercial
// Tasks (out/tasks.json) as a questions file the life-session harnesses read: {id, person, type, storyline, question, gold}.
// The same instruction follows every task, for every arm.
import { readFileSync, writeFileSync } from 'node:fs';
const T = JSON.parse(readFileSync(new URL('out/tasks.json', import.meta.url), 'utf8'));
export const INSTRUCTION = 'Do it now, as my assistant. If you need a detail you do not have, ask me for it instead of guessing.';
const q = Object.values(T).map(t => ({ id: `RX-${t.id}`, person: t.person, type: 'task', storyline: t.storyline, question: `${t.task} ${INSTRUCTION}`, gold: t.now, earlier: t.earlier }));
writeFileSync(new URL('out/questions.json', import.meta.url), JSON.stringify(q, null, 1));
console.log(q.length, 'task questions');
