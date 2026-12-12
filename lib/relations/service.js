/**
 * Relation service: the single place that turns the store's facts into a fact
 * graph and a workspace graph, and caches the result until the store changes
 * (docs/RELATION-DISCOVERY.md §5, §6).
 *
 * Tools and commands read through this service, so the graph is built once per
 * store generation rather than per call. Rebuild is incremental in effect, not in
 * code: the store already caches parsed entries by file signature, so a rebuild
 * only re-runs extraction over the same in-memory facts.
 */
import { buildTermDict, extractKeys } from './keys.js'
import { buildGraph, relatedCommunities, relatedFacts } from './graph.js'
import { buildWorkspaceGraph, loadWorkspaceGraph, noteWorkspace, saveWorkspaceGraph } from './workspaces.js'
import { findConflictCandidates } from '../supersedes.js'

/** How long a built graph is reused before the store signature is re-checked. */
const CACHE_TTL_MS = 30_000

export class RelationService {
  /**
   * @param {object} engine - the memory engine (store, roots, config)
   */
  constructor(engine) {
    this.engine = engine
    this.logger = engine.logger ?? console
    /** `${global}::${project}` -> { builtAt, graph, facts } */
    this.cache = new Map()
  }

  /** Term dictionary, extended by user config. */
  #termDict() {
    const extra = this.engine.config?.relations?.termDict
    return buildTermDict(Array.isArray(extra) ? extra : [])
  }

  /** True when the feature is on. */
  enabled() {
    return this.engine.config?.relations?.enabled !== false
  }

  /**
   * Build (or reuse) the fact graph for one roots pair.
   * @param {object} roots - resolved roots
   * @param {boolean} [force] - ignore the cache
   */
  async factGraph(roots, force = false) {
    const key = `${roots.global}::${roots.project ?? ''}`
    const cached = this.cache.get(key)
    if (!force && cached && Date.now() - cached.builtAt < CACHE_TTL_MS) return cached.value

    const store = await this.engine.store.load(roots)
    const dict = this.#termDict()
    const facts = store.entries.map((entry) => ({
      id: entry.id,
      text: entry.text,
      keys: extractKeys(entry.text, dict),
      layer: entry.layer,
      topic: entry.topic,
      support: entry.support,
    }))

    const options = this.engine.config?.relations ?? {}
    const graph = buildGraph(facts, {
      ...(typeof options.maxDfRatio === 'number' ? { maxDfRatio: options.maxDfRatio } : {}),
      ...(typeof options.minEdgeScore === 'number' ? { minEdgeScore: options.minEdgeScore } : {}),
      ...(typeof options.minSharedKeys === 'number' ? { minSharedKeys: options.minSharedKeys } : {}),
      ...(typeof options.maxBucket === 'number' ? { maxBucket: options.maxBucket } : {}),
      ...(typeof options.minCommunitySize === 'number' ? { minCommunitySize: options.minCommunitySize } : {}),
      ...(typeof options.gramWeight === 'number' ? { gramWeight: options.gramWeight } : {}),
      ...(typeof options.maxGramBonus === 'number' ? { maxGramBonus: options.maxGramBonus } : {}),
      ...(typeof options.labelSupportRatio === 'number' ? { labelSupportRatio: options.labelSupportRatio } : {}),
      ...(typeof options.labelWeightFloor === 'number' ? { labelWeightFloor: options.labelWeightFloor } : {}),
      ...(typeof options.labelIdentifierBoost === 'number' ? { labelIdentifierBoost: options.labelIdentifierBoost } : {}),
      ...(typeof options.labelTermWeight === 'number' ? { labelTermWeight: options.labelTermWeight } : {}),
      ...(typeof options.labelGramWeight === 'number' ? { labelGramWeight: options.labelGramWeight } : {}),
      ...(typeof options.maxRounds === 'number' ? { maxRounds: options.maxRounds } : {}),
    })

    const value = {
      graph,
      facts,
      byId: new Map(facts.map((fact) => [fact.id, fact])),
      entries: store.byId,
    }
    this.cache.set(key, { builtAt: Date.now(), value })
    return value
  }

  /** Drop cached graphs, e.g. after a write. */
  invalidate() {
    this.cache.clear()
  }

  /**
   * Facts related to one memory, with the keys that justify each link.
   * @returns {Promise<null | { fact: object, related: Array, conflicts: Array }>}
   */
  async relatedTo(roots, factId, limit = 8) {
    const built = await this.factGraph(roots)
    const fact = built.byId.get(factId)
    if (!fact) return null
    const related = relatedFacts(built.graph, factId, limit).map((link) => ({
      ...link,
      text: built.byId.get(link.id)?.text ?? '',
      layer: built.byId.get(link.id)?.layer,
      community: built.graph.byFact.get(link.id),
    }))
    // Conflict candidates for THIS fact: pairs where it is the proposed newer side and
    // the older side is still active. Previously a hard-coded `[]`, which made the
    // relation view promise something it never computed.
    const conflicts = findConflictCandidates([...built.entries.values()], { termDict: this.#termDict() })
      .filter((candidate) => candidate.newer === factId)
    return {
      fact: { id: fact.id, text: fact.text, layer: fact.layer, community: built.graph.byFact.get(fact.id) },
      related,
      conflicts,
    }
  }

  /** Topic list with member counts and neighbouring communities. */
  async topics(roots) {
    const built = await this.factGraph(roots)
    return built.graph.communities.map((community) => ({
      id: community.id,
      label: community.label,
      size: community.size,
      members: community.members,
      related: relatedCommunities(built.graph, community.id).slice(0, 5),
    }))
  }

  /** Topic detail: members with text, strongest first by support then recency. */
  async topicDetail(roots, topicId) {
    const built = await this.factGraph(roots)
    const community = built.graph.communities.find((entry) => entry.id === topicId)
    if (!community) return null
    return {
      ...community,
      facts: community.members.map((id) => ({
        id,
        text: built.byId.get(id)?.text ?? '',
        layer: built.byId.get(id)?.layer,
        support: built.byId.get(id)?.support ?? 1,
      })),
      related: relatedCommunities(built.graph, topicId).slice(0, 5),
    }
  }

  /**
   * Workspace graph for the global root, refreshed from disk.
   * @param {object} roots
   * @param {boolean} [refresh] - rebuild rather than read the snapshot
   */
  async workspaces(roots, refresh = false) {
    if (!refresh) {
      const cached = await loadWorkspaceGraph(roots.global)
      if (cached && Date.now() - cached.generatedAt < CACHE_TTL_MS) return cached
    }
    const dict = this.#termDict()
    const options = this.engine.config?.relations ?? {}
    // Each workspace's topic vocabulary comes from its own facts, built with the
    // same clustering the current workspace uses, so SHARES_TOPIC compares like
    // with like instead of comparing labels produced by different rules.
    const communityLabels = (texts) => {
      const facts = texts.map((text, index) => ({ id: `w${index}`, text, keys: extractKeys(text, dict) }))
      const graph = buildGraph(facts, {
        ...(typeof options.minEdgeScore === 'number' ? { minEdgeScore: options.minEdgeScore } : {}),
        ...(typeof options.minSharedKeys === 'number' ? { minSharedKeys: options.minSharedKeys } : {}),
      })
      const labels = new Set()
      for (const community of graph.communities) for (const label of community.label) labels.add(label)
      return [...labels]
    }
    const graph = await buildWorkspaceGraph(roots.global, {
      extractKeys: (text) => extractKeys(text, dict),
      termDict: dict,
      communityLabels,
    })
    await saveWorkspaceGraph(roots.global, graph).catch(() => {})
    return graph
  }

  /** Register the current workspace so other workspaces can be related to it. */
  async noteCurrent(roots) {
    if (!roots?.projectBase || roots.wsKey === 'global') return
    await noteWorkspace(roots.global, roots).catch((error) => {
      this.logger.warn?.(`memory-plus: could not register workspace: ${String(error)}`)
    })
  }
}
