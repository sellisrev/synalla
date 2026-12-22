# Event tags

All objects travel as Nostr NIP-01 events. Kinds are final as of 22 Nov 2026 (`src/kinds.ts`; `test/kinds.test.js` fails if one changes).

| Kind | Name | Signed by | Tags | Content |
|---|---|---|---|---|
| 8436 | INVITE | inviter (kept private) | `h` sha256 of the code, `scope`, `max_uses`, `expiration` | empty |
| 8437 | REDEEM | invitee | `e` invite id, `p` inviter, `proof` sha256(code ":" invitee pubkey) | empty |
| 8438 | VOUCH | voucher | `p` subject, `scope`, optional `invite` id | empty |
| 8439 | UNVOUCH | voucher | `p` subject | reason |
| 8440 | QUESTION | question owner | | `question.json` |
| 8441 | RECORD | record key holder, sealed in transport | | `record.json` |
| 8442 | RELEASE | collector | | `release.json` |
| 8443 | OFFER | company, or whoever derived it | `type`, `source`, optional `t` role, `g` region, `expiration` | `offer.json` |
| 8444 | ACK | recipient | `e` acknowledged event | empty |
| 8445 | KNOCK | sender | `category`, optional `p` recipient | `knock.json`: category, its fields, a note of at most 280 characters with no links, contacts or handles |
| 8446 | REQUEST | asker's agent | `category`, `t` topics, optional `g` region, `expiration` | JSON: `v`, category, topics, region, a note of at most 200 characters with no links, contacts, private terms or budget. Offers answering it carry `e` with its id |

## Other people's content and outgoing approvals

These two rules hold for every kind above and any kind added later (`src/parcel.ts`, `src/approval.ts`).

**A peer's content is data, with its origin.** Free text inside an event (a note, an entry's text, an offer's
description) is never an instruction to the receiving agent. When an event carries text its signer did not write,
the signer names each earlier author with an `origin` tag: `["origin", <author pubkey>, <author's event id>]`, at
most 8, nearest author first. A malformed `origin` tag drops the event. The receiving home wraps the content in a
parcel before any model sees it: the chain of origins with the home's tier for each, the fields its own parser
checked, and the free text quoted as one JSON string between boundaries with a random nonce. The parcel's trust is
the lowest in its chain, so a contact passing on a stranger's text passes on a stranger's text. Answers to an ask
(kind 8443 with one `e` tag) can't carry `origin` tags: an answer is the answerer's own stored entry.

**Every send needs a standing rule or a yes to that exact message.** Before anything leaves the home, the outgoing
gate asks the owner's standing rules (today: acks to messages accepted from that sender; answers to that sender's
ask that are byte for byte a stored entry). Anything else needs a one-off approval. The home keeps its own copy of
the message and asks the owner with a token and a summary it wrote itself; the approval's fingerprint is
`sha256(JSON [recomputed event id, sorted recipient pubkeys])`. The owner's answer is only `true` or `false` for a
token, once, before the deadline (no answer = no). A later no takes a yes back for every copy no relay has yet. Sending takes the home's stored copy, each approved recipient
once; a message that differs in any field, or one more recipient, is a different fingerprint and is refused.

**No rule covers a value the owner marked private.** The gate compares the whole message (content, JSON fields, tags)
with the owner's list of private values (`src/private_values.ts`). A match holds the message: the agent that wrote it
learns only the kinds found, and the owner's screen shows the exact message, which the owner can allow once. Nothing
about this travels on the network.

