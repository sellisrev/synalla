#!/bin/bash
# "You re-explain less": answer the 30 tasks in four arms, then grade. Each step resumes. Log: out/run.log
set -u
cd /c/Claude/synalla/packages/memory
export LIFE_SET=test REEXPLAIN_TASK=1
R=benchmark/reexplain/out; Q=$R/questions.json; L=$R/run.log
say() { echo "== $(date -Is) $*" | tee -a $L; }
HPY='C:\AI\hermes\installs\4cc947a3e5ab212d\environments\711a9273c71745809ddc303a35315928\venv\Scripts\python.exe'
QW=$(cygpath -w "$PWD/$Q"); RW=$(cygpath -w "$PWD/$R")
say "answer N"; node benchmark/reexplain/none.mjs $Q $R/answers_N.jsonl >> $L 2>&1 || { say "FAILED N"; exit 1; }
say "answer D"; node --import ./tools/ts-resolve.mjs benchmark/life-sessions/harness/synalla.mjs answer --variant v2 --wants --arm D --questions $Q --out $R/answers_D.jsonl >> $L 2>&1 || { say "FAILED D"; exit 1; }
say "answer H"; (cd /c/AI/tools/src/hermes-agent && HERMES_RUNTIME_DIR='C:\AI\tools\hermes-runtime' "$HPY" -X utf8 'C:\Claude\synalla\packages\memory\benchmark\life-sessions\harness\hermes.py' answer --questions "$QW" --out "$RW\answers_H.jsonl") >> $L 2>&1 || { say "FAILED H"; exit 1; }
say "answer O"; python -I -X utf8 benchmark/life-sessions/harness/openclaw.py answer --questions $Q --out $R/answers_O.jsonl >> $L 2>&1 || { say "FAILED O"; exit 1; }
say "grade"; node benchmark/reexplain/grade.mjs $Q $R/answers_N.jsonl $R/answers_D.jsonl $R/answers_H.jsonl $R/answers_O.jsonl >> $L 2>&1 || { say "FAILED grade"; exit 1; }
say "REEXPLAIN DONE"
