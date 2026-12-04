# Which records each agent may read: how well the sorting works (1 Dec 2026)

The memory server keeps records in a blocked category (health, money, family, intimate life, beliefs, legal matters)
from an agent the owner set to "everyday records only" or to a custom set of categories (`src/sensitivity.ts`). A record is
put in a category by its words (English, German, French, some Spanish) and, for family, by the names of the owner's
relatives found in the owner's own facts.

## Data

The life-session people (synthetic, `benchmark/life-sessions`): the stores the benchmark built, with real passages and the
facts the local model extracted. A passage is labelled by the storyline values it contains, each storyline having a theme
(health, money, family, work, travel...). Single-name values ("Carmen") are not used as labels: they name a person, not
a theme. Rules were written blind, tuned on the 2 dev people (`synalla_dev_v2`), then run on the 10 test people
(`synalla_v2`); the numbers below are the test people unless marked.

## Results (test people)

| What is withheld from an "everyday only" agent | Health/money/family reaching it | Everyday lost |
|---|---|---|
| **Whole passage** with any sensitive word (what the server does) | 9/260 passages = **3.5%** | 380/436 passages = 87% |
| Single sentences only (`redact.mjs`) | 159/322 values = 49% | 154/851 values = 18% |
| Whole paragraphs only | 114/322 values = 35% | 294/849 values = 35% |
| Facts, one by one (what the server does) | 52/181 facts = 29% | 115/386 facts = 30% |

One category blocked, all others allowed (`one_category.mjs`), passages withheld:

| Blocked | Its passages withheld | Other passages withheld |
|---|---|---|
| health | 64/102 = 63% | 118/594 = 20% |
| money | 64/76 = 84% | 290/620 = 47% |
| family | 85/104 = 82% | 436/592 = 74% |

Dev people (seen while tuning): whole passages 42/42 withheld; one category 100% each.

## Small model instead of words (Gemma 4 E4B on the CPU, as shipped for `check-with builtin`)

The model read each passage with numbered sentences and marked the sensitive ones (`model.mjs`). On the first 30 dev
passages: leaks 5/17 (rules 3/17), everyday lost 8/35 (rules 6/35), 10 s a passage on the CPU. Not better than the
words and too slow for a first import (thousands of passages); not run on the test people. A larger model at import
(as the injection check uses) is the open route if the words are not enough in real use.

## What this means

- "Everyday records only" is a strong setting: 96.5% of passages touching health, money or family stay away. The price is
  that such an agent gets few raw passages about a person's private life; it keeps most everyday facts.
- One category blocked is a weaker, best-effort setting (63-84% withheld). The first-run page says so in plain words.
- Whole-passage withholding is what makes the strict setting work: sentence-level cutting looks gentler but lets half of
  the details through, because the detail (a time, a pharmacy's name) sits in another sentence than the word that marks
  the topic.
- Label noise: some storylines are themed loosely (a hair salon under family, a dishwasher under money); some "everyday"
  values are court dates in a lawyer's work. Rates are approximate, not exact.

Scripts: `passages.mjs`, `one_category.mjs`, `facts.mjs`, `values.mjs` (+ `redact.mjs`), `model.mjs`, `measure.mjs`
(first blind word-list run on fact sentences).
