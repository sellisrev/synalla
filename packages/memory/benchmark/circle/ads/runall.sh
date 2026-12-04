#!/bin/bash
# Full paid-attention runs, in order; each resumes. Log: out/runs.log
cd "$(dirname "$0")"
for r in L P G E; do node run.mjs judge --run $r || { echo "RUN $r FAILED"; exit 1; }; done
node run.mjs score > out/score.txt 2>&1
echo ALL-RUNS-DONE
