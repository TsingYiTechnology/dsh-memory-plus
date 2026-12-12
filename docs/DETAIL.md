# 光忆 (Memory Plus)

Proactive, file-based long-term memory for DeepSeek Harness.

## What it does

| Capability | How it works |
|---|---|
| **Recall without asking** | When a turn starts, the Host scores stored notes against the situation (the incoming message, touched files) and appends the winners to that same model call. The model never has to call a tool to remember. |
| **Layered store** | User rules, project rules, project notes, daily journal, and weekly journal — five layers with different trust and decay, all plain Markdown. |
| **Silent distillation** | When a turn ends, a background subagent decides what is worth keeping, groups it by topic, and writes it to the journal. Its judgement never enters your conversation. |
| **Explainable recall** | Every activation writes a decision record with the full score breakdown, so "why did this come back" is always answerable. |
| **Deadlines remembered for you** | The distiller also extracts explicit dates and commitments. Each one is scheduled as a one-shot task in the originating session and surfaced again at the next session start if it is due within 24h. |
| **Long sessions keep their shape** | Near the context limit the Host writes a six-segment handoff note (goal, decisions, state, references, open questions, memory pointers) and tells the model where it is. The note is a file, not a second copy of the history. |
| **Human-owned** | Two roots only: `~/.dsh-memory` (global) and `<project>/.dsh-memory` (project). `git`, `grep`, an editor, or the file manager is your management UI. |

## How recall enters the prompt

Two fixed boundaries, nothing else:

1. **Stable section** — user and project rules are registered as a prompt section. The text is byte-identical while the content is unchanged, so the provider's prefix cache keeps hitting.
2. **Tail append** — recalled facts are appended as a `notice`-form message to the messages entering the step. History is never rewritten, and the block always rides the model call the user's own message triggered.

Recall is filtered and budgeted: `minLexical` / `minTopic` / `requireTopicMatch` decide whether an entry counts as a hit at all, `minScore` ranks the hits, and item count plus token cost bound the block. Every floor is a setting, and so are the score weights, layer trust, decay half-lives, situation window, hot-journal horizon, write-gate limits, distillation limits, handoff shape, reminder lookahead, and every relation-discovery threshold (edge score, key gating, topic labelling, workspace stacking). They all live in one table, so the Settings form, the docs and the code cannot drift apart. Dropped candidates record the numbers that ruled them out.

## Tab

光忆 is a real conversation View: it registers into the host's `conversation.view` list slot with `order: 50`, so it renders beside 对话 and 统计 as a fourth tab (`chat` 0, `trajectory` 10, `stats` 40) and inherits the same tab bar, view selection and persistence.

The tab shows the store roots, entry counts by layer, the last recall's score breakdown, the last distillation result, and the most recent entries. It reads `GET /api/memory-plus.overview`, registered on the shared connection channel, so the app's own trust and auth apply (owner-only). Opening the tab never starts a turn and never talks to the model.

The 参数 page is two levels: the first screen keeps only 总开关 and 存储位置, and the remaining groups (rules, recall, distill, gate, reminders, relations, astra, skills, import, ui, hygiene) open as sub-pages with a back link. Rows still auto-save one value at a time; moving a group does not change its writes.

## Store layout

```
~/.dsh-memory/
  rules/user.md              user-level rules (prompt section)
  journal/daily/<date>.md    cross-project journal
  journal/weekly/<week>.md
  skills/<topic>.md          durable how-to entries (manual or promoted)
  reminders/reminders.jsonl
  handoffs/<workspaceKey>/   multi-segment handoff notes
  imports/                   pending cross-tool imports (review before use)
  _meta/                     activation / write / distill audit logs, trash, exports
  _meta/states.jsonl         lifecycle records (state, protection), append-only
  _meta/supersedes.jsonl     declared replacement links: { newer, older, reason }
  _meta/journal-archive/     per-fact automatic archive: <id>.json + index.jsonl

<project>/.dsh-memory/
  rules.md                   project rules (prompt section)
  notes/<topic>.md           project notes (recall candidates)
  journal/daily|weekly/      project journal
  archive/daily|weekly/      expired project journals
  index/                     derived cache, safe to delete
```

## Commands

| Command | Purpose |
|---|---|
| `/memory` | Status: active roots, entry counts, last recall |
| `/memory why` | Score breakdown of the most recent recall |
| `/memory audit [id]` | Entry list with support and last-activation time |
| `/memory reminders` | Open deadlines with their due time |
| `/memory handoff` | Show the newest handoff note |
| `/memory skills [promote]` | List skills, or promote facts that meet the `skills.*` thresholds |
| `/memory import` | Scan `import.sources` into a reviewable batch under `imports/` |
| `/memory review [accept\|reject <id...>]` | Review candidates; accepting writes project notes, never rules |
| `/memory export` | Copy every portable layer under `_meta/export/<ts>/`, redacted by `hygiene.redactOnExport` |
| `/memory forget <id>` | Remove the fact's source lines into `_meta/trash/<id>.json`; the tombstone audits the deletion |
| `/memory restore <id>` | Put the remembered lines back, clear the tombstone, and consume the trash record — or, when the fact was retired by the automatic archive, restore it from `_meta/journal-archive/` |
| `/memory state [id] [state]` | Show every non-active entry, or read / change one entry's state (`active`, `dormant`, `archived`) |
| `/memory pin <id>` / `unpin <id>` | Protect a fact from automatic archival, or release it |
| `/memory supersede <old> <new> [reason]` | Declare that one fact replaces another; the older one stops being recalled |
| `/memory conflicts` | Propose pairs where one fact reads as a revision of another; nothing changes until `supersede` |
| `/memory consolidate` | Summarise the subjects several journal facts share into project notes, each linked back via `derived_from` |
| `/memory topics` | Topics formed by related memories, with the terms that name them |
| `/memory related <id>` | Memories linked to one memory, and the keys that link them |
| `/memory graph [refresh]` | Known workspaces and how they relate |

## Relations between memories and workspaces

Memories are not an isolated list. The plugin extracts anchors from each fact — files,
commands, config keys, symbols, and domain terms — and links facts that share concrete
anchors. Groups of linked facts become topics, and topics let two projects be compared.

Both layers are deterministic: the same store always produces the same graph, and every
link names the anchors that created it, so "why are these two related" always has an
answer. Naming a topic prefers the keys present in most of its members; identifiers
outrank generic words.

Two measured rules keep the graph honest:

- A key present in more than 20% of memories links nothing. Without this the graph
  collapsed into a single community containing everything.
- Generic vocabulary ("文件", "config", "插件") may name a topic but never creates a
  link, because in a single project it describes no particular topic.
- A memory with no strong link stays isolated rather than being forced into a group.

Workspaces are registered automatically the first time a session runs in a project.
Two workspaces are related when their memories share concrete anchors
(`SHARES_STACK`), share topic vocabulary (`SHARES_TOPIC`), sit in the same parent
directory (`SIBLING`), or when one names the other as a dependency (`DEPENDS_ON`).

## Tools

| Tool | Purpose |
|---|---|
| `memory_search` | Search remembered facts, or the raw history of past sessions (`scope: "logs"`) |
| `memory_write` | Record a fact explicitly (runs the full write gate); declare `provenance` when you know the source |
| `memory_related` | Memories linked to one memory, with the files/symbols/terms that link them |
| `memory_topics` | Topics formed by related memories; pass an id to see its members |
| `memory_workspaces` | Known workspaces and how they relate to each other |
| `memory_audit` | Inspect one entry's evidence chain, lifecycle state and score history |
| `memory_lifecycle` | List entries that are dormant/archived/superseded or protected, or change one entry's state |
| `memory_supersede` | Declare (or withdraw) that one fact replaces another |
| `memory_conflicts` | Propose conflict candidates; changes nothing |
| `memory_consolidate` | Write an abstract project note per subject, linked to the facts behind it |
| `reminder_list` | List remembered deadlines with due time and status |
| `reminder_update` | Close or dismiss a deadline |
| `memory_search(scope:"handoff")` | Re-read this session's latest handoff note |

`memory_search(scope: "logs")` reads raw session history through the Host's cross-session search, and `astra.archiveSearch: false` refuses that call before the Host service is reached.

## Lifecycle and protection

Every entry carries a resolved `lifecycle: { state, protection, reasons }`, computed on
read from three sources that may each be absent: the explicit state file
(`_meta/states.jsonl`), facts the store can derive (a fact listed in another entry's
`supersedes` is `superseded`; a fact listed in the archive index is `archived`; a
journal fact untouched for `archive.dormantAfterDays` is `dormant`), and the entry's own
fields.

| State | Recalled automatically | How it is reached |
|---|---|---|
| `active` | yes | default |
| `dormant` | no | `archive.dormantAfterDays`, or `/memory state <id> dormant` |
| `archived` | no | `archive.autoRetainDays`, or `/memory state <id> archived` |
| `superseded` | no | another entry lists it in `supersedes` |
| `forgotten` | no | `/memory forget` (tombstone, never reaches this module) |

An explicit record always wins, including `active`: that is how a retired fact comes
back without deleting its archive record. `memory_search` still returns dormant,
archived and superseded entries — a search is an explicit question — but the hit is
labelled with its state and automatic recall skips it.

Protection is what automatic maintenance may not cross. A fact is protected when it
lives in a rule layer, is pinned, was written explicitly (`source: tool`), or carries
`protection: manual` / `system` in a state record. Protected facts are never archived
or marked dormant automatically; `/memory forget` remains an explicit human escape.

## Supersession and conflicts

Recall must not inject two facts that disagree as if both held. The two halves are
deliberately asymmetric:

- **Supersession is declared.** `/memory supersede <old> <new>` or `memory_supersede`
  appends `{ newer, older, reason }` to `_meta/supersedes.jsonl`. The store reads the
  links, the older fact resolves to `superseded`, and automatic recall skips it;
  `memory_search` still returns it, labelled. Withdrawing a link returns it to active.
  A protected fact may only be retired by a rule-layer conclusion, so a model cannot
  quietly overturn a pinned note.
- **Conflicts are proposals.** `/memory conflicts` and `memory_conflicts` look for two
  **active** facts in the **same layer** that share concrete anchors and where at least
  one carries revision language ("不再", "改为", "actually", "switched to"). The newer one
  is proposed as the winner and nothing is written until someone declares the direction.

`memory_related` reports these candidates per fact, so "what else is like this" and
"what might contradict this" are answered together.

## Consolidation

Several facts about one subject become one conclusion. `/memory consolidate` and
`memory_consolidate` group **active journal facts** (`daily`/`weekly`) by the anchors
they share — a file, a command, a config key — and write one project note per subject
with `source: consolidated` and `derived_from: [ids]`.

Two properties are deliberate:

- **The conclusion is an abstraction, not a copy.** The note holds one line naming the
  subject and its shared anchors. Copying the raw facts would put the exact text of a
  journal fact into a note, and because the store merges entries by normalised text the
  copy would overwrite the journal occurrence's id and provenance. The evidence is the
  `derived_from` list; the facts stay in their journal, byte-for-byte untouched.
- **It converges.** A note is rewritten only when its evidence set grows, and notes are
  never used as inputs, so consolidating twice writes nothing the second time. A model
  may reword the conclusion, but never the evidence set: `derived_from` is always the
  deterministic group.

A subject needs `consolidation.minFacts` facts (default 3) before a note is written;
`consolidation.enabled: false` turns the pass off.

## Remembered deadlines

Deadlines are extracted from each turn by two passes: a deterministic regex pass that runs even when the distiller fails or times out, and the distiller's own `reminders` array. `reminders.enabled: false` removes the feature; `reminders.extract: "off"` disables extraction itself, so neither pass records anything. `distill.extractReminders: false` keeps the regex pass but stops the distiller from being asked: the prompt paragraph and the output-schema property are both dropped, so the model never spends output on deadlines it would not be allowed to use. Both switches are editable in the parameter panel (`reminders.extract` as an `auto`/`off` select, `distill.extractReminders` as a boolean).

## First run

`ui.wizard` shows a one-card overlay on first use: three switches (recall, distill, reminders) seeded from the live config. Both buttons complete the wizard; "开始使用" first writes the changed switches through the override layer, and completion is recorded in `_meta/wizard.json`. A store that already holds memories is migrated to completed without showing the card, and the 光忆 panel's 「首启向导」 button reopens it at any time. `unattended` and `ui.wizard: false` suppress the automatic card.

## Known limits

- Recall uses lexical scoring (CJK bigrams + BM25). Semantically related wording that shares no term is not recalled; the optional embedding path is not implemented yet.
- The recall budget is counted in characters (1 CJK char = 1, ~4 ASCII = 1), not tokens: the real token count depends on the provider's tokenizer and is not knowable inside the plugin.
- A fact's identity is its normalized text, so the same conclusion restated on another day stays one entry with a growing evidence trail instead of becoming a duplicate.
- Distillation needs a subagent provider (`spawn` by default). Without one it falls back to deterministic extraction of explicit user directives, marked with lower confidence.
- The write gate rejects anything that looks like a credential instead of redacting it, so a fact pasted together with a key is dropped as a whole.
- A skill is promoted only when a fact has both enough sightings (`skills.minSupport`) and enough distinct sessions (`skills.minSessions`). Repetition inside one session never promotes anything, and the original journal facts are kept.
- Imported files are untrusted input: they land as candidates under `imports/` and never enter the rule layer. Accepting one writes it to a project note with `provenance: file-extracted`.
- Import confidence is tiered: bullets 0.45, plain paragraphs 0.30. The default `import.minConfidence` of 0.4 therefore imports bullets only until you lower it.
- `import.sources` decides what is scanned: leaving it unset uses the built-in list, while an explicitly empty list means "scan nothing" (so clearing the list in Settings turns the scan off rather than restoring the defaults).
- Accepting or rejecting a candidate is remembered per workspace; a later `/memory import` does not offer the same line again. Editing the wording changes the candidate's identity, so the new text can be reviewed.
- The tab renders one snapshot per open; it does not live-update while the store changes.
- `astra.mode: "prefer"` starts a handoff at 65% pressure and marks the note authoritative, but the host's automatic compaction still runs and may replace older history; the pointer itself is injected at the tail and survives. `coexist` keeps the previous behaviour exactly.
- `unattended` removes the two reminder surfaces that reach a person later: no scheduled task is created and the session-start reminder block is not injected. Recording, querying, recall, distillation and handoff continue, because they are model context rather than prompts.
- `ui.recallBadges` (default on) puts `记忆召回 N 条` into the injected notice's `source.summary`; DSH's Chat shows it beside the producer in the collapsed context row. With the switch off the row carries no summary, while the block still reaches the model.
- Each automatic behavior can be turned off in Settings; with `unattended` on, nothing prompts and every failure is silent.
