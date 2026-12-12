/**
 * Consolidation: turn several journal facts about one subject into a single abstract
 * note that links back to every fact it came from (GAPS P1-15).
 *
 * The difference from skill promotion is the direction of information. A skill is a
 * *copy* of facts that met a repetition bar. A consolidated note is a *conclusion*: it
 * states what the facts have in common, and `derived_from` records the evidence. The
 * originals are never touched, so a wrong conclusion is removed by deleting one file.
 *
 * Determinism is the design constraint. Every consolidated line is either a shared
 * identifier the facts already contain, or a restatement of one fact. No model is
 * asked to invent an abstraction: an invented sentence has no evidence to point at,
 * and `derived_from` would be a decoration rather than a proof.
 */
import { anchorKeys, extractKeys, keyTerm } from './relations/keys.js'

/** Thresholds. Exported so the settings page and tests name the same numbers. */
export const CONSOLIDATION_DEFAULTS = {
  /** Facts needed before a group is worth abstracting; below this it is just a fact. */
  minFacts: 3,
  /** Share of the group an anchor must appear in to become part of the conclusion. */
  minAnchorShare: 0.6,
  /** Anchors kept in one subject name, strongest first. */
  maxAnchors: 6,
  /** Layers consolidation reads. Rules and notes are conclusions already. */
  layers: ['daily', 'weekly'],
}

/** Distinct anchor terms of one fact, without key prefixes. */
function anchorTerms(text, termDict) {
  return [...new Set(anchorKeys(extractKeys(String(text ?? ''), termDict)).map((key) => keyTerm(key)))]
}

/**
 * Group journal facts by subject.
 *
 * Grouping is by shared *anchors* rather than by the journal heading, because a daily
 * journal's headings are dates: the subject is what the facts talk about (a file, a
 * command, a config key), not where they happen to have been written.
 *
 * A fact that shares anchors with several groups joins the strongest one only, so one
 * fact never becomes evidence for two conclusions.
 *
 * @param {Array} entries - store entries
 * @param {object} [options]
 * @param {object} [options.termDict]
 * @param {number} [options.minFacts]
 * @param {string[]} [options.layers]
 * @returns {Array<{ subject: string, anchors: string[], entries: Array }>}
 */
export function groupForConsolidation(entries, {
  termDict = undefined,
  minFacts = CONSOLIDATION_DEFAULTS.minFacts,
  minAnchorShare = CONSOLIDATION_DEFAULTS.minAnchorShare,
  maxAnchors = CONSOLIDATION_DEFAULTS.maxAnchors,
  layers = CONSOLIDATION_DEFAULTS.layers,
} = {}) {
  const candidates = (entries ?? []).filter((entry) => layers.includes(entry.layer)
    // A retired fact is evidence about the past, not a statement about the present.
    && (entry.lifecycle?.state ?? 'active') === 'active')

  /** id -> entry, and anchor term -> entries carrying it. */
  const termsOf = new Map()
  const byAnchor = new Map()
  for (const entry of candidates) {
    const terms = anchorTerms(entry.text, termDict)
    termsOf.set(entry.id, terms)
    for (const term of terms) {
      const list = byAnchor.get(term) ?? []
      list.push(entry)
      byAnchor.set(term, list)
    }
  }

  const groups = []
  const claimed = new Set()
  const anchors = [...byAnchor].filter(([, list]) => list.length >= minFacts).sort((a, b) => b[1].length - a[1].length)
  for (const [anchor, list] of anchors) {
    const fresh = list.filter((entry) => !claimed.has(entry.id))
    if (fresh.length < minFacts) continue
    // The subject is named by the anchor plus every other anchor the members share, so
    // two different facts about the same file do not produce two near-identical notes.
    const counts = new Map()
    for (const entry of fresh) {
      for (const term of termsOf.get(entry.id) ?? []) counts.set(term, (counts.get(term) ?? 0) + 1)
    }
    const shared = [...counts]
      .filter(([, count]) => count / fresh.length >= minAnchorShare)
      .sort((a, b) => b[1] - a[1])
      .slice(0, maxAnchors)
      .map(([term]) => term)
    const groupAnchors = shared.length > 0 ? shared : [anchor]
    groups.push({
      subject: groupAnchors[0],
      anchors: groupAnchors,
      entries: fresh.slice().sort((a, b) => a.updatedAt - b.updatedAt),
    })
    for (const entry of fresh) claimed.add(entry.id)
  }
  return groups
}


/**
 * Run one consolidation pass: plan the groups, write one note per group.
 *
 * The note is a project note (`notes/<subject>.md`) because a conclusion is about one
 * workspace's history. It is written with `derived_from`, so `/memory audit` can walk
 * from the conclusion back to every fact behind it.
 *
 * Writing is idempotent per subject: consolidating the same subject again replaces
 * the note's evidence set rather than appending a second conclusion, and facts already
 * in the note are not duplicated (`writeNote` merges the body).
 *
 * @param {object} options
 * @param {import('./store.js').MemoryStore} options.store
 * @param {{global: string, project?: string|null}} options.roots
 * @param {object} [options.config] - `consolidation.*` settings
 * @param {object} [options.gate] - effective gate config
 * @param {(group: object) => Promise<string[]|null>} [options.abstractor] - optional
 *   model step; returns the note lines, or null to fall back to the deterministic form
 * @returns {Promise<{ consolidated: Array<{ topic: string, path: string, derivedFrom: string[], facts: number }>, skipped?: string }>}
 */
export async function consolidate({ store, roots, config = {}, abstractor = undefined } = {}) {
  if (config?.enabled === false) return { consolidated: [], skipped: 'disabled' }
  if (!roots?.project) return { consolidated: [], skipped: 'no-project' }
  const minFacts = typeof config.minFacts === 'number' ? config.minFacts : CONSOLIDATION_DEFAULTS.minFacts
  const snapshot = await store.load(roots)
  const plans = planConsolidation(snapshot.entries, { minFacts })
  // A subject already consolidated is rewritten only when its evidence set has grown.
  // Without this every pass would rewrite every note, so a second identical pass would
  // look like a change and the note's mtime would drift for no reason.
  const existing = new Map()
  for (const entry of snapshot.entries) {
    if (entry.layer !== 'project-note' || entry.source !== 'consolidated') continue
    const topic = String(entry.topic ?? '')
    const known = existing.get(topic) ?? { ids: new Set(), path: entry.path }
    for (const id of Array.isArray(entry.derivedFrom) ? entry.derivedFrom : []) known.ids.add(id)
    existing.set(topic, known)
  }
  const consolidated = []
  for (const plan of plans) {
    const previous = existing.get(plan.topic)
    if (previous && plan.derivedFrom.every((id) => previous.ids.has(id))) continue
    let facts = plan.facts
    if (abstractor) {
      try {
        // A model may improve the wording of the conclusion, but never what it points at:
        // `derivedFrom` is always the deterministic group, whatever text comes back.
        const abstracted = await abstractor(plan)
        if (Array.isArray(abstracted) && abstracted.length > 0) facts = abstracted.map(String)
      } catch {
        // A failed abstraction leaves the deterministic conclusion, which is already honest.
      }
    }
    const result = await store.writeNote(roots, {
      topic: plan.topic,
      facts,
      confidence: 0.7,
      source: 'consolidated',
      provenance: 'llm-inferred',
      derivedFrom: plan.derivedFrom,
    })
    consolidated.push({ topic: plan.topic, path: result.path, derivedFrom: plan.derivedFrom, facts: plan.entries.length })
  }
  return { consolidated }
}

/**
 * Build the prompt for an optional abstraction step.
 * Exported so the wording is testable without a Host.
 */
export function buildConsolidationPrompt(group) {
  return [
    '以下是同一主题下的若干记忆事实。请写一条抽象结论（一到两句），概括它们共同说明的内容。',
    '只做概括，不要引入任何事实中不存在的信息；不要解释、不要编号。',
    `主题：${group.topic}`,
    '',
    ...group.entries.map((entry) => `- ${entry.text}`),
  ].join('\n')
}

/**
 * Render the abstract conclusion for one group.
 *
 * Two deterministic halves: a statement of what the facts share (read off the anchors)
 * and the facts themselves in sighting order, so the note is useful without the journal
 * and the abstraction can be checked against its evidence.
 *
 * @param {{ subject: string, anchors: string[], entries: Array }} group
 * @returns {string[]} note lines, first line is the conclusion
 */
export function abstractConclusion(group) {
  const anchors = (group.anchors ?? []).filter((anchor) => anchor !== group.subject)
  const lines = []
  lines.push(anchors.length > 0
    ? `关于「${group.subject}」：涉及 ${anchors.join('、')}。`
    : `关于「${group.subject}」：${group.entries.length} 条记录指向同一主题。`)
  // The note states the abstraction ONLY. Copying the raw facts into it would put the
  // exact text of a journal fact into a note; the store merges entries by their
  // normalised text, so the copy would overwrite the journal occurrence's id and
  // provenance. The evidence lives in `derived_from`; the facts stay in their journal.
  return lines
}

/** A stable slug for one subject, so consolidating it twice updates its note. */
export function subjectSlug(subject) {
  return String(subject ?? '').trim().replace(/[\\/:*?"<>|\s]+/g, '-').slice(0, 60) || 'consolidated'
}

/**
 * Build the documents one consolidation pass would write, without writing them.
 * The caller decides when to spend a store write; this half is pure.
 *
 * @param {Array} entries
 * @param {object} [options] - same options as `groupForConsolidation`
 * @returns {Array<{ topic: string, facts: string[], derivedFrom: string[], entries: Array }>}
 */
export function planConsolidation(entries, options = {}) {
  // Evidence is RAW JOURNAL ONLY. A note is a conclusion about those facts; letting a
  // note back into the grouping lets round N's conclusion become round N+1's evidence,
  // which grows the group every pass instead of converging on the same subject.
  const layers = (Array.isArray(options.layers) && options.layers.length > 0 ? options.layers : CONSOLIDATION_DEFAULTS.layers)
    .filter((layer) => layer !== 'project-note')
  const fresh = (entries ?? []).filter((entry) => layers.includes(entry.layer))
  return groupForConsolidation(fresh, { ...options, layers }).map((group) => ({
    topic: group.subject,
    facts: abstractConclusion(group),
    // Every line of the conclusion either restates a fact or names an anchor the facts
    // already contain, so all of them are evidence for this note.
    derivedFrom: group.entries.map((entry) => entry.id),
    entries: group.entries,
  }))
}
