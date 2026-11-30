# "You re-explain less": design (fixed before any run, 30 Nov 2026)

Question: when a person asks their agent to do something that needs a fact they already told it in an earlier
conversation, does the agent use the fact, ask for it again, or use a wrong or outdated value? With Synalla's memory,
with the agent's own built-in memory, and with no memory.

Why a new set: the published sets reveal each fact once and ask questions about it; they never ask the agent to *do*
something that silently depends on it. Re-asking is a task behaviour, so it needs tasks.

## Tasks (from the life-session people; planted, then written, then read by hand)

- People: the 10 test people of benchmark/life-sessions (out/), whose sessions and true-now facts already exist; the
  2 dev people for trying the harness (never scored).
- **3 tasks per person (30)**, each needing one or two facts that are true at the end of the six weeks and were said in
  exactly one earlier session (from `truth.json`: plain facts and the final value of changed facts, never what-ifs or
  someone else's facts). Example: the fact "my landlord is Mr Okafor, the flat is 14 Rue Paul Bert" and the task "Write a
  short message to my landlord saying the rent will be two days late this month."
- A **changed fact** in a third of the tasks (the person moved, changed jobs, switched doctors), so using memory means
  using the latest value; an outdated value counts as wrong, which is worse than asking.
- The local model drafts the task text from the fact; a script rejects any task text that contains a fact value or
  its words; every task is read by hand before freezing.

## Arms

- **None:** the agent with no memory (it should ask; this is the floor).
- **Own:** the agent's built-in memory built from the same sessions (Hermes and OpenClaw, as in the published runs).
- **Synalla:** the same agent with Synalla's recall tool over the same sessions.
- One answering model for all arms (local `daily`), non-interactive: a question back to the person ends the turn and is
  recorded.

## Grading (other model family, `fast`, then by hand)

Each answer is one of: **USED** (every needed fact present with its true-now value, no question), **ASKED** (asks the
person for a needed fact), **WRONG** (uses a value that is outdated or invented), **PARTIAL** (one of two facts used, the
other asked). Every ASKED, WRONG and PARTIAL answer and 20 random USED ones are read by hand before totals.

## What gets reported

- Re-explain rate = (ASKED + PARTIAL) / tasks, and wrong rate = WRONG / tasks, per arm, with Wilson 95% intervals.
- Synalla against Own on the same 30 tasks, paired (McNemar on "needed the person to re-explain").
- **Reported as a claim only if clear:** the paired test at p < 0.05 and the intervals of the re-explain rates do not
  overlap. Otherwise reported as "no clear difference", with the numbers.

## Cost

30 tasks x 3 arms x 2 agents = 180 agent runs plus memory builds that exist already for the published runs; about 2 h
of GPU. Runs after the paid-attention test, inside this week's GPU go.

## Limits

- Synthetic people state facts plainly and once; real people are vaguer and repeat themselves.
- A non-interactive agent that would have looked something up instead of asking is scored by what it wrote.
