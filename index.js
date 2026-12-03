/**
 * 光忆 (Memory Plus) — Host half.
 *
 * Proactive long-term memory for DeepSeek Harness: recall at the turn boundary,
 * layered file store, explainable activation, human-owned data.
 * See docs/ARCHITECTURE.md and docs/DETAIL.md.
 */
import z from '@deepseek-ai/schemastery'
import { MemoryEngine } from './lib/engine.js'

export const name = 'memory-plus'

/**
 * Hard dependencies only. Optional services (`subagents`, `tokenMeter`, `schedule`,
 * `sessionQuery`) are looked up through `ctx.get()` at their use sites so the plugin
 * still activates in a profile that lacks them.
 */
export const inject = ['agents', 'sessions', 'workingDirectory', 'systemPrompt', 'tools', 'commands']

export const Config = z.object({
  /** Master switch: turning this off removes every listener. */
  enabled: z.boolean().default(true),
  /** Unattended mode: no prompts, no notices, failures are only audited. */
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
    minScore: z.number().min(0).max(1).default(0.35),
    /**
     * Relevance floor: the BM25 score (0..1) an entry needs on its own before it counts
     * as a hit. Raising this injects fewer, more literal matches; 0 accepts any overlap.
     */
    minLexical: z.number().min(0).max(1).default(0),
    /** Relevance floor for a topic name alone (0..1); 0 accepts any topic overlap. */
    minTopic: z.number().min(0).max(1).default(0),
    /**
     * Extra strictness: require the entry's topic wording to appear in the situation even
     * when the fact itself matches lexically. Off by default.
     */
    requireTopicMatch: z.boolean().default(false),
    /** Turns an already-injected entry stays out of the next block. */
    dedupeWindowTurns: z.number().step(1).min(0).max(100).default(8),
    layers: z
      .object({
        daily: z.boolean().default(true),
        weekly: z.boolean().default(true),
        notes: z.boolean().default(true),
      })
      .default({ daily: true, weekly: true, notes: true }),
  }),

  distill: z.object({
    /** Silent turn-end distillation by a background subagent. */
    enabled: z.boolean().default(true),
    /** Subagent provider name registered on `ctx.subagents`. */
    provider: z.string().default('spawn'),
    /** Also ask the distiller for deadlines and commitments in the same call. */
    extractReminders: z.boolean().default(true),
    /** Cheap model used for the keep/drop judgement; empty keeps the session model. */
    model: z.string().default(''),
    timeoutMs: z.number().step(1).min(1000).max(120000).default(20000),
    /** Turns shorter than this are not worth a distillation round. */
    minTurnChars: z.number().step(1).min(0).max(10000).default(80),
    /** Fall back to deterministic rules when the subagent fails. */
    fallbackToRules: z.boolean().default(true),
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
    maxEntryChars: z.number().step(1).min(40).max(2000).default(280),
  }),

  reminders: z.object({
    enabled: z.boolean().default(true),
    /** `auto` also asks the distiller to extract commitments. */
    extract: z.string().default('auto'),
    leadMinutes: z.number().step(1).min(0).max(10080).default(60),
    /** Create a durable scheduled task for each reminder. */
    createSchedule: z.boolean().default(true),
    /** Surface due reminders in the session-start context. */
    sessionHelloInject: z.boolean().default(true),
  }),

  astra: z.object({
    /** Multi-segment handoff notes near the context limit. */
    enabled: z.boolean().default(true),
    /** Context pressure ratio that triggers a handoff note. */
    threshold: z.number().min(0.5).max(0.98).default(0.8),
    /** `coexist` keeps the built-in compaction in charge. */
    mode: z.string().default('coexist'),
    /** Let the agent search archived history through `memory_search`. */
    archiveSearch: z.boolean().default(true),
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
    recallBadges: z.boolean().default(true),
  }),

  hygiene: z.object({
    credentialScan: z.boolean().default(true),
    redactOnExport: z.boolean().default(true),
    dailyRetentionDays: z.number().step(1).min(7).max(3650).default(180),
    weeklyRetentionDays: z.number().step(1).min(30).max(3650).default(730),
  }),
})

/**
 * Mount the engine. Every registration goes through the plugin effect, so disabling
 * or unloading the plugin removes all listeners and timers.
 */
export function apply(ctx, config) {
  if (config.enabled === false) return
  const engine = new MemoryEngine(ctx, config)
  ctx.effect(() => engine.start())
}
