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

## Web view (verified against the running page)

| Question | Measured answer |
|---|---|
| Where does 光忆 live? | `conversation.view` is a **list slot**, so a tab is a registration: `chat` 0, `trajectory` 10, `stats` 40 → `memory-plus` 50. The host renders one selected entry at a time and keeps the tab bar, so no extra panel slot is needed. |
| Why is the composer still visible under a view? | A view slot renders inside the conversation column; the composer sits below it in normal flow. The page is portalled, measured from the tab row's bottom, and stretched to the viewport bottom so it covers the composer. |
| How is the stylesheet delivered? | Two ways: an `IndexInjection` row of kind `style` through `webserver/index-inject`, and the owner-only `GET /api/memory-plus.style` route the view fetches on mount. The fetch path is the reliable one — the injection alone left the page unstyled. |
| Why did `z-index: 30` / `20` still cover the desktop pet? | The pet's own `z-index: 40` only counts inside its parent. Measured chain: `div.dsh-pet-root` fixed 40 → `div.mP3x-q_overlayLayer` absolute **20** → `mP3x-q_frame` → `#root`. The pet's effective value is therefore 20, so any page value ≥ 20 wins (equal values are broken by DOM order). |
| Final stacking | `.gy-page { z-index: 10 }` — above the conversation column and composer (normal flow), below the column handle (11), the overlay layer and pet (20), the frame toggles (30) and dialogs (80). |
| Why portal to `#root` instead of `<body>`? | `#root` has no stacking order of its own, so a `<body>` sibling with any positive z-index paints above the entire application and the pet's z-index never enters the comparison. |
| How was this diagnosed? | `lib/diag-script.js`, injected as a `script` IndexInjection: it waits until `.gy-page` renders, then posts the page's computed chain, every explicitly stacked layer, `elementsFromPoint` at four corners, and pet candidates — stored at `_meta/diag.json`. Guessing at stacking order had failed three times; the probe solved it in one round. |

Two client-side facts worth remembering: the page runs under the `dsh-app://app/` scheme (not http), and client bundle changes take effect after restarting the plugin entry and refreshing the page — the application itself does not need to restart (see [`docs/RELOAD.md`](RELOAD.md)). Stylesheet-only changes still need just a page refresh.

## Why the entry needs its own tests

Every suite in this repo until now tested `lib/*` — pure functions, no Host. None of them
touched `index.js`, which is the file the loader actually imports and calls. That gap let a
`require('node:fs')` inside an ES module (`"type": "module"`) ship to a running install:
the pure suites stayed green while `apply()` threw a ReferenceError on activation and the
whole plugin produced 404s for every route.

Two guards now cover it, and both were verified against that exact defect:

- `test/module-shape.mjs` — static: no `require`, `module.exports`, `__dirname` in the
  Host half; every relative import resolves; the entry exports `apply`, `Config`, `inject`.
- `test/activate.mjs` — dynamic: imports the entry and runs `apply()` against a minimal
  fake context, so an import-time or activation-time throw fails the suite.

The general rule this exposed: a green suite proves only what it exercises. A plugin
needs at least one test that performs the same operation the Host performs.

## Not yet verified

- Behaviour on a second simultaneous workspace (cache keys are written for it, but concurrency is untested).
- The rule-based distill fallback against a profile with no subagent provider.
- Dark-theme appearance of the view (only token correctness is verified).
