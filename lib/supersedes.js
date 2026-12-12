/**
 * Supersession and conflict candidates (docs/ARCHITECTURE.md §5, GAPS P1-14).
 *
 * Two memories can disagree without either being wrong at the time it was written:
 * "pytest 带 -x" today and "pytest 不带 -x" last month. Recall must not inject both
 * as if both held. This module handles both halves:
 *
 *   - **Supersession is declared, never guessed.** A link is a record in
 *     `_meta/supersedes.jsonl`: `{ newer: mem_a, older: mem_b, reason }`. The store
 *     reads the index and resolves `older` to `superseded`, so the replaced fact
 *     stops being injected while search still finds it.
 *   - **Conflicts are proposed, never acted on.** Two active facts of the same layer
 *     are candidates when they share concrete anchors and one carries revision
 *     language ("不再", "actually", "instead", ...). A candidate is a question for
 *     the user, so it is reported by `memory_conflicts` and `/memory conflicts` and
 *     has no effect until someone declares the direction.
 */
import { join } from 'node:path'
import { appendJsonl, ensureLayout, LAYOUT } from './paths.js'
import { tokenize } from './tokenize.js'
import { anchorKeys, extractKeys, keyTerm } from './relations/keys.js'

/** Revision language: the newer statement is clearly rewriting an older one. */
const REVISION = /(不再|改为|现在用|从今以后|以前|原先|之前是|已经换成|修正|纠正|废弃|取代|actually|no longer|instead of|used to|switched to|replaced|deprecated|we now)/i

/**
 * Parse a supersedes file.
 *
 * Append-only; the last record for a pair wins, and a record with `removed: true`
 * withdraws the link. A newer fact may supersede several older ones, and an older
 * fact may be superseded by more than one newer one (two independent conclusions
 * both replacing a stale rule).
 *
 * @param {string} text
 * @returns {Map<string, { newer: string, older: string, reason?: string, ts?: string }>}
 *   keyed by `newer>older`
 */
export function parseSupersedes(text) {
  const links = new Map()
  for (const line of String(text ?? '').split('\n')) {
    if (line.trim() === '') continue
    let record
    try {
      record = JSON.parse(line)
    } catch {
      continue
    }
    if (!record || typeof record.newer !== 'string' || typeof record.older !== 'string') continue
    if (record.newer === record.older) continue
    const key = `${record.newer}>${record.older}`
    if (record.removed === true) {
      links.delete(key)
      continue
    }
    links.set(key, {
      newer: record.newer,
      older: record.older,
      ...(typeof record.reason === 'string' && record.reason !== '' ? { reason: record.reason } : {}),
      ...(typeof record.ts === 'string' ? { ts: record.ts } : {}),
    })
  }
  return links
}

/**
 * Invert supersedes links into `older -> [newer...]`, the shape the store and
 * `lifecycleOf` consume.
 * @param {Map} links - output of `parseSupersedes`
 * @returns {Map<string, string[]>}
 */
export function supersededByMap(links) {
  const map = new Map()
  for (const link of links.values()) {
    const list = map.get(link.older) ?? []
    if (!list.includes(link.newer)) list.push(link.newer)
    map.set(link.older, list)
  }
  return map
}

/** Does this text read as a revision of something earlier? */
export function hasRevisionLanguage(text) {
  return REVISION.test(String(text ?? ''))
}

/** Anchors two facts may conflict over: shared identifier or concrete term keys. */
function sharedAnchors(a, b) {
  const left = new Set(anchorKeys(a).map((key) => keyTerm(key)))
  const shared = []
  for (const term of new Set(anchorKeys(b).map((key) => keyTerm(key)))) {
    if (left.has(term)) shared.push(term)
  }
  return shared
}

/**
 * Propose conflict candidates among active facts.
 *
 * Deliberately narrow. A candidate needs ALL of:
 *   - both entries `active` (a dormant, archived or already-superseded fact is not
 *     competing for context);
 *   - the same layer (a rule and a journal note disagreeing is a rule question, not
 *     two memories disagreeing);
 *   - at least `minSharedAnchors` shared concrete anchors, so the pair is about the
 *     same thing;
 *   - revision language in at least one of them, so there is a stated direction of
 *     change to offer.
 *
 * The newer fact is proposed as the winner, but that is a suggestion: nothing is
 * written until `memory_supersede` or `/memory supersede` is called.
 *
 * @param {Array} entries - store entries with `{ id, layer, text, updatedAt, lifecycle }`
 * @param {object} [options]
 * @param {object} [options.termDict] - key dictionaries from `buildTermDict`
 * @param {number} [options.minSharedAnchors=2]
 * @param {number} [options.limit=20]
 * @returns {Array<{ newer: string, older: string, layer: string, shared: string[], evidence: string, newerText: string, olderText: string }>}
 */
export function findConflictCandidates(entries, { termDict = undefined, minSharedAnchors = 2, limit = 20 } = {}) {
  const active = (entries ?? []).filter((entry) => (entry.lifecycle?.state ?? 'active') === 'active')
  // Key extraction is the expensive part; compute it once per entry.
  const keyed = active.map((entry) => ({
    entry,
    anchors: extractKeys(entry.text, termDict),
    revision: hasRevisionLanguage(entry.text),
    terms: new Set(tokenize(entry.text).filter((term) => term.length > 1)),
  }))

  const out = []
  for (let i = 0; i < keyed.length; i += 1) {
    for (let j = 0; j < keyed.length; j += 1) {
      if (i === j) continue
      const current = keyed[i]
      const other = keyed[j]
      // Each ordered pair is considered once: the newer entry is the candidate winner.
      const newer = current.entry.updatedAt >= other.entry.updatedAt ? current : other
      const older = newer === current ? other : current
      if (older !== current) continue
      if (newer.entry.layer !== older.entry.layer) continue
      if (!newer.revision && !older.revision) continue
      const shared = sharedAnchors(newer.anchors, older.anchors)
      if (shared.length < minSharedAnchors) continue
      out.push({
        newer: newer.entry.id,
        older: older.entry.id,
        layer: newer.entry.layer,
        shared: shared.slice(0, 4),
        evidence: newer.revision ? 'revision-language' : 'older-revision-language',
        newerText: newer.entry.text,
        olderText: older.entry.text,
      })
    }
  }
  out.sort((a, b) => b.shared.length - a.shared.length)
  return out.slice(0, limit)
}

/**
 * Record that `newer` replaces `older`.
 *
 * Append-only, like the state file: undoing a link appends `{ removed: true }` rather
 * than editing history, so "who replaced what, and why" stays auditable.
 *
 * @param {string} globalRoot
 * @param {object} link
 * @param {string} link.newer
 * @param {string} link.older
 * @param {string} [link.reason]
 * @param {object} [options]
 * @param {string} [options.by]
 */
export async function writeSupersede(globalRoot, { newer, older, reason = undefined }, { by = 'user' } = {}) {
  if (!newer || !older) throw new Error('a supersedes link needs both ids')
  if (newer === older) throw new Error('an entry cannot supersede itself')
  await ensureLayout(globalRoot)
  const record = { ts: new Date().toISOString(), newer, older, ...(reason ? { reason } : {}), by }
  await appendJsonl(join(globalRoot, LAYOUT.supersedes), record)
  return record
}

/** Withdraw a supersedes link. The older fact returns to active unless something else replaced it. */
export async function removeSupersede(globalRoot, { newer, older }, { by = 'user' } = {}) {
  await ensureLayout(globalRoot)
  const record = { ts: new Date().toISOString(), newer, older, removed: true, by }
  await appendJsonl(join(globalRoot, LAYOUT.supersedes), record)
  return record
}

/**
 * Render one candidate for a human: both texts, the shared anchors and the proposed
 * direction, so the decision needs no second lookup.
 */
export function formatConflict(candidate, { newerId = candidate.newer, olderId = candidate.older } = {}) {
  return [
    `${olderId} ← superseded by ${newerId} (共享: ${candidate.shared.join(', ')}, ${candidate.evidence})`,
    `  旧: ${candidate.olderText}`,
    `  新: ${candidate.newerText}`,
  ].join('\n')
}
