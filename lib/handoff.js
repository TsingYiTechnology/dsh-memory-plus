/**
 * Astra-style context handoff (docs/ARCHITECTURE.md §5.8).
 *
 * Long sessions lose their shape when the context fills: the built-in compaction replaces
 * history with one summary, which throws away the structure that made the work findable.
 * A handoff note keeps six labelled segments instead, so a later window can resume from
 * *what*, *why*, *where* and *what is still open* rather than from prose.
 *
 * Segments are produced in a fixed order and every segment is always present — an empty
 * one says so explicitly, because a missing section reads as "unknown" to the model while
 * "无" reads as "checked, nothing here".
 *
 * This module is pure: it takes already-derived turn data and returns text. The engine
 * decides when to write it and how to deliver it, and every size limit is an override.
 */
import { HANDOFF_LIMITS, withDefaults } from './tuning.js'

/** Stable segment order. Changing this changes the on-disk note format. */
export const SEGMENTS = [
  { id: 'goal', title: '目标与约束' },
  { id: 'decisions', title: '决策与理由' },
  { id: 'state', title: '当前状态' },
  { id: 'references', title: '关键文件与命令' },
  { id: 'open', title: '未决问题与下一步' },
  { id: 'memory', title: '记忆指针' },
]

const EMPTY = '无'

/** Resolved note shape: `{ itemsPerSegment, itemChars, recentMessages, files, minDeltaRatio }`. */
function limits(options = {}) {
  return withDefaults(HANDOFF_LIMITS, options)
}

/**
 * The goal is a fixed opening window: the first messages of the session describe what it
 * is *for*. It deliberately does not follow `recentMessages` — that setting sizes the
 * "current state" window, and a 4-message state window must not turn the 4th request
 * into a goal.
 */
const GOAL_OPENING_MESSAGES = 3

/** Collapse whitespace and clamp one bullet. */
function oneLine(text, itemChars) {
  const value = String(text ?? '').replace(/\s+/g, ' ').trim()
  if (value === '') return ''
  return value.length <= itemChars ? value : `${value.slice(0, itemChars - 1)}…`
}

/** Bullets of one text, dropping blanks and duplicates, capped. */
function bullets(texts, shape) {
  const seen = new Set()
  const out = []
  for (const raw of texts ?? []) {
    const value = oneLine(raw, shape.itemChars)
    if (value === '' || seen.has(value)) continue
    seen.add(value)
    out.push(value)
    if (out.length >= shape.itemsPerSegment) break
  }
  return out
}

/**
 * Build the segment map from derived turn data.
 *
 * @param {object} input
 * @param {Array<string>} input.userTexts - real user messages, oldest first
 * @param {Array<string>} input.assistantTexts - assistant replies, oldest first
 * @param {Array<string>} input.reminders - open reminder lines
 * @param {Array<string>} input.memoryIds - entries this session recalled or wrote
 * @param {Array<string>} input.files - paths touched in the session
 * @param {number} input.turn - last completed turn
 * @param {object} [input.options] - handoff shape overrides (`HANDOFF_LIMITS` keys)
 * @returns {Record<string, string[]>}
 */
export function buildSegments(input) {
  const userTexts = input.userTexts ?? []
  const assistantTexts = input.assistantTexts ?? []
  const files = input.files ?? []
  const shape = limits(input.options)

  // Goal: the user's opening requests describe what the session is *for*. The first few
  // messages are the goal; later ones are usually corrections and belong to state instead.
  const goal = bullets(userTexts.slice(0, GOAL_OPENING_MESSAGES), shape)

  // Decisions: assistant replies phrased as a choice are the cheapest deterministic
  // signal. A full transcript would need a model; this stays honest and cheap.
  const decisions = bullets(
    assistantTexts.filter((text) => /(决定|结论|方案|选择|采用|改为|不再|因为|therefore|decided|instead)/i.test(text)),
    shape,
  )

  // Current state: the most recent exchange is the state as of now.
  const state = bullets([...userTexts.slice(-shape.recentMessages), ...assistantTexts.slice(-shape.recentMessages)], shape)

  // References: concrete paths only, never free prose.
  const references = bullets(files.slice(-shape.files), shape)

  // Open questions: the user's latest asks that no later reply answers, plus deadlines.
  const open = bullets([...userTexts.slice(-shape.recentMessages), ...(input.reminders ?? [])], shape)

  // Memory pointers: ids so the next window can re-read the entries instead of trusting
  // this note's paraphrase of them. They are marked with a leading @ so a bare hex id is
  // never confused with prose.
  const memory = bullets((input.memoryIds ?? []).map((id) => `@${id}`), shape)

  // A goal item may already appear in the open list (it was just asked). The goal keeps
  // it; the open list is for what is still owed at the end of the session.
  const goalSet = new Set(goal)
  const trimmedOpen = open.filter((line) => !goalSet.has(line))

  return { goal, decisions, state, references, open: trimmedOpen, memory }
}

/** Render one segment as its Markdown section. */
export function renderSegment(id, items) {
  const segment = SEGMENTS.find((item) => item.id === id)
  const title = segment ? segment.title : id
  const lines = items && items.length > 0 ? items : [EMPTY]
  return [`## ${title}`, ...lines.map((line) => `- ${line}`)].join('\n')
}

/**
 * Render a complete handoff note.
 * @param {Record<string, string[]>} segments
 * @param {{ sessionId: string, turn: number, createdAt: string, sequence: number, previous?: string }} meta
 */
export function renderHandoff(segments, meta) {
  const header = [
    `# 交接笔记 · 第 ${meta.sequence} 段`,
    '',
    `- 会话：${meta.sessionId}`,
    `- 截至第 ${meta.turn} 轮`,
    `- 生成时间：${meta.createdAt}`,
    meta.previous ? `- 接续：${meta.previous}` : '- 接续：无（本会话首段）',
  ].join('\n')
  const body = SEGMENTS.map((segment) => renderSegment(segment.id, segments[segment.id])).join('\n\n')
  return `${header}\n\n${body}\n`
}

/**
 * Render the injection block that tells the running model a handoff exists.
 * Kept short: the note itself lives on disk and can be re-read on demand.
 */
export function renderHandoffBlock(segments, meta) {
  const summary = SEGMENTS.map((segment) => {
    const items = segments[segment.id]
    const count = items && items.length > 0 ? items.length : 0
    return `${segment.title} ${count === 0 ? '无' : `${count} 条`}`
  }).join(' · ')
  const lines = [
    `<memory-handoff sequence="${meta.sequence}" turn="${meta.turn}" path="${meta.path}">`,
    `上下文接近上限，已生成第 ${meta.sequence} 段交接笔记：${summary}。`,
    '需要细节时重新阅读该文件，不要凭记忆复述；新的工作继续写在同一份笔记的下一段。',
  ]
  if (meta.mode === 'prefer') {
    // Honest precedence: the host may still compact, but the note carries the decisions
    // and open questions that a prose summary loses.
    lines.push('本会话使用交接优先（prefer）：继续工作时以这段笔记为准；宿主压缩若发生，压缩摘要只作补充，不要用它覆盖笔记里的决定与未决项。')
  }
  lines.push('</memory-handoff>')
  return lines.join('\n')
}

/** Pressure fraction at which `prefer` starts a handoff, ahead of the host's compaction. */
export const PREFER_THRESHOLD = 0.65

/**
 * Only two modes exist. Anything else is coalesced to coexist rather than silently
 * behaving like a mode the user did not choose.
 * @param {unknown} value
 * @returns {'coexist' | 'prefer'}
 */
export function normalizeHandoffMode(value) {
  return value === 'prefer' ? 'prefer' : 'coexist'
}

/**
 * The pressure ratio that triggers a handoff for one mode.
 *
 * `prefer` means "write the note earlier", not "stop the host from compacting": the DSH
 * compaction seam has no consumer-side veto. A user who set an explicit threshold below
 * the prefer threshold keeps their earlier trigger.
 *
 * @param {object} [options]
 * @param {'coexist' | 'prefer'} [options.mode]
 * @param {number} [options.threshold] - configured `astra.threshold`
 * @returns {number}
 */
export function effectiveHandoffThreshold({ mode, threshold = 0.8 } = {}) {
  const base = Number.isFinite(threshold) ? threshold : 0.8
  return mode === 'prefer' ? Math.min(base, PREFER_THRESHOLD) : base
}

/**
 * Decide whether this session needs a handoff right now.
 * @param {object} input
 * @param {number} input.pressureTokens - measured prompt size
 * @param {number} input.contextWindow - route capacity
 * @param {number} input.threshold - ratio that triggers a note
 * @param {number} [input.lastHandoffTokens] - pressure at the previous note
 * @param {number} [input.minDelta] - pressure that must accumulate before another note
 * @returns {{ needed: boolean, ratio: number }}
 */
export function shouldHandoff({ pressureTokens, contextWindow, threshold, lastHandoffTokens, minDelta }) {
  if (!Number.isFinite(pressureTokens) || !Number.isFinite(contextWindow) || contextWindow <= 0) {
    return { needed: false, ratio: 0 }
  }
  const ratio = pressureTokens / contextWindow
  if (ratio < threshold) return { needed: false, ratio }
  // One note per threshold crossing: the next one waits for real new pressure.
  const delta = minDelta ?? contextWindow * HANDOFF_LIMITS.minDeltaRatio
  if (Number.isFinite(lastHandoffTokens) && pressureTokens - lastHandoffTokens <= delta) {
    return { needed: false, ratio }
  }
  return { needed: true, ratio }
}

/** Next segment number for one session, from the notes already on disk. */
export function nextSequence(existingSequences) {
  const highest = (existingSequences ?? []).reduce((max, value) => (Number.isFinite(value) && value > max ? value : max), 0)
  return highest + 1
}
