/**
 * Human commands. `/memory` never reaches the model: it answers straight to the UI.
 */
import { LAYOUT, readTextSafe, writeTextAtomic } from './paths.js'
import { daysUntil } from './reminders-extract.js'
import { loadReminders } from './reminders.js'
import { readLatestHandoff } from './astra.js'
import { acceptCandidates, latestBatch, markCandidates, pendingCandidates, scanImports } from './importer.js'
import { promoteSkills } from './skills.js'
import { exportMemory } from './export.js'
import { clearTombstones, extractFactLines, readTrashRecord, removeTrashRecord, restoreTrashRecord, writeTrashRecord } from './trash.js'
import { SETTABLE_STATES } from './lifecycle.js'
import { restoreArchivedFact } from './archive.js'
import { findConflictCandidates, formatConflict, writeSupersede } from './supersedes.js'
import { consolidate } from './consolidation.js'
import { writeState } from './lifecycle-store.js'
import { handleRelationCommand, isRelationCommand } from './relations/commands.js'

function tails(text, count) {
  const lines = String(text ?? '').split('\n').filter((line) => line.trim() !== '')
  return lines.slice(-count)
}

export function registerCommands(ctx, engine) {
  return ctx.commands.register({
    name: 'memory',
    description: '光忆：查看状态、召回理由、条目与删除',
    input: { hint: 'status | why | audit [id] | reminders | handoff | skills [promote] | import | review [accept|reject <id...>] | export | forget <id> | restore <id> | state [id] [state] | pin <id> | unpin <id> | supersede <old> <new> | conflicts | consolidate | open | topics | graph | related <id>' },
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
        const store = await engine.store.load(roots)
        const entry = store.byId.get(id)
        if (!entry) return { kind: 'error', text: `No entry "${id}" to forget.` }
        const paths = [...new Set((entry.occurrences ?? []).map((origin) => origin.path).filter(Boolean))]
        const files = await extractFactLines(paths, entry.text)
        if (files.length === 0) {
          return { kind: 'error', text: `Could not find the source line for ${id}; nothing was removed.` }
        }
        const record = {
          version: 1,
          id: entry.id,
          text: entry.text,
          layer: entry.layer,
          scope: entry.scope ?? null,
          topic: entry.topic ?? null,
          confidence: typeof entry.confidence === 'number' ? entry.confidence : null,
          provenance: entry.provenance ?? null,
          forgottenAt: new Date().toISOString(),
          session: agent.id,
          files,
        }
        await writeTrashRecord(roots.global, record)
        // The tombstone stays as the audit trail and still covers cache entries derived
        // before the physical removal; restore clears both halves together.
        const tombstone = `${JSON.stringify({ id, ts: record.forgottenAt, session: agent.id })}\n`
        const tombPath = `${roots.global}/${LAYOUT.meta}/forgotten.jsonl`
        const existing = (await readTextSafe(tombPath, '')) ?? ''
        await writeTextAtomic(tombPath, `${existing}${tombstone}`)
        engine.store.invalidate(roots)
        const lines = files.reduce((sum, file) => sum + file.lines.length, 0)
        return {
          kind: 'success',
          text: [
            `Forgot ${id}: removed ${lines} line(s) from ${files.length} file(s).`,
            `Trash: _meta/trash/${id}.json`,
            `Restore with /memory restore ${id}.`,
          ].join('\n'),
        }
      }

      if (command === 'restore') {
        const id = rest[0]
        if (!id) return { kind: 'error', text: 'Usage: /memory restore <id>' }
        const record = await readTrashRecord(roots.global, id)
        if (!record) {
          // Not in the trash: it may have been retired by the automatic archive pass,
          // which keeps its own record. Say which one happened instead of "no record".
          const archived = await restoreArchivedFact(roots.global, id)
          if (archived.restored) {
            engine.store.invalidate(roots)
            return { kind: 'success', text: `Restored ${id} from the archive: ${archived.files} file(s).` }
          }
          return { kind: 'error', text: `No trash or archive record "${id}".` }
        }
        const restored = await restoreTrashRecord(record)
        const cleared = await clearTombstones(roots.global, record)
        await removeTrashRecord(roots.global, id)
        engine.store.invalidate(roots)
        return {
          kind: 'success',
          text: `Restored ${id}: ${restored.lines} line(s) in ${restored.files.length} file(s); cleared ${cleared} tombstone line(s).`,
        }
      }

      if (command === 'import') {
        try {
          const result = await scanImports({
            roots,
            config: engine.config.import ?? {},
            gate: engine.gateConfig(),
            force: true,
          })
          if (result.skipped === 'no-project') {
            return { kind: 'error', text: '当前工作区没有项目根，无法扫描 CLAUDE.md 等外部约定文件。' }
          }
          if (result.skipped === 'no-sources') {
            return {
              kind: 'success',
              text: 'import.sources 为空：没有扫描任何文件。在「参数」页添加来源，或关闭「首次扫描外部约定文件」。',
            }
          }
          if (result.candidates.length === 0) {
            return { kind: 'success', text: `扫描完成：0 条候选。\n目录: ${result.dir}` }
          }
          return {
            kind: 'success',
            text: [
              `扫描完成：${result.candidates.length} 条候选`,
              `目录: ${result.dir}`,
              '审阅: /memory review；接受: /memory review accept <id...>；拒绝: /memory review reject <id...>',
            ].join('\n'),
          }
        } catch (error) {
          return { kind: 'error', text: `扫描失败: ${String(error?.message ?? error)}` }
        }
      }

      if (command === 'review') {
        const action = rest[0] ?? 'list'
        const batch = await latestBatch(roots, roots.wsKey)
        if (!batch) return { kind: 'success', text: '还没有导入批次。先运行 /memory import。' }
        const pending = pendingCandidates(batch.data)
        if (action === 'list') {
          if (pending.length === 0) return { kind: 'success', text: `没有待审候选。\n目录: ${batch.dir}` }
          const shown = pending.slice(0, 20).map((item) => `[${item.id}] conf ${item.confidence} · ${item.source}:${item.line}\n  ${item.text}`)
          return {
            kind: 'success',
            text: [
              `${pending.length} 条待审（批次 ${batch.dir}）`,
              ...shown,
              pending.length > shown.length ? `...还有 ${pending.length - shown.length} 条` : '',
              '接受: /memory review accept <id...|all>；拒绝: /memory review reject <id...|all>',
            ].filter(Boolean).join('\n'),
          }
        }
        if (action !== 'accept' && action !== 'reject') {
          return { kind: 'error', text: `未知操作 "${action}"。用 list / accept / reject。` }
        }
        const requested = rest.slice(1)
        const ids = requested.length === 0 || requested[0] === 'all'
          ? pending.map((item) => item.id)
          : requested
        if (ids.length === 0) return { kind: 'success', text: '没有待审候选。' }
        if (action === 'reject') {
          const changed = await markCandidates(roots, batch, ids, 'rejected')
          return { kind: 'success', text: `已拒绝 ${changed} 条候选。` }
        }
        const result = await acceptCandidates({ roots, store: engine.store, ids })
        if (result.error === 'no-project') return { kind: 'error', text: '当前工作区没有项目根，候选只能进入项目笔记。' }
        return {
          kind: 'success',
          text: `已接受 ${result.accepted ?? 0} 条候选，写入项目笔记「导入」。原始事实仍在候选批次里，可追溯。`,
        }
      }

      if (command === 'state') {
        const store = await engine.store.load(roots)
        const [id, next, ...why] = rest
        // `/memory state` with no id lists what is not plainly active; with an id it reads
        // or changes one entry. Changing is a deliberate human act, so it also un-protects
        // nothing: `protection` is only ever raised by a write, never lowered by a command.
        if (!id) {
          const rows = store.entries
            .filter((entry) => (entry.lifecycle?.state ?? 'active') !== 'active')
            .slice(0, 40)
            .map((entry) => `[${entry.id}] ${entry.lifecycle.state} · ${entry.layer} · ${entry.text.slice(0, 80)}`)
          const counts = {}
          for (const entry of store.entries) {
            const state = entry.lifecycle?.state ?? 'active'
            counts[state] = (counts[state] ?? 0) + 1
          }
          const summary = Object.entries(counts).map(([state, count]) => `${state} ${count}`).join(' · ') || 'empty'
          return {
            kind: 'success',
            text: [`状态: ${summary}`, ...(rows.length > 0 ? rows : ['其余条目均为 active。'])].join('\n'),
          }
        }
        const entry = store.byId.get(id)
        if (!entry) return { kind: 'error', text: `没有条目 "${id}"。` }
        if (!next) {
          const lc = entry.lifecycle
          return {
            kind: 'success',
            text: [
              `[${entry.id}] ${lc?.state ?? 'active'} · ${entry.layer} · 保护 ${lc?.protection ?? 'none'}${lc?.reasons?.length ? `（${lc.reasons.join(', ')}）` : ''}`,
              entry.text,
              `可改为: ${SETTABLE_STATES.join(' / ')}`,
            ].join('\n'),
          }
        }
        if (!SETTABLE_STATES.includes(next)) {
          return { kind: 'error', text: `未知状态 "${next}"。用 ${SETTABLE_STATES.join(' / ')}。` }
        }
        const record = await writeState(roots.global, { id, state: next, note: why.join(' ') || undefined }, { by: 'command' })
        engine.store.invalidate(roots)
        const after = (await engine.store.load(roots)).byId.get(id)
        return {
          kind: 'success',
          text: `[${id}] → ${after?.lifecycle?.state ?? next}（${record.ts}）`,
        }
      }

      if (command === 'pin') {
        const store = await engine.store.load(roots)
        const [id] = rest
        if (!id) return { kind: 'error', text: '用法: /memory pin <id>' }
        const entry = store.byId.get(id)
        if (!entry) return { kind: 'error', text: `没有条目 "${id}"。` }
        // Pinning is protection without relocation: the fact stays in its layer, keeps its
        // evidence, and stops being a candidate for automatic archival.
        await writeState(roots.global, { id, protection: 'manual', note: 'pinned by command' }, { by: 'command' })
        engine.store.invalidate(roots)
        return { kind: 'success', text: `[${id}] 已保护。自动归档不会再动它；/memory forget 仍可显式删除。` }
      }

      if (command === 'unpin') {
        const [id] = rest
        if (!id) return { kind: 'error', text: '用法: /memory unpin <id>' }
        await writeState(roots.global, { id, protection: 'none', note: 'unpinned by command' }, { by: 'command' })
        engine.store.invalidate(roots)
        return { kind: 'success', text: `[${id}] 已取消保护。` }
      }

      if (command === 'consolidate') {
        const result = await consolidate({
          store: engine.store,
          roots,
          config: engine.config.consolidation ?? {},
        })
        if (result.skipped === 'disabled') return { kind: 'success', text: '巩固已关闭（consolidation.enabled=false）。' }
        if (result.skipped === 'no-project') return { kind: 'error', text: '当前工作区没有项目根，巩固结论只能写入项目笔记。' }
        if (result.consolidated.length === 0) return { kind: 'success', text: '没有达到巩固门槛的主题（consolidation.minFacts）。' }
        return {
          kind: 'success',
          text: [
            `已巩固 ${result.consolidated.length} 个主题`,
            ...result.consolidated.map((item) => `  「${item.topic}」← ${item.facts} 条事实\n    ${item.path}`),
            '原始日志事实全部保留，结论里每行都能追到事实。',
          ].join('\n'),
        }
      }

      if (command === 'supersede') {
        const store = await engine.store.load(roots)
        const [olderId, newerId, ...why] = rest
        if (!olderId || !newerId) {
          return { kind: 'error', text: '用法: /memory supersede <旧 id> <新 id> [理由]' }
        }
        const older = store.byId.get(olderId)
        const newer = store.byId.get(newerId)
        if (!older) return { kind: 'error', text: `没有条目 "${olderId}"。` }
        if (!newer) return { kind: 'error', text: `没有条目 "${newerId}"。` }
        await writeSupersede(roots.global, { newer: newerId, older: olderId, reason: why.join(' ') || undefined }, { by: 'command' })
        engine.store.invalidate(roots)
        const after = (await engine.store.load(roots)).byId.get(olderId)
        return {
          kind: 'success',
          text: `[${olderId}] → ${after?.lifecycle?.state ?? 'superseded'}（被 ${newerId} 取代）。召回不再注入它，搜索仍可找到。`,
        }
      }

      if (command === 'conflicts') {
        const store = await engine.store.load(roots)
        const candidates = findConflictCandidates(store.entries, { limit: 10 })
        if (candidates.length === 0) return { kind: 'success', text: '没有冲突候选。' }
        return {
          kind: 'success',
          text: [
            `${candidates.length} 条候选。确认方向后用 /memory supersede <旧 id> <新 id>。`,
            ...candidates.map((candidate) => formatConflict(candidate)),
          ].join('\n'),
        }
      }

      if (command === 'skills') {
        if (rest[0] === 'promote') {
          const result = await promoteSkills({
            store: engine.store,
            roots,
            config: engine.config.skills ?? {},
            gate: engine.gateConfig(),
          })
          if (result.promoted.length === 0) return { kind: 'success', text: '没有达到晋升门槛的事实。' }
          return {
            kind: 'success',
            text: [
              `已晋升 ${result.promoted.length} 条事实为技能`,
              ...result.paths.map((path) => `  ${path}`),
              '原始日志事实保留，未被移动或删除。',
            ].join('\n'),
          }
        }
        const store = await engine.store.load(roots)
        const skills = store.entries.filter((entry) => entry.layer === 'skill')
        if (skills.length === 0) return { kind: 'success', text: '还没有技能。用 /memory skills promote 或 memory_write(layer:"skill") 添加。' }
        return {
          kind: 'success',
          text: [
            `${skills.length} 条技能`,
            ...skills.map((entry) => `[${entry.id}] ${entry.topic ?? ''} · support ${entry.support}\n  ${entry.text}`),
          ].join('\n'),
        }
      }

      if (command === 'export') {
        try {
          // Redaction is the config's call, not a command flag: an override here would let
          // one keystroke write every credential in the store to a shareable directory.
          const result = await exportMemory({
            roots,
            redact: engine.config.hygiene?.redactOnExport !== false,
          })
          const bytes = result.files.reduce((sum, file) => sum + file.bytes, 0)
          void engine.store
            .audit(roots, 'export', { dir: result.dir, files: result.files.length, bytes, redacted: result.redacted })
            .catch(() => {})
          return {
            kind: 'success',
            text: [
              `导出完成：${result.files.length} 个文件 · ${bytes} 字节`,
              `目录: ${result.dir}`,
              `脱敏: ${result.redacted ? '开' : '关（原始文本，请勿分享）'}`,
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
        text: `Unknown subcommand "${command}". Try: status, why, audit [id], reminders, handoff, skills [promote], import, review, export, forget <id>, restore <id>, open, topics, graph, related <id>`,
      }
    },
  })
}
