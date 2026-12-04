# Raw-RAG on the same sets: rules

Written 1 Dec 2026, after the retrieval check and while the answers ran, before any answer was graded.

## Question

Bao et al., "Is Complex Agentic Memory Always Needed? Naive RAG Is Stronger Than We Thought" (arXiv 2610.30755),
report that a plain retrieval baseline over the raw conversation ("Raw-RAG") beats a dozen agentic memory systems on
public benchmarks. Does it hold on our two sets, against the same Hermes and OpenClaw runs, and against Synalla?

## The arm

**R15**, the paper's method, as far as it is described:
- each session serialized as text, one line per message with its timestamp, headed by the session number and title;
- windows of about 256 tokens (1,024 characters) with 32 tokens (128 characters) of overlap;
- dense search (cosine) for the top 128 windows, a cross-encoder reranker keeps 15;
- each kept window is expanded to the whole messages it touches, and the 15 go to the answering model.

Differences from the paper, fixed in advance: the embedder and reranker are the 0.6B Qwen3 pair Synalla ships
(the paper used the 4B pair or OpenAI + Cohere); the tokens are approximated as 4 characters.

Everything else is the published runs' setup: the same questions (life 460, agent 143), the same prompt as Synalla's
passages-only arm, the local `daily` model (Qwen3.6-35B-A3B), temperature 0.2, today = 2026-04-13.

## Grading

R15's answers are graded blind together with the published answers of Synalla A, Synalla D, Hermes and OpenClaw, in a
fresh grading run with the published graders and rules (Gemma 4 26B local and Claude Opus, 1 / 0.5 / 0; letters
shuffled per question). The published grades are not changed; the fresh run gives all five arms the same graders on the
same day, and its A, D, Hermes and OpenClaw scores are reported next to the published ones as a check of grader drift.

## Reading, fixed now

Both graders pooled, paired bootstrap over questions (10,000 resamples), 95% interval:
- **Raw-RAG beats an agent's own memory** on a set if R15 minus that agent has an interval above 0.
- **Raw-RAG and Synalla A are level** if the interval of R15 minus A contains 0; otherwise the one ahead is better on
  that set.
- Life sessions are also reported without the 36 references the audit found flawed, as published.
- Agent sessions are also reported on the six published people alone.

## What follows for Synalla

- If R15 is ahead of A on both sets, Synalla's passage retrieval changes to the better parts of R15 (shorter windows,
  reranker), measured again on the CPU budget.
- If they are level, A stays; R15's smaller context (about 15k characters instead of 33k) is noted as a cheaper option.
- If R15 is behind, nothing changes.
