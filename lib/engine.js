/**
 * Host engine: wires the pure store/recall core into DSH lifecycle events.
 *
 * Boundaries used (docs/ARCHITECTURE.md §3.1):
 *  A. stable section  — `agent.ctx.systemPrompt.section()` per agent, text frozen by content
 *  B. tail injection  — `agent.inject()` of a `notice`-form user message, never waking the driver
 */
import { resolveRoots, ensureLayout } from './paths.js'
import { MemoryStore } from './store.js'
import { recall as runRecall } from './recall.js'
import { renderRecallBlock, renderStableSection } from './render.js'
import { GATE_DEFAULTS } from './gate.js'
import { registerTools } from './tools.js'
import { registerCommands } from './commands.js'

/** Sort position of the stable rules section inside the assembled system prompt. */
const SECTION_ORDER = 1500

/** Only the last few user messages shape the situation; older context is noise. */
const SITUATION_MESSAGES = 3
const SITUATION_CHARS = 1200
const PATH_PATTERN = /[\w./\\-]+\.(?:[cm]?[jt]sx?|json|md|ya?ml|toml|py|rs|go|java|css|html)\b/g

/** Extract plain text from a message's content blocks. */
function messageText(message) {
  if (!message || !Array.isArray(message.content)) return ''
  return message.content
    .filter((block) => block && block.type === 'text' && typeof block.text === 'string')
    .map((block) => block.text)
    .join('\n')
}

/** Build a minimal inbox message without depending on a factory import. */
function noticeMessage(text, idFactory) {
  return {
    id: idFactory(),
    role: 'user',
    content: [{ type: 'text', text }],
    source: { kind: 'memory-plus', form: 'notice', summary: 'memory recall' },
  }
}

export class MemoryEngine {
  constructor(ctx, config) {
    this.ctx = ctx
    this.config = config
    this.logger = ctx.logger ?? console
    this.store = new MemoryStore(this.logger)
    /** agentId -> per-agent state */
    this.agents = new Map()
    this.messageIdSeq = 0
  }

  /** Register every listener this feature needs; each returns through the plugin effect. */
  start() {
    const disposers = []
    disposers.push(this.ctx.on('agent/created', (payload) => this.#onAgentCreated(payload.agent)))
    disposers.push(this.ctx.on('agent/disposed', (payload) => this.#onAgentDisposed(payload.agent)))
    if (this.config.recall?.enabled !== false) {
      disposers.push(this.ctx.on('agent/turn-stopping', (payload) => this.#onTurnStopping(payload)))
    }
    if (this.ctx.tools) disposers.push(registerTools(this.ctx, this))
    if (this.ctx.commands) disposers.push(registerCommands(this.ctx, this))
    this.disposers = disposers
    return () => {
      for (const dispose of disposers) {
        try {
          dispose?.()
        } catch {
          // A listener that already left its context must not break plugin teardown.
        }
      }
      this.agents.clear()
    }
  }

  /** Resolve both roots for one agent, honouring its effective working directory. */
  rootsFor(agent) {
    const cached = this.agents.get(agent.id)?.roots
    if (cached) return cached
    const session = agent.session ?? this.ctx.sessions?.get?.(agent.id)
    let cwd = session?.header?.cwd
    try {
      if (session) cwd = this.ctx.workingDirectory.get(session) ?? cwd
    } catch {
      // Fall back to the header cwd when the directory service has no answer yet.
    }
    const roots = resolveRoots({
      cwd: cwd ?? process.cwd(),
      globalRoot: this.config.store?.globalRoot ?? '~/.dsh-memory',
      projectDirName: this.config.store?.projectDirName ?? '.dsh-memory',
      useProjectRoot: this.config.store?.useProjectRoot !== false,
    })
    return roots
  }

  /** A subagent (including our own distiller) must never read or write memory. */
  #isSubagent(agent) {
    const session = agent.session ?? this.ctx.sessions?.get?.(agent.id)
    return session?.header?.origin === 'subagent'
  }

  async #onAgentCreated(agent) {
    if (this.config.enabled === false) return
    try {
      await this.#ensureAgent(agent)
    } catch (error) {
      this.logger.warn?.(`memory-plus: agent init failed: ${String(error)}`)
    }
  }

  /**
   * Create this agent's state on first use. Sessions that were already open when the
   * plugin was installed (including the one that installed it) initialize lazily at
   * their first turn boundary instead of silently going without memory.
   */
  async #ensureAgent(agent) {
    const existing = this.agents.get(agent.id)
    if (existing) return existing
    const roots = this.rootsFor(agent)
    await ensureLayout(roots.global)
    if (roots.project) await ensureLayout(roots.project)
    const state = { roots, rulesText: '', rulesSignature: '' }
    this.agents.set(agent.id, state)
    await this.#refreshRules(agent, state)
    if (this.config.rules?.systemSection !== false && this.ctx.systemPrompt && agent.ctx?.systemPrompt) {
      state.sectionDisposer = agent.ctx.systemPrompt.section({
        name: 'memory-plus.rules',
        order: SECTION_ORDER,
        // The provider re-reads the cache every assembly; unchanged content means an
        // unchanged string, which is what keeps the provider prefix cache warm.
        text: () => state.rulesText,
      })
    }
    return state
  }

  #onAgentDisposed(agent) {
    const state = this.agents.get(agent.id)
    try {
      state?.sectionDisposer?.()
    } catch {
      // Already disposed with the agent scope.
    }
    this.agents.delete(agent.id)
  }

  /** Re-read both rule files and update the cache when their content changed. */
  async #refreshRules(agent, state) {
    const roots = state.roots
    const { readTextSafe } = await import('./paths.js')
    const { parseDocument } = await import('./entries.js')
    const userText = (await readTextSafe(`${roots.global}/rules/user.md`, '')) ?? ''
    const projectText = roots.project ? (await readTextSafe(`${roots.project}/rules.md`, '')) ?? '' : ''
    const signature = `${userText.length}:${projectText.length}:${userText.length > 0 ? userText.charCodeAt(0) : 0}:${userText.slice(-32)}|${projectText.slice(-32)}`
    if (signature === state.rulesSignature) return
    const split = (text) => text
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line !== '' && !line.startsWith('#'))
      .map((line) => line.replace(/^[-*]\s+/, ''))
    const text = renderStableSection({
      userRules: this.config.rules?.injectUserRules === false ? [] : split(userText),
      projectRules: this.config.rules?.injectProjectRules === false ? [] : split(parseDocument(projectText).body),
    })
    state.rulesText = text
    state.rulesSignature = signature
    state.userText = userText
    state.projectText = projectText
  }

  /** Build the situation fingerprint for recall from committed session content. */
  #situation(agent) {
    const session = agent.session ?? this.ctx.sessions?.get?.(agent.id)
    const messages = []
    let files = []
    try {
      const derived = session?.deriveMessages?.() ?? []
      const recent = derived.filter((message) => message.role === 'user').slice(-SITUATION_MESSAGES)
      for (const message of recent) messages.push(messageText(message))
      const tail = derived.slice(-6)
      files = tail
        .flatMap((message) => messageText(message).match(PATH_PATTERN) ?? [])
        .slice(-8)
    } catch (error) {
      this.logger.warn?.(`memory-plus: could not read session content: ${String(error)}`)
    }
    const text = messages.join('\n').slice(-SITUATION_CHARS)
    return { text, files, wsKey: this.agents.get(agent.id)?.roots.wsKey ?? 'global' }
  }

  /** Recall at the turn boundary and queue the block into the next model step. */
  async #onTurnStopping(payload) {
    const { agent, turn } = payload
    const config = this.config.recall ?? {}
    if (config.enabled === false) return
    if (this.config.enabled === false) return
    if (this.#isSubagent(agent)) return

    const started = Date.now()
    try {
      const state = await this.#ensureAgent(agent)
      if (!state) return
      await this.#refreshRules(agent, state)
      const store = await this.store.load(state.roots)
      if (store.entries.length === 0) return

      const situation = this.#situation(agent)
      if (situation.text.trim() === '') return

      const excludeIds = this.#recentlyInjected(agent.id, turn, config.dedupeWindowTurns ?? 8)
      const result = runRecall({
        entries: store.entries,
        index: store.index,
        situation,
        options: {
          maxItems: config.maxItemsPerTurn ?? 5,
          maxTokens: config.maxTokensPerTurn ?? 600,
          minScore: config.minScore ?? 0.35,
          layers: config.layers ?? {},
          excludeIds,
        },
      })

      await this.store.audit(state.roots, 'activation', {
        session: agent.id,
        turn,
        ws: state.roots.wsKey,
        situation: { chars: situation.text.length, files: situation.files.length },
        candidates: result.candidates,
        chosen: result.chosen.map((entry) => ({
          id: entry.id,
          score: entry.score,
          parts: entry.parts,
          tokens: entry.tokens,
        })),
        dropped: result.dropped.slice(0, 20),
        budgetUsed: result.budgetUsed,
        budgetMax: config.maxTokensPerTurn ?? 600,
        elapsedMs: Date.now() - started,
      })

      if (result.chosen.length === 0) return
      const text = renderRecallBlock(result.chosen, {
        budgetUsed: result.budgetUsed,
        budgetMax: config.maxTokensPerTurn ?? 600,
      })
      if (!text) return

      agent.inject(noticeMessage(text, () => this.#nextMessageId(agent.id)))
      for (const entry of result.chosen) excludeIds.note?.(entry.id, turn)
      await this.#flushIfIdle(agent)
    } catch (error) {
      this.logger.warn?.(`memory-plus: recall failed: ${String(error)}`)
    }
  }

  #nextMessageId(agentId) {
    this.messageIdSeq += 1
    return `mem-${String(agentId).replace(/[^\w-]/g, '').slice(-12)}-${Date.now().toString(36)}-${this.messageIdSeq}`
  }

  /** Session persistence only runs for a running driver, so an idle agent needs a flush. */
  async #flushIfIdle(agent) {
    if (agent.status !== 'idle') return
    try {
      await this.ctx.sessions.flush(agent.session ?? this.ctx.sessions.get(agent.id))
    } catch (error) {
      this.logger.warn?.(`memory-plus: flush after inject failed: ${String(error)}`)
    }
  }

  /** Track injected ids per agent so one entry is not repeated within the window. */
  #recentlyInjected(agentId, turn, windowTurns) {
    const state = this.agents.get(agentId)
    if (!state) return new Set()
    const seen = state.injected ?? new Map()
    const ids = new Set()
    for (const [id, usedTurn] of seen) {
      if (turn - usedTurn <= windowTurns) ids.add(id)
      else seen.delete(id)
    }
    state.injected = seen
    ids.note = (id, currentTurn) => {
      seen.set(id, currentTurn)
    }
    return ids
  }

  /** Effective gate config, shared by every write path. */
  gateConfig() {
    return { ...GATE_DEFAULTS, ...(this.config.gate ?? {}) }
  }
}
