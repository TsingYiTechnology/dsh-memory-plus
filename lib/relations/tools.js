/**
 * Model-facing relation tools (docs/RELATION-DISCOVERY.md §9.1).
 *
 * These answer "what else is like this" and "what have I worked on" from the same
 * deterministic graph the commands use, so the model never sees a relationship it
 * cannot trace back to the keys that created it.
 */
const TEXT_OUTPUT = {
  schema: {
    type: 'object',
    additionalProperties: false,
    properties: { text: { type: 'string' }, data: { type: 'object' } },
    required: ['text'],
  },
  render: (_args, value) => [{ type: 'text', text: String(value?.text ?? '') }],
}

function clip(text, limit = 160) {
  const value = String(text ?? '')
  return value.length <= limit ? value : `${value.slice(0, limit)}…`
}

/** Render a label list as `a · b · c`. */
function labelOf(labels) {
  return Array.isArray(labels) && labels.length > 0 ? labels.join(' · ') : '(unnamed)'
}

export function registerRelationTools(ctx, engine) {
  const service = engine.relations
  if (!service) return () => {}
  const disposers = []

  disposers.push(ctx.tools.register({
    name: 'memory_related',
    description:
      'Find memories related to one memory, with the files/symbols/terms that link them. '
      + 'Use it when a fact matters and you want the surrounding context it belongs to.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['id'],
      properties: {
        id: { type: 'string', description: 'Exact memory id, e.g. mem_1a2b3c4d.' },
        limit: { type: 'integer', minimum: 1, maximum: 20, description: 'Maximum links (default 8).' },
      },
    },
    output: TEXT_OUTPUT,
    async execute(args, exec) {
      const agent = exec.agent
      if (!agent) return { text: 'memory_related requires a calling agent.' }
      const roots = engine.rootsFor(agent)
      const result = await service.relatedTo(roots, String(args?.id ?? ''), Math.min(Number(args?.limit) || 8, 20))
      if (!result) return { text: `No memory "${args?.id}".` }
      const lines = [`${result.fact.id} [${result.fact.layer}] ${clip(result.fact.text, 120)}`]
      if (result.fact.community) lines.push(`topic: ${result.fact.community}`)
      if (result.related.length === 0) {
        lines.push('no related memories')
      } else {
        lines.push(`related (${result.related.length}):`)
        for (const link of result.related) {
          lines.push(`  [${link.id}] ${link.score.toFixed(2)} via ${link.via.slice(0, 3).join(', ')}`)
          lines.push(`    ${clip(link.text, 100)}`)
        }
      }
      return { text: lines.join('\n'), data: { id: result.fact.id, related: result.related.map((link) => link.id) } }
    },
  }))

  disposers.push(ctx.tools.register({
    name: 'memory_topics',
    description:
      'List the topics formed by related memories, with the terms that name each topic. '
      + 'Pass a topic id to see its memories.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        topic: { type: 'string', description: 'Topic id from a previous listing, e.g. topic_1a2b3c4d.' },
        limit: { type: 'integer', minimum: 1, maximum: 50, description: 'Maximum topics (default 20).' },
      },
    },
    output: TEXT_OUTPUT,
    async execute(args, exec) {
      const agent = exec.agent
      if (!agent) return { text: 'memory_topics requires a calling agent.' }
      const roots = engine.rootsFor(agent)
      if (args?.topic) {
        const detail = await service.topicDetail(roots, String(args.topic))
        if (!detail) return { text: `No topic "${args.topic}".` }
        const lines = [`${detail.id}  ${labelOf(detail.label)}  (${detail.size} memories)`]
        for (const fact of detail.facts.slice(0, 15)) lines.push(`  [${fact.id}] ${clip(fact.text, 100)}`)
        if (detail.related.length > 0) {
          lines.push('connected topics:')
          for (const entry of detail.related) lines.push(`  ${entry.id} (${entry.edges} links)`)
        }
        return { text: lines.join('\n'), data: { id: detail.id, size: detail.size } }
      }
      const topics = await service.topics(roots)
      if (topics.length === 0) {
        const built = await service.factGraph(roots)
        const stats = built.graph.stats
        const reason = stats.facts < 3
          ? `only ${stats.facts} memories; at least 3 are needed to form a topic`
          : `${stats.keys} keys, ${stats.gatedKeys} ignored for being too common`
        return { text: `No topics yet (${reason}). Memories do not share enough distinct anchors.` }
      }
      const ranked = topics.slice(0, Math.min(Number(args?.limit) || 20, 50))
      return {
        text: [
          `${topics.length} topics`,
          ...ranked.map((topic) => `${topic.id}  ${labelOf(topic.label)}  ${topic.size} memories`),
        ].join('\n'),
        data: { count: topics.length, ids: ranked.map((topic) => topic.id) },
      }
    },
  }))

  disposers.push(ctx.tools.register({
    name: 'memory_workspaces',
    description:
      'List known workspaces (projects) and how they relate: shared stack, shared topics, '
      + 'sibling directories, or one depending on the other.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        refresh: { type: 'boolean', description: 'Rebuild from disk instead of using the cached graph.' },
      },
    },
    output: TEXT_OUTPUT,
    async execute(args, exec) {
      const agent = exec.agent
      if (!agent) return { text: 'memory_workspaces requires a calling agent.' }
      const roots = engine.rootsFor(agent)
      const graph = await service.workspaces(roots, args?.refresh === true)
      if (graph.workspaces.length === 0) {
        return { text: 'No workspaces registered yet. One is recorded the first time a session runs in a project.' }
      }
      const nameOf = new Map(graph.workspaces.map((workspace) => [workspace.wsKey, workspace.name]))
      const lines = [`${graph.workspaces.length} workspaces`]
      for (const workspace of graph.workspaces) {
        lines.push(`  ${workspace.name} (${workspace.wsKey}) · ${workspace.factCount} memories`)
      }
      if (graph.relations.length > 0) {
        lines.push('relations:')
        for (const relation of graph.relations.slice(0, 20)) {
          const from = nameOf.get(relation.source) ?? relation.source
          const to = nameOf.get(relation.target) ?? relation.target
          lines.push(`  ${from} -[${relation.kind} ${relation.weight}]-> ${to}`)
          if (relation.evidence.length > 0) lines.push(`    via ${clip(relation.evidence.join(', '), 120)}`)
        }
      }
      return {
        text: lines.join('\n'),
        data: { workspaces: graph.workspaces.map((workspace) => workspace.wsKey), relations: graph.relations.length },
      }
    },
  }))

  return () => {
    for (const dispose of disposers) {
      try {
        dispose?.()
      } catch {
        // Registration already left its context.
      }
    }
  }
}
