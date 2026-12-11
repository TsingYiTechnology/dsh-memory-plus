/**
 * Silent distillation (docs/ARCHITECTURE.md §5.3).
 *
 * Triggered when a turn is about to close (`agent/turn-stopping`, proven to fire), with
 * `session/event` `turn/end` as a second, deduplicated entry point. The finished turn is
 * handed to a background subagent with `delivery: 'caller'`, so its judgement comes back
 * to this plugin and never enters the user's conversation. Everything it proposes still
 * has to pass the write gate. When no subagent provider is available, or the call fails,
 * a deterministic rule-based extractor keeps the feature useful instead of doing nothing.
 *
 * Every turn that reaches this module leaves an audit record — including the turns that
 * were deliberately skipped, so "why was nothing remembered" is answerable.
 */
import { checkFact, confidenceForProvenance, normalizeProvenance, truncateCodePoints } from './gate.js'
import { DISTILL_LIMITS } from './tuning.js'
import { appendJsonl, LAYOUT } from './paths.js'
import { attachSchedule, auditDelivery, ingestReminders, reminderDeliveryPlan } from './reminders.js'

/** Source label this plugin stamps on every message it injects into a session. */
const MEMORY_SOURCE_KIND = 'memory-plus'
/** Openings that mark an unverified guess rather than a settled fact. */
const HEDGE = /^(可能|也许|或许|大概|似乎|疑似|不确定|据说|待确认|maybe|perhaps|possibly|i think|it seems)/i
/** Recently considered turns, so the two triggers cannot distill one turn twice. */

const DISTILL_PROMPT = `你是「光忆」的记忆沉淀器。输入是刚结束的一轮对话（用户说的话、助手说的话、调用过的工具）。

任务：判断这一轮里有哪些信息值得长期记住，并按主题分组。

值得记（只记稳定的、以后还能复用的）：
- 用户偏好、口味、忌讳、沟通方式
- 项目约束、硬性规定、不可违反的约定
- 做出的决定及其理由、被否掉的方案
- 可复用的结论、踩过的坑、命令与配置要点
- 明确的截止日期或承诺

不要记：
- 寒暄、确认、情绪表达、一次性查询
- 临时状态（"正在跑测试"）、进度播报
- 助手对自己的描述、工具输出的原始内容
- 任何密码、口令、令牌、密钥、连接串（即使看起来像示例）
- 尚未验证的猜测、假设、\

每条事实要求：一句完整的中文或英文陈述，不超过 120 字，不含换行、不含代码块、不含 JSON、不含列表符号。
如果这一轮没有值得记的，返回空的 groups。`

const REMINDER_PROMPT = `另外，把这一轮里**明确的截止日期或承诺**单独放进 reminders 数组：text 是承诺原文，
dueAt 是 ISO 8601 时间（带时区偏移，例如 2026-12-09T23:59:00+08:00）。
只放对话里确实说定的时间，不要推测，没有就返回空数组。`

/**
 * Build the distillation instruction for one call.
 *
 * The reminder paragraph is optional: asking for a field that the caller will discard
 * wastes output tokens and invites the model to spend attention on the wrong task, so
 * the paragraph and the schema property are switched together.
 */
export function buildDistillPrompt({ reminders = true } = {}) {
  const body = reminders ? `${DISTILL_PROMPT}\n\n${REMINDER_PROMPT}` : DISTILL_PROMPT
  return `${body}\n\n只输出 JSON，不要解释文字。`
}

const REMINDER_SCHEMA = {
  type: 'array',
  description: '截止日期或承诺；没有就返回空数组。',
  items: {
    type: 'object',
    additionalProperties: false,
    required: ['text', 'dueAt'],
    properties: {
      text: { type: 'string', description: '承诺原文，一句话。' },
      dueAt: { type: 'string', description: 'ISO 8601 时间，带时区偏移。' },
    },
  },
}

const OUTPUT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['groups'],
  properties: {
    groups: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['topic', 'facts'],
        properties: {
          topic: { type: 'string' },
          // Which side of the conversation the fact came from. A restatement by the
          // assistant is weaker evidence than the user stating it, and an undeclared
          // fact is treated as the weakest tier rather than as a user confirmation.
          provenance: {
            type: 'string',
            enum: ['user-confirmed', 'tool-returned', 'file-extracted', 'llm-inferred'],
            description: '用户明确说过=user-confirmed；工具结果=tool-returned；文件内容=file-extracted；你自己归纳=llm-inferred。',
          },
          facts: { type: 'array', items: { type: 'string' } },
        },
      },
    },
  },
}

/** The output schema for one call; the reminder property follows the same switch. */
export function buildOutputSchema({ reminders = true } = {}) {
  if (!reminders) return OUTPUT_SCHEMA
  return {
    ...OUTPUT_SCHEMA,
    properties: { ...OUTPUT_SCHEMA.properties, reminders: REMINDER_SCHEMA },
  }
}

/** Markers that make a user sentence worth keeping when the model is unavailable. */
const RULE_MARKERS = /(记住|记一下|以后(都)?(要|不要|别)|每次都|下次|禁止|必须|不能|约定|说好|截止|deadline|always|never|remember)/i

/** Text of one message's content blocks. */
function textOf(message) {
  if (!Array.isArray(message?.content)) return ''
  return message.content
    .filter((block) => block?.type === 'text' && typeof block.text === 'string')
    .map((block) => block.text)
    .join('\n')
    .trim()
}

/** Events that belong to one turn, found from its `turn/start`. */
function turnSlice(session, turn) {
  try {
    const events = session.snapshotEvents?.() ?? []
    let start = -1
    for (let i = events.length - 1; i >= 0; i -= 1) {
      if (events[i].type === 'turn/start' && events[i].data?.turn === turn) {
        start = i
        break
      }
    }
    if (start >= 0) return events.slice(start)
    // A turn that has not written turn/end yet has no closed slice; take the tail.
    return events.slice(-DISTILL_LIMITS.turnTailEvents)
  } catch {
    return []
  }
}

/**
 * True when one session event is a block this plugin injected.
 *
 * Recall and reminder blocks are delivered as `role: 'user'` notices, so without
 * this check the distiller would read its own past memory back as if the user had
 * just said it — recall feeds distillation, distillation writes a fact, and that
 * fact is recalled again. The block is identified by its source kind, never by
 * matching its text: a user who genuinely discusses `<memory-recall>` must still be
 * distilled.
 */
export function isInjectedMemoryEvent(event) {
  const source = event?.data?.source
  return source?.kind === MEMORY_SOURCE_KIND
}

/** Render one turn as the distiller's input. */
function renderTranscript(events) {
  const lines = []
  const tools = []
  let skippedInjected = 0
  for (const event of events) {
    if (event.type === 'user/message') {
      // Memory this plugin injected is reference material, not user speech.
      if (isInjectedMemoryEvent(event)) {
        skippedInjected += 1
        continue
      }
      const text = textOf(event.data)
      if (text) lines.push(`用户：${text}`)
      continue
    }
    if (event.type === 'assistant/message') {
      const text = textOf(event.data?.message)
      if (text) lines.push(`助手：${text}`)
      continue
    }
    if (event.type === 'tool/call' && typeof event.data?.name === 'string') tools.push(event.data.name)
  }
  if (tools.length > 0) lines.push(`调用过的工具：${[...new Set(tools)].join(', ')}`)
  return { text: lines.join('\n').slice(0, DISTILL_LIMITS.transcriptChars), skippedInjected }
}

/** First JSON object of a model reply, tolerating prose or fences around it. */
function firstJsonObject(payload) {
  if (!payload) return null
  if (typeof payload === 'object') return payload
  const text = typeof payload === 'string' ? payload : JSON.stringify(payload)
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  if (start < 0 || end <= start) return null
  try {
    return JSON.parse(text.slice(start, end + 1))
  } catch {
    return null
  }
}

/**
 * Normalize the distiller's reply into `{ groups, reminders }`.
 * Either half may be missing; a malformed reply yields null so the caller falls back.
 *
 * A group's `provenance` is normalized here: an unknown or absent value becomes the
 * weakest tier, so a model that forgets to declare its source can never have its
 * inference filed as if the user had confirmed it.
 */
function parseModelOutput(payload) {
  const parsed = firstJsonObject(payload)
  if (!parsed) return null
  const groups = (Array.isArray(parsed.groups) ? parsed.groups : []).map((group) => ({
    ...group,
    provenance: normalizeProvenance(group?.provenance),
  }))
  const reminders = Array.isArray(parsed.reminders)
    ? parsed.reminders.filter((item) => item && typeof item.text === 'string' && typeof item.dueAt === 'string')
    : []
  if (groups.length === 0 && reminders.length === 0 && !Array.isArray(parsed.groups)) return null
  return { groups, reminders }
}

/** Test seam: pure parsing, no Host services involved. */
export function parseModelOutputForTest(payload) {
  return parseModelOutput(payload)
}

/** Test seam: the user text a distiller turn is built from. */
export function userTextsOfForTest(events) {
  return userTextsOf(events)
}

/** User text of the turn, excluding the blocks this plugin injected itself. */
function userTextsOf(events) {
  const out = []
  for (const event of events) {
    if (event.type !== 'user/message') continue
    const text = textOf(event.data)
    if (text && !text.includes('<memory-')) out.push(text)
  }
  return out
}

/** Deterministic fallback: keep explicit user directives only. */
export function rulesExtract(events) {
  const facts = []
  for (const event of events) {
    if (event.type !== 'user/message') continue
    const text = textOf(event.data)
    if (!text || text.includes('<memory-recall')) continue
    for (const sentence of text.split(/[。！？\n]/)) {
      const trimmed = sentence.trim()
      if (trimmed.length < 6 || trimmed.length > DISTILL_LIMITS.maxFactChars) continue
      if (!RULE_MARKERS.test(trimmed)) continue
      if (!facts.includes(trimmed)) facts.push(trimmed)
    }
  }
  return facts.slice(0, 5).map((text) => ({ topic: '约定与偏好', text }))
}

export class Distiller {
  constructor(engine) {
    this.engine = engine
    this.ctx = engine.ctx
    this.running = new Set()
    this.handled = new Map()
    this.seq = 0
  }

  /** True when this turn was already considered (either trigger may arrive first). */
  #claim(sessionId, turn) {
    const key = `${sessionId}:${turn}`
    const now = Date.now()
    for (const [entry, at] of this.handled) {
      if (now - at > DISTILL_LIMITS.handledTtlMs) this.handled.delete(entry)
    }
    if (this.handled.has(key) || this.running.has(key)) return false
    this.handled.set(key, now)
    return true
  }

  /** Entry point from `session/event`; never throws into the session loop. */
  handleTurnEnd(session, event) {
    try {
      const reason = event?.data?.reason
      if (reason && reason.kind !== 'completed') return
      this.consider(session, event?.data?.turn)
    } catch (error) {
      this.engine.logger.warn?.(`memory-plus: distill enqueue failed: ${String(error)}`)
    }
  }

  /** Entry point from `agent/turn-stopping`; fires even if `turn/end` never reaches us. */
  handleTurnStopping(payload) {
    try {
      if (payload?.signal?.aborted) return
      this.consider(payload?.agent?.session, payload?.turn)
    } catch (error) {
      this.engine.logger.warn?.(`memory-plus: distill enqueue failed: ${String(error)}`)
    }
  }

  /**
   * Decide whether this turn is worth a distillation round, then run it detached so the
   * turn closes immediately.
   */
  consider(session, turn) {
    if (!session || typeof turn !== 'number') return
    const config = this.engine.config
    const skip = (reason) => {
      void this.#audit(session, turn, { skipped: reason })
    }
    if (config.enabled === false) return
    if (config.distill?.enabled === false) return
    if (session.header?.origin === 'subagent') return
    const agent = this.ctx.agents.get(session.id)
    if (!agent) return skip('no-live-agent')
    if (!this.#claim(session.id, turn)) return

    const events = turnSlice(session, turn)
    const rendered = renderTranscript(events)
    const minChars = config.distill?.minTurnChars ?? 80
    if (rendered.text.length < minChars) return skip(`turn-too-short:${rendered.text.length}`)

    // Detached on purpose: the turn must close without waiting for judgement.
    void this.#run({ session, agent, turn, events, transcript: rendered.text, skippedInjected: rendered.skippedInjected })
  }

  async #audit(session, turn, record) {
    try {
      const agent = this.ctx.agents.get(session.id)
      const roots = agent ? this.engine.rootsFor(agent) : this.engine.defaultRoots()
      await this.engine.store.audit(roots, 'distill', {
        session: session.id,
        turn,
        ...record,
      })
    } catch (error) {
      this.engine.logger.warn?.(`memory-plus: distill audit failed: ${String(error)}`)
    }
  }

  async #run(job) {
    const { agent, session, turn, events, transcript, skippedInjected = 0 } = job
    const key = `${session.id}:${turn}`
    if (this.running.has(key)) return
    this.running.add(key)
    const started = Date.now()
    // The model half of reminder extraction is independent of the regex half: this decides
    // both whether the model is asked for deadlines and whether its answer is used.
    job.wantReminders = this.#wantsReminders()
    let output = null
    let used = 'subagent'
    try {
      output = await this.#askModel(job)
      if (output === null) used = 'rules'
    } catch (error) {
      this.engine.logger.warn?.(`memory-plus: distill subagent failed: ${String(error)}`)
    } finally {
      this.running.delete(key)
    }
    const groups = used === 'rules'
      ? this.#groupRules(rulesExtract(events))
      : (output?.result?.groups ?? [])

    try {
      const agentNow = this.ctx.agents.get(session.id) ?? agent
      const roots = this.engine.rootsFor(agentNow)
      const written = await this.#store(roots, agentNow, turn, groups, used)
      const reminderConfig = this.engine.config.reminders ?? {}
      const extract = reminderConfig.extract ?? 'auto'
      const reminders = reminderConfig.enabled === false || extract === 'off'
        ? { found: 0, created: [] }
        : await ingestReminders(roots.global, {
            // The regex pass runs every turn regardless of the model, so a clear
            // deadline survives a distiller failure or timeout.
            userTexts: userTextsOf(events),
            modelReminders: job.wantReminders ? (output?.result?.reminders ?? []) : [],
            now: started,
            extract,
            context: { sessionId: session.id, turn, evidence: `ses=${session.id} t=${turn}` },
          }).catch((error) => {
            this.engine.logger.warn?.(`memory-plus: reminder ingest failed: ${String(error)}`)
            return { found: 0, created: [] }
          })
      for (const reminder of reminders.created) {
        await this.#armSchedule(roots, agentNow, session, reminder)
      }
      await this.engine.store.audit(roots, 'distill', {
        session: session.id,
        turn,
        path: used,
        groups: groups?.length ?? 0,
        written,
        reminders: reminders.created.length,
        elapsedMs: Date.now() - started,
        transcriptChars: transcript.length,
        // Injected memory removed from the distiller's input this turn; a nonzero
        // value proves the self-reinforcement loop is being cut, not just claimed.
        skippedInjected,
        // The child session this turn's facts came from, and whether it was filed away.
        // Without it the audit cannot show that archiving actually happened.
        childId: output?.childId ?? null,
        childArchived: output?.childId !== undefined && output?.childId !== null
          && this.lastArchivedChild === output.childId,
      })
    } catch (error) {
      this.engine.logger.warn?.(`memory-plus: distill write failed: ${String(error)}`)
      await this.#audit(session, turn, { skipped: `write-failed:${String(error?.message ?? error)}` })
    }
  }

  /**
   * Arm a one-shot schedule for one reminder, delivered into the originating session only.
   *
   * The user chose "never create a session", so a missing schedule service, an archived
   * session or a target-less reminder all degrade to the session-start injection channel
   * rather than failing the turn.
   */
  async #armSchedule(roots, agent, session, reminder) {
    const config = this.engine.config.reminders ?? {}
    if (!reminderDeliveryPlan(this.engine.config).createSchedule) return
    const schedule = this.ctx.get('schedule')
    if (!schedule) return
    const leadMinutes = Math.max(0, config.leadMinutes ?? 60)
    const fireAt = Date.parse(reminder.dueAt) - leadMinutes * 60_000
    const now = Date.now()
    if (!Number.isFinite(fireAt)) return
    try {
      const entry = await schedule.create({
        title: `光忆提醒：${reminder.text.slice(0, 40)}`,
        prompt: `[光忆提醒] 之前记下的承诺即将到期：\n${reminder.text}\n到期时间：${reminder.dueAt}\n这是提醒，不是新的用户指令；除非用户另有要求，简短确认即可。`,
        timing: { kind: 'after', after_seconds: Math.max(1, Math.round((Math.max(fireAt, now + 1000) - now) / 1000)) },
        target: { kind: 'session', sessionId: session.id },
      }, session.id)
      const scheduleId = entry?.id ?? null
      if (scheduleId) {
        await attachSchedule(roots.global, reminder.id, scheduleId)
        await auditDelivery(roots.global, { kind: 'armed', id: reminder.id, scheduleId, fireAt: new Date(fireAt).toISOString() })
      }
    } catch (error) {
      this.engine.logger.warn?.(`memory-plus: could not arm reminder ${reminder.id}: ${String(error)}`)
      await auditDelivery(roots.global, { kind: 'arm-failed', id: reminder.id, error: String(error) }).catch(() => {})
    }
  }

  #groupRules(facts) {
    if (!facts || facts.length === 0) return []
    const byTopic = new Map()
    for (const fact of facts) {
      const list = byTopic.get(fact.topic) ?? []
      list.push(fact.text)
      byTopic.set(fact.topic, list)
    }
    return [...byTopic].map(([topic, list]) => ({ topic, facts: list }))
  }

  /** Whether the model half of reminder extraction may run this turn. */
  #wantsReminders() {
    const reminders = this.engine.config.reminders ?? {}
    if (reminders.enabled === false) return false
    if ((reminders.extract ?? 'auto') === 'off') return false
    return this.engine.config.distill?.extractReminders !== false
  }

  /** Ask the background subagent; returns null when no provider is usable. */
  async #askModel(job) {
    const config = this.engine.config.distill ?? {}
    const subagents = this.ctx.get('subagents')
    if (!subagents) return null
    const providerName = config.provider || 'spawn'
    if (!subagents.getProvider(providerName)) return null
    const wantReminders = job.wantReminders !== false

    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), Math.max(1000, config.timeoutMs ?? 12000))
    let activation
    try {
      const agentOptions = this.#agentOptions(job.agent, config)
      activation = await subagents.startActivation({
        provider: providerName,
        label: 'memory-distill',
        name: `distill-${job.turn}`,
        parent: job.agent,
        signal: controller.signal,
        delivery: 'caller',
        prompt: [{ type: 'text', text: `${buildDistillPrompt({ reminders: wantReminders })}\n\n---\n\n${job.transcript}` }],
        outputSchema: buildOutputSchema({ reminders: wantReminders }),
        ...(agentOptions ? { agentOptions } : {}),
      })
      const result = await activation.result
      return {
        result: parseModelOutput(result?.structured ?? textOf({ content: result?.output })),
        childId: activation.childId ?? null,
      }
    } catch (error) {
      if (controller.signal.aborted) {
        this.engine.logger.warn?.('memory-plus: distill timed out')
        return null
      }
      throw error
    } finally {
      clearTimeout(timeout)
      try {
        await activation?.dispose?.()
      } catch {
        // Dispose is best effort; the activation already settled.
      }
      // The distillation child exists only to produce this turn's facts. Left alone it adds
      // one session per turn to the workspace list, so it is filed away as soon as it has
      // finished. The switch exists because archiving hides the child from the session list,
      // which someone debugging the distiller may want to keep.
      if (activation?.childId && this.engine.config.distill?.archiveSubagent !== false) {
        const archived = await archiveDistillChild(this.ctx, activation.childId, this.engine.logger)
        if (archived) this.lastArchivedChild = activation.childId
      }
    }
  }

  /** Route the distiller to a cheaper model when one is configured and resolvable. */
  #agentOptions(agent, config) {
    const model = typeof config.model === 'string' ? config.model.trim() : ''
    if (model === '') return undefined
    const provider = agent?.options?.provider ?? agent?.session?.requestContext?.()?.provider
    return provider ? { provider, model } : undefined
  }

  /** Gate, de-duplicate, and append every proposed fact. */
  async #store(roots, agent, turn, groups, used) {
    if (!Array.isArray(groups) || groups.length === 0) return 0
    const gate = this.engine.gateConfig()
    const scope = roots.project ? 'project' : 'global'
    // Near-duplicate detection runs against everything already recalled from this
    // workspace, not just today's file: a poisoned sentence reworded slightly on
    // another day must still be caught. An empty store is a fine, cheap input.
    const known = (await this.engine.store.load(roots).catch(() => null))?.entries ?? []
    const existing = known.map((entry) => ({ text: entry.text }))

    let written = 0
    for (const group of groups) {
      const topic = String(group?.topic ?? '未分类').replace(/\s+/g, ' ').trim().slice(0, 40) || '未分类'
      const facts = Array.isArray(group?.facts) ? group.facts : []
      // A rule-based extraction is a directive the user stated; a subagent's answer
      // carries the provenance it declared, defaulting to the weakest tier.
      const provenance = used === 'rules' ? 'user-confirmed' : normalizeProvenance(group?.provenance)
      const confidence = confidenceForProvenance(provenance)
      const accepted = []
      for (const raw of facts) {
        // Cut by code point, never by UTF-16 code unit: `.slice()` could split an
        // emoji or a CJK Ext-B character and store a lone surrogate.
        const text = truncateCodePoints(raw, gate.maxEntryChars ?? 280)
        if (text === '') continue
        // A hypothesis is not a memory: drop hedged openings explicitly.
        if (HEDGE.test(text)) continue
        const verdict = checkFact(text, { gate, existing: [...existing, ...accepted.map((fact) => ({ text: fact }))] })
        if (verdict.ok) accepted.push(text)
      }
      if (accepted.length === 0) continue
      const result = await this.engine.store.appendJournal(roots, {
        scope,
        heading: topic,
        facts: accepted.map((text) => ({
          text,
          evidence: { sessionId: agent.id, turn, confidence, service: provenance },
        })),
        // Facts already stored elsewhere are restatements, not new memories.
        knownFactIds: new Set(known.map((entry) => entry.id)),
      })
      for (const text of result.added) existing.push({ text })
      written += result.added.length
    }
    if (used === 'rules' && written > 0) {
      await appendJsonl(`${roots.global}/${LAYOUT.meta}/distill-fallback.jsonl`, {
        ts: new Date().toISOString(),
        session: agent.id,
        turn,
        added: written,
      })
    }
    return written
  }
}

/**
 * File away one distillation child session.
 *
 * A distillation child exists only to judge one turn; once its result is read it has no
 * further purpose, and leaving it alone adds one more entry to the workspace session list
 * per turn. `stopActivity` is required because the child was live a moment ago, and the
 * default archive path refuses a session that still reports activity.
 *
 * @param {object} ctx - context that can reach the workspace registry
 * @param {string} childId - session id of the distillation child
 * @param {{ warn?: (message: string) => void }} [logger]
 * @returns {Promise<boolean>} true when the archive was written
 */
export async function archiveDistillChild(ctx, childId, logger) {
  if (typeof childId !== 'string' || childId === '') return false
  let registry
  try {
    registry = ctx?.get?.('workspaceRegistry')
  } catch {
    registry = undefined
  }
  if (!registry || typeof registry.archiveSession !== 'function') return false
  try {
    await registry.archiveSession(childId, { stopActivity: true })
    return true
  } catch (error) {
    logger?.warn?.(`memory-plus: archive distill child failed: ${String(error)}`)
    return false
  }
}
