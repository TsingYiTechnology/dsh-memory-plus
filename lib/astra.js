/**
 * Astra handoff wiring: measure context pressure, write the note on disk, and hand it to
 * the model through the same tail-injection path as recall.
 *
 * Delivery is deliberately narrow:
 *  - the note is written once per threshold crossing, under
 *    `<global>/handoffs/<workspaceKey>/<sessionId>/seg-NN.md`;
 *  - the running session sees a short pointer block, never a copy of the note;
 *  - the built-in compaction stays in charge (`astra.mode: coexist`); `prefer` writes the
 *    note earlier and states its precedence, but the seam has no way to veto compaction.
 */
import { mkdir, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { LAYOUT, readTextSafe, writeTextAtomic } from './paths.js'
import { HANDOFF_LIMITS } from './tuning.js'
import {
  buildSegments,
  effectiveHandoffThreshold,
  nextSequence,
  normalizeHandoffMode,
  renderHandoff,
  renderHandoffBlock,
  shouldHandoff,
} from './handoff.js'

const PATH_PATTERN = /[\w./\\-]+\.(?:[cm]?[jt]sx?|json|md|ya?ml|toml|py|rs|go|java|css|html)\b/g

/** Text of one message's content blocks. */
function textOf(message) {
  if (!Array.isArray(message?.content)) return ''
  return message.content
    .filter((block) => block?.type === 'text' && typeof block.text === 'string')
    .map((block) => block.text)
    .join('\n')
    .trim()
}

/** Directory holding one session's handoff notes. */
export function handoffDir(roots, sessionId) {
  return join(roots.global, LAYOUT.handoffs, roots.wsKey, sessionId)
}

/** Existing segment numbers on disk, for continuing the sequence. */
export async function existingSequences(dir) {
  try {
    const names = await readdir(dir)
    return names
      .map((name) => /^seg-(\d+)\.md$/.exec(name)?.[1])
      .filter((value) => value !== undefined)
      .map((value) => Number(value))
  } catch {
    return []
  }
}

/**
 * Read the session's own turns so the note describes this conversation, not the profile.
 * Missing services degrade to empty lists; a handoff with thin segments is still truthful.
 */
function sessionMaterial(agent, state) {
  const session = agent.session
  const userTexts = []
  const assistantTexts = []
  const files = []
  try {
    const derived = session?.deriveMessages?.() ?? []
    for (const message of derived) {
      // Our own injected blocks are not user speech and must never become a "goal".
      const text = textOf(message)
      if (text === '' || message?.source?.kind === 'memory-plus') continue
      if (message.role === 'user') userTexts.push(text)
      else if (message.role === 'assistant') assistantTexts.push(text)
      for (const match of text.match(PATH_PATTERN) ?? []) files.push(match)
    }
  } catch {
    // A session that cannot be read yields an empty note rather than a failed turn.
  }
  return {
    userTexts,
    assistantTexts,
    files: [...new Set(files)].slice(-HANDOFF_LIMITS.files),
    memoryIds: state.recalledIds ?? [],
    reminders: state.reminderLines ?? [],
  }
}

/**
 * Possibly write a handoff note for this agent.
 * @returns {Promise<{ written: false, ratio: number } | { written: true, sequence: number, path: string, block: string }>}
 */
export async function maybeWriteHandoff(engine, agent, state, { now = Date.now() } = {}) {
  const config = engine.config.astra ?? {}
  if (config.enabled === false) return { written: false, ratio: 0 }
  const meter = engine.ctx.get('tokenMeter')
  if (!meter) return { written: false, ratio: 0 }
  const session = agent.session
  if (!session) return { written: false, ratio: 0 }

  let pressure
  try {
    pressure = meter.contextPressure(session)
  } catch {
    return { written: false, ratio: 0 }
  }
  const configuredMode = config.mode
  const mode = normalizeHandoffMode(configuredMode)
  const invalidMode = configuredMode !== undefined && configuredMode !== mode
  if (invalidMode) {
    engine.logger.warn?.(`memory-plus: unknown astra.mode "${configuredMode}", using coexist`)
  }
  const threshold = effectiveHandoffThreshold({ mode, threshold: config.threshold })
  const decision = shouldHandoff({
    pressureTokens: pressure?.pressureTokens,
    contextWindow: pressure?.contextWindow,
    threshold,
    lastHandoffTokens: state.lastHandoffTokens,
    minDelta: Number.isFinite(config.minDeltaRatio) && pressure.contextWindow ? pressure.contextWindow * config.minDeltaRatio : undefined,
  })
  if (!decision.needed) return { written: false, ratio: decision.ratio }

  const dir = handoffDir(state.roots, agent.id)
  const sequence = nextSequence(await existingSequences(dir))
  const previous = sequence > 1 ? `seg-${String(sequence - 1).padStart(2, '0')}.md` : undefined
  const createdAt = new Date(now).toISOString()
  const segments = buildSegments(sessionMaterial(agent, state), {
    // Note shape is a setting; every key here has a default in the tuning table.
    options: {
      itemsPerSegment: config.itemsPerSegment,
      itemChars: config.itemChars,
      recentMessages: config.recentMessages,
      files: config.files,
    },
  })
  const text = renderHandoff(segments, {
    sessionId: agent.id,
    turn: state.lastTurn ?? 0,
    createdAt,
    sequence,
    previous,
  })
  const filename = `seg-${String(sequence).padStart(2, '0')}.md`
  const path = join(dir, filename)
  await mkdir(dir, { recursive: true })
  await writeTextAtomic(path, text)

  state.lastHandoffTokens = pressure.pressureTokens
  const block = renderHandoffBlock(segments, {
    sequence,
    turn: state.lastTurn ?? 0,
    path: `${LAYOUT.handoffs}/${state.roots.wsKey}/${agent.id}/${filename}`,
    mode,
  })
  await engine.store.audit(state.roots, 'handoff', {
    session: agent.id,
    turn: state.lastTurn ?? 0,
    sequence,
    path,
    mode,
    threshold,
    ...(invalidMode ? { invalidMode: configuredMode } : {}),
    pressureTokens: pressure.pressureTokens,
    contextWindow: pressure.contextWindow,
    ratio: Number(decision.ratio.toFixed(3)),
    segments: Object.fromEntries(Object.entries(segments).map(([key, items]) => [key, items.length])),
  })
  return { written: true, sequence, path, block }
}

/** Read the newest handoff note for a session, for `memory_search(scope:"archive")`. */
export async function readLatestHandoff(roots, sessionId) {
  const dir = handoffDir(roots, sessionId)
  const sequences = await existingSequences(dir)
  if (sequences.length === 0) return null
  const highest = Math.max(...sequences)
  const filename = `seg-${String(highest).padStart(2, '0')}.md`
  const text = await readTextSafe(join(dir, filename), null)
  if (text === null) return null
  return { sequence: highest, path: join(dir, filename), text }
}
