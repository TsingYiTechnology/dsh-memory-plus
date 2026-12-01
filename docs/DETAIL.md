# 光忆 (Light Memory)

Proactive, file-based long-term memory for DeepSeek Harness.

## What it does

| Capability | How it works |
|---|---|
| **Recall without asking** | At every turn boundary the Host scores your stored notes against the situation (recent messages, touched files) and queues the winners into the next model step. The model never has to call a tool to remember. |
| **Layered store** | User rules, project rules, project notes, daily journal, and weekly journal — five layers with different trust and decay, all plain Markdown. |
| **Explainable recall** | Every activation writes a decision record with the full score breakdown, so "why did this come back" is always answerable. |
| **Human-owned** | Two roots only: `~/.dsh-memory` (global) and `<project>/.dsh-memory` (project). `git`, `grep`, an editor, or the file manager is your management UI. |

## How recall enters the prompt

Two fixed boundaries, nothing else:

1. **Stable section** — user and project rules are registered as a prompt section. The text is byte-identical while the content is unchanged, so the provider's prefix cache keeps hitting.
2. **Tail injection** — recalled facts are appended as a `notice`-form user message into the agent inbox. History is never rewritten; the prefix is never invalidated.

Recall is budgeted: item count, token cost, and a score floor all apply before anything is injected.

## Store layout

```
~/.dsh-memory/
  rules/user.md              user-level rules (prompt section)
  journal/daily/<date>.md    cross-project journal
  journal/weekly/<week>.md
  reminders/reminders.jsonl
  handoffs/<workspaceKey>/   multi-segment handoff notes
  imports/                   pending cross-tool imports (review before use)
  _meta/                     activation + write audit logs, trash

<project>/.dsh-memory/
  rules.md                   project rules (prompt section)
  notes/<topic>.md           project notes (recall candidates)
  journal/daily|weekly/      project journal
  index/                     derived cache, safe to delete
```

## Commands

| Command | Purpose |
|---|---|
| `/memory` | Status: active roots, entry counts, last recall |
| `/memory why` | Score breakdown of the most recent recall |
| `/memory audit [id]` | Entry list with support and last-activation time |
| `/memory forget <id>` | Soft-delete into `_meta/trash` |

## Tools

| Tool | Purpose |
|---|---|
| `memory_search` | Search stored entries, session history, or handoff notes |
| `memory_write` | Record a fact explicitly (runs the full write gate) |
| `memory_audit` | Inspect one entry's evidence chain and score history |

## Known limits

- Recall uses lexical scoring (CJK bigrams + BM25). Semantically related wording that shares no term is not recalled; the optional embedding path is not implemented yet.
- The write gate rejects anything that looks like a credential instead of redacting it, so a fact pasted together with a key is dropped as a whole.
- Each automatic behavior can be turned off in Settings; with `unattended` on, nothing prompts and every failure is silent.
