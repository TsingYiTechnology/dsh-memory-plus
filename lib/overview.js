/**
 * Read model for the 光忆 view: one JSON snapshot per request, built from the same store
 * the Host engine uses. The payload carries everything all sub-pages need, so switching
 * between them never round-trips again.
 */
import { readTextSafe, LAYOUT } from './paths.js'

/** Last `count` JSONL records of a stream, newest last. */
export async function tailRecords(path, count = 1) {
  const text = (await readTextSafe(path, '')) ?? ''
  if (text.trim() === '') return []
  const lines = text.split('\n').filter((line) => line.trim() !== '')
  const out = []
  for (const line of lines.slice(-Math.max(1, count))) {
    try {
      out.push(JSON.parse(line))
    } catch {
      // A corrupt audit line must not take the whole page down.
    }
  }
  return out
}

/** Trim an activation record to what the view renders. */
function slimActivation(record) {
  if (!record) return null
  return {
    ts: record.ts,
    turn: record.turn,
    elapsedMs: record.elapsedMs,
    budgetUsed: record.budgetUsed,
    budgetMax: record.budgetMax,
    candidates: record.candidates,
    chosen: (record.chosen ?? []).map((item) => ({
      id: item.id,
      score: item.score,
      tokens: item.tokens,
      parts: item.parts ?? {},
    })),
    dropped: (record.dropped ?? []).map((item) => ({
      id: item.id,
      reason: item.reason,
      score: item.score,
    })),
  }
}

/** Trim a distill record to what the view renders. */
function slimDistill(record) {
  return {
    ts: record.ts,
    turn: record.turn,
    path: record.skipped ? 'skipped' : (record.path ?? 'unknown'),
    skipped: record.skipped ?? null,
    groups: record.groups ?? 0,
    written: record.written ?? 0,
    elapsedMs: record.elapsedMs ?? null,
    transcriptChars: record.transcriptChars ?? null,
  }
}

/**
 * Build the view payload.
 * @param {object} engine
 * @param {string|undefined} sessionId - selects which workspace the snapshot describes
 */
export async function buildOverview(engine, sessionId) {
  const session = sessionId ? engine.ctx.sessions.get(sessionId) : undefined
  const agent = sessionId ? engine.ctx.agents.get(sessionId) : undefined
  const roots = agent
    ? engine.rootsFor(agent)
    : engine.rootsForSession
      ? engine.rootsForSession(session)
      : engine.defaultRoots()
  const store = await engine.store.load(roots)
  const [activation, distillTail] = await Promise.all([
    tailRecords(`${roots.global}/${LAYOUT.activationLog}`, 1),
    tailRecords(`${roots.global}/${LAYOUT.meta}/distill.jsonl`, 12),
  ])

  const entries = store.entries
    .slice()
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, 300)
    .map((entry) => ({
      id: entry.id,
      layer: entry.layer,
      topic: entry.topic ?? '',
      text: entry.text,
      updatedAt: entry.updatedAt,
      confidence: entry.confidence,
      support: entry.support,
      scope: entry.scope,
      path: entry.path,
      sessionId: entry.sessionId ?? null,
      turn: entry.turn ?? null,
    }))

  return {
    version: 2,
    generatedAt: Date.now(),
    roots: { global: roots.global, project: roots.project, wsKey: roots.wsKey },
    counts: store.counts,
    total: store.entries.length,
    forgotten: store.forgotten ?? 0,
    entries,
    lastActivation: slimActivation(activation[0]),
    recentDistill: distillTail.map(slimDistill).reverse(),
    settings: {
      recall: engine.config.recall?.enabled !== false,
      distill: engine.config.distill?.enabled !== false,
      unattended: engine.config.unattended === true,
      maxItemsPerTurn: engine.config.recall?.maxItemsPerTurn ?? 5,
      maxTokensPerTurn: engine.config.recall?.maxTokensPerTurn ?? 600,
      minScore: engine.config.recall?.minScore ?? 0.35,
      distillProvider: engine.config.distill?.provider ?? 'spawn',
      distillModel: engine.config.distill?.model || '(会话模型)',
    },
  }
}
