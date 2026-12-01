/**
 * Human commands. `/memory` never reaches the model: it answers straight to the UI.
 */
import { LAYOUT, readTextSafe, writeTextAtomic } from './paths.js'

function tails(text, count) {
  const lines = String(text ?? '').split('\n').filter((line) => line.trim() !== '')
  return lines.slice(-count)
}

export function registerCommands(ctx, engine) {
  return ctx.commands.register({
    name: 'memory',
    description: 'Show Memory Plus status, recall reasons, entries, and deletion',
    input: { hint: 'status | why | audit [id] | forget <id> | open' },
    async handler(invocation) {
      const agent = invocation.agent
      const verb = invocation.rawInput.trim()
      const [command, ...rest] = verb.split(/\s+/)
      const roots = engine.rootsFor(agent)

      if (command === '' || command === 'status') {
        const store = await engine.store.load(roots)
        const counts = Object.entries(store.counts).map(([layer, count]) => `${layer} ${count}`).join(' · ') || 'empty'
        return {
          kind: 'success',
          text: [
            'Memory Plus',
            `  global root : ${roots.global}`,
            `  project root: ${roots.project ?? '(none — workspace has no .git or .dsh-memory)'}`,
            `  workspace   : ${roots.wsKey}`,
            `  entries     : ${store.entries.length} (${counts})`,
            `  recall      : ${engine.config.recall?.enabled === false ? 'off' : `on, max ${engine.config.recall?.maxItemsPerTurn} items / ${engine.config.recall?.maxTokensPerTurn} tokens`}`,
            `  distill     : ${engine.config.distill?.enabled === false ? 'off' : `on, provider "${engine.config.distill?.provider}"`}`,
          ].join('\n'),
        }
      }

      if (command === 'why') {
        const raw = (await readTextSafe(`${roots.global}/${LAYOUT.activationLog}`, '')) ?? ''
        const records = tails(raw, 1)
        if (records.length === 0) return { kind: 'success', text: 'No recall has run in this workspace yet.' }
        try {
          const record = JSON.parse(records[0])
          const chosen = (record.chosen ?? []).map((item) => {
            const parts = Object.entries(item.parts ?? {}).map(([key, value]) => `${key} ${Number(value).toFixed(2)}`).join(', ')
            return `  + ${item.id}  score ${Number(item.score).toFixed(3)}  (${parts})  ${item.tokens ?? '?'} tok`
          })
          const dropped = (record.dropped ?? []).slice(0, 6).map((item) => `  - ${item.id}  ${item.reason}${item.score !== undefined ? ` (${Number(item.score).toFixed(3)})` : ''}`)
          return {
            kind: 'success',
            text: [
              `Last recall · turn ${record.turn} · ${record.elapsedMs ?? '?'} ms · budget ${record.budgetUsed}/${record.budgetMax} tokens`,
              `situation: ${record.situation?.chars ?? 0} chars, ${record.situation?.files ?? 0} files`,
              ...(chosen.length > 0 ? chosen : ['  (nothing injected)']),
              ...(dropped.length > 0 ? ['dropped:', ...dropped] : []),
            ].join('\n'),
          }
        } catch {
          return { kind: 'error', text: 'The last activation record is unreadable.' }
        }
      }

      if (command === 'audit') {
        const store = await engine.store.load(roots)
        const id = rest[0]
        if (id) {
          const entry = store.byId.get(id)
          if (!entry) return { kind: 'error', text: `No entry "${id}".` }
          return {
            kind: 'success',
            text: [
              `[${entry.id}] ${entry.layer} · conf ${entry.confidence} · support ${entry.support}`,
              entry.text,
              `source ${entry.source} · ${entry.path}`,
            ].join('\n'),
          }
        }
        const list = store.entries
          .slice()
          .sort((a, b) => b.updatedAt - a.updatedAt)
          .slice(0, 25)
          .map((entry) => `[${entry.id}] ${entry.layer} · ${entry.text.slice(0, 90)}`)
        return {
          kind: 'success',
          text: list.length === 0 ? 'Memory is empty for this workspace.' : `${store.entries.length} entries\n${list.join('\n')}`,
        }
      }

      if (command === 'forget') {
        const id = rest[0]
        if (!id) return { kind: 'error', text: 'Usage: /memory forget <id>' }
        const tombstone = `${JSON.stringify({ id, ts: new Date().toISOString(), session: agent.id })}\n`
        const path = `${roots.global}/${LAYOUT.meta}/forgotten.jsonl`
        const existing = (await readTextSafe(path, '')) ?? ''
        await writeTextAtomic(path, `${existing}${tombstone}`)
        engine.store.invalidate(roots)
        return { kind: 'success', text: `Forgot ${id}. The line stays in its journal file; add a tombstone keeps the deletion auditable.` }
      }

      if (command === 'open') {
        return {
          kind: 'success',
          text: [`global: ${roots.global}`, `project: ${roots.project ?? '(none)'}`].join('\n'),
        }
      }

      return { kind: 'error', text: `Unknown subcommand "${command}". Try: status, why, audit [id], forget <id>, open` }
    },
  })
}
