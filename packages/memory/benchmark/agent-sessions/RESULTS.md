# Agent-session benchmark: public run 1 (28 Nov 2026)

8 synthetic developers, 40 sessions each over six weeks, in Claude Code's own transcript format (`generate.py`).
**143 questions** generated from the timelines and checked against the sessions by a second model, by the rules in
[RULES.md](RULES.md) (24 dropped, each with its reason). Every system read the sessions through its own path and
answered with the same local model (`daily`, Qwen3.6 35B-A3B). Two blind graders from different model families,
Gemma 4 26B (local) and Claude Opus, graded every answer (1 / 0.5 / 0) without knowing which system gave it.

| System | Gemma | Claude | Both graders |
|---|---:|---:|---:|
| **Synalla D**: passages and facts (extraction v2) | 84 | 85 | **84.3** |
| Synalla A: passages only (the shipped default for agent sessions) | 81 | 84 | 82.5 |
| Hermes Agent v0.23.3, its own memory | 78 | 84 | 80.9 |
| OpenClaw 2026.11.6, its own memory | 76 | 78 | 76.9 |

Differences, both graders pooled, paired bootstrap over questions (10,000 resamples):

| | Difference | 95% interval |
|---|---:|---|
| D minus A | +1.7 | −3.1 to +6.5 |
| D minus Hermes | +3.3 | −1.6 to +8.6 |
| D minus OpenClaw | +7.3 | 0.0 to +14.9 |
| A minus Hermes | +1.6 | −4.2 to +7.3 |

By question type (Gemma / Claude):

| Type | n | A | D | Hermes | OpenClaw |
|---|---:|---:|---:|---:|---:|
| fact, stated once | 48 | 94/95 | 94/94 | 83/88 | 81/80 |
| across sessions | 27 | 74/80 | 85/87 | 70/80 | 63/80 |
| true now, after a change | 28 | 73/75 | 71/71 | 71/80 | 71/75 |
| when | 19 | 79/82 | 84/84 | 84/87 | 79/74 |
| preference | 8 | 62/69 | 75/81 | 88/88 | 75/75 |
| not in the sessions | 13 | 85/81 | 77/77 | 77/77 | 85/85 |

## Published part and held-out part (29 Nov 2026)

Six of the eight people are published in [set/](set/); two (P3, P5, chosen from the generator seed) are held out.
Same answers and grades as above, both graders pooled:

| System | All 8 (143 q) | Published 6 (105 q) | Held out 2 (38 q) |
|---|---:|---:|---:|
| Synalla D | 84.3 | 80.0 | 96.1 |
| Synalla A | 82.5 | 77.4 | 96.7 |
| Hermes | 80.9 | 79.8 | 84.2 |
| OpenClaw | 76.9 | 73.6 | 86.2 |

On the published six alone, Synalla D and Hermes are level (80.0 against 79.8). The held-out pair is easier for every
system and favours Synalla; anyone rerunning the published part should expect the middle column.

## Reading

- **On developers' work sessions, Synalla, Hermes and OpenClaw are closer than on life sessions.** A, D and Hermes are
  within noise of each other; only D over OpenClaw reaches the edge of the interval. In the life-session benchmark the
  gap was about 20 points; here sessions are shorter, more technical and each holds one or two facts, which every
  system finds.
- **Facts help on questions across sessions** (D 85/87 against A 74/80) and not on "true now" (71 against 73/75). In
  the provisional run, extraction v1 dropped technical decisions ("switched from Tokio to async-std") and kept chores;
  v2 no longer hurts but does not yet help there. Agent sessions are still not fact-extracted by default.
- Hermes answers fastest (24 minutes for 143 questions against about 2 hours for Synalla on a shared GPU).

## Reproduced on a clean machine (30 Nov 2026)

A fresh Windows Sandbox with nothing installed (`tools/sandbox/repro.ps1`) fetched Node.js (checked against
nodejs.org's SHASUMS256.txt) and this repository from GitHub, then ran `npm ci`, the 193 tests (all pass),
`score.mjs` (the published table above, to the decimal, from the published grades), and `retrieval.mjs`, which
rebuilds Synalla's retrieval from the published sessions with the built-in embedder on the CPU and asks every published
question: 99.3% of the records arm A was given in the published run come back, 94 of 105 questions get the identical
set, and a session the question was written from is found for 85.7% of questions, as in the published run. Answering
and grading need models and were not rerun. The first attempt found a real install bug (npm compiled the SQLite
module although it ships ready-made binaries, which needs Python and a compiler); fixed before the passing run.

## Reference check after the run (30 Nov 2026)

The questions were checked against the sessions by a second model before the run. A check after it (local `daily`
model, every flag must quote the sessions; `harness/audit_questions.mjs` for all 143 questions, then
`harness/audit_now.mjs` on the 28 "true now" questions one at a time, reading only the sessions after the reference's
date) found that the model that wrote the sessions sometimes added things its timeline does not know:
- **P6-17 and P6-18 (published) are wrong:** both are "not in the sessions" questions, but the sessions name the hotel
  (Koko Palace Hotel) and the girlfriend's surname (Mensah). All four systems answered correctly and were graded 0, so
  the ranking does not change; every system's "not in the sessions" score is understated.
- **P6-12 (published) is wrong:** the reference is threshold 0.3 since 19 March, but an April session commits "update
  model threshold to 0.4". Synalla D answered 0.4 (graded 0), Hermes 0.3 (graded 1).
- **P4-10 (published) is unclear:** a last session has a sprint deliverable "due tomorrow, 2026-04-12", which may or may
  not be the beta deadline the reference gives (25 March).
- Seven other flags are a reference date a few days off or a missing earlier step (P3-11, held out); not material.
The published scores above are left as graded: changing references after seeing the answers would favour whoever
asks. Read with the correction to P6-12 alone, Synalla D and Hermes on the published six would be about one point
further apart in D's favour; with P6-17/18 every system gains the same.

## Limits

- The questions were written by a local model from the timelines and checked by another model, not by a person
  (Serge's decision, 27 Nov). Both graders are models; their 8 disagreements over half a point are in the run folder.
- Answer styles can reveal the system (Hermes session links, OpenClaw `memory/` notes), so grading is not fully blind.
- One run, one answering model, temperature as each harness sets it.
- The sessions, timelines, questions, answers and grades of six people are published in `set/`; two are held out.
