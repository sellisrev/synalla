# First-run page: can the built-in model say what it knows about you? (30 Nov 2026)

Built-in Gemma 4 E4B (QAT Q4_0) on the processor of a 16-core desktop, five published sessions of person P1
(`benchmark/agent-sessions/set/P1`), compared by eye with the timeline. Scripts in this folder.

| Prompt | Time per session | Timeline events found (of 6) | Noise |
|---|---:|---|---|
| Extraction v2 (the fact layer's prompt) | 53 s | 2 partly (partner, run), the phone purchase missed | most lines are code details or values left out ("work_decision \| deployment_date") |
| About the person only (`e4b_profile_probe.mjs`) | 65 s | 3 in full with values (phone bought at Fnac for €1,399; Go to Rust; Tokio and Serde), 2 partly (anniversary dinner without the restaurant, the run without the time), 1 missed (a test crash) | about a third (commit messages, branch names) |

Decision: the first-run page uses the person-only prompt, fills in as sessions are read (newest first), and lets the
owner correct or forget every line. On a laptop, expect about two minutes a session; the page says so.
