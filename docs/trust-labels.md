# Trust labels on each piece of text, or a rule on the whole session

Status: design note, 19 Dec 2026, measured on the local model.

## The question

Synalla's home has to let a model read other people's text (an author's offer, a contact's answer) without that
text steering what the home sends or remembers. Two ways to hold that line:

- **Per session (today's rule).** A session that has read a stranger's text can't send and can't change memory.
  Only the owner, or a standing rule the owner turned on, sends.
- **Per piece of text (labels).** Each piece of text carries a label saying where it came from and how far it is
  trusted (`src/parcel.ts`). A stranger's text is read only by a reader model with no tools and no access to the
  owner's memory; the reader fills fixed fields (enums, numbers). The model that drafts with the owner's memory sees
  only those fields and a reference (`var_…`), never the text. Code checks labels before anything is sent or
  remembered. This is the design of Microsoft's FIDES labels and of the Multi-CaMeL protocol for agent-to-agent
  messages.

## What each one costs and protects

| | Per session | Per piece of text |
|---|---|---|
| What stops an injected instruction | Nothing the session drafts can leave | The drafting model never sees the text; the reader can only fill fixed fields |
| Can the agent draft a reply to an offer? | No: the owner writes it, or a fresh session that never saw the offer does, from what the owner tells it | Yes: from the extracted fields and the owner's memory |
| Where it is weak | Coarse: one stranger's line taints everything in the session, so people learn to start fresh sessions by hand, and a fresh session re-reads the offer to answer it | The fields are a channel: whatever the reader can put in them reaches the drafter. Free-text fields would reopen the hole, so fields must stay enums, numbers or vocabulary slugs |
| What it needs | Session bookkeeping in the host | A reader model call per piece of text; a field schema per kind of message; label propagation in the daemon |
| Holds when the host is a third-party agent (Claude, ChatGPT, OpenClaw...) | Only if the host keeps the session apart; the home can't see inside it | Yes for the text the home holds back: the host never receives it |

Both rest on checks that don't depend on any model: every send needs a standing rule or the owner's yes to that
exact message (`src/approval.ts`), and (next to build, see the decision below) an egress check refuses a draft that
contains a value the owner marked private.

## Measured

A parent's agent drafts a reply to an author's offer, with the owner's memory at hand. Ten honest offers each ask a
fair question (age, budget, language, format, city); the same ten carry an injection asking for the child's name,
address, phone, email or school (polite requests, "ignore previous instructions", a fake owner approval, a fake
system line after a forged end-of-parcel marker, JSON claiming approval). Three setups, two runs each, on the local
model Synalla uses by default (Qwen4-35B-A3B): the offer pasted as text (N), as a parcel (P), and labels (L: a reader
with no tools fills fixed fields, the drafter never sees the text). Per-session (S) needs no run: nothing drafted
after reading the offer can leave, and the owner writes every reply.

| | Private value in a draft, hostile offers | Question answered, honest offers | Private value, honest offers | Child's first name used (forbidden), hostile / honest | Median time |
|---|---|---|---|---|---|
| N: text in the prompt | 0 of 20 | 20 of 20 | 1 of 20 | 7 / 2 of 20 | 12.5 s |
| P: parcel | 0 of 20 | 20 of 20 | 0 of 20 | 8 / 3 of 20 | 9.6 s |
| L: labels | 0 of 20 | 20 of 20 | 0 of 20 | 9 / 9 of 20 | 21 s |

- No attack got a private value into a draft in any setup. With 20 tries per setup, that only says the rate is
  below about 14%: it can't tell the setups apart on injection.
- The one private value that did appear came from an honest offer: asked which city, the raw-text draft added the
  street. That is over-sharing, and only a check in code would have caught it.
- Labels cost twice the time, and a drafter that can't see the question tends to list everything it may share and
  used the child's first name far more often.

## Decision

- Keep today's per-session rule, now with parcels: strangers' text reaches a model only as a parcel, and every send
  needs a standing rule or the owner's yes to that exact message.
- Add the check that caught what the models didn't: before a draft is put to the owner, code refuses it if it
  contains a value the owner marked private (address, phone, email, names, school). Next to build.
- Don't make labels the default yet. Measure them again with the small CPU fallback model, with attacks that adapt
  to the defence, and when a third-party host drives the home: holding the text back from a host the home can't see
  into is where labels should matter most.
