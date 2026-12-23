// SPDX-FileCopyrightText: 2026 Serge Versillé
// SPDX-License-Identifier: AGPL-3.0-only OR LicenseRef-Synalla-Commercial
//
// Jobs that may take long (a slow relay, a hook that waits for the owner), a few at a time and fairly: each person's
// jobs run one after another, and people take turns, so nobody's jobs hold up somebody else's.

type Job = () => Promise<void>;

export class Lane {
  /** Jobs that run at once, all people together. */
  static readonly SLOTS = 16;
  /** A job that takes longer goes on, but no longer keeps a slot or its owner's turn: it may never end. */
  static readonly PATIENCE_SECONDS = 30;
  private waiting = new Map<string, (() => void)[]>();
  /** People with a job waiting and none running, in turn. */
  private turns: string[] = [];
  private busy = new Set<string>();
  private timers = new Set<ReturnType<typeof setTimeout>>();
  private closed = false;

  /** Resolves when the job has ended, whether it failed or not. `late` is called if it gives up its place. After close() no job starts, and nothing resolves. */
  run(who: string, job: Job, late: () => void = () => {}): Promise<void> {
    return new Promise(res => {
      const start = () => {
        let over = false;
        const release = () => { if (over) return; over = true; clearTimeout(t); this.timers.delete(t); this.busy.delete(who); this.queue(who); this.next(); };
        const t = setTimeout(() => { release(); late(); }, Lane.PATIENCE_SECONDS * 1000);
        this.timers.add(t);
        void (async () => { try { await job(); } catch { /* the job's own business */ } release(); res(); })();
      };
      const jobs = this.waiting.get(who);
      if (jobs) jobs.push(start); else { this.waiting.set(who, [start]); this.queue(who); }
      this.next();
    });
  }

  private queue(who: string) { if (this.waiting.has(who) && !this.busy.has(who)) this.turns.push(who); }

  private next() {
    while (!this.closed && this.busy.size < Lane.SLOTS && this.turns.length) {
      const who = this.turns.shift()!, jobs = this.waiting.get(who)!, start = jobs.shift()!;
      if (!jobs.length) this.waiting.delete(who);
      this.busy.add(who);
      start();
    }
  }

  close() { this.closed = true; for (const t of this.timers) clearTimeout(t); this.timers.clear(); this.waiting.clear(); this.turns = []; }
}
