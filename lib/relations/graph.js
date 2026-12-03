/**
 * Relation graph: weighted factual links and topic communities
 * (docs/RELATION-DISCOVERY.md §5).
 *
 * Why weights instead of "shared key → edge → connected components": that
 * transitive closure collapsed the whole real store into a single community
 * (223 of 223 facts). Edges here are scored, sparse, and then communities are
 * found on the resulting graph, which keeps 100 unrelated memories apart instead
 * of gluing them together through one common word.
 *
 * Everything is deterministic: same facts in, same graph out. Labels may come
 * from a model later, but membership never does.
 */
import { anchorKeys, allKeys, buildDf, keyTerm, keyWeight } from './keys.js'

/** Defaults validated against the real store; see the design doc. */
export const GRAPH_DEFAULTS = {
  /** Max share of facts a key may appear in before it is ignored. */
  maxDfRatio: 0.2,
  /** Pairs below this normalized overlap never become edges. */
  minEdgeScore: 0.15,
  /** A link needs at least this many shared anchor keys. */
  minSharedKeys: 2,
  /** Inverted buckets larger than this are skipped: one key cannot assert a topic. */
  maxBucket: 30,
  /** Facts below this community size stay isolated rather than forming a topic. */
  minCommunitySize: 3,
  /** Label propagation ceiling. */
  maxRounds: 20,
  /** Edge weight contributed by a single shared phrase fragment. */
  gramWeight: 0.25,
}

/**
 * Build the fact graph and its communities.
 *
 * @param {Array<{ id: string, text: string, keys: { strong: string[], terms: string[], grams: string[] } }>} facts
 * @param {object} [options] - overrides for GRAPH_DEFAULTS
 * @returns {{
 *   df: Map<string, number>,
 *   weights: Map<string, number>,
 *   edges: Array<{ source: string, target: string, score: number, shared: number, via: string[] }>,
 *   communities: Array<{ id: string, members: string[], label: string[], size: number }>,
 *   byFact: Map<string, string>,
 *   stats: object,
 * }}
 */
export function buildGraph(facts, options = {}) {
  const config = { ...GRAPH_DEFAULTS, ...options }
  const list = (facts ?? []).filter((fact) => fact && typeof fact.id === 'string')
  const total = list.length
  if (total === 0) {
    return {
      df: new Map(), weights: new Map(), edges: [], communities: [],
      byFact: new Map(),
      stats: { facts: 0, edges: 0, communities: 0, covered: 0, isolated: 0, avgDegree: 0, keys: 0, gatedKeys: 0, skippedBuckets: 0 },
    }
  }

  const index = new Map(list.map((fact, position) => [fact.id, position]))
  const keysPerFact = list.map((fact) => fact.keys ?? { strong: [], terms: [], grams: [] })

  // --- document frequency and key weights ------------------------------------
  const df = buildDf(keysPerFact.map(anchorKeys))
  const weights = new Map()
  for (const key of df.keys()) weights.set(key, keyWeight(key, df, total, config.maxDfRatio))

  // --- candidate pairs from inverted buckets ---------------------------------
  const buckets = new Map()
  for (let position = 0; position < keysPerFact.length; position += 1) {
    for (const key of new Set(anchorKeys(keysPerFact[position]))) {
      if ((weights.get(key) ?? 0) <= 0) continue
      const bucket = buckets.get(key) ?? []
      bucket.push(position)
      buckets.set(key, bucket)
    }
  }

  const pairShared = new Map()
  const pairVia = new Map()
  let skippedBuckets = 0
  for (const [key, bucket] of buckets) {
    if (bucket.length < 2) continue
    if (bucket.length > config.maxBucket) {
      skippedBuckets += 1
      continue
    }
    for (let a = 0; a < bucket.length; a += 1) {
      for (let b = a + 1; b < bucket.length; b += 1) {
        const pairKey = `${bucket[a]}:${bucket[b]}`
        pairShared.set(pairKey, (pairShared.get(pairKey) ?? 0) + 1)
        const via = pairVia.get(pairKey) ?? []
        via.push(key)
        pairVia.set(pairKey, via)
      }
    }
  }

  // --- score pairs ------------------------------------------------------------
  // Phrase fragments act as a bonus on a pair that already shares real anchors.
  const gramIndex = new Map()
  for (let position = 0; position < keysPerFact.length; position += 1) {
    for (const gram of keysPerFact[position].grams ?? []) {
      const bucket = gramIndex.get(gram) ?? []
      bucket.push(position)
      gramIndex.set(gram, bucket)
    }
  }
  const gramShared = new Map()
  for (const [, bucket] of gramIndex) {
    if (bucket.length < 2 || bucket.length > config.maxBucket) continue
    for (let a = 0; a < bucket.length; a += 1) {
      for (let b = a + 1; b < bucket.length; b += 1) {
        const pairKey = `${bucket[a]}:${bucket[b]}`
        gramShared.set(pairKey, (gramShared.get(pairKey) ?? 0) + 1)
      }
    }
  }

  const edges = []
  for (const [pairKey, shared] of pairShared) {
    if (shared < config.minSharedKeys) continue
    const [ai, bi] = pairKey.split(':').map(Number)
    const sizeA = new Set(anchorKeys(keysPerFact[ai])).size
    const sizeB = new Set(anchorKeys(keysPerFact[bi])).size
    const denominator = Math.max(sizeA, sizeB, 1)
    const bonus = Math.min(0.5, (gramShared.get(pairKey) ?? 0) * config.gramWeight) / denominator
    const score = shared / denominator + bonus
    if (score < config.minEdgeScore) continue
    edges.push({
      source: list[ai].id,
      target: list[bi].id,
      score: Number(score.toFixed(4)),
      shared,
      via: pairVia.get(pairKey) ?? [],
    })
  }

  // --- label propagation ------------------------------------------------------
  const adjacency = new Map(list.map((fact) => [fact.id, []]))
  for (const edge of edges) {
    adjacency.get(edge.source).push({ node: edge.target, weight: edge.score })
    adjacency.get(edge.target).push({ node: edge.source, weight: edge.score })
  }

  const label = new Map(list.map((fact) => [fact.id, fact.id]))
  for (let round = 0; round < config.maxRounds; round += 1) {
    let changed = 0
    // Visiting in id order keeps the result independent of Map iteration order.
    for (const fact of list) {
      const neighbours = adjacency.get(fact.id)
      if (!neighbours || neighbours.length === 0) continue
      const votes = new Map()
      for (const { node, weight } of neighbours) {
        const current = label.get(node) ?? node
        votes.set(current, (votes.get(current) ?? 0) + weight)
      }
      let best = label.get(fact.id)
      let bestWeight = votes.get(best) ?? 0
      for (const [candidate, weight] of votes) {
        if (weight > bestWeight || (weight === bestWeight && String(candidate) < String(best))) {
          best = candidate
          bestWeight = weight
        }
      }
      if (best !== label.get(fact.id)) {
        label.set(fact.id, best)
        changed += 1
      }
    }
    if (changed === 0) break
  }

  // --- communities ------------------------------------------------------------
  const grouped = new Map()
  for (const fact of list) {
    const root = label.get(fact.id)
    const members = grouped.get(root) ?? []
    members.push(fact.id)
    grouped.set(root, members)
  }

  const byFact = new Map()
  const communities = []
  for (const [root, members] of grouped) {
    if (members.length < config.minCommunitySize) continue
    const id = `topic_${String(root).replace(/[^\w-]/g, '').slice(-8)}`
    const positions = members.map((member) => index.get(member))
    const label2 = communityLabel(positions, keysPerFact, weights)
    for (const member of members) byFact.set(member, id)
    communities.push({ id, members, label: label2, size: members.length })
  }
  communities.sort((a, b) => b.size - a.size || a.id.localeCompare(b.id))

  return {
    df,
    weights,
    edges,
    communities,
    byFact,
    stats: {
      facts: total,
      edges: edges.length,
      communities: communities.length,
      covered: byFact.size,
      isolated: total - byFact.size,
      avgDegree: Number(((edges.length * 2) / total).toFixed(2)),
      // Diagnostics for "the graph came out empty": an empty graph is a legitimate
      // result, but it must be explainable, not just surprising.
      keys: df.size,
      gatedKeys: [...weights.values()].filter((weight) => weight <= 0).length,
      skippedBuckets: skippedBuckets,
    },
  }
}

/**
 * Name a community from the keys its members share.
 *
 * A key must appear in at least 40% of members to describe the topic at all;
 * among those, higher share times higher idf ranks first. Descriptor keys
 * (identifiers) beat generic terms when both explain the same share.
 *
 * Keys shared by a very large share of ALL facts describe the corpus, not this
 * community: "词句" appearing in the biggest cluster says nothing specific, so
 * such keys are penalised rather than dropped (the df gate below already removes
 * the extreme cases).
 */
export function communityLabel(positions, keysPerFact, weights, limit = 3) {
  if (positions.length === 0) return []
  const present = new Map()
  for (const position of positions) {
    // Labels may use every key, including generic terms. When a community's only
    // shared vocabulary is generic ("文件"), the honest label is that generic term
    // rather than a misleading specific one invented from three members.
    for (const key of new Set(allKeys(keysPerFact[position]))) {
      present.set(key, (present.get(key) ?? 0) + 1)
    }
  }
  const threshold = positions.length * 0.4
  return [...present]
    .filter(([, count]) => count >= threshold)
    .map(([key, count]) => ({
      key,
      term: keyTerm(key),
      // Identifiers are more specific than a shared generic term. A key with a
      // zero weight is below the discriminative gate but still names something,
      // so it gets a small floor rather than being discarded outright.
      score: (count / positions.length)
        * Math.max(weights.get(key) ?? 0, 0.1)
        * (key.startsWith('file:') || key.startsWith('cmd:') || key.startsWith('cfg:') || key.startsWith('sym:') ? 1.15 : 1)
        * (key.startsWith('term:') ? 0.85 : 1)
        * (key.startsWith('gram:') ? 0.4 : 1),
    }))
    .sort((a, b) => b.score - a.score || a.key.localeCompare(b.key))
    // Drop near-duplicate labels that share a substring ("文件" inside "文件路径").
    .reduce((out, entry) => {
      if (out.length >= limit) return out
      if (out.some((chosen) => chosen.term.includes(entry.term) || entry.term.includes(chosen.term))) return out
      out.push(entry)
      return out
    }, [])
    .map((entry) => entry.term)
}

/** Facts directly linked to one fact, strongest first. */
export function relatedFacts(graph, factId, limit = 8) {
  return graph.edges
    .filter((edge) => edge.source === factId || edge.target === factId)
    .map((edge) => ({
      id: edge.source === factId ? edge.target : edge.source,
      score: edge.score,
      shared: edge.shared,
      via: edge.via,
    }))
    .sort((a, b) => b.score - a.score || a.id.localeCompare(b.id))
    .slice(0, limit)
}

/**
 * Communities connected to a given one, by weight of crossing edges.
 * The community itself is never listed: only edges leaving it count.
 */
export function relatedCommunities(graph, communityId) {
  const counts = new Map()
  for (const edge of graph.edges) {
    const from = graph.byFact.get(edge.source)
    const to = graph.byFact.get(edge.target)
    if (!from || !to || from === to) continue
    if (from !== communityId && to !== communityId) continue
    const other = from === communityId ? to : from
    if (!counts.has(other)) counts.set(other, { id: other, edges: 0, score: 0 })
    const entry = counts.get(other)
    entry.edges += 1
    entry.score = Number((entry.score + edge.score).toFixed(4))
  }
  return [...counts.values()].sort((a, b) => b.score - a.score || a.id.localeCompare(b.id))
}

export { allKeys }
