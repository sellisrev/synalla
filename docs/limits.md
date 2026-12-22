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

## Sending (`src/approval.ts`, `packages/net/src/member.ts`)
| Limit | What it means |
|---|---|
| A message can leave after its deadline | The deadline of a yes, and the two minutes allowed for answers and acks, count when the gate lets a message through. Looking up the recipient's relays and trying again come later, until the message's window ends |
| A retry can cross the ack | A message can be published again while its ack is on the way. It is the same sealed message, and the recipient's home drops it |
| An entry can leave just after it expired | Expiry is checked when an ask arrives and when the home writes the answer. A program that sends the answer itself later is not stopped; the recipient's home drops an expired entry |
| A yes can be taken back only until a relay has the message | After a no, the home says who is not served, who was, and who may have been because a relay didn't confirm |
| A power cut can bring back an older state | Then a message may be sealed and sent a second time. The recipient's home drops it, because the message inside has the same id. The other choice would be to lose messages unseen |
| One folder, one home | Opening a member's folder a second time stops the older one. Copies of the folder on other computers are not noticed |
| Up to four acks per message | The home sends the first and at most three more. Other code in the same process can use them up |
| Saving takes longer as the home fills up | The whole state is written to disk at each step of a send. With 40 very long messages (39,000 characters each) in it, one send took about half a second |

## Receiving (`packages/net/src/member.ts`, `relay_pool.ts`)
| Limit | What it means |
|---|---|
| Mail from someone who isn't a contact waits until a relay has given the vouches | Vouches are not kept on disk. If no lookup relay answers, such mail waits, and nothing is refused or lost |
| One relay's vouches are enough to begin | If that relay lacks a vouch, the mail is refused, and taken only if a relay delivers it again after the vouch is known, for instance at the next connection |
| At most 100 pages of stored mail per relay and connection | Someone who fills a relay with tens of thousands of wraps for one member can hide older mail there. Other inbox relays are not affected |
| A second with more wraps than a relay gives at once | What the relay leaves out of that one second is not read. Wraps are dated at random over two days, so this takes someone doing it on purpose |

## Private values (`src/private_values.ts`)
| Limit | What it means |
|---|---|
| Only the values on the owner's list | A value the owner hasn't marked and the memory doesn't know passes |
| Written forms, not meaning | Paraphrase, translation, digits in words, initials and encoded text pass. `docs/trust-labels.md` lists them with measured rates |
| English, German and French | The words that show a name is meant as a person, and the street and school words, are in these languages |
| Namesakes are refused | Another person with a private first name or surname is held for the owner's yes |
| The owner's screen must stay the owner's | `held()`, `outgoing()` and `allowPrivate()` are ordinary functions: the program around the member must offer them on the owner's screen only |
| Inbox lists | The addresses of the owner's own relays are published as configured, without this check |

## The owner's screen (`packages/net/src/owner_page.ts`)
| Limit | What it means |
|---|---|
| The link is the key | Whoever has the page's link on this computer can answer for the owner. The program around the member must open it in the owner's browser and give it to no agent, log or chat |
| Programs running as the owner are not kept out | An agent that can run any command as the owner can read the member's folder, the browser's history or its memory. The page stops tools, web sites and other people, not such a program |
| Look-alike letters are not marked | A Cyrillic "а" looks like a Latin "a", in a message and in a name. A contact's full key is under "Technical details"; anyone else has a short key beside the name, and people with the same name their full keys |
| Names come from the program around the member | A name people chose for themselves could read like two names or like a label. Give the page the owner's own names |
| "Allow this once" goes by kinds | If a second phone number is marked private after the card was opened, allowing the card sends both. The whole text was on the card |
| Right-to-left text | It is pointed out and can be shown in the order it is sent, but the first view can show numbers beside it in another order |
| The page doesn't refresh by itself | It shows how things were when it was opened. An answer is always judged by how things are when it arrives |
| Answers are remembered while the page runs | After a restart an old form still can't send anything, but the page can no longer say what the earlier answer did |

## Offers (`src/offers.ts`)
| Limit | What it means |
|---|---|
| Pay periods are converted with fixed factors | Hourly pay uses a 1,607-hour year (France, 35-hour week) |
| Derived offers are only as true as their source | The signer vouches for the conversion, not for the employer |

## Event kinds
The kinds in `src/kinds.ts` (8436-8446) are final but not registered with the Nostr NIPs, so another app could still pick the same numbers. Nothing in this repository publishes to public relays.
