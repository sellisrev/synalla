# Agent-session set: the published part

Synthetic coding and assistant sessions for Synalla memory's public benchmark. Rules in [../RULES.md](../RULES.md),
generator in [../generate.py](../generate.py) and [../generate_questions.py](../generate_questions.py), harness in
[../harness](../harness), results in [../RESULTS.md](../RESULTS.md).

- `P1`, `P2`, `P4`, `P6`, `P7`, `P8`: six of the eight fictional people. Each folder holds `timeline.json` (the dated
  events, the ground truth), `index.json` (which events each session reveals) and `sessions/` (40 sessions in Claude
  Code's transcript format, the input every memory system reads).
- `questions.json`: the 105 questions about these six, with reference answers and the sessions they come from.
- `questions_dropped.json`: questions about them that the second-model check rejected, each with its reason.
- `results/`: every system's answer to each question (`answers_A|D|H|O.jsonl`), the blind grader labels
  (`grading_key.json`) and both graders' grades (`grades_claude.json`, `grades_local_fast.json`).
  `node benchmark/agent-sessions/score.mjs` recomputes the published scores from them (Node only, no model).

**Held out:** two of the eight people (P3, P5, picked from the generator seed by sha256(seed + "heldout" + id)) are
kept private, with their 38 questions, so later claims can be checked on data nobody could tune to. A fresh set from
the public generator with a new seed does the same job for anyone.

**One change from what the systems read:** 14 made-up web and e-mail domains that might belong to real organisations
(for example `pixelcraft.de`) were rewritten to `.example` (13 places in the sessions, questions and answers). Nothing
else differs. Everything here is invented; no real person's data is in the set.
