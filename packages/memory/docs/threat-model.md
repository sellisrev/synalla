# What Synalla memory protects against, and what it doesn't

Synalla memory keeps a person's past agent sessions, mail and notes on their own computer and lets their AI agents
search it. This page lists who might want that data, how they could try to get it, what stops them, and where the
protection ends. Every claim names the test or the code that backs it.

## What is protected

- **The memory file**: every record, fact, stand-in value and the read log, in one SQLCipher database
  (`src/store.ts`), encrypted page by page with a 256-bit key.
- **The keys**: the store key and the backup key, in the operating system's own keychain (macOS Keychain, Linux Secret
  Service, Windows DPAPI; `src/keychain.ts`), or in passphrase-sealed files where no keychain exists.
- **Secrets and money and ID numbers** inside records: passwords, API keys, IBANs, card numbers, tax and social
  security numbers are replaced by typed stand-ins (`⟦IBAN 2⟧`) before an agent sees them (`src/pseudonyms.ts`,
  `src/pii.ts`). The real values stay in the encrypted store and are shown only on the owner's own computer.

## Who might want it, and what stops them

| Attacker | How they would try | What stops them | Backed by |
|---|---|---|---|
| Someone who takes the laptop, switched off or locked | Copy the disk | The store is encrypted; the key is in the keychain, which opens only for the logged-in user | `src/store.ts`, `src/keychain.ts` |
| The backup provider (Koofr, a WebDAV host, an S3 bucket, a sync folder) | Read the backups | Backups are the encrypted store pages plus an AES-256-GCM manifest. The backup key stays on the machine, and its recovery code is shown on the first-run page only, never written to a log | `src/backup.ts`, `test/backup.test.js`, `test/security_review.test.js` |
| A web page open in the owner's browser | Query a local port | The memory has no network port: agents reach it through a pipe (stdio). The local pages (real values, first-run page) listen on 127.0.0.1 only, check the Host header, need a random code and load nothing from outside | `src/mcp.ts`, `src/reveal_page.ts`, `test/reveal_page.test.js` |
| Whoever runs the model the owner chose (a cloud AI provider) | Read what the agent sends | Secrets and money and ID numbers reach it only as stand-ins; the memory itself calls only the addresses the owner configured (a test searches the code for other `fetch` calls; it does not cover every way to open a connection) | `src/egress.ts`, `test/egress.test.js` |
| Someone who sends the owner a mail written for the agent ("prompt injection") | Make the agent follow orders hidden in a record | Such records reach the agent marked as untrusted with a warning: marked by the local check model, which reads the whole record, or, where no check model ran, by rules for the known shapes. With the check model, 99.5% of unseen attacks are marked, 0.2% of real mail falsely. Marked records never become facts or needs | `src/speaks_to_agent.ts`, `src/checks.ts`, `benchmark/injection/`, `test/security_review.test.js` |
| The same attacker, through the agent | Make the agent store a false "fact" (`remember`) that later steers answers | What an agent stores is kept as that agent's note, checked like mail, and never becomes a fact or a need until the owner confirms it | `src/mcp.ts`, `src/store.ts`, `test/security_review.test.js` |
| The same attacker, aiming to copy the memory out | Make the agent search widely and send the results to a web address, hide them in a link, or write them to a file | Every read, note and reveal is logged; one agent session gets at most 300 different records an hour and 1,500 a day, all agents together 3,000 a day, then reads pause until the owner allows more. Secrets travel as stand-ins, so even a leak lacks them | `src/recall_guard.ts`, `test/recall_guard.test.js`, `benchmark/exfil/` |
| The same attacker, after the real values | Have the agent open the reveal page itself, or guess a PIN and learn from the stand-ins whether it was right | The agent never gets the reveal link: the memory opens the page on the owner's screen, once, and shows only stand-ins that agent was given. An agent's questions and notes never look up hidden values, so a right guess changes nothing it can see | `src/mcp.ts`, `src/reveal_page.ts`, `test/reveal_page.test.js`, `test/security_review.test.js` |
| A damaged or hostile file among the imports | Crash or confuse an importer | Importers are fuzzed with broken mail, notes and session files: no crash, no hang, nothing written outside the store; stored text is always valid Unicode | `test/fuzz_importers.test.js` |
| A poisoned download | Swap the model or runtime files | Every downloaded file is pinned by SHA-256; the package has two runtime dependencies (`npm audit`: none known vulnerable) | `src/models.ts`, `package.json` |

## Where the protection ends

- **Anything running as the owner on an unlocked computer** can read what the owner can: the keychain, and so the
  store. That includes malware and **an AI agent with a shell**, which could run the memory's own commands. The read
  limits bind agents that reach the memory only through its tools (Claude Desktop, chat apps, agents without a
  terminal).
- **A patient attacker** can still take up to the limits: 300 records in an hour is a lot of someone's life. The log
  shows it (`synalla-memory log`), and the limits can be set lower.
- **Names, addresses, phone numbers and e-mail addresses** stay readable by default, because agents need them to be
  useful. They reach the model the owner chose.
- **The agent's own model** sees what it is given. Synalla cannot see or control what an agent does with records
  after it has them, beyond the marks, stand-ins and limits above.
- **A readable export** (`export --plain`) is not encrypted.
- **Which records each agent may read** is decided by words and relatives' names, not by understanding: "everyday
  records only" (the default for Hermes and OpenClaw) kept 96.5% of health, money and family passages away on synthetic
  test people, one category alone 63-84% (`benchmark/sensitivity/RESULTS.md`). Agents connected by `connect` keep
  their setting and read limits across restarts (`serve --agent`); one set up by hand gets "everyday records only" and
  its per-session limit back on a restart (the 3,000-a-day limit across agents always holds).
- **Code scanners** (1 Dec 2026): Semgrep and CodeQL found three regular expressions that slowed to seconds on hostile
  input and an unpinned AES-GCM tag length; all fixed, with a timing test. Their other findings were by design (backups
  uploaded, pinned downloads written to disk) or low risk on a single-user computer (file checks racing with reads).
- **No outside audit yet.** The code has had internal adversarial reviews only (the latest on 30 Nov 2026). An
  application for a free audit by an independent team is planned.

## Known open findings (30 Nov 2026 reviews)

Fixed the same day: the recovery code written to the installer's log; the reveal link reachable by the agent; guessing
hidden values through `remember` and `recall`; agent notes trusted as the owner's word; the check model reading only
the first 12,000 characters (a review also asked that the rules always be added to the model's answer: measured on
the blind set, that marks no attack more and raises false marks from 1.2% to 4.7%, so it was not done); marked mail
feeding facts; `disconnect` running any
command its file named; look-alike characters hiding an address to an AI. Still open, in order:
- Changing the backup key does not change the store key, so an old recovery code plus an old manifest copy would still open new backups. No command changes keys yet (a recovery keeps the same key); the rotation that comes with key escrow must change the store key too.
- The passphrase advice for
  machines without a keychain puts it in agent config files.

Also fixed the same evening: the first-run page refusing posts from sandboxed frames on other sites and removing its
saved link when it closes; the OpenClaw importer accepting only plain archive names and at most 64 MB unpacked; the
"Sent" label (which skips the check model) trusted only in Gmail Takeout files; the local model servers started with a
random key (in their environment, not the command line), no web UI and no slots page, so other programs and web pages
get "401" (checked against the real llama-server b12110); `restore` reading the recovery code from stdin instead of the
command line; `connect` refusing Codex and Hermes config shapes it would break (inline tables, one-line maps).

## Reporting a problem

Open a private security advisory on the GitHub repository (Security tab, "Report a vulnerability").
