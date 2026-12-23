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

## Receiving (`packages/net/src/member.ts`, `relay_pool.ts`, `lane.ts`)
| Limit | What it means |
|---|---|
| Mail from someone who isn't a contact waits for the vouches | Vouches are not kept on disk. Until a lookup relay has given them such mail waits, however long that takes, and then neither the sender nor the owner is told |
| One relay's vouches are enough to begin | Once one lookup relay has given all it has, the others get ten more seconds. Mail refused because a vouch was missing is fetched again when the vouch comes, if an inbox relay still has it |
| Vouches: at most 100 pages per relay and round | Someone in the circle who publishes more than about 75 times as many vouches as a relay gives at once can hide older ones. Mail that depends on those is refused |
| Mail can be hidden within one second | A relay gives only so many wraps per answer (often 500) and can't be asked for the rest of a single second. That many wraps with the same date hide others with that date, and later mail doesn't bring them back. Dates are random over two days, so to hide one message for sure takes that many wraps for each of 172,800 seconds |
| Mail can be hidden while an answer is being sent | Only on relays that also send what is published meanwhile. It takes more old-dated wraps than a third of the answer, all published while that one answer is on its way: 168 for an answer of 500, but 8 for one of 20 |
| Many wraps slow the reading down | Everything a relay has stored is read, in one connection, before its mail counts as read. If the connection never lasts that long, the newest mail is read again each time and the oldest is not reached |
| A relay that sends more than 5000 events, 20 million characters or 30 seconds in one answer | It is asked for fewer. If it ignores that, it is asked again after 30 seconds, then after longer pauses of up to ten minutes. Its older mail is not reached and doesn't count as read |
| Wraps from strangers take space | Each one that opens is remembered for twelve days, with about 500 characters in the state file. There is no limit on their number |
| Trust is judged again when a message's turn comes | A message from someone not trusted at that moment is not shown and gets no answer. It waits, as after a restart the vouches may not be there yet, and is dropped with a log line after the replay window. Knocks are shown anyway |
| 16 acks and 16 messages in hand at once | One person's are handled one after another, and people take turns. One that takes more than 30 seconds gives up its place and goes on. Many people in the circle acting together, each with a dead relay, can still delay others: about 16 seconds for every 16 of them |
| Accepted mail that waits to be handled is limited | 500,000 characters from one sender and 5 million in all (a message counts for at least 1000). The rest stays on the relay and is read again after 30 seconds, then after longer pauses of up to an hour. A sender with nothing waiting always gets one message in |
| After a crash a message can be shown twice | A message is handled again if the home ended before it was done, so `onAsk`, `onAnswer` and `onOther` can be called twice for it. An entry is never sent twice for one ask. An ack can be, within the four per message |
| A hook that fails is not called again | If `onAsk`, `onAnswer` or `onOther` throws, the message counts as handled: it is in the log as `handle_error`, without its text, and isn't shown later |
| An ack that no relay takes is tried four times in all | At longer and longer intervals, and when the sender's message comes again. After that the sender hears nothing and reports the message as not delivered, although it was |
| A message is given up when the process has died three times while it was being handled | Otherwise one that ends the process each time would keep the home from ever running. The owner is told (`handle_given_up`, with the sender but not the text), the sender is not. Only the first 30 seconds of a hook count, as after that it may just be waiting for the owner: a message that ends the process later than that is taken up at every start. Nor does a crash count while `handling.json` can't be written |
| Sender and recipient should use the same window | A home looks back two days and three of its own windows before the time up to which it had read. A sender with a longer window can deliver a wrap older than that |
| A clock that is wrong | Mail that looks too old or too new for that reason is refused, and fetched again within about a minute once the date fits, or at the next connection. The hourly clean-up goes on only by the time the home has run, plus at most a day per start. So a clock that is ahead does no harm, unless the home is started about twelve times, each time for over an hour, while the clock is wrong. Then mail is refused until the real time has caught up |
| A home that is often off for days | Its clean-up falls behind by all but one day of each such pause, so it remembers what it has seen for that much longer |
| Going back to older code | Code from before the list of unfinished messages (`todo`) leaves it in the file but doesn't handle it: those messages were acked and are shown only once newer code runs again. Mail the older code refused for a missing vouch is judged again by newer code, if a relay still has it |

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
| A no can be lost while nothing can be saved | It counts at once, and saving it is tried again every few seconds. Until that works the page says so. If the home ends before, the no is forgotten: an approved message that had not left goes out at the next start or by "Send now" |
| Answers are remembered while the page runs | After a restart an old form still can't send anything, but the page can no longer say what the earlier answer did |

## Offers (`src/offers.ts`)
| Limit | What it means |
|---|---|
| Pay periods are converted with fixed factors | Hourly pay uses a 1,607-hour year (France, 35-hour week) |
| Derived offers are only as true as their source | The signer vouches for the conversion, not for the employer |

## Event kinds
The kinds in `src/kinds.ts` (8436-8446) are final but not registered with the Nostr NIPs, so another app could still pick the same numbers. Nothing in this repository publishes to public relays.
