/**
 * 光忆 (Memory Plus) — Host half.
 *
 * Proactive long-term memory for DeepSeek Harness: recall at the turn boundary,
 * layered file store, explainable activation, human-owned data.
 * See docs/ARCHITECTURE.md and docs/DETAIL.md.
 */
import z from '@deepseek-ai/schemastery'
import { appendFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { expandHome } from './lib/paths.js'
import { MemoryEngine } from './lib/engine.js'
import {
  DISTILL_LIMITS,
  GATE_LIMITS,
  HALF_LIFE_DAYS,
  HANDOFF_LIMITS,
  LAYER_WEIGHTS,
  RECALL_GATES,
  RELATION_LIMITS,
  RECALL_RANKING,
  REMINDER_LIMITS,
  SCORE_WEIGHTS,
  SITUATION,
  STORE_HOT,
} from './lib/tuning.js'

export const name = 'memory-plus'

/**
 * Hard dependencies only. Optional services (`subagents`, `tokenMeter`, `schedule`,
 * `sessionQuery`) are looked up through `ctx.get()` at their use sites so the plugin
 * still activates in a profile that lacks them.
 */
// `connection` is listed so activation waits for the transport: every route registration
// belongs to the caller's fiber, and registering from a nested `ctx.inject` callback gave
// us routes that reported success yet never reached the registry.
export const inject = ['agents', 'sessions', 'workingDirectory', 'systemPrompt', 'tools', 'commands', 'connection']

export const Config = z.object({
  /** Master switch: turning this off removes every listener. */
  enabled: z.boolean().default(true),
  /**
   * Unattended mode: no future prompt for a human. Scheduled reminder tasks and the
   * session-start reminder block are off; recall, distillation and handoff still run.
   */
  unattended: z.boolean().default(false),

  store: z.object({
    /** Global root holding user rules and cross-project history. */
    globalRoot: z.string().default('~/.dsh-memory'),
    /** Directory name created inside a project checkout. */
    projectDirName: z.string().default('.dsh-memory'),
    /** Use a project root when the workspace has one; otherwise only the global root is used. */
    useProjectRoot: z.boolean().default(true),
  }),

  rules: z.object({
    /** Register user-level rules as a stable system prompt section. */
    systemSection: z.boolean().default(true),
    injectUserRules: z.boolean().default(true),
    injectProjectRules: z.boolean().default(true),
  }),

  recall: z.object({
    /** Zero-instruction recall at every turn boundary. */
    enabled: z.boolean().default(true),
    /** Maximum entries injected per turn. */
    maxItemsPerTurn: z.number().step(1).min(1).max(20).default(5),
    /** Hard character budget for one recall block (1 CJK char = 1, ~4 ASCII = 1). */
    maxTokensPerTurn: z.number().step(1).min(100).max(4000).default(600),
    /** Minimum combined score for an entry to be injected. */
    minScore: z.number().min(0).max(1).default(RECALL_RANKING.minScore),
    /**
     * Relevance floor: the BM25 score (0..1) an entry needs on its own before it counts
     * as a hit. Raising this injects fewer, more literal matches; 0 accepts any overlap.
     */
    minLexical: z.number().min(0).max(1).default(RECALL_GATES.minLexical),
    /** Relevance floor for a topic name alone (0..1); 0 accepts any topic overlap. */
    minTopic: z.number().min(0).max(1).default(RECALL_GATES.minTopic),
    /**
     * Extra strictness: require the entry's topic wording to appear in the situation even
     * when the fact itself matches lexically. Off by default.
     */
    requireTopicMatch: z.boolean().default(RECALL_GATES.requireTopicMatch),
    /** Turns an already-injected entry stays out of the next block. */
    dedupeWindowTurns: z.number().step(1).min(0).max(100).default(8),
    /** Recent user messages folded into the situation that drives recall. */
    situationMessages: z.number().step(1).min(1).max(20).default(SITUATION.messages),
    /** Characters of situation text kept, from the tail. */
    situationChars: z.number().step(1).min(200).max(20000).default(SITUATION.chars),
    /** File paths lifted from the incoming messages. */
    situationFiles: z.number().step(1).min(0).max(50).default(SITUATION.files),
    /** Daily journals considered for automatic recall (older ones stay searchable). */
    hotDailyDays: z.number().step(1).min(1).max(365).default(STORE_HOT.dailyDays),
    /** Weekly journals considered for automatic recall. */
    hotWeeklyWeeks: z.number().step(1).min(1).max(104).default(STORE_HOT.weeklyWeeks),
    /**
     * Score weights and layer trust. Omitted keys keep their defaults; the weights are
     * normalized so a partial override still produces a 0..1 score.
     */
    weights: z
      .object({
        layer: z.number().min(0).max(1).default(SCORE_WEIGHTS.layer),
        recency: z.number().min(0).max(1).default(SCORE_WEIGHTS.recency),
        lexical: z.number().min(0).max(1).default(SCORE_WEIGHTS.lexical),
        confidence: z.number().min(0).max(1).default(SCORE_WEIGHTS.confidence),
        pinned: z.number().min(0).max(1).default(SCORE_WEIGHTS.pinned),
        topic: z.number().min(0).max(1).default(SCORE_WEIGHTS.topic),
      })
      .default(SCORE_WEIGHTS),
    layerWeights: z
      .object({
        'user-rule': z.number().min(0).max(1).default(LAYER_WEIGHTS['user-rule']),
        'project-rule': z.number().min(0).max(1).default(LAYER_WEIGHTS['project-rule']),
        'project-note': z.number().min(0).max(1).default(LAYER_WEIGHTS['project-note']),
        skill: z.number().min(0).max(1).default(LAYER_WEIGHTS.skill),
        weekly: z.number().min(0).max(1).default(LAYER_WEIGHTS.weekly),
        daily: z.number().min(0).max(1).default(LAYER_WEIGHTS.daily),
      })
      .default(LAYER_WEIGHTS),
    /** Days until each layer's recency weight halves; 0 means the layer never decays. */
    halfLifeDays: z
      .object({
        'user-rule': z.number().min(0).default(HALF_LIFE_DAYS['user-rule']),
        'project-rule': z.number().min(0).default(HALF_LIFE_DAYS['project-rule']),
        'project-note': z.number().min(0).default(HALF_LIFE_DAYS['project-note']),
        skill: z.number().min(0).default(HALF_LIFE_DAYS.skill),
        weekly: z.number().min(0).default(HALF_LIFE_DAYS.weekly),
        daily: z.number().min(0).default(HALF_LIFE_DAYS.daily),
      })
      .default(HALF_LIFE_DAYS),
    layers: z
      .object({
        daily: z.boolean().default(true),
        weekly: z.boolean().default(true),
        notes: z.boolean().default(true),
        skills: z.boolean().default(true),
      })
      .default({ daily: true, weekly: true, notes: true, skills: true }),
  }),

  distill: z.object({
    /** Silent turn-end distillation by a background subagent. */
    enabled: z.boolean().default(true),
    /** Subagent provider name registered on `ctx.subagents`. */
    provider: z.string().default('spawn'),
    /**
     * Also ask the distiller for deadlines and commitments in the same call. Turning this
     * off keeps the per-turn regex pass and only removes the model's reminder half.
     */
    extractReminders: z.boolean().default(true),
    /** Cheap model used for the keep/drop judgement; empty keeps the session model. */
    model: z.string().default(''),
    timeoutMs: z.number().step(1).min(1000).max(120000).default(20000),
    /** Turns shorter than this are not worth a distillation round. */
    minTurnChars: z.number().step(1).min(0).max(10000).default(DISTILL_LIMITS.minTurnChars),
    /** Fall back to deterministic rules when the subagent fails. */
    fallbackToRules: z.boolean().default(true),
    /** Archive each distillation child session once it has finished. */
    archiveSubagent: z.boolean().default(true),
  }),

  gate: z.object({
    encoding: z.boolean().default(true),
    repetition: z.boolean().default(true),
    promptInjection: z.boolean().default(true),
    dirtyTokens: z.boolean().default(true),
    credentials: z.boolean().default(true),
    shape: z.boolean().default(true),
    /** Extra deny patterns; values are never stored, only the patterns. */
    customDenyRegex: z.array(z.string()).default([]),
    /** Longest single fact, characters. */
    maxEntryChars: z.number().step(1).min(40).max(2000).default(GATE_LIMITS.maxEntryChars),
    /** Printable-character ratio below which a fact is treated as garbage. */
    minPrintableRatio: z.number().min(0.1).max(1).default(GATE_LIMITS.minPrintableRatio),
    /** Character n-gram repetition ratio that marks a fact as a loop. */
    maxRepetitionRatio: z.number().min(0.1).max(1).default(GATE_LIMITS.maxRepetitionRatio),
    /** Term similarity above which a fact restates an existing one. */
    duplicateSimilarity: z.number().min(0.1).max(1).default(GATE_LIMITS.duplicateSimilarity),
    /** Character n-gram size used to detect a repeated phrase. */
    repetitionGram: z.number().step(1).min(3).max(20).default(GATE_LIMITS.repetitionGram),
    /** Shortest text inspected for repetition at all. */
    repetitionMinChars: z.number().step(1).min(6).max(200).default(GATE_LIMITS.repetitionMinChars),
  }),

  reminders: z.object({
    enabled: z.boolean().default(true),
    /**
     * `auto` extracts deadlines from each turn; `off` disables reminder extraction
     * entirely. `distill.extractReminders` controls the model half of that extraction.
     */
    extract: z.string().default('auto'),
    leadMinutes: z.number().step(1).min(0).max(10080).default(REMINDER_LIMITS.leadMinutes),
    /** Create a durable scheduled task for each reminder. */
    createSchedule: z.boolean().default(true),
    /** Surface due reminders in the session-start context. */
    sessionHelloInject: z.boolean().default(true),
  }),

  relations: z.object({
    /** Discover links between memories, topics and workspaces. */
    enabled: z.boolean().default(true),
    /** Max share of facts one key may appear in before it stops linking anything. */
    maxDfRatio: z.number().min(0.05).max(0.9).default(RELATION_LIMITS.maxDfRatio),
    /** Two memories must share at least this many anchors to become linked. */
    minSharedKeys: z.number().step(1).min(1).max(10).default(RELATION_LIMITS.minSharedKeys),
    /** Normalized overlap required before a link is kept. */
    minEdgeScore: z.number().min(0).max(1).default(RELATION_LIMITS.minEdgeScore),
    /** Facts needed for a group of memories to count as a topic. */
    minCommunitySize: z.number().step(1).min(2).max(20).default(RELATION_LIMITS.minCommunitySize),
    /** Extra domain terms used as anchors, on top of the built-in dictionary. */
    termDict: z.array(z.string()).default([]),
    /** Inverted buckets larger than this are skipped: one key cannot assert a topic. */
    maxBucket: z.number().step(1).min(2).max(1000).default(RELATION_LIMITS.maxBucket),
    /** Edge weight contributed by one shared phrase fragment. */
    gramWeight: z.number().min(0).max(1).default(RELATION_LIMITS.gramWeight),
    /** Ceiling on the phrase-fragment bonus added to an edge score. */
    maxGramBonus: z.number().min(0).max(1).default(RELATION_LIMITS.maxGramBonus),
    /** Share of a community that must mention a key before it labels the topic. */
    labelSupportRatio: z.number().min(0.1).max(1).default(RELATION_LIMITS.labelSupportRatio),
    /** Floor applied to a gated key when it still names something in a label. */
    labelWeightFloor: z.number().min(0).max(1).default(RELATION_LIMITS.labelWeightFloor),
    /** Label weight multiplier for identifier keys. */
    labelIdentifierBoost: z.number().min(0.1).max(5).default(RELATION_LIMITS.labelIdentifierBoost),
    /** Label weight multiplier for plain terms. */
    labelTermWeight: z.number().min(0.1).max(5).default(RELATION_LIMITS.labelTermWeight),
    /** Label weight multiplier for phrase fragments. */
    labelGramWeight: z.number().min(0.1).max(5).default(RELATION_LIMITS.labelGramWeight),
    /** Label propagation ceiling, in rounds. */
    maxRounds: z.number().step(1).min(1).max(200).default(RELATION_LIMITS.maxRounds),
    /** Relations below this weight are not reported between workspaces. */
    minWorkspaceWeight: z.number().min(0).max(1).default(RELATION_LIMITS.minWorkspaceWeight),
    /** Shared anchors a SHARES_STACK relation needs. */
    minSharedAnchors: z.number().step(1).min(1).max(20).default(RELATION_LIMITS.minSharedAnchors),
    /** Shortest Chinese term kept as an anchor. */
    minTermChars: z.number().step(1).min(1).max(10).default(RELATION_LIMITS.minTermChars),
    /** Shortest CJK run produced as a phrase fragment. */
    minGramRunChars: z.number().step(1).min(2).max(20).default(RELATION_LIMITS.minGramRunChars),
    /** Longest whitespace-delimited identifier accepted as a key. */
    maxIdentifierWords: z.number().step(1).min(1).max(20).default(RELATION_LIMITS.maxIdentifierWords),
  }),

  astra: z.object({
    /** Multi-segment handoff notes near the context limit. */
    enabled: z.boolean().default(true),
    /** Context pressure ratio that triggers a handoff note. */
    threshold: z.number().min(0.5).max(0.98).default(0.8),
    /**
     * `coexist` (default) leaves automatic compaction in charge. `prefer` starts the
     * handoff at 65% pressure and marks the note authoritative; it cannot disable the
     * host's automatic compaction, and unknown values fall back to coexist.
     */
    mode: z.string().default('coexist'),
    /** Let the agent search archived history through `memory_search`. */
    archiveSearch: z.boolean().default(true),
    /** Bullets kept per handoff segment. */
    itemsPerSegment: z.number().step(1).min(1).max(30).default(HANDOFF_LIMITS.itemsPerSegment),
    /** Longest bullet in a handoff note, characters. */
    itemChars: z.number().step(1).min(40).max(2000).default(HANDOFF_LIMITS.itemChars),
    /** Messages folded into the current-state segment. */
    recentMessages: z.number().step(1).min(1).max(20).default(HANDOFF_LIMITS.recentMessages),
    /** File paths carried into the references segment. */
    files: z.number().step(1).min(0).max(50).default(HANDOFF_LIMITS.files),
    /** Extra context pressure, as a fraction of the window, before another note is written. */
    minDeltaRatio: z.number().min(0.01).max(0.5).default(HANDOFF_LIMITS.minDeltaRatio),
  }),

  import: z.object({
    scanOnFirstRun: z.boolean().default(true),
    minConfidence: z.number().min(0).max(1).default(0.4),
    sources: z.array(z.string()).default([
      'CLAUDE.md',
      'AGENTS.md',
      '.cursor/rules',
      '.windsurfrules',
      '.github/copilot-instructions.md',
      'GEMINI.md',
      '.clinerules',
    ]),
  }),

  skills: z.object({
    promote: z.boolean().default(true),
    minSupport: z.number().step(1).min(2).max(20).default(3),
    minSessions: z.number().step(1).min(2).max(20).default(2),
    minConfidence: z.number().min(0).max(1).default(0.6),
  }),

  ui: z.object({
    wizard: z.boolean().default(true),
    /** Inject a one-shot page diagnostic that reports stacking conflicts. */
    diagnostics: z.boolean().default(true),
    /** Label the injected recall notice with "记忆召回 N 条" in the chat context row. */
    recallBadges: z.boolean().default(true),
  }),

  hygiene: z.object({
    credentialScan: z.boolean().default(true),
    redactOnExport: z.boolean().default(true),
    dailyRetentionDays: z.number().step(1).min(7).max(3650).default(180),
    weeklyRetentionDays: z.number().step(1).min(30).max(3650).default(730),
  }),

  /**
   * Lifecycle: when an untouched journal fact is retired, and when it reads as dormant.
   *
   * Both are per-fact, unlike `hygiene.*` which moves whole expired files. Rules, pinned
   * facts and explicit writes are never touched by either; `/memory state` and
   * `/memory pin` are the manual overrides.
   */
  /** Consolidation: abstract conclusions from several journal facts (GAPS P1-15). */
  consolidation: z.object({
    enabled: z.boolean().default(true),
    /** Facts about one subject needed before a consolidated note is written. */
    minFacts: z.number().step(1).min(2).max(20).default(3),
  }),

  archive: z.object({
    enabled: z.boolean().default(true),
    /** Retire a journal fact untouched for this many days; 0 disables per-fact archiving. */
    autoRetainDays: z.number().step(1).min(0).max(3650).default(90),
    /** A journal fact untouched this long reads as dormant (kept, not recalled); 0 disables. */
    dormantAfterDays: z.number().step(1).min(0).max(3650).default(0),
  }),
})

/**
 * Mount the engine. Every registration goes through the plugin effect, so disabling
 * or unloading the plugin removes all listeners and timers.
 */
export function apply(ctx, config) {
  // Leave a trace on disk before anything can fail: when the view reports 404s, the
  // first question is whether apply() ran at all, and the Host's console is not
  // reachable from here. Static imports only — this file is an ES module, so `require`
  // would throw a ReferenceError and take the whole plugin down with it.
  const mark = (stage) => {
    try {
      // Write under the configured root, not a hard-coded ~/.dsh-memory: the whole point
      // of this trace is to explain a store the plugin cannot otherwise surface.
      const dir = join(expandHome(config.store?.globalRoot ?? '~/.dsh-memory'), '_meta')
      mkdirSync(dir, { recursive: true })
      appendFileSync(join(dir, 'activation.log'), `${new Date().toISOString()} ${stage}\n`, 'utf8')
    } catch {
      // A diagnostic must never be the reason activation fails.
    }
  }
  mark('apply:enter')
  if (config.enabled === false) {
    mark('apply:disabled')
    return
  }
  const engine = new MemoryEngine(ctx, config)
  // Activation must survive a failing optional surface: start() guards its own stages, and
  // this is the last line of defence. A throw here would discard the plugin's fiber, which
  // also removes every registration the plugin made — including the HTTP routes.
  ctx.effect(() => {
    let disposer
    try {
      disposer = engine.start()
    } catch (error) {
      mark(`apply:start-failed ${String(error)}`)
    }
    return () => {
      try {
        disposer?.()
      } catch {
        // Teardown of an already-broken activation must not throw either.
      }
    }
  })
  mark('apply:exit')
}
