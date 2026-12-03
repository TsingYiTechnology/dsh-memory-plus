/**
 * Recall: turn a situation (recent conversation + touched files) into a small,
 * budgeted, explainable list of memory entries.
 *
 * Every decision keeps its score breakdown, because "why did this come back"
 * must be answerable after the fact (docs/ARCHITECTURE.md §5.4).
 */
import { normalizeFact } from './entries.js'
import { search } from './indexer.js'
import { tokenize } from './tokenize.js'

/** Per-layer trust: rules outrank notes, notes outrank raw journal. */
export const LAYER_WEIGHTS = {
  'user-rule': 0.95,
  'project-rule': 0.9,
  'project-note': 0.75,
  skill: 0.7,
  weekly: 0.55,
  daily: 0.45,
}

/** Days until a layer's recency weight halves. Rules never decay. */
export const HALF_LIFE_DAYS = {
  'user-rule': Number.POSITIVE_INFINITY,
  'project-rule': Number.POSITIVE_INFINITY,
  'project-note': 30,
  skill: 60,
  weekly: 60,
  daily: 3,
}

export const SCORE_WEIGHTS = {
  layer: 0.3,
  recency: 0.2,
  lexical: 0.25,
  confidence: 0.15,
  pinned: 0.05,
  topic: 0.05,
}

/** Rough token cost: CJK characters count 1, ASCII counts ~4 chars per token. */
export function estimateTokens(text) {
  if (typeof text !== 'string' || text.length === 0) return 0
  let cjk = 0
  let ascii = 0
  for (const char of text) {
    const code = char.codePointAt(0)
    if (code < 0x80) ascii += 1
    else cjk += 1
  }
  return cjk + Math.ceil(ascii / 4)
}

/** Exponential recency weight in 0..1. */
export function recencyWeight(layer, updatedAt, now) {
  const halfLife = HALF_LIFE_DAYS[layer] ?? 30
  if (!Number.isFinite(halfLife)) return 1
  const ageDays = Math.max(0, (now - updatedAt) / 86_400_000)
  return Math.pow(0.5, ageDays / halfLife)
}

/**
 * Does the entry's topic show up in the current situation?
 * Cheap proxy for semantic relevance: no embeddings, no model call.
 */
export function topicMatch(entry, situation) {
  const topic = entry.topic
  if (!topic || topic.trim() === '') return 0
  const haystack = [situation.text ?? '', ...(situation.files ?? [])].join(' ').toLowerCase()
  if (haystack === '') return 0
  if (haystack.includes(topic.toLowerCase())) return 1
  const topicTerms = tokenize(topic).filter((term) => term.length > 1)
  if (topicTerms.length === 0) return 0
  const hits = topicTerms.filter((term) => haystack.includes(term)).length
  return hits / topicTerms.length
}

/**
 * Score one entry.
 * @returns {{ score: number, parts: Record<string, number> }}
 */
export function scoreEntry(entry, { lexical = 0, situation = {}, now = Date.now() } = {}) {
  const parts = {
    layer: LAYER_WEIGHTS[entry.layer] ?? 0.5,
    recency: recencyWeight(entry.layer, entry.updatedAt ?? now, now),
    lexical,
    confidence: typeof entry.confidence === 'number' ? entry.confidence : 0.5,
    pinned: entry.pinned ? 1 : 0,
    topic: topicMatch(entry, situation),
  }
  let score = 0
  for (const [key, weight] of Object.entries(SCORE_WEIGHTS)) score += weight * (parts[key] ?? 0)
  return { score: Number(score.toFixed(4)), parts }
}

/**
 * Run recall.
 * @param {object} input
 * @param {Array} input.entries - candidate entries with `id`, `layer`, `topic`, `text`, `confidence`, `updatedAt`, `pinned`, `tokens`
 * @param {object} input.index - BM25 index built from the same entries
 * @param {object} input.situation - `{ text, files, wsKey }`
 * @param {object} input.options - `{ maxItems, maxTokens, minScore, layers, excludeIds }`
 * @param {number} [input.now]
 * @returns {{ chosen: Array, dropped: Array, budgetUsed: number, candidates: number }}
 */
export function recall(input) {
  const {
    entries, index, situation = {}, now = Date.now(),
    options = {},
  } = input
  const {
    maxItems = 5, maxTokens = 600, minScore = 0.35,
    layers = {}, excludeIds = new Set(),
  } = options

  const lexical = search(index, [situation.text ?? '', ...(situation.files ?? [])].join(' '))
  const scored = []
  const dropped = []
  // The store merges identical facts by normalized text, so this is a belt-and-
  // braces guard for callers that assemble entries themselves (tools, tests).
  const seenFacts = new Map()
  for (const entry of entries) {
    if (layers[entry.layer] === false) continue
    if (excludeIds.has(entry.id)) continue
    const lex = lexical.get(entry.id)
    const { score, parts } = scoreEntry(entry, { lexical: lex?.score ?? 0, situation, now })
    // The score ranks candidates; it does not decide relevance. Without lexical or
    // topic overlap an entry is only worth injecting when the user pinned it, so a
    // recent-but-unrelated note can never crowd out the budget.
    const relevant = (lex?.score ?? 0) > 0 || parts.topic > 0 || entry.pinned === true
    if (!relevant) {
      dropped.push({ id: entry.id, reason: 'no-relevance', score })
      continue
    }
    // One fact, one slot: a restated fact must not spend the budget twice.
    const factKey = normalizeFact(entry.text)
    const previous = seenFacts.get(factKey)
    if (previous) {
      dropped.push({ id: entry.id, reason: 'duplicate-of', of: previous.entry.id, score })
      if (score > previous.score) {
        // Keep the stronger observation, but do not add a second copy.
        previous.entry = entry
        previous.score = score
        previous.parts = parts
        previous.matched = lex?.matched ?? []
      }
      continue
    }
    const candidate = { entry, score, parts, matched: lex?.matched ?? [] }
    seenFacts.set(factKey, candidate)
    scored.push(candidate)
  }
  scored.sort((a, b) => b.score - a.score)

  const chosen = []
  let budgetUsed = 0
  for (const candidate of scored) {
    if (candidate.score < minScore) {
      dropped.push({ id: candidate.entry.id, reason: 'threshold', score: candidate.score })
      continue
    }
    if (chosen.length >= maxItems) {
      dropped.push({ id: candidate.entry.id, reason: 'max-items', score: candidate.score })
      continue
    }
    const cost = candidate.entry.tokens ?? estimateTokens(candidate.entry.text)
    if (budgetUsed + cost > maxTokens) {
      dropped.push({ id: candidate.entry.id, reason: 'budget', score: candidate.score, cost })
      continue
    }
    budgetUsed += cost
    chosen.push({
      id: candidate.entry.id,
      layer: candidate.entry.layer,
      topic: candidate.entry.topic,
      text: candidate.entry.text,
      confidence: candidate.entry.confidence,
      // Sightings of this same fact across the store, not a per-file constant.
      support: candidate.entry.support ?? 1,
      occurrences: candidate.entry.occurrences ?? [],
      provenance: candidate.entry.provenance,
      updatedAt: candidate.entry.updatedAt,
      source: candidate.entry.source,
      score: candidate.score,
      parts: candidate.parts,
      matched: candidate.matched,
      tokens: cost,
    })
  }

  return { chosen, dropped, budgetUsed, candidates: scored.length }
}
