# Switching it on in your agent

Synalla memory is an MCP server that your agent starts as a local command: `synalla-memory serve`. It reads and
writes only your encrypted store. Set it up once with `synalla-memory init` and `synalla-memory import` (see the
README), then add it to your agent below.

`synalla-memory connect` does this for every agent it finds on the computer (Claude Code, Claude Desktop, Codex,
OpenCode, Hermes, OpenClaw): it uses the agent's own command where there is one, otherwise adds one entry to its
config file after copying the file to a backup. `synalla-memory disconnect` takes out exactly what it put in. The
sections below are for doing it by hand.

On a machine without a keychain (a Linux server, WSL, a container), keep a passphrase in a file only you can read
(`chmod 600 ~/.synalla/passphrase`) and pass its path as `SYNALLA_MEMORY_PASSPHRASE_FILE` in the server's environment,
as shown in each example: the agent's config then holds a path, not the secret. A readable-by-others file is refused.

## Claude Code

```
claude mcp add synalla-memory -- synalla-memory serve
```

Or in a project's `.mcp.json`:

```json
{
  "mcpServers": {
    "synalla-memory": { "command": "synalla-memory", "args": ["serve"] }
  }
}
```

With a passphrase file: `claude mcp add synalla-memory -e SYNALLA_MEMORY_PASSPHRASE_FILE=$HOME/.synalla/passphrase -- synalla-memory serve`.

## Hermes Agent

In `~/.hermes/config.yaml` (Hermes docs, "MCP"):

```yaml
mcp_servers:
  synalla-memory:
    command: "synalla-memory"
    args: ["serve"]
    env:
      SYNALLA_MEMORY_PASSPHRASE_FILE: "/home/you/.synalla/passphrase"   # only where there is no keychain
```

Run
`/reload-mcp` in a session, or start a new one.

## OpenClaw

```
openclaw mcp add synalla-memory --command synalla-memory --arg serve
```

With a passphrase file, add `--env SYNALLA_MEMORY_PASSPHRASE_FILE=$HOME/.synalla/passphrase`. The config lands in `~/.openclaw/openclaw.json` under
`mcp.servers`. `openclaw mcp add` probes the server before saving and refuses while the Gateway is running: stop the
Gateway first, or add `--no-probe`.

`synalla-memory import` reads every agent's sessions from `~/.openclaw/agents/*/agent/openclaw-agent.sqlite`
(or under `OPENCLAW_STATE_DIR`), including windows OpenClaw moved to cold storage. Subagent runs, the Gateway's model
checks and sessions fed by a mail or webhook hook are left out.

## What the agent gets

| Tool | What it does |
|---|---|
| `recall` | Passages and dated facts that help answer a question, each marked as a record, not an instruction. |
| `remember` | Stores a note, kept as the agent's note (with its name) until the owner confirms it; it never becomes one of the owner's facts on its own. Private values get new stand-ins first. |
| `facts_about` | Every fact about one person, place or thing, oldest first. |
| `what_changed` | Facts mentioned, started, ended or replaced since a date. |
| `show_to_owner` | Opens a page on the owner's screen showing the agent's answer with the real values in place of stand-ins. The agent gets no link. |

None of these tools sends anything to other people or services.

## What each agent may read

Every agent sees everyday records. Six sensitive categories (health, money, family, love and intimate life; religion,
politics and unions; legal matters) go only to the agents the owner allows. Nothing is asked at install:

| Agent | Default |
|---|---|
| Claude Code, Claude Desktop, Codex, OpenCode, pi | everything |
| Hermes Agent, OpenClaw (can be reached from public chats), and any agent set up by hand | everyday records only |

The owner changes it in two clicks on the first-run page ("What each agent can see": everything, everyday records
only, or chosen categories), or with `synalla-memory access`:

```
synalla-memory access                                  # list
synalla-memory access hermes all                       # everything
synalla-memory access openclaw custom --allow family,health
synalla-memory access hermes default
```

It applies when the agent next starts the memory (`serve --agent <name>`, which `connect` sets). A passage that
mentions a blocked category is withheld whole, and facts and needs one by one; the agent is told that something was left
out, not what. Categories are found by their words and by the names of the owner's relatives taken from the owner's own
facts, so it is best effort: on synthetic test people, "everyday records only" kept 96.5% of health, money and family
passages away; one category alone, 63-84% (`benchmark/sensitivity/RESULTS.md`). An agent the owner does not trust at
all should not be connected.

## Stand-ins and the skill

Private values reach the agent as stand-ins (`⟦IBAN 2⟧`, `⟦card number 1⟧`, `⟦Wi-Fi password 1⟧`). The server tells
the agent how to treat them when it connects, and a skill says it in full: reason with stand-ins, never guess a value,
never ask the owner to paste one, and call `show_to_owner` when the owner needs to see one. Install the skill once:

```
synalla-memory install-skill claude-code   # or: hermes, openclaw, codex
```

For a client without skill folders, `synalla-memory install-skill --print` writes the text out, to paste into its
custom instructions or a project's `AGENTS.md`.

`show_to_owner` opens a page in the owner's browser on the computer running `synalla-memory serve`; the agent never
gets its link, so an agent with a shell or a web tool cannot open it itself. The page puts the values back when it is
opened, once, so they are never in the agent's session, its logs or its provider. It shows only stand-ins that agent
received from `recall`, `facts_about` or `what_changed` in the same session, and each reveal is in the read log.
