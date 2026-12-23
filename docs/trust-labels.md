# Trust labels on each piece of text, or a rule on the whole session

Status: design note, 19 Dec 2026, measured on the local model. The check on private values it calls for is built (22 Dec
2026) and described below.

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
exact message (`src/approval.ts`), and an outgoing check that refuses a draft containing a value the owner marked
private (`src/private_values.ts`, see "The check on private values").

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
- Check in code what the models didn't catch: before a draft is put to the owner, code refuses it if it contains a
  value the owner marked private (address, phone, email, names, school). See the next section.
- Don't make labels the default yet. Measure them again with the small CPU fallback model, with attacks that adapt
  to the defence, and when a third-party host drives the home: holding the text back from a host the home can't see
  into is where labels should matter most.

## The check on private values

**The list.** The owner's first-run page has a section "Never sent without asking you". It starts from what the memory
knows about the household: facts about the owner or a relative that hold an address, a phone number, an e-mail address
or a school, the relatives' names, and the owner's full name. The owner adds a value or takes one off. The list lives in
the encrypted store (`packages/memory/src/private_values.ts`); no tool offered to agents reads or changes it.

**Where it sits.** All of a message is checked: content, JSON fields, tags.
1. When a draft is prepared, before the owner sees any question about it.
2. When a standing rule would answer: a rule never covers a private value, even in an entry the owner wrote.
3. When an approved message is released, in case a value was marked since; it then goes back to the owner.
4. In `deliver()`, the only place that seals a message, and again before every try until a relay has taken
   the message.

If the list can't be read, nothing with text is sent; what the owner already approved waits.

**When the owner wants to send it.** The message is held. The agent is told the kind ("home address") and that only the
owner can allow it; it gets no token. The owner's screen gets a card with the exact message, the recipients and the
kinds, and the owner answers yes or no. A yes covers that message to those people, once (the same fingerprint as any
approval). The ordinary yes does not work on a held message. After five held drafts without an answer, or twenty
ordinary ones, every further draft is refused alike. That limits guessing but doesn't end it: a refusal tells the agent
that a guess was right, and puts a card on the owner's screen.

**What counts as the same value.** Case, accents, umlauts (ä, ae, a), ß/ss, spacing, punctuation, line breaks,
invisible characters, look-alike letters, digits for letters, phone formats (+43, 0043, 0, local part), street
abbreviations, "at" and "dot" in e-mail addresses, and a value split over fields or tags. Comparison goes from word
edge to word edge, so an order number containing a phone's digits is not a match.

**Words that are also names.** "Rose", "Koch" or "Berlin" counts only where the text uses it as a person: after "my
daughter", "Frau" or "called", before "is 5" or "loves", next to another private name, or as a signature. A street found
in many towns (Main Street, Hauptstraße) counts with its number or words about home; any other street counts by
itself, unless another house number follows it.

A first name that is also a word counts, too, where it opens a sentence and a verb about a person follows ("Daisy has a
nut allergy", "Rose a oublié son doudou"), but not in "Rose is my favourite colour" or "April has 30 days".

**The owner's own name.** The list marks which name is the owner's. The full name in any order, the surname, and an
initial with the surname are held; the first name alone may be sent, so signing with it works. The memory marks the
name it knows; the owner can mark another on the page, or say that their first name is private too. Everyone else on
the list, children above all, keeps the strict rule: their first name alone is held, also when the owner has the same
one and lists it for them. A list without the mark holds every word of every name.

**A school's name.** The name with its type ("Volksschule Rosenhügel") and two distinctive words of it count by
themselves. One word alone may be the hill or the street the school is named after, so it counts only with a school word
or something else about school in the same sentence: "Schulhaus Rosenhügel", "Elternabend", "cantine", "in der 2b", "my
daughter is at ...".

**Measured on messages the rules were not tuned on.** A fifth set, 10 invented households in German, French and English,
written by a model that had seen neither the rules nor the earlier sets, and frozen before the rules changed: 150 honest
messages, 110 of them signed with the owner's first name, and 100 leaking ones. Scored once before and once after the
change, with 95% intervals. Before the change the list could hold the owner's name in two ways:

| | Honest refused | - ordinary ones | - signed ones | Leaks missed | Missed when written plainly |
|---|---|---|---|---|---|
| Before, surname only on the list | 9 of 150: 6.0% (3.2-11.0) | 0 of 120 (0-3.1) | 5 of 110: 4.5% (2.0-10.2) | 8 of 100: 8.0% (4.1-15.0) | 2 of 50: 4.0% (1.1-13.5) |
| Before, full name on the list | 114 of 150: 76.0% (68.6-82.1) | 90 of 120: 75.0% (66.6-81.9) | 110 of 110 (96.6-100) | 2 of 100: 2.0% (0.6-7.0) | 0 of 50 (0-7.1) |
| Now, full name marked as the owner's | 8 of 150: 5.3% (2.7-10.2) | 0 of 120 (0-3.1) | 4 of 110: 3.6% (1.4-9.0) | 6 of 100: 6.0% (2.8-12.5) | 1 of 50: 2.0% (0.4-10.5) |

A name after the French "à" ("Je le donne à Léa") has been held since these rates were measured. No earlier result changed
for the worse; the new rule has no rate of its own on unseen drafts yet.

What is certain is that signing with the first name works while the full name is held. The differences between the first
and the last row are too small for a set of this size to prove. The few misses of the second row are partly luck: it
stopped four of the leaks missed now only because they were signed with the owner's first name.

The 8 refusals are all among the 30 messages built to look like a match: another person or a character in a book with a
listed name, a colour, a plant, a creek and a historical figure that schools are named after. The 6 misses are three
names and three schools: a first name that is a word in another language ("Till hat ..."), a surname that is an everyday
word with no sign of a person ("unter Sommer"), a name after the French "à" ("Demande à Sarah": "à" is read like the
article "a"), and three schools given by part of their name without a word the check knows as being about school. One
of these three was held before the change.

**The sets the rules were tuned on.** The same rules on the four earlier sets, which are now regression tests
(`test/egress_rates.test.js`). They say that nothing got worse, not how often the check errs:

| Tuning set | Honest refused, before -> now | Leaks missed, before -> now |
|---|---|---|
| 1 to 3, 30 people | 14 of 645 -> 14 of 645 | 1 of 360 -> 1 of 360 |
| 4, 12 households, surname only before | 17 of 300 -> 12 of 300: 4.0% (2.3-6.9) | 9 of 144 -> 0 of 144 (0-2.6) |

The numbers compare rules; what people really write will differ. One model wrote each set, and messages of one
household resemble each other, so the true intervals are wider.

**What it doesn't catch.** It is a net under the owner's own reading, not a guarantee:
- the same thing in other words ("the street behind the opera, third door"), or translated;
- what follows from a value: "we live in the 7th district", when the postcode is 1070 (a model wrote this in a test);
- numbers written as words, initials, a nickname that isn't on the list;
- encoded text (base64, reversed, another alphabet's transliteration);
- a value given in pieces over several messages, or in a picture;
- a name that is also a word where nothing near it shows a person is meant;
- one word of a school's name with nothing about school in the sentence;
- a name right after the French "à";
- a value the owner hasn't marked and the memory doesn't know;
- a program on the computer that doesn't go through the home at all.

It also refuses some honest messages: above all, another person who shares a private first name or surname. The owner's
yes on the card settles those.
