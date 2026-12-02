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
import { checkFact } from './gate.js'
import { appendJsonl, readTextSafe, LAYOUT } from './paths.js'

const MAX_TRANSCRIPT_CHARS = 6000
const MAX_FACT_CHARS = 160
/** Openings that mark an unverified guess rather than a settled fact. */
const HEDGE = /^(可能|也许|或许|大概|似乎|疑似|不确定|据说|待确认|maybe|perhaps|possibly|i think|it seems)/i
/** Recently considered turns, so the two triggers cannot distill one turn twice. */
const HANDLED_TTL_MS = 10 * 60 * 1000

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
如果这一轮没有值得记的，返回空的 groups。

只输出 JSON，不要解释文字。`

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
          facts: { type: 'array', items: { type: 'string' } },
        },
      },
    },
  },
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
    return events.slice(-40)
  } catch {
    return []
  }
}

/** Render one turn as the distiller's input. */
function renderTranscript(events) {
  const lines = []
  const tools = []
  for (const event of events) {
    if (event.type === 'user/message') {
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
  return lines.join('\n').slice(0, MAX_TRANSCRIPT_CHARS)
}

/** Pull the first JSON object out of a model reply that may add prose or fences. */
function parseGroups(payload) {
  if (!payload) return null
  if (typeof payload === 'object' && Array.isArray(payload.groups)) return payload.groups
  const text = typeof payload === 'string' ? payload : JSON.stringify(payload)
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  if (start < 0 || end <= start) return null
  try {
    const parsed = JSON.parse(text.slice(start, end + 1))
    return Array.isArray(parsed.groups) ? parsed.groups : null
  } catch {
    return null
  }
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
      if (trimmed.length < 6 || trimmed.length > MAX_FACT_CHARS) continue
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
      if (now - at > HANDLED_TTL_MS) this.handled.delete(entry)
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
    const transcript = renderTranscript(events)
    const minChars = config.distill?.minTurnChars ?? 80
    if (transcript.length < minChars) return skip(`turn-too-short:${transcript.length}`)

    // Detached on purpose: the turn must close without waiting for judgement.
    void this.#run({ session, agent, turn, events, transcript })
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
    const { agent, session, turn, events, transcript } = job
    const key = `${session.id}:${turn}`
    if (this.running.has(key)) return
    this.running.add(key)
    const started = Date.now()
    let groups = null
    let used = 'subagent'
    try {
      groups = await this.#askModel(job)
      if (groups === null) {
        used = 'rules'
        groups = this.#groupRules(rulesExtract(events))
      }
    } catch (error) {
      this.engine.logger.warn?.(`memory-plus: distill subagent failed: ${String(error)}`)
      used = 'rules'
      groups = this.#groupRules(rulesExtract(events))
    } finally {
      this.running.delete(key)
    }

    try {
      const agentNow = this.ctx.agents.get(session.id) ?? agent
      const roots = this.engine.rootsFor(agentNow)
      const written = await this.#store(roots, agentNow, turn, groups, used)
      await this.engine.store.audit(roots, 'distill', {
        session: session.id,
        turn,
        path: used,
        groups: groups?.length ?? 0,
        written,
        elapsedMs: Date.now() - started,
        transcriptChars: transcript.length,
      })
    } catch (error) {
      this.engine.logger.warn?.(`memory-plus: distill write failed: ${String(error)}`)
      await this.#audit(session, turn, { skipped: `write-failed:${String(error?.message ?? error)}` })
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

  /** Ask the background subagent; returns null when no provider is usable. */
  async #askModel(job) {
    const config = this.engine.config.distill ?? {}
    const subagents = this.ctx.get('subagents')
    if (!subagents) return null
    const providerName = config.provider || 'spawn'
    if (!subagents.getProvider(providerName)) return null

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
        prompt: [{ type: 'text', text: `${DISTILL_PROMPT}\n\n---\n\n${job.transcript}` }],
        outputSchema: OUTPUT_SCHEMA,
        ...(agentOptions ? { agentOptions } : {}),
      })
      const result = await activation.result
      return parseGroups(result?.structured ?? textOf({ content: result?.output }))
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
    const base = roots.project ?? roots.global
    const day = new Date()
    const localDay = new Date(day.getTime() - day.getTimezoneOffset() * 60_000).toISOString().slice(0, 10)
    const journalPath = `${base}/${LAYOUT.daily}/${localDay}.md`
    const existingText = (await readTextSafe(journalPath, '')) ?? ''
    const existing = existingText
      .split(/\r?\n/)
      .map((line) => (/^\s*[-*]\s+(.+)$/.exec(line)?.[1] ?? '').replace(/\s*<!--.*?-->$/, '').trim())
      .filter(Boolean)
      .map((text) => ({ text }))

    let written = 0
    for (const group of groups) {
      const topic = String(group?.topic ?? '未分类').replace(/\s+/g, ' ').trim().slice(0, 40) || '未分类'
      const facts = Array.isArray(group?.facts) ? group.facts : []
      const accepted = []
      for (const raw of facts) {
        const text = String(raw ?? '').replace(/\s+/g, ' ').trim().slice(0, gate.maxEntryChars ?? 280)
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
          evidence: {
            sessionId: agent.id,
            turn,
            confidence: used === 'rules' ? 0.45 : 0.7,
          },
        })),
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
