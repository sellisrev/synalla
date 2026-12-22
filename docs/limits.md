# Known limits

This code is a reference for the rules, tested on synthetic data. It is not ready for real pay or real identities.

## Group answers (`src/pool.ts`)
| Limit | What it means |
|---|---|
| The differencing check covers counts and sums | Quartiles and medians aren't linear. The check is a strong proxy for them, not a proof |
| Progress counts are public and exact | They reveal how many people joined a group, never who. In a small group, taking part can itself be sensitive |
| "Waiting" groups are listed | A group with k or more people that can't be published this round is listed with one generic reason, whatever held it back. Its presence still shows that something did |
| Record keys aren't authenticated here | Anyone who can submit records can submit many. One-per-person keys (proofs, vouches) must be enforced before a record reaches the pool |
| Published results stay published | A person who deletes their record is removed from future rounds, but earlier releases that included them remain, marked with their round |
| Cost grows with history | Every past release is part of the check. Fine for thousands of records and dozens of rounds; long-lived questions need compaction |
| The collector sees values | Until two independent aggregators are used, whoever runs the collector sees banded values without names |
| Many identical values still show | With at least three distinct values a group publishes, so if most people share one value, the median is that value |
| Ordering is broad first | Groups are tried from broad to narrow, so a broad result can block a narrower one in the same round |

## Trust (`src/vouch.ts`, `src/trust.ts`)
| Limit | What it means |
|---|---|
| Proofs are taken as given | `admissionTier` trusts the `proofs` it is passed. Verifying zk-email, passport or deposit proofs is outside this module |
| Removal is a local decision | Each home decides whose removals to apply. There is no global registry in this code |
| Vouches are public edges | Sharing vouch events reveals who invited whom |
| Withdrawing a vouch before a removal avoids the strike | A voucher who sees trouble coming can unvouch first. Counting every vouch that ever existed would close this, at the cost of punishing honest early withdrawals |
| Invite links show the convener's key and the scope | Anyone who sees a link learns who invited and to what, though not who redeemed it |
| Used-invite counts are the issuer's job | `acceptRedemption` takes `usedCount` from the caller; the issuer's home must store it |
| No rate-limiting nullifiers yet | Spam bounds that rely on RLN memberships are design only |

## Gate and sealed mail (`src/gate.ts`, `src/seal.ts`)
| Limit | What it means |
|---|---|
| State is in memory | Seen ids, daily counts and the log live in the `Gate` object; a home must persist them |
| Pattern checks are heuristics | Links, phone numbers and handles are caught by patterns. Spelled-out or obfuscated contacts get through, which is why notes go only to a quarantined reader |
| No forward secrecy | NIP-44 can't protect past mail if a key leaks. Long conversations belong in MLS |
| Relays see the recipient | A gift wrap hides the sender and content, not the recipient key, size or rough time |

## Private values (`src/private_values.ts`)
| Limit | What it means |
|---|---|
| Only the values on the owner's list | A value the owner hasn't marked and the memory doesn't know passes |
| Written forms, not meaning | Paraphrase, translation, digits in words, initials and encoded text pass. `docs/trust-labels.md` lists them with measured rates |
| English, German and French | The words that show a name is meant as a person, and the street and school words, are in these languages |
| Namesakes are refused | Another person with a private first name or surname is held for the owner's yes |
| The owner's screen must stay the owner's | `held()` and `allowPrivate()` are ordinary functions: the program around the member must offer them on the owner's screen only |
| Inbox lists | The addresses of the owner's own relays are published as configured, without this check |

## Offers (`src/offers.ts`)
| Limit | What it means |
|---|---|
| Pay periods are converted with fixed factors | Hourly pay uses a 1,607-hour year (France, 35-hour week) |
| Derived offers are only as true as their source | The signer vouches for the conversion, not for the employer |

## Event kinds
The kinds in `src/kinds.ts` (8436-8446) are final but not registered with the Nostr NIPs, so another app could still pick the same numbers. Nothing in this repository publishes to public relays.
