"""Scores of a Raw-RAG grading run: each arm's mean over questions and both graders (in %), by question type, and paired
bootstrap differences (10,000 resamples over questions, both graders pooled per question).

  python -I -X utf8 score.py <run dir> <questions.json> [--exclude <ids file>] [--only-people P1,P2]
"""
import json, random, sys
from collections import defaultdict
from pathlib import Path

run, qfile = Path(sys.argv[1]), Path(sys.argv[2])
arg = lambda k: sys.argv[sys.argv.index(k) + 1] if k in sys.argv else None
qs = {q['id']: q for q in json.load(open(qfile, encoding='utf-8'))}
key = json.load(open(run / 'grading_key.json', encoding='utf-8'))
graders = [json.load(open(run / f, encoding='utf-8')) for f in ('grades_claude.json', 'grades_local_fast.json')]
excl = set(open(arg('--exclude'), encoding='utf-8').read().replace(',', ' ').split()) if arg('--exclude') else set()
only = set(arg('--only-people').split(',')) if arg('--only-people') else None
person = lambda q: q.get('person', q.get('persona'))
ids = [i for i in key if i not in excl and (only is None or person(qs[i]) in only)]

# per question, per arm: mean of the two graders
per = {i: {arm: sum(g[i][L] for g in graders) / len(graders) for L, arm in key[i].items()} for i in ids}
arms = sorted({a for i in ids for a in per[i]}, key=lambda a: -sum(per[i][a] for i in ids))
mean = lambda a, sel=ids: 100 * sum(per[i][a] for i in sel) / len(sel)
gmean = lambda g, a: 100 * sum(g[i][L] for i in ids for L, x in key[i].items() if x == a) / len(ids)

out = [f'{len(ids)} questions' + (f' ({len(excl)} excluded)' if excl else '') + (f', people {sorted(only)}' if only else ''), '',
       '| Arm | Claude | Gemma | Both |', '|---|---:|---:|---:|']
out += [f'| {a} | {gmean(graders[0], a):.1f} | {gmean(graders[1], a):.1f} | **{mean(a):.1f}** |' for a in arms]
types = defaultdict(list)
for i in ids:
    types[qs[i]['type']].append(i)
out += ['', '| Type | n | ' + ' | '.join(arms) + ' |', '|---|---:|' + '---:|' * len(arms)]
out += [f'| {t} | {len(s)} | ' + ' | '.join(f'{mean(a, s):.0f}' for a in arms) + ' |' for t, s in sorted(types.items(), key=lambda x: -len(x[1]))]
rnd = random.Random(1)
out += ['', 'Paired bootstrap, both graders pooled (95% interval):', '']
focus = [a for a in ('R15', 'Arr15') if a in arms]
for b in focus:
    for a in arms:
        if a == b:
            continue
        d = [per[i][b] - per[i][a] for i in ids]
        ms = sorted(sum(rnd.choice(d) for _ in d) / len(d) for _ in range(10000))
        out.append(f'- {b} minus {a}: {100 * sum(d) / len(d):+.1f} ({100 * ms[250]:+.1f} to {100 * ms[9750]:+.1f})')
print('\n'.join(out))
