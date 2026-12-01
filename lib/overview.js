/**
 * Read model for the Web panel: one JSON snapshot per request, built from the same
 * store the Host engine uses. No caching here — the panel is opened on demand.
 */
import { readTextSafe, LAYOUT } from './paths.js'

/** Last JSONL record of an audit stream, or null. */
async function lastRecord(path) {
  const text = (await readTextSafe(path, '')) ?? ''
  const lines = text.split('\n').filter((line) => line.trim() !== '')
  if (lines.length === 0) return null
  try {
    return JSON.parse(lines[lines.length - 1])
  } catch {
    return null
  }
}

/** Trim a record to what the panel renders. */
function slimActivation(record) {
  if (!record) return null
  return {
    ts: record.ts,
    turn: record.turn,
    elapsedMs: record.elapsedMs,
    budgetUsed: record.budgetUsed,
    budgetMax: record.budgetMax,
    candidates: record.candidates,
    chosen: (record.chosen ?? []).map((item) => ({ id: item.id, score: item.score, tokens: item.tokens })),
    dropped: (record.dropped ?? []).slice(0, 8).map((item) => ({ id: item.id, reason: item.reason })),
  }
}

/**
 * Build the panel payload.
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
  const [activation, distill] = await Promise.all([
    lastRecord(`${roots.global}/${LAYOUT.activationLog}`),
    lastRecord(`${roots.global}/${LAYOUT.meta}/distill.jsonl`),
  ])

  const entries = store.entries
    .slice()
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, 200)
    .map((entry) => ({
      id: entry.id,
      layer: entry.layer,
      topic: entry.topic ?? '',
      text: entry.text,
      updatedAt: entry.updatedAt,
      confidence: entry.confidence,
      support: entry.support,
      path: entry.path,
    }))

  return {
    version: 1,
    generatedAt: Date.now(),
    roots: { global: roots.global, project: roots.project, wsKey: roots.wsKey },
    counts: store.counts,
    total: store.entries.length,
    forgotten: store.forgotten ?? 0,
    entries,
    lastActivation: slimActivation(activation),
    lastDistill: distill
      ? { ts: distill.ts, turn: distill.turn, path: distill.path, written: distill.written, groups: distill.groups }
      : null,
    settings: {
      recall: engine.config.recall?.enabled !== false,
      distill: engine.config.distill?.enabled !== false,
      unattended: engine.config.unattended === true,
    },
  }
}
