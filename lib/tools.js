/**
 * Model-facing tools. Definitions are plain objects (no `defineTool` import) so the
 * bundle needs no runtime dependency on DSH's own packages beyond the config schema.
 */
import { checkFact, confidenceForProvenance, normalizeProvenance, scanSecrets } from './gate.js'
import { makeFactId } from './entries.js'
import { estimateTokens } from './recall.js'
import { search } from './indexer.js'
import { LAYOUT, readTextSafe } from './paths.js'
import { daysUntil } from './reminders-extract.js'
import { loadReminders, setReminderStatus } from './reminders.js'
import { readLatestHandoff } from './astra.js'
import { formatLifecycle, SETTABLE_STATES } from './lifecycle.js'
import { readStates, writeState } from './lifecycle-store.js'
import { findConflictCandidates, formatConflict, removeSupersede, writeSupersede } from './supersedes.js'
import { consolidate } from './consolidation.js'

const TEXT_OUTPUT = (description) => ({
  schema: {
    type: 'object',
    additionalProperties: false,
    properties: { text: { type: 'string' }, data: { type: 'object' } },
    required: ['text'],
  },
  render: (_args, value) => [{ type: 'text', text: String(value?.text ?? '') }],
})

/** Keys the model may target with `memory_write`. */
const LAYER_ARG = {
  type: 'string',
  enum: ['note', 'skill', 'daily', 'rule-user', 'rule-project'],
  description:
    'note = durable project knowledge, skill = a reusable how-to stored globally, '
    + 'daily = today\'s journal entry, rule-user = user-level rule (global), '
    + 'rule-project = project-level rule.',
}

function clip(text, limit = 200) {
  const value = String(text ?? '')
  return value.length <= limit ? value : `${value.slice(0, limit)}…`
}

/**
 * Answer a `scope: "logs"` search, honouring `astra.archiveSearch`.
 *
 * The switch is the profile's consent for the model to read raw session history, so it
 * has to gate the search itself rather than sit in the panel as a decorative field.
 * Exported (and free of the plugin context) so the branch is testable without a Host.
 *
 * @param {object} options
 * @param {object} [options.config] - plugin Config; `astra.archiveSearch: false` refuses
 * @param {object} [options.sessionQuery] - Host service with `searchSessions`
 * @param {string} options.query
 * @param {number} options.limit
 * @returns {Promise<{text: string, data?: object}>}
 */
export async function runLogSearch({ config, sessionQuery, query, limit }) {
  if (config?.astra?.archiveSearch === false) {
    return { text: 'Archive search is disabled in settings (astra.archiveSearch).' }
  }
  if (!sessionQuery) return { text: 'Session history search is unavailable in this profile.' }
  // `searchEvents` takes a mandatory sessionId: it searches one session's log.
  // Archive search means "across sessions", which is `searchSessions`. Calling
  // the per-session method with an undefined id silently searched nothing.
  const result = await sessionQuery.searchSessions({ query, limit })
  const hits = (result?.items ?? []).slice(0, limit)
  if (hits.length === 0) return { text: `No archived hits for "${query}".` }
  return {
    text: hits.map((hit) => {
      const match = hit?.bestMatch ?? {}
      const sessionId = match.sessionId ?? hit?.header?.id ?? hit?.header?.sessionId ?? '?'
      const snippet = String(match.snippet ?? '').replace(/\s+/g, ' ').trim()
      const when = typeof match.time === 'number' ? new Date(match.time).toISOString().slice(0, 10) : '?'
      return `[${sessionId} #${match.seq ?? '?'} · ${when}] ${clip(snippet, 240)}`
    }).join('\n'),
    data: {
      hits: hits.map((hit) => ({
        sessionId: hit?.bestMatch?.sessionId ?? hit?.header?.id ?? null,
        seq: hit?.bestMatch?.seq ?? null,
      })),
    },
  }
}

export function registerTools(ctx, engine) {
  const disposers = []

  disposers.push(ctx.tools.register({
    name: 'memory_search',
    description:
      'Search long-term memory. Layers: user rules, project rules, project notes, daily and weekly journals. '
      + 'Use scope "logs" to search the raw history of past sessions in this workspace, or '
      + '"handoff" to re-read this session\'s latest handoff note.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['query'],
      properties: {
        query: { type: 'string', description: 'Keywords, a phrase, or a file path to look for.' },
        scope: {
          type: 'string',
          enum: ['entries', 'logs', 'handoff'],
          description: 'entries = stored memory (default); logs = raw session history; handoff = the newest Astra handoff note for this session.',
        },
        layer: {
          type: 'string',
          enum: ['user-rule', 'project-rule', 'project-note', 'daily', 'weekly'],
          description: 'Restrict to one memory layer.',
        },
        limit: { type: 'integer', minimum: 1, maximum: 50, description: 'Maximum hits (default 8).' },
      },
    },
    output: TEXT_OUTPUT(),
    async execute(args, exec) {
      const limit = Math.min(Number(args?.limit) || 8, 50)
      const query = String(args?.query ?? '')

      if (args?.scope === 'handoff') {
        const roots = engine.rootsFor(exec.agent)
        const latest = await readLatestHandoff(roots, exec.agent.id)
        if (!latest) return { text: 'This session has no handoff note yet.' }
        return {
          text: `# 第 ${latest.sequence} 段交接笔记\n${latest.text}`,
          data: { sequence: latest.sequence, path: latest.path },
        }
      }

      if (args?.scope === 'logs') {
        return runLogSearch({
          config: engine.config,
          sessionQuery: ctx.get('sessionQuery'),
          query,
          limit,
        })
      }

      const roots = engine.rootsFor(exec.agent)
      const store = await engine.store.load(roots)
      const lexical = search(store.index, query)
      const ranked = store.entries
        .map((entry) => ({ entry, lexical: lexical.get(entry.id)?.score ?? 0 }))
        .filter((hit) => (args?.layer ? hit.entry.layer === args.layer : true))
        .filter((hit) => hit.lexical > 0)
        .sort((a, b) => b.lexical - a.lexical)
        .slice(0, limit)
      if (ranked.length === 0) return { text: `No memory entries matched "${query}".` }
      await engine.store.audit(roots, 'search', {
        session: exec.agent?.id,
        query,
        hits: ranked.map((hit) => hit.entry.id),
      })
      return {
        text: ranked
          .map(({ entry, lexical: score }) => {
            // A hit may be dormant, archived or superseded. Search returns it anyway (the
            // caller asked), but the state is stated so a replaced conclusion is not read
            // as the current one.
            const tag = formatLifecycle(entry.lifecycle)
            return `[${entry.id}] ${entry.layer} · ${clip(entry.topic ?? '', 40)} · score ${score.toFixed(2)}${tag ? ` · ${tag}` : ''}\n${entry.text}`
          })
          .join('\n'),
        data: { hits: ranked.map(({ entry, lexical: score }) => ({ id: entry.id, score })) },
      }
    },
  }))

  disposers.push(ctx.tools.register({
    name: 'memory_write',
    description:
      'Store facts in long-term memory. Every fact goes through the write gate (encoding, repetition, '
      + 'prompt-injection, template, credential and shape checks); rejected facts are never stored.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['layer', 'topic', 'facts'],
      properties: {
        layer: LAYER_ARG,
        topic: { type: 'string', description: 'Short topic heading, e.g. "构建与测试" or "user preference".' },
        facts: {
          type: 'array',
          items: { type: 'string' },
          description: 'One self-contained fact per item, no newlines.',
        },
        scope: {
          type: 'string',
          enum: ['project', 'global'],
          description: 'Where to store it. Rules always go to their own root.',
        },
        provenance: {
          type: 'string',
          enum: ['user-confirmed', 'tool-returned', 'file-extracted', 'llm-inferred'],
          description:
            'How reliable this is. user-confirmed only when the user said it explicitly; '
            + 'tool-returned for tool output; file-extracted for file contents; '
            + 'llm-inferred (default) for your own conclusions.',
        },
        protection: {
          type: 'string',
          enum: ['none', 'manual'],
          description:
            'manual marks the facts as protected from automatic archival and retirement. '
            + 'Rules, pinned facts and explicit notes/skills are protected anyway.',
        },
      },
    },
    output: TEXT_OUTPUT(),
    async execute(args, exec) {
      const agent = exec.agent
      if (!agent) return { text: 'memory_write requires a calling agent.' }
      const roots = engine.rootsFor(agent)
      const gate = engine.gateConfig()
      const facts = Array.isArray(args?.facts) ? args.facts : []
      const layer = String(args?.layer ?? 'note')
      const topic = String(args?.topic ?? '未分类')
      const provenance = normalizeProvenance(args?.provenance)
      const confidence = confidenceForProvenance(provenance)

      const accepted = []
      const rejected = []
      for (const [index, fact] of facts.entries()) {
        const verdict = checkFact(fact, { gate, existing: accepted.map((text) => ({ text })) })
        if (verdict.ok) accepted.push(String(fact).trim())
        else rejected.push({ index, code: verdict.code, reason: verdict.reason, duplicate: verdict.duplicate === true })
      }

      const stored = []
      const notes = []
      if (layer === 'daily') {
        const result = await engine.store.appendJournal(roots, {
          scope: args?.scope === 'global' ? 'global' : 'project',
          heading: topic,
          facts: accepted.map((text) => ({
            text,
            evidence: { sessionId: agent.id, turn: exec.turn ?? undefined, confidence, service: provenance },
          })),
        })
        stored.push(...result.added)
        // Facts already remembered stay where they are; say so rather than lie.
        if (result.duplicates.length > 0) {
          notes.push(`already remembered (not duplicated): ${result.duplicates.length}`)
        }
      } else if (layer === 'note') {
        if (!roots.project) return { text: 'This workspace has no project root, so project notes cannot be stored. Use layer "daily" with scope "global" instead.' }
        const result = await engine.store.writeNote(roots, { topic, facts: accepted, source: 'tool', confidence, provenance })
        stored.push(...accepted)
      } else if (layer === 'skill') {
        // Skills are cross-project procedures, so they always live in the global root.
        const result = await engine.store.writeSkill(roots, { topic, facts: accepted, source: 'tool', confidence, provenance })
        stored.push(...accepted)
        if (result.facts.length > accepted.length) notes.push(`skill already held ${result.facts.length - accepted.length} fact(s)`)
      } else {
        const path = layer === 'rule-user'
          ? `${roots.global}/rules/user.md`
          : roots.project && `${roots.project}/rules.md`
        if (!path) return { text: 'This workspace has no project root, so a project rule cannot be stored.' }
        const existing = (await readTextSafe(path, '')) ?? ''
        const additions = accepted.filter((fact) => !existing.includes(fact))
        if (additions.length > 0) {
          const { writeTextAtomic } = await import('./paths.js')
          const body = `${existing.trimEnd()}\n${additions.map((fact) => `- ${fact}`).join('\n')}\n`
          await writeTextAtomic(path, body)
          stored.push(...additions)
          engine.store.invalidate(roots)
        }
      }

      // `protection: "manual"` is recorded per stored fact, not per document, so a later
      // write to the same note cannot silently unprotect the earlier facts.
      if (args?.protection === 'manual') {
        for (const text of accepted) {
          await writeState(roots.global, { id: makeFactId(text), protection: 'manual', note: 'memory_write protection=manual' }, { by: 'tool' })
        }
      }

      await engine.store.audit(roots, 'writes', {
        session: agent.id,
        layer,
        topic,
        provenance,
        confidence,
        stored: stored.length,
        rejected,
        hashes: accepted.map((text) => ({ len: text.length, secret: scanSecrets(text).length > 0 })),
      })

      const lines = [`stored ${stored.length} fact(s) into ${layer}, topic "${topic}" (src ${provenance})`, ...notes]
      if (rejected.length > 0) {
        lines.push(`rejected ${rejected.length}: ${rejected.map((item) => `#${item.index} ${item.code}`).join(', ')}`)
      }
      return { text: lines.join('\n'), data: { stored: stored.length, rejected } }
    },
  }))

  disposers.push(ctx.tools.register({
    name: 'memory_lifecycle',
    description:
      'Read or change an entry\'s lifecycle state. States: active (recallable), dormant (decayed, '
      + 'kept but not pushed into context), archived (retained out), superseded (replaced by a newer '
      + 'entry that lists it in supersedes). Rules, pinned facts and explicit notes/skills are protected: '
      + 'they cannot be archived or marked dormant by this tool.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        id: { type: 'string', description: 'Entry id, e.g. mem_1a2b3c4d.' },
        state: {
          type: 'string',
          enum: SETTABLE_STATES,
          description: 'New state. Omit to read the current state instead.',
        },
        reason: { type: 'string', description: 'Why the state changed; recorded in the audit trail.' },
        limit: { type: 'integer', minimum: 1, maximum: 100, description: 'When no id is given, how many entries to list (default 20).' },
      },
    },
    output: TEXT_OUTPUT(),
    async execute(args, exec) {
      const agent = exec.agent
      if (!agent) return { text: 'memory_lifecycle requires a calling agent.' }
      const roots = engine.rootsFor(agent)
      const store = await engine.store.load(roots)

      if (!args?.id) {
        const byState = {}
        const interesting = []
        for (const entry of store.entries) {
          const state = entry.lifecycle?.state ?? 'active'
          byState[state] = (byState[state] ?? 0) + 1
          if (state !== 'active' || (entry.lifecycle?.protection && entry.lifecycle.protection !== 'none')) interesting.push(entry)
        }
        const summary = Object.entries(byState).map(([state, count]) => `${state} ${count}`).join(' · ') || 'empty'
        const limit = Math.min(Number(args?.limit) || 20, 100)
        const rows = interesting.slice(0, limit).map((entry) => {
          const tag = formatLifecycle(entry.lifecycle) ?? entry.lifecycle?.state ?? 'active'
          return `[${entry.id}] ${entry.layer} · ${tag} · ${clip(entry.text, 100)}`
        })
        return {
          text: [`states: ${summary}`, ...(rows.length > 0 ? rows : ['(nothing dormant, archived, superseded or protected)'])].join('\n'),
          data: { counts: byState },
        }
      }

      const entry = store.byId.get(String(args.id))
      if (!entry) return { text: `No entry "${args.id}".` }
      if (!args.state) {
        const tag = formatLifecycle(entry.lifecycle)
        return {
          text: `[${entry.id}] ${tag ?? 'active'}\n${entry.text}`,
          data: { state: entry.lifecycle?.state, protection: entry.lifecycle?.protection, reasons: entry.lifecycle?.reasons },
        }
      }

      const next = String(args.state)
      if (!SETTABLE_STATES.includes(next)) return { text: `Unknown state "${next}". Use one of: ${SETTABLE_STATES.join(', ')}.` }
      // Protected entries may return to active (forget/restore already cover removal), but
      // an automatic-looking demotion of a rule or pinned note is refused rather than honoured.
      const protection = entry.lifecycle?.protection ?? 'none'
      const demoting = next === 'archived' || next === 'dormant'
      if (demoting && protection !== 'none') {
        return {
          text: `[${entry.id}] is protected (${entry.lifecycle?.reasons?.join(', ') || protection}); refusing to mark it ${next}. Use /memory forget to remove it deliberately.`,
          data: { refused: true, protection },
        }
      }
      await writeState(roots.global, { id: entry.id, state: next, note: String(args.reason ?? '') || undefined }, { by: 'tool' })
      engine.store.invalidate(roots)
      const after = (await engine.store.load(roots)).byId.get(entry.id)
      return {
        text: `[${entry.id}] → ${after?.lifecycle?.state ?? next}`,
        data: { id: entry.id, state: after?.lifecycle?.state ?? next },
      }
    },
  }))

  disposers.push(ctx.tools.register({
    name: 'memory_consolidate',
    description:
      'Summarise several journal facts about one subject into a single project note, linking back to '
      + 'every fact it came from (derived_from). The original facts are never modified. Use it when the '
      + 'user asks what has been learned about a subject, or before a long session ends.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {},
    },
    output: TEXT_OUTPUT(),
    async execute(_args, exec) {
      const agent = exec.agent
      if (!agent) return { text: 'memory_consolidate requires a calling agent.' }
      const roots = engine.rootsFor(agent)
      const result = await consolidate({ store: engine.store, roots, config: engine.config.consolidation ?? {} })
      if (result.skipped === 'disabled') return { text: 'Consolidation is disabled (consolidation.enabled=false).' }
      if (result.skipped === 'no-project') return { text: 'This workspace has no project root, so conclusions cannot be stored.' }
      if (result.consolidated.length === 0) return { text: 'No subject reached the consolidation threshold yet.' }
      return {
        text: [
          `consolidated ${result.consolidated.length} subject(s):`,
          ...result.consolidated.map((item) => `  "${item.topic}" ← ${item.facts} fact(s) → ${item.path}`),
        ].join('\n'),
        data: { consolidated: result.consolidated.map((item) => ({ topic: item.topic, derivedFrom: item.derivedFrom })) },
      }
    },
  }))

  disposers.push(ctx.tools.register({
    name: 'memory_supersede',
    description:
      'Declare that one memory replaces another (or withdraw that claim). The older fact stops being '
      + 'injected by automatic recall but memory_search still finds it, labelled superseded. '
      + 'Use it when the user states a new decision that overturns an earlier one.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['newer', 'older'],
      properties: {
        newer: { type: 'string', description: 'Id of the fact that wins (the current decision).' },
        older: { type: 'string', description: 'Id of the fact it replaces.' },
        reason: { type: 'string', description: 'Why the older fact is replaced; kept in the audit trail.' },
        remove: { type: 'boolean', description: 'Withdraw an earlier link instead of adding one.' },
      },
    },
    output: TEXT_OUTPUT(),
    async execute(args, exec) {
      const agent = exec.agent
      if (!agent) return { text: 'memory_supersede requires a calling agent.' }
      const roots = engine.rootsFor(agent)
      const store = await engine.store.load(roots)
      const newer = store.byId.get(String(args?.newer ?? ''))
      const older = store.byId.get(String(args?.older ?? ''))
      if (!newer) return { text: `No memory "${args?.newer}".` }
      if (!older) return { text: `No memory "${args?.older}".` }
      // Protection guards the direction, not the fact: a rule or a pinned note must not be
      // retired by a model inference. The new conclusion can still be recorded.
      if (args?.remove !== true) {
        const protection = older.lifecycle?.protection ?? 'none'
        if (protection !== 'none' && !['user-rule', 'project-rule'].includes(newer.layer)) {
          return {
            text: `[${older.id}] is protected (${older.lifecycle?.reasons?.join(', ') || protection}); declare the replacement with a rule-layer fact, or ask the user.`,
            data: { refused: true },
          }
        }
        await writeSupersede(roots.global, { newer: newer.id, older: older.id, reason: String(args?.reason ?? '') || undefined }, { by: 'tool' })
      } else {
        await removeSupersede(roots.global, { newer: newer.id, older: older.id }, { by: 'tool' })
      }
      engine.store.invalidate(roots)
      const after = (await engine.store.load(roots)).byId.get(older.id)
      await engine.store.audit(roots, 'lifecycle', {
        session: agent.id,
        action: args?.remove === true ? 'supersede-removed' : 'supersede',
        newer: newer.id,
        older: older.id,
      })
      return {
        text: `${older.id} → ${after?.lifecycle?.state ?? 'active'} (replaced by ${newer.id})`,
        data: { older: older.id, state: after?.lifecycle?.state },
      }
    },
  }))

  disposers.push(ctx.tools.register({
    name: 'memory_conflicts',
    description:
      'Propose conflicts between active memories: two facts about the same thing where one reads as a '
      + 'revision of the other. Nothing is changed by this tool — use memory_supersede with the ids it '
      + 'returns once the direction is confirmed.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        limit: { type: 'integer', minimum: 1, maximum: 50, description: 'Maximum candidates (default 10).' },
      },
    },
    output: TEXT_OUTPUT(),
    async execute(args, exec) {
      const agent = exec.agent
      if (!agent) return { text: 'memory_conflicts requires a calling agent.' }
      const roots = engine.rootsFor(agent)
      const store = await engine.store.load(roots)
      const candidates = findConflictCandidates(store.entries, { limit: Math.min(Number(args?.limit) || 10, 50) })
      if (candidates.length === 0) return { text: 'No conflict candidates.', data: { candidates: [] } }
      return {
        text: [
          `${candidates.length} candidate(s); nothing is changed until memory_supersede is called.`,
          ...candidates.map((candidate) => formatConflict(candidate)),
        ].join('\n'),
        data: { candidates: candidates.map((candidate) => ({ newer: candidate.newer, older: candidate.older })) },
      }
    },
  }))

  disposers.push(ctx.tools.register({
    name: 'memory_audit',
    description:
      'Inspect long-term memory: list entries with their evidence, or show one entry\'s score breakdown '
      + 'and activation history. Use it to explain why something was remembered or recalled.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        id: { type: 'string', description: 'Exact entry id, e.g. mem_1a2b3c4d.' },
        query: { type: 'string', description: 'Filter entries by text when no id is given.' },
        limit: { type: 'integer', minimum: 1, maximum: 100, description: 'Maximum entries (default 20).' },
      },
    },
    output: TEXT_OUTPUT(),
    async execute(args, exec) {
      const agent = exec.agent
      if (!agent) return { text: 'memory_audit requires a calling agent.' }
      const roots = engine.rootsFor(agent)
      const store = await engine.store.load(roots)

      if (args?.id) {
        const entry = store.byId.get(String(args.id))
        if (!entry) return { text: `No entry "${args.id}".` }
        const activationPath = `${roots.global}/${LAYOUT.meta}/activation.jsonl`
        const raw = (await readTextSafe(activationPath, '')) ?? ''
        const lines = raw.split('\n').filter((line) => line.includes(`"${entry.id}"`)).slice(-5)
        const history = lines.map((line) => {
          try {
            const record = JSON.parse(line)
            const hit = (record.chosen ?? []).find((item) => item.id === entry.id)
            return `turn ${record.turn}: score ${hit?.score ?? '?'} parts ${JSON.stringify(hit?.parts ?? {})}`
          } catch {
            return null
          }
        }).filter(Boolean)
        return {
          text: [
            `[${entry.id}] ${entry.layer} · conf ${entry.confidence} · support ${entry.support} · ${new Date(entry.updatedAt).toISOString().slice(0, 10)}`,
            entry.text,
            `state ${entry.lifecycle?.state ?? 'active'}${entry.lifecycle?.protection && entry.lifecycle.protection !== 'none' ? ` · protected ${entry.lifecycle.protection}` : ''}${entry.lifecycle?.reasons?.length ? ` (${entry.lifecycle.reasons.join(', ')})` : ''}`,
            `source ${entry.source} · file ${entry.path}`,
            // A consolidated note proves itself by the facts it came from.
            ...(Array.isArray(entry.derivedFrom) && entry.derivedFrom.length > 0 ? [`derived from: ${entry.derivedFrom.join(', ')}`] : []),
            history.length > 0 ? `last activations:\n  ${history.join('\n  ')}` : 'never activated',
          ].join('\n'),
        }
      }

      const limit = Math.min(Number(args?.limit) || 20, 100)
      const filter = String(args?.query ?? '').toLowerCase()
      const entries = store.entries
        .filter((entry) => (filter === '' ? true : entry.text.toLowerCase().includes(filter)))
        .sort((a, b) => b.updatedAt - a.updatedAt)
        .slice(0, limit)
      if (entries.length === 0) return { text: 'Memory is empty for this workspace.' }
      const counts = Object.entries(store.counts).map(([layer, count]) => `${layer}=${count}`).join(' ')
      return {
        text: `${store.entries.length} entries (${counts})\n${entries.map((entry) => `[${entry.id}] ${entry.layer} · ${clip(entry.text, 120)}`).join('\n')}`,
        data: { total: store.entries.length, counts: store.counts },
      }
    },
  }))

  disposers.push(ctx.tools.register({
    name: 'reminder_list',
    description:
      'List remembered deadlines and commitments. Each reminder carries its due time and status '
      + '(pending, notified, done, dismissed).',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        status: {
          type: 'string',
          enum: ['open', 'done', 'dismissed', 'all'],
          description: 'Which reminders to return (default open = pending + notified).',
        },
        limit: { type: 'integer', minimum: 1, maximum: 50, description: 'Maximum rows (default 20).' },
      },
    },
    output: TEXT_OUTPUT(),
    async execute(args, exec) {
      const agent = exec.agent
      if (!agent) return { text: 'reminder_list requires a calling agent.' }
      const roots = engine.rootsFor(agent)
      const records = await loadReminders(roots.global)
      const wanted = args?.status ?? 'open'
      const filtered = records
        .filter((record) => {
          if (wanted === 'all') return true
          if (wanted === 'open') return record.status === 'pending' || record.status === 'notified'
          return record.status === wanted
        })
        .sort((a, b) => Date.parse(a.dueAt) - Date.parse(b.dueAt))
        .slice(0, Math.min(Number(args?.limit) || 20, 50))
      if (filtered.length === 0) return { text: 'No reminders match.' }
      const now = Date.now()
      return {
        text: filtered.map((record) => {
          const overdue = Date.parse(record.dueAt) < now
          const days = daysUntil(record.dueAt, now)
          const when = overdue ? 'overdue' : days === 0 ? 'today' : `in ${days}d`
          return `[${record.id}] ${when} · ${record.dueAt} · ${record.status}\n  ${record.text}`
        }).join('\n'),
        data: { count: filtered.length, ids: filtered.map((record) => record.id) },
      }
    },
  }))

  disposers.push(ctx.tools.register({
    name: 'reminder_update',
    description:
      'Close or dismiss a remembered deadline: "done" when it was completed, "dismissed" when it '
      + 'no longer matters. Use reminder_list first to get the id.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['id', 'status'],
      properties: {
        id: { type: 'string', description: 'Reminder id, e.g. rem_1a2b3c4d.' },
        status: { type: 'string', enum: ['done', 'dismissed'], description: 'Final state for the reminder.' },
      },
    },
    output: TEXT_OUTPUT(),
    async execute(args, exec) {
      const agent = exec.agent
      if (!agent) return { text: 'reminder_update requires a calling agent.' }
      const roots = engine.rootsFor(agent)
      const updated = await setReminderStatus(roots.global, String(args?.id ?? ''), args?.status)
      if (!updated) return { text: `No reminder "${args?.id}".` }
      return {
        text: `${updated.id} is now ${updated.status}.`,
        data: { id: updated.id, status: updated.status },
      }
    },
  }))

  return () => {
    for (const dispose of disposers) {
      try {
        dispose?.()
      } catch {
        // Registration already left its context.
      }
    }
  }
}
