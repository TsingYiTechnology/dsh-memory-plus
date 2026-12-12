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
import {
  HALF_LIFE_DAYS,
  LAYER_WEIGHTS,
  RECALL_GATES,
  RECALL_RANKING,
  SCORE_WEIGHTS,
  withDefaults,
} from './tuning.js'

// Re-exported so callers and tests keep importing the tuning table from here.
export { HALF_LIFE_DAYS, LAYER_WEIGHTS, SCORE_WEIGHTS }

/**
 * Character cost of a fact, used to spend the recall budget.
 *
 * The budget is counted in characters, not tokens. A token estimate here would be
 * a guess: the real count depends on which tokenizer the provider uses, and the
 * character count is exact, language-neutral and testable. One CJK character is one
 * unit, an ASCII character is a quarter (about four ASCII characters per token), so
 * the mix stays comparable across Chinese and English facts.
 */
export function textCost(text) {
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

/**
 * @deprecated Kept for callers that still reason in estimated tokens.
 * The recall budget uses `textCost`; this name was misleading about the unit.
 */
export const estimateTokens = textCost

/**
 * Exponential recency weight in 0..1. `halfLifeDays` overrides the layer default.
 *
 * A half-life of 0 means "never decays". Infinity would say the same thing, but it is not
 * representable in JSON Schema, so a settings form could not carry the default for the
 * rule layers; 0 is the sentinel and it stays valid through every config round trip.
 */
export function recencyWeight(layer, updatedAt, now, halfLifeDays = HALF_LIFE_DAYS) {
  const halfLife = halfLifeDays[layer] ?? 30
  if (!Number.isFinite(halfLife) || halfLife <= 0) return 1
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
 * @param {object} entry
 * @param {object} [options]
 * @param {number} [options.lexical] - BM25 score for this entry, 0..1
 * @param {object} [options.situation]
 * @param {number} [options.now]
 * @param {object} [options.tuning] - `{ weights, layerWeights, halfLifeDays }` overrides
 * @returns {{ score: number, parts: Record<string, number> }}
 */
export function scoreEntry(entry, { lexical = 0, situation = {}, now = Date.now(), tuning = {} } = {}) {
  const weights = withDefaults(SCORE_WEIGHTS, tuning.weights)
  const layerWeights = withDefaults(LAYER_WEIGHTS, tuning.layerWeights)
  const halfLifeDays = withDefaults(HALF_LIFE_DAYS, tuning.halfLifeDays)
  const parts = {
    layer: layerWeights[entry.layer] ?? 0.5,
    recency: recencyWeight(entry.layer, entry.updatedAt ?? now, now, halfLifeDays),
    lexical,
    confidence: typeof entry.confidence === 'number' ? entry.confidence : 0.5,
    pinned: entry.pinned ? 1 : 0,
    topic: topicMatch(entry, situation),
  }
  let score = 0
  for (const [key, weight] of Object.entries(weights)) score += weight * (parts[key] ?? 0)
  return { score: Number(score.toFixed(4)), parts }
}

/**
 * Run recall.
 * @param {object} input
 * @param {Array} input.entries - candidate entries with `id`, `layer`, `topic`, `text`, `confidence`, `updatedAt`, `pinned`, `tokens`
 * @param {object} input.index - BM25 index built from the same entries
 * @param {object} input.situation - `{ text, files, wsKey }`
 * @param {object} input.options
 *   `maxTokens` is the char budget from `textCost`; the name is kept for config
 *   compatibility, but the unit is characters, not tokens.
 * @param {number} [input.options.maxItems] - most entries one block may carry
 * @param {number} [input.options.maxTokens] - character budget for one block
 * @param {number} [input.options.minScore] - weighted-score floor, applied after relevance
 * @param {number} [input.options.minLexical] - relevance floor: BM25 score (0..1) an entry
 *   needs on its own before it counts as a hit at all
 * @param {number} [input.options.minTopic] - relevance floor for a topic overlap alone
 * @param {boolean} [input.options.requireTopicMatch] - when set, topic wording must also
 *   appear in the situation even if lexical coverage is high
 * @param {object} [input.options.layers] - per-layer off switches
 * @param {Set} [input.options.excludeIds] - entries kept out (recently injected)
 * @param {number} [input.now]
 * @returns {{ chosen: Array, dropped: Array, budgetUsed: number, candidates: number }}
 */
export function recall(input) {
  const {
    entries, index, situation = {}, now = Date.now(),
    options = {},
  } = input
  const {
    maxItems = 5, maxTokens = 600,
    minLexical, minTopic, requireTopicMatch,
    minScore = RECALL_RANKING.minScore,
    layers = {}, excludeIds = new Set(),
    tuning = {},
  } = options
  const gates = withDefaults(RECALL_GATES, {
    minLexical: minLexical ?? tuning.minLexical,
    minTopic: minTopic ?? tuning.minTopic,
    requireTopicMatch: requireTopicMatch ?? tuning.requireTopicMatch,
  })

  const lexical = search(index, [situation.text ?? '', ...(situation.files ?? [])].join(' '))
  const scored = []
  const dropped = []
  // Lifecycle gate. Only `active` entries are recalled: a dormant fact has decayed, an
  // archived one has been retained out, and a superseded one was replaced by a newer
  // conclusion. `memory_search` still finds them (a search asks, recall decides), so the
  // gate is about what gets pushed into context without being asked for.
  const recallable = options.recallableStates ?? new Set(['active'])
  // The store merges identical facts by normalized text, so this is a belt-and-
  // braces guard for callers that assemble entries themselves (tools, tests).
  const seenFacts = new Map()
  for (const entry of entries) {
    if (layers[entry.layer] === false) continue
    if (excludeIds.has(entry.id)) continue
    const state = entry.lifecycle?.state ?? 'active'
    if (!recallable.has(state)) {
      dropped.push({ id: entry.id, reason: `lifecycle:${state}`, score: 0 })
      continue
    }
    const lex = lexical.get(entry.id)
    const { score, parts } = scoreEntry(entry, { lexical: lex?.score ?? 0, situation, now, tuning })
    // Two separate decisions, because they answer two different questions:
    //   `hit` says "this entry is about what the user is doing right now";
    //   `score` says "among the hits, how strong is it".
    // Thresholding the weighted sum alone injected every recent note, since layer,
    // recency and confidence already clear a low floor without any query overlap.
    const lexicalHit = (lex?.score ?? 0) >= gates.minLexical && (lex?.matched?.length ?? 0) > 0
    const topicHit = parts.topic > 0 && parts.topic >= gates.minTopic
    const pinned = entry.pinned === true
    const hit = (lexicalHit || topicHit || pinned) && (!gates.requireTopicMatch || topicHit || pinned)
    if (!hit) {
      dropped.push({
        id: entry.id,
        reason: lexicalHit || topicHit ? 'topic-required' : 'no-relevance',
        score,
        lexical: lex?.score ?? 0,
        topic: parts.topic,
      })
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
    const cost = candidate.entry.tokens ?? textCost(candidate.entry.text)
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
