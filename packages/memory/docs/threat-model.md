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
| The backup provider (Koofr, a WebDAV host, an S3 bucket, a sync folder) | Read the backups | Backups are the encrypted store pages plus an AES-256-GCM manifest; the backup key never leaves the machine | `src/backup.ts`, `test/backup.test.js` |
| A web page open in the owner's browser | Query a local port | The memory has no network port: agents reach it through a pipe (stdio). The one local page (real values) listens on 127.0.0.1 only, checks the Host header, needs a random one-hour code and loads nothing from outside | `src/mcp.ts`, `src/reveal_page.ts`, `test/reveal_page.test.js` |
| Whoever runs the model the owner chose (a cloud AI provider) | Read what the agent sends | Secrets and money and ID numbers reach it only as stand-ins; the memory itself calls only the addresses the owner configured, and a test fails if any code calls another | `src/egress.ts`, `test/egress.test.js` |
| Someone who sends the owner a mail written for the agent ("prompt injection") | Make the agent follow orders hidden in a record | Such records reach the agent marked as untrusted with a warning; with the local check model, 99.5% of unseen attacks are marked, 0.2% of real mail falsely | `src/speaks_to_agent.ts`, `benchmark/injection/` |
| The same attacker, aiming to copy the memory out | Make the agent search widely and send the results to a web address, hide them in a link, or write them to a file | Every read is logged; one agent session gets at most 300 different records an hour and 1,500 a day, all agents together 3,000 a day, then reads pause until the owner allows more. Secrets travel as stand-ins, so even a leak lacks them | `src/recall_guard.ts`, `test/recall_guard.test.js`, `benchmark/exfil/` |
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
- **No outside audit yet.** The code has had internal adversarial reviews only. An application for a free audit by an
  independent team is planned.

## Reporting a problem

Open a private security advisory on the GitHub repository (Security tab, "Report a vulnerability").
