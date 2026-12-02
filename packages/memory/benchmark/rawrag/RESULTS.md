# Raw-RAG on the same sets: results (2 Dec 2026)

Rules: [RULES.md](RULES.md), written before any grade. The paper: Bao et al., "Is Complex Agentic Memory Always
Needed? Naive RAG Is Stronger Than We Thought" (arXiv 2610.30755). **R15** is its Raw-RAG: raw sessions with message
timestamps, ~256-token windows, dense top 128, reranked to 15, expanded to whole messages. Same questions, prompt and
answering model (`daily`, Qwen3.6-35B-A3B) as the published runs; all five systems graded blind together, in one fresh
run, by Claude Opus and Gemma 4 26B.

## Answers

| System | Life sessions (460 q) | Life, without the 36 flawed references (424 q) | Agent sessions (143 q) | Agent, published 6 people (105 q) |
|---|---:|---:|---:|---:|
| Synalla D: passages, facts and needs | **88.0** | **91.4** | 84.1 | 79.3 |
| **Raw-RAG (R15)** | 84.5 | 88.7 | **86.5** | **82.6** |
| Synalla A: passages only | 84.2 | 88.6 | 83.6 | 78.6 |
| OpenClaw, its own memory | 68.7 | 72.0 | 76.7 | 73.6 |
| Hermes, its own memory | 67.1 | 69.9 | 81.8 | 81.0 |

Raw-RAG minus each, both graders pooled, paired bootstrap (95% interval):

| | Life (460) | Agent (143) |
|---|---|---|
| minus Synalla D | **−3.5** (−6.1 to −1.0) | +2.4 (−0.9 to +6.1) |
| minus Synalla A | +0.3 (−1.7 to +2.3) | +3.0 (−0.7 to +7.2) |
| minus Hermes | **+17.4** (+13.6 to +21.4) | +4.7 (−0.5 to +10.0) |
| minus OpenClaw | **+15.8** (+11.8 to +19.8) | **+9.8** (+3.3 to +16.4) |

The fresh grading reproduces the published scores within about a point (life: D 88.0 against 87.7, A 84.2 against
83.9, OpenClaw 68.7 against 68.8, Hermes 67.1 against 67.6; agent: within 1.1).

By question type, life sessions (both graders):

| Type | n | D | R15 | A | OpenClaw | Hermes |
|---|---:|---:|---:|---:|---:|---:|
| now | 121 | 91 | 92 | 91 | 61 | 59 |
| fact | 94 | 90 | 86 | 85 | 72 | 75 |
| when | 62 | 85 | 76 | 72 | 65 | 69 |
| before | 54 | 92 | 89 | 94 | 86 | 74 |
| whose | 54 | 82 | 83 | 85 | 67 | 63 |
| none | 30 | 97 | 100 | 100 | 100 | 100 |
| considered | 18 | 96 | 94 | 94 | 78 | 90 |
| need | 17 | 65 | 56 | 44 | 37 | 6 |
| needs now | 10 | 58 | 2 | 18 | 12 | 25 |

## Reading (by the rules)

- **Raw-RAG beats the agents' own memories:** clearly on life sessions (+16 to +17 points), against OpenClaw on agent
  sessions (+9.8); against Hermes on agent sessions the interval touches 0. The paper's claim holds here.
- **Raw-RAG and Synalla A are level** on both sets (+0.3 and +3.0, both intervals contain 0). Both are plain retrieval
  over the raw text; the paper's recipe and ours land in the same place.
- **Structure still pays where the paper also found it weak:** Synalla D (facts and needs) is ahead of Raw-RAG on life
  sessions (−3.5, interval below 0), from dates, needs and the open-needs list. On agent sessions there is no
  difference.
- **Raw-RAG reads about half the text** for the same score: median prompt 4,490 tokens against 8,565 for A (life),
  5,920 against 9,330 (agent). It needs a reranker for that: without one, its retrieval drops (below).

**For Synalla, by the rule fixed in advance:** A stays the passage default; R15's recipe (short windows, 15 reranked) is
noted as the cheaper-context option where a reranker can run (GPU). Facts and needs remain worth having.

## Retrieval check (no answering model)

Run first, on the same stores, to see whether the arms even find different evidence. For each question with a source:
is the latest session it was written from among the returned records, and (life) do the fact's words appear in what
came back from that session. Synalla's 0.6B embedder and reranker; `retrieval.mjs`, rows in `retrieval_*.jsonl`.

| Arm | Life: fact found (420 q) | Agent: source session found (130 q) | Context (k chars, life / agent) |
|---|---:|---:|---:|
| A25, shipped (BM25 + vectors, 25 chunks) | 96.9 | 93.8 | 33.4 / 36.1 |
| A15 | 94.5 | 92.3 | 20.3 / 21.8 |
| A with reranker, 15 | 97.9 | 95.4 | 18.3 / 21.0 |
| R15, Raw-RAG | 98.1 | 91.5 | 14.6 / 20.5 |
| R15 without reranker | 92.4 | 86.9 | 16.7 / 19.4 |

Every arm finds the evidence almost every time: these memories are small (about 50 sessions a person), so the gaps in
the answer scores come from reading and weighing records, not from finding them. Without its reranker, Raw-RAG falls
5.7 points on life sessions and 4.6 on agent sessions, below shipped A (−4.5 and −6.9 against A, both intervals below
0), as in the paper's own ablation.

## Limits

- The paper's embedder and reranker were the 4B Qwen3 pair (or OpenAI + Cohere); this used the 0.6B pair Synalla ships.
  Windows are 1,024 characters for ~256 tokens.
- Synthetic people, one answering model, one run per arm. The memories are small; on a person's years of mail the
  retrieval step matters more and the arms may separate.
- R15 had 3 empty answers on life sessions (the model's thinking used its 8,000 tokens), A had 2 and D had 4; empty
  answers are kept and graded, as in the published runs.
- Grading is not fully blind (Hermes and OpenClaw answer styles show).

Files: `lib.mjs` (the arms), `retrieval.mjs`, `answer.mjs`, `grade_chain.sh`, `score.py`; answers and grades stay in
the local, unpublished `runs/` folder, like the published runs' working folders.
