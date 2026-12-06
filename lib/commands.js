/**
 * Human commands. `/memory` never reaches the model: it answers straight to the UI.
 */
import { LAYOUT, readTextSafe, writeTextAtomic } from './paths.js'
import { daysUntil } from './reminders-extract.js'
import { loadReminders } from './reminders.js'
import { readLatestHandoff } from './astra.js'
import { exportMemory } from './export.js'
import { handleRelationCommand, isRelationCommand } from './relations/commands.js'

function tails(text, count) {
  const lines = String(text ?? '').split('\n').filter((line) => line.trim() !== '')
  return lines.slice(-count)
}

export function registerCommands(ctx, engine) {
  return ctx.commands.register({
    name: 'memory',
    description: '光忆：查看状态、召回理由、条目与删除',
    input: { hint: 'status | why | audit [id] | reminders | handoff | export | forget <id> | open | topics | graph | related <id>' },
    async handler(invocation) {
      const agent = invocation.agent
      const verb = invocation.rawInput.trim()
      const [command, ...rest] = verb.split(/\s+/)
      const roots = engine.rootsFor(agent)

      // Relation verbs live in their own module and return null when not theirs.
      if (isRelationCommand(command)) {
        try {
          const response = await handleRelationCommand(command, rest, engine, agent)
          if (response) return response
        } catch (error) {
          return { kind: 'error', text: `关系查询失败: ${String(error?.message ?? error)}` }
        }
      }

      if (command === '' || command === 'status') {
        const store = await engine.store.load(roots)
        const counts = Object.entries(store.counts).map(([layer, count]) => `${layer} ${count}`).join(' · ') || 'empty'
        return {
          kind: 'success',
          text: [
            '光忆 (Memory Plus)',
            `  global root : ${roots.global}`,
            `  project root: ${roots.project ?? '(none — workspace has no .git or .dsh-memory)'}`,
            `  workspace   : ${roots.wsKey}`,
            `  entries     : ${store.entries.length} (${counts})`,
            `  recall      : ${engine.config.recall?.enabled === false ? 'off' : `on, max ${engine.config.recall?.maxItemsPerTurn} items / ${engine.config.recall?.maxTokensPerTurn} chars`}`,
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
              `Last recall · turn ${record.turn} · ${record.elapsedMs ?? '?'} ms · budget ${record.budgetUsed}/${record.budgetMax} chars`,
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

      if (command === 'handoff') {
        const latest = await readLatestHandoff(roots, agent.id)
        if (!latest) return { kind: 'success', text: '本会话还没有交接笔记。' }
        return {
          kind: 'success',
          text: `第 ${latest.sequence} 段 · ${new Date().toISOString().slice(0, 10)}\n${latest.path}\n\n${latest.text}`,
        }
      }

      if (command === 'reminders') {
        const records = await loadReminders(roots.global)
        const open = records.filter((record) => record.status === 'pending' || record.status === 'notified')
        if (open.length === 0) return { kind: 'success', text: '还没有待办的提醒。' }
        const now = Date.now()
        return {
          kind: 'success',
          text: open
            .sort((a, b) => Date.parse(a.dueAt) - Date.parse(b.dueAt))
            .map((record) => {
              const overdue = Date.parse(record.dueAt) < now
              const days = daysUntil(record.dueAt, now)
              const when = overdue ? '已到期' : days === 0 ? '今天' : `${days} 天后`
              return `[${record.id}] ${when} · ${record.status} · ${record.dueAt}\n  ${record.text}`
            })
            .join('\n'),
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

      if (command === 'export') {
        const redact = engine.config.hygiene?.redactOnExport !== false
        try {
          const result = await exportMemory({ roots, redact })
          const counts = {}
          for (const file of result.files) counts[file.layer] = (counts[file.layer] ?? 0) + 1
          const layers = Object.entries(counts).map(([layer, count]) => `${layer} ${count}`).join(' · ') || 'empty'
          const redacted = result.files.filter((file) => file.redacted).length
          return {
            kind: 'success',
            text: [
              `已导出 ${result.files.length} 个文件（${layers}）`,
              `脱敏: ${result.redacted ? `开，${redacted} 个文件有替换` : '关'}`,
              `目录: ${result.dir}`,
              '清单: manifest.json（含每个文件的大小、sha256 与凭证命中类型）',
            ].join('\n'),
          }
        } catch (error) {
          return { kind: 'error', text: `导出失败: ${String(error?.message ?? error)}` }
        }
      }

      if (command === 'open') {
        return {
          kind: 'success',
          text: [`global: ${roots.global}`, `project: ${roots.project ?? '(none)'}`].join('\n'),
        }
      }

      return {
        kind: 'error',
        text: `Unknown subcommand "${command}". Try: status, why, audit [id], reminders, handoff, export, forget <id>, open, topics, graph, related <id>`,
      }
    },
  })
}
