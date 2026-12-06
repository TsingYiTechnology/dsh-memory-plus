/**
 * Skills: durable, cross-project how-to entries derived from repeated evidence.
 *
 * A skill is not a new store: it is another Markdown layer (`skills/<topic>.md`) with
 * `layer: skill` in its frontmatter. Promotion keeps the original journal facts, so the
 * evidence trail survives and a wrong promotion is reversible by deleting one file.
 *
 * The thresholds are the `skills.*` settings: support (independent sightings),
 * sessions (distinct sessions that stated it) and confidence. A fact with no session
 * evidence is never promoted: repetition inside one file must not count as experience.
 */
import { checkFact } from './gate.js'

/** Distinct sessions behind one entry's evidence trail. */
export function sessionCount(entry) {
  const sessions = new Set()
  for (const origin of entry?.occurrences ?? []) {
    if (typeof origin.sessionId === 'string' && origin.sessionId !== '') sessions.add(origin.sessionId)
  }
  return sessions.size
}

/**
 * Which entries meet the promotion bar right now.
 *
 * @param {Array} entries - a store snapshot
 * @param {object} [config] - `skills` settings
 * @param {object} [gate] - effective gate config
 * @returns {Array}
 */
export function promotionCandidates(entries, config = {}, gate = undefined) {
  const minSupport = Number(config.minSupport ?? 3)
  const minSessions = Number(config.minSessions ?? 2)
  const minConfidence = Number(config.minConfidence ?? 0.6)
  return (entries ?? []).filter((entry) => {
    // Rules already constrain behaviour; notes are project-scoped knowledge. Only raw
    // journal sightings are candidates, and a promoted fact has already become a skill.
    if (entry.layer !== 'daily' && entry.layer !== 'weekly') return false
    if ((entry.support ?? 1) < minSupport) return false
    if (sessionCount(entry) < minSessions) return false
    if ((entry.confidence ?? 0) < minConfidence) return false
    if (gate && !checkFact(entry.text, { gate }).ok) return false
    return true
  })
}

/** Group candidates by their journal topic so one file holds one coherent skill. */
export function groupByTopic(candidates) {
  const groups = new Map()
  for (const entry of candidates) {
    const topic = typeof entry.topic === 'string' && entry.topic.trim() !== '' ? entry.topic.trim() : '晋升技能'
    const list = groups.get(topic) ?? []
    list.push(entry)
    groups.set(topic, list)
  }
  return [...groups].map(([topic, entries]) => ({ topic, entries }))
}

/**
 * Promote every candidate into `skills/<topic>.md`. Originals are left untouched.
 *
 * @param {object} options
 * @param {import('./store.js').MemoryStore} options.store
 * @param {{global: string, project?: string|null}} options.roots
 * @param {object} [options.config] - `skills` settings
 * @param {object} [options.gate]
 * @returns {Promise<{promoted: Array, paths: string[]}>}
 */
export async function promoteSkills({ store, roots, config = {}, gate = undefined } = {}) {
  if (config?.promote === false) return { promoted: [], paths: [] }
  const snapshot = await store.load(roots)
  const candidates = promotionCandidates(snapshot.entries, config, gate)
  if (candidates.length === 0) return { promoted: [], paths: [] }

  const paths = []
  for (const group of groupByTopic(candidates)) {
    const result = await store.writeSkill(roots, {
      topic: group.topic,
      facts: group.entries.map((entry) => entry.text),
      confidence: Math.max(...group.entries.map((entry) => entry.confidence ?? 0)),
      source: 'promoted',
      provenance: 'llm-inferred',
      derivedFrom: group.entries.map((entry) => entry.id),
      support: Math.max(...group.entries.map((entry) => entry.support ?? 1)),
    })
    paths.push(result.path)
  }
  return { promoted: candidates, paths }
}
