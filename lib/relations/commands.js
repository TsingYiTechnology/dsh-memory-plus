/**
 * Human commands for relation discovery (docs/RELATION-DISCOVERY.md §9.2).
 * `/memory topics`, `/memory graph`, `/memory related <id>`.
 */

function clip(text, limit = 100) {
  const value = String(text ?? '')
  return value.length <= limit ? value : `${value.slice(0, limit)}…`
}

function labelOf(labels) {
  return Array.isArray(labels) && labels.length > 0 ? labels.join(' · ') : '(未命名)'
}

/**
 * Handle a relation subcommand. Returns null when the verb is not ours, so the
 * main `/memory` dispatcher can fall through to its own verbs.
 * @param {string} command
 * @param {string[]} rest
 * @param {object} engine
 * @param {object} agent
 */
export async function handleRelationCommand(command, rest, engine, agent) {
  const service = engine.relations
  if (!service) {
    if (['topics', 'graph', 'related'].includes(command)) {
      return { kind: 'error', text: '关系发现已在设置中关闭（relations.enabled = false）。' }
    }
    return null
  }
  const roots = engine.rootsFor(agent)

  if (command === 'topics') {
    const topics = await service.topics(roots)
    if (topics.length === 0) {
      // An empty graph is a valid result, but the reason must be visible: the
      // usual cause is that every key is too common to connect anything.
      const built = await service.factGraph(roots)
      const stats = built.graph.stats
      const reason = stats.facts < 3
        ? `记忆数量太少（${stats.facts} 条），至少需要 3 条才可能形成主题`
        : `记忆之间共享的具体锚点不够：${stats.keys} 个键中有 ${stats.gatedKeys} 个因出现过于普遍而被忽略（阈值 20%）`
      return { kind: 'success', text: `还没有形成主题。${reason}。` }
    }
    const lines = [`${topics.length} 个主题`]
    for (const topic of topics) {
      lines.push(`${topic.id}  ${labelOf(topic.label)}  ${topic.size} 条`)
      const neighbours = topic.related.slice(0, 3).map((entry) => entry.id).join(', ')
      if (neighbours) lines.push(`    关联: ${neighbours}`)
    }
    return { kind: 'success', text: lines.join('\n') }
  }

  if (command === 'related') {
    const id = rest[0]
    if (!id) return { kind: 'error', text: '用法: /memory related <记忆 id>' }
    const result = await service.relatedTo(roots, id, 10)
    if (!result) return { kind: 'error', text: `没有记忆 "${id}"。` }
    const lines = [`${result.fact.id}  ${clip(result.fact.text)}`]
    if (result.related.length === 0) lines.push('  没有相关记忆')
    for (const link of result.related) {
      lines.push(`  ← ${link.id}  ${link.score.toFixed(2)}  经由 ${link.via.slice(0, 3).join(', ')}`)
      lines.push(`     ${clip(link.text)}`)
    }
    return { kind: 'success', text: lines.join('\n') }
  }

  if (command === 'graph') {
    const graph = await service.workspaces(roots, rest[0] === 'refresh')
    if (graph.workspaces.length === 0) {
      return { kind: 'success', text: '还没有登记任何工作区：在某个项目里跑过会话后会自动登记。' }
    }
    const names = new Map(graph.workspaces.map((workspace) => [workspace.wsKey, workspace.name]))
    const lines = [`${graph.workspaces.length} 个工作区`]
    for (const workspace of graph.workspaces) {
      lines.push(`  ${workspace.name} (${workspace.wsKey}) · ${workspace.factCount} 条记忆`)
    }
    if (graph.relations.length === 0) {
      lines.push('工作区之间暂无关系')
    } else {
      lines.push('关系:')
      for (const relation of graph.relations.slice(0, 20)) {
        const from = names.get(relation.source) ?? relation.source
        const to = names.get(relation.target) ?? relation.target
        lines.push(`  ${from} --${relation.kind}(${relation.weight})--> ${to}`)
        if (relation.evidence.length > 0) lines.push(`      证据: ${clip(relation.evidence.join(', '), 100)}`)
      }
    }
    return { kind: 'success', text: lines.join('\n') }
  }

  return null
}

/** True when a verb belongs to this module. */
export function isRelationCommand(command) {
  return ['topics', 'graph', 'related'].includes(command)
}
