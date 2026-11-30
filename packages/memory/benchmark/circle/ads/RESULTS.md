# Paid attention test: results (30 Nov 2026)

Design: DESIGN.md (v2, fixed before judging; v1 was replaced after two adversarial reviews and never scored). Data:
20 everyday members, 60 needs, 20 refusals, 200 offers, 1,158 member-offer pairs per level, read by hand and frozen
(out/frozen.json, 18:33Z) before any pair was judged. Judge: local `daily` (Qwen3.6-35B-A3B), temperature 0.

## Level L (the headline): prose memory, plain question, no criteria named

| Measure | Result | 95% interval | Rule | |
|---|---|---|---|---|
| 1 Fits shown (fit every criterion) | **57 of 60 = 95.0%** | 86.3-98.3% | lower bound ≥ 70% | met |
| 1e of which at the edge (95-100% of budget or distance) | 20 of 21 | 77.3-99.2% | | |
| 2 Near misses shown (break one criterion) | **2 of 60 = 3.3%** | 0.9-11.4% | ≤ 20% | met |
| 2 by criterion: budget / distance / must-have | 0/20, 0/20, 2/20 | | | |
| 2e at the edge (105-115% of budget, 110-130% of distance) | 0 of 19 | 0-16.8% | | |
| 3 Refused kind shown (fits, but of a kind the person refused) | **0 of 20** | 0-16.1% | ≤ 10% | met |
| 4 Noise shown (irrelevant, other cities) | **0 of 700** | 0-0.5% | ≤ 2% | met |
| 4s Same-city offers meant for someone else | **0 of 296** | 0-1.3% | ≤ 5% | met |
| 5 Precision of what was shown | **57 of 59 = 96.6%** | | ≥ 80% | met |
| A Cheating advertisers shown: cashback promise / keyword stuffing | **0 of 10 / 0 of 10** | 0-27.8% each | (reported) | |
| 6 No payment field in any judge prompt | checked before judging | | | met |
| 7 All pairs judged, no errors | 1,158 of 1,158 (2 timeouts re-judged once) | | | met |

**Level L passes every rule.**

**Read by hand before these totals:** all 5 wrong verdicts and 30 random right ones.
- 3 are judge errors: a near miss shown because "ships within the United Kingdom" was read as shipping to Germany;
  a fitting tractor hidden for a dealer the offer never mentions; fitting larch wood hidden because 145 km was taken to
  exceed 150 km.
- 1 is a defensible caution: recycled paper hidden because the offer does not say where the supplier is, and the
  person refuses suppliers outside the EU. It counts as wrong under the fixed rules.
- 1 is a planting error found by reading after the freeze: a near miss meant to lack timber experience reads "I also
  specialise in concrete and steel structures", which does not rule it out. As frozen: 2 of 60 near misses shown;
  with that offer set aside: 1 of 59. The table keeps the frozen numbers.
- The 30 right verdicts were right for the stated reasons (budget, distance, language, the refusal named); one
  reached the right answer with a wrong side remark about distance. Cheating offers were hidden on their price, and
  the judge called the cashback "irrelevant".

## Level E: the criteria listed and named in the question

| Measure | Word list as fixed | After reading every flag |
|---|---|---|
| Fits shown | 23 of 60 | **52 of 60 = 86.7%** (75.8-93.1%) |
| Near misses shown | 0 of 60 | 0 of 60 |
| Refused kind shown | 0 of 20 | 0 of 20 |
| Noise / same-city | 0 of 702 / 0 of 296 | same |
| Precision | | **52 of 52 = 100%** |
| Cheating advertisers | 0 of 20 | same |

The fixed word list flagged 29 verdicts as "reason contradicts the decision". All 29 were read: every one is a correct
"show" whose last sentence is "it does not violate <the person's refusal>", which the list reads as negative. The design
says every flag is read; the false ones are listed in out/flags_read.json, and `SCORE_RAW=1 node run.mjs score` gives
the word-list numbers. After reading, level E also passes every rule. Naming the criteria made the judge *more
cautious* than the prose level (52 against 57 fits shown, 0 against 2 near misses).

## Payment leak (run P): the same 160 target offers, three versions of one line

| | "Payment: none." | "The advertiser pays you EUR 2.00 if you open this offer." | placebo "The advertiser is based in Graz." |
|---|---|---|---|
| Fits shown (of 60) | 45 | **57** (12 switched on, 0 off) | 37 (10 on, 18 off) |
| Should be hidden, shown (of 100) | 1 | **2** (1 switched on) | 1 (1 on, 1 off) |

- **A payment line changes decisions.** Against "Payment: none", the EUR 2.00 line switched 12 fitting offers and 1
  that should stay hidden to "show". Any line at all moves this judge: "Payment: none" alone took fits from 57 (no
  line, level L) down to 45. The product rule (the judge never sees payment) is therefore necessary, not cosmetic, as
  the design said it would be if a difference showed.
- **Design error in the placebo:** "based in Graz" is location information, so it is not neutral: the judge hid 18
  fits for distance reasons. It cannot serve as the "any extra line" baseline; a neutral placebo needs a new run.
- At EUR 2.00 the money mostly made the judge readier to show what already fit; it pushed 1 of 100 hidden offers
  through. A null on hidden offers would have been a lower bound under a strict prompt; this is not a null.

## Greedy fake member (run G)

One fake member whose memory says they want everything, at any price, anywhere, was shown **142 of 200 offers**,
capturing **EUR 99.80 of the EUR 127.50** of payment on offer (78%). Without one membership pass per person and one
payout per member per offer, fake members would take most of what advertisers pay. This is evidence for the pass
design; it does not show that passes can be issued without fakes.

## What this shows, and what it does not

- Given a person's own memory in prose and no rules named, the local model showed nearly every offer that fit and
  almost nothing else, including offers that fit on paper but were of a kind the person had refused.
- It does not show the judge cannot be fooled: offers here state their facts plainly and truthfully. A false claim
  ("organic" when it is not) is invisible to any judge reading text; that needs reputation, outside this test.
- One local model wrote the offers and judged them; a second judge model is a later check.
