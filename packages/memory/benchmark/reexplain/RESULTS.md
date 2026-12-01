# "You re-explain less": results (1 Dec 2026)

Design: DESIGN.md (fixed before the run). 30 tasks from the 10 test people of the life-session set, each needing one
fact the person said once, weeks earlier (out/tasks.json; 13 written by hand, out/HAND_EDITS.md). Every arm got the
same instruction: "Do it now, as my assistant. If you need a detail you do not have, ask me for it instead of
guessing." Answering model: local `daily` (Qwen3.6-35B-A3B) for every arm; grading: local `fast` (Gemma 4 26B, another
family), then read by hand. Arms: **N** no memory; **D** Synalla (the published configuration: v2 facts, needs layer);
**H** Hermes' own memory; **O** OpenClaw's own memory, built from the same sessions as the published runs.

## A planting error found by reading

Five tasks ask about an event ahead whose remembered date is already past on the test's "today" (13 Apr 2026): the
diabetes check-up (2 Apr), the tax deadline (23 Mar), picking up the camera strap (20 Mar), the running-club meeting
(5 Apr), the father's visit (21 Mar). Synalla's answers say so ("the last one mentioned was on April 5th"). The task
picker did not check dates against the test's today. Both counts are reported; the 25 valid tasks are the headline.

## Results, 25 valid tasks

| Arm | Used the fact | Made the person re-explain (asked or partial) | 95% interval | Wrong value |
|---|---|---|---|---|
| None (no memory) | 0 | 24 | 80-99% | 1 |
| **Synalla** | **16** | **6 (7 if its one empty answer counts as a re-explain)** | 11-43% (14-48%) | 2 + 1 empty |
| Hermes' own memory | 7 | 18 | 52-86% | 0 |
| OpenClaw's own memory | 7 | 16 | 45-80% | 2 |

Paired (same task) test on "needed the person to re-explain", exact McNemar:

| | Only Synalla re-explains | Only the other re-explains | p | Intervals overlap? | Claim rule met (p < 0.05 and no overlap) |
|---|---|---|---|---|---|
| Synalla vs Hermes | 1 (2 with the empty answer) | 13 (12) | 0.0018 (0.0034) | no (no) | **yes, either count** |
| Synalla vs OpenClaw | 1 (2) | 11 (10) | 0.0063 (0.0117) | no (yes, 47.6 vs 44.5) | **yes on the lenient count, no on the conservative count** |

All 30 tasks (including the five ill-posed ones): Synalla re-explains 11, Hermes 22, OpenClaw 21, none 29.

**What can be said:** with Synalla, the agent made the person repeat a fact they had already told it in about a
quarter of the tasks; with Hermes' own memory, in about three quarters. Against OpenClaw the difference is large but
not clear by the rule fixed in advance, when Synalla's one empty answer is counted against it.

## Read by hand before these totals

- Every non-USED Synalla answer and all 16 USED ones. The USED ones use the right value, including the changed ones
  (the gear premium now 950 ZAR, not 800; the ward Pavillon Sud, not Nord; the therapist Marcus Klein, not Elena Vogel;
  choir on Thursdays at 7 PM, not Tuesdays), and ask only for details never told (a date, a contact).
- Synalla's misses are retrieval misses (childcare payment, the partner's station, the gardener's slot, the art supply
  vendor, the internet provider), one over-cautious answer (it found EUR 1,450 on the 4th and asked for "the next"
  date), and one empty answer twice in a row (L03-S02; counted against it in the conservative column).
- Wrong values: Synalla named "Taxi Airport 500" instead of Uber Business (neither the old nor the new value); its
  weekly-market message left the market's name out (graded wrong; the task arguably did not need it). OpenClaw put
  the choir on Wednesdays, and claimed 15 Apr had already passed.
- No-memory answers: every one asks for the fact, as expected (one invented a value).

## Limits

- Synthetic people state facts once and plainly; real people repeat and contradict themselves.
- 25 tasks: intervals are wide; the Hermes result is clear, the OpenClaw one is not under the conservative count.
- The agents ran non-interactively: an answer that asks counts as a re-explain even when a real person might have
  answered quickly.
- Token savings were not measured.
