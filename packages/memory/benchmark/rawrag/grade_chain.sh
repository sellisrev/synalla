#!/usr/bin/env bash
# Blind regrade of the published arms plus Raw-RAG (R15) on both sets, by the published graders: Gemma 4 26B (local
# `fast`) and Claude Opus. Runs after answer_chain.log ends with "exit 0".
set -u
B=/c/Claude/synalla/packages/memory/benchmark; R=$B/rawrag; L=$R/grade_chain.log
say() { echo "$(date +%T) $*" >> $L; }
until grep -q "^exit 0" $R/answer_chain.log 2>/dev/null; do grep -q FAILED $R/answer_chain.log 2>/dev/null && { say "answers FAILED, not grading"; exit 1; }; sleep 60; done
declare -A GP=([life]=$B/life-sessions/harness/grade.py [agent]=$B/agent-sessions/harness/grade.py)
declare -A QF=([life]="$(cygpath -w $B/life-sessions/out/questions.json)" [agent]="$(cygpath -w $B/agent-sessions/out/questions.json)")
for s in life agent; do
  python -I -X utf8 ${GP[$s]} make $R/runs/$s A D H O R15 --questions "${QF[$s]}" >> $L 2>&1 || { say "make $s FAILED"; exit 1; }
done
say "grading inputs made"
( for s in life agent; do node $B/life-sessions/harness/grade_claude.mjs $R/runs/$s --model opus --batch 15 --jobs 2 > $R/runs/$s/grade_claude.log 2>&1 || say "claude $s FAILED"; say "claude $s done"; done ) &
for s in life agent; do
  python -I -X utf8 ${GP[$s]} local $R/runs/$s --model fast --questions "${QF[$s]}" > $R/runs/$s/grade_local.log 2>&1 || { say "local $s FAILED"; }
  say "local $s done"
done
wait
for s in life agent; do python -I -X utf8 $R/score.py $R/runs/$s "${QF[$s]}" > $R/runs/$s/SCORE.md 2>&1 || say "score $s FAILED"; done
say "exit 0"
