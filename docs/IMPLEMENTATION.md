# Implementation notes — M0 / M1

Verified against the running install (`@deepseek-ai/dsh` 0.2.2-rc.5, profile `desktop`) by reading
package sources inside `app.asar` and by exercising the live plugin. This file records what the
design assumed versus what the code does, so the next stage starts from facts.

## Verified API contracts

| Question | Verified answer |
|---|---|
| Inject context without spending a turn | `agent.inject(input: UserMessage)` → `send(input, 'next-step', false)`; the message waits in the `next-step` queue, the driver is **not** woken. `claim('next-turn')` takes *all* pending `next-step` messages, **then** one queued user turn — so a recalled block lands *before* the user's next message. |
| Persisting an injected message for an idle agent | `if (agent.status === 'idle') await ctx.sessions.flush(agent.session)`. A running driver persists it itself. |
| Message shape | `createUserMessage({ content, source })` from `@deepseek-ai/dsh-llm` mints the id. Using it requires importing that package (see dependency note). `source.form: 'notice'` + `summary` renders as a notice rather than a user prompt. |
| Where a stable prompt section goes | `agent.ctx.systemPrompt.section({ name, order, text })` in an `agent/created` listener; `text` may be a function, re-evaluated per assembly. |
| Turn boundary | `agent/turn-stopping` (serial, awaited) is the last point where the turn is still open. |
| Silent subagent | `ctx.subagents.startActivation({ provider, label, delivery: 'caller', parent, signal, prompt })`; result arrives only through `activation.result`. `delivery: 'parent'` would inject a settlement message into the parent session — never used here. The child session still appears in the parent's subagent catalog. |
| Provider name | Not a constant. Built-ins register `spawn` and `fork`; absence of a provider is a normal, survivable state. |
| Tool definition | `{ name, description, parameters: <JSON Schema>, output: { schema, render(args, value) }, execute(args, exec) }`. `execute` returns a JSON value, not text; `render` projects it to content blocks. |
| Command definition | `{ name (no slash), description, input?, handler(invocation) → { kind:'success'|'error', text } }`. `invocation.agent` is the live agent. |
| Config | `@deepseek-ai/schemastery` `z.object`; the projection automatically becomes the Settings form. |
| File IO for plugin-private data | Host plugins use `node:fs` directly (session persistence and credentials do the same). No sandbox involvement. |
| Multi-workspace key | Derived from the session's effective `workingDirectory`, never from a process-global.

## Corrections the code applies to the design

1. **Bundle dependency resolution.** The claim "packages shipped with dsh resolve from the installation" did **not** hold here: activating a bundle that imported `@deepseek-ai/schemastery` failed with `ERR_MODULE_NOT_FOUND`. The bundle therefore declares exactly one dependency (`@deepseek-ai/schemastery`, for the Config schema) and touches no other DSH package: tools, commands and injected messages are plain objects.
2. **Relevance is not the score.** Thresholding a weighted sum alone injected every recent note (`layer + recency + confidence` already clears `0.35`). `recall()` now drops any entry with no lexical and no topic overlap unless it is pinned; the score only ranks what passed.
3. **Already-open sessions.** `agent/created` only fires for agents created after load, so the installing session would never get memory. Agent state and the rules section now initialize lazily at the first turn boundary.
4. **Repetition detection.** A single normal Chinese sentence was rejected as "repetition" because a 3-word gram ratio was computed from one occurrence. Repetition now requires an actually repeated gram and falls back to character n-grams for spaceless scripts.
5. **Per-fact identity.** Note ids are derived from `path + fact text`, not from the document id, so several facts in one note stay distinct entries and a fact keeps its identity when lines move.

## Live observations

- `/memory status` reports both roots; the project root was discovered from `.git`.
- `memory_write` stored 3 facts and rejected a pasted `password=…` with `G5-credential` (the value was never echoed or written).
- `memory_search` ranked the matching note first.
- Settings shows every field from the Config schema (entry status `schema` after activation).

## Not yet verified

- Tail injection of a recall block inside a live session (this turn boundary has not been replayed yet).
- Subagent distillation end-to-end.
- Behavior on a second simultaneous workspace (cache keys are written for it, but concurrency is untested).
