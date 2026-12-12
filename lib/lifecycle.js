/**
 * Memory lifecycle: which state an entry is in, and whether automatic maintenance
 * may touch it.
 *
 * The store is plain Markdown that anything on the machine can edit, so state is
 * resolved in two layers and the result is always explainable:
 *
 *   1. An explicit state file (`_meta/states.jsonl`) — written by `/memory state`,
 *      `/memory pin`, consolidation and the auto-archive pass.
 *   2. Facts derived from the store itself with no file at all: a fact that some
 *      other entry supersedes is `superseded`; a journal fact past its retention
 *      window is `archived`; a fact removed by `/memory forget` is `forgotten` and
 *      never reaches this module (the store filters it out first).
 *
 * Protection is a separate bit from state. `protection: `system`` marks facts the
 * user or a rule layer owns; `protection: manual` marks anything pinned or promoted
 * to a note/skill by an explicit write. Both are protected from every automatic
 * transition; only a human command may archive or forget them.
 */

/** Every state an entry may be in. `forgotten` is derived from tombstones, not stored here. */
export const LIFECYCLE_STATES = ['active', 'superseded', 'dormant', 'archived', 'forgotten']

/** States a caller may set explicitly. `forgotten` is `/memory forget`, not a state record. */
/**
 * States a caller may set explicitly. `active` is included on purpose: it is how a
 * retired fact comes back without deleting its archive record first.
 */
export const SETTABLE_STATES = ['active', 'dormant', 'archived']

/** Layers whose facts belong to the user or a rule file: always protected. */
const SYSTEM_LAYERS = new Set(['user-rule', 'project-rule'])

/** Layers an automatic retention pass may archive. Mirrors `lib/hygiene.js`. */
const ARCHIVABLE_LAYERS = new Set(['daily', 'weekly'])

export const PROTECTION = { none: 'none', manual: 'manual', system: 'system' }

/** Rank of a state for display: the first state in this order wins when merging records. */
const STATE_RANK = { archived: 5, dormant: 4, superseded: 3, active: 2 }

/**
 * Parse a state file.
 *
 * One JSON object per line, append-only. Later records win, so changing a state
 * never rewrites history: `/memory state <id> dormant` then `active` leaves both
 * lines and the last one decides. A corrupt line hides only itself.
 *
 * @param {string} text
 * @returns {Map<string, { state: string, protection: string, note?: string, ts?: string }>}
 */
export function parseStates(text) {
  const records = new Map()
  for (const line of String(text ?? '').split('\n')) {
    if (line.trim() === '') continue
    let record
    try {
      record = JSON.parse(line)
    } catch {
      continue
    }
    if (!record || typeof record.id !== 'string') continue
    const state = LIFECYCLE_STATES.includes(record.state) ? record.state : 'active'
    const protection = Object.values(PROTECTION).includes(record.protection) ? record.protection : PROTECTION.none
    records.set(record.id, {
      state,
      protection,
      ...(typeof record.note === 'string' && record.note !== '' ? { note: record.note } : {}),
      ...(typeof record.ts === 'string' ? { ts: record.ts } : {}),
    })
  }
  return records
}

/**
 * Whether automatic maintenance may change this entry at all.
 * @returns {{ protected: boolean, reason: string }}
 */
export function protectionOf(entry, record) {
  if (entry?.layer && SYSTEM_LAYERS.has(entry.layer)) return { protected: true, reason: 'rule-layer' }
  if (record?.protection === PROTECTION.system) return { protected: true, reason: 'protection=system' }
  if (record?.protection === PROTECTION.manual) return { protected: true, reason: 'protection=manual' }
  if (entry?.pinned === true) return { protected: true, reason: 'pinned' }
  if (entry?.source === 'tool') return { protected: true, reason: 'explicit-write' }
  return { protected: false, reason: '' }
}

/** Older journal facts may decay; notes and rules may not, however stale they look. */
export function isArchivable(entry) {
  return ARCHIVABLE_LAYERS.has(entry?.layer)
}

/**
 * Resolve one entry's lifecycle.
 *
 * @param {object} entry - a store entry
 * @param {object} [input]
 * @param {Map} [input.states] - output of `parseStates`
 * @param {Set<string>} [input.supersededBy] - ids of entries some other entry supersedes
 * @param {Set<string>} [input.archivedIds] - journal facts moved out by the retention pass
 * @param {number} [input.now]
 * @param {number} [input.dormantAfterDays] - active journal fact with no sighting for this long becomes dormant
 * @returns {{ state: string, protection: string, reasons: string[], supersededBy?: string[] }}
 */
export function lifecycleOf(entry, { states = new Map(), supersededBy, archivedIds, now = Date.now(), dormantAfterDays = 0 } = {}) {
  const record = states.get(entry?.id)
  const { protected: isProtected, reason } = protectionOf(entry, record)
  const protection = record?.protection !== undefined && record.protection !== PROTECTION.none ? record.protection : (isProtected ? PROTECTION.system : PROTECTION.none)
  const reasons = []
  if (reason !== '') reasons.push(reason)

  // An explicit record is the strongest signal, including `active`: writing `active` is
  // how `/memory state <id> active` puts a retired fact back without touching the
  // archive index, and the record is the more recent and more deliberate statement.
  // Only `active` may be overridden by derivation; every other state is final.
  if (record?.state) {
    if (record.state === 'archived') reasons.push('state=archived')
    if (record.state === 'dormant') reasons.push('state=dormant')
    if (record.state === 'active') {
      if (record.note) reasons.push('state=active')
      return { state: 'active', protection, reasons }
    }
    return { state: record.state, protection, reasons }
  }
  if (archivedIds?.has(entry?.id)) {
    reasons.push('retention')
    return { state: 'archived', protection, reasons }
  }
  const superseders = supersededBy?.get?.(entry?.id)
  if (superseders && superseders.length > 0) {
    reasons.push('superseded')
    return { state: 'superseded', protection, reasons, supersededBy: superseders }
  }
  if (dormantAfterDays > 0 && isArchivable(entry) && typeof entry?.updatedAt === 'number') {
    const age = Math.floor((now - entry.updatedAt) / 86_400_000)
    if (age >= dormantAfterDays) {
      reasons.push(`stale=${age}d`)
      return { state: 'dormant', protection, reasons }
    }
  }
  return { state: 'active', protection, reasons }
}

/**
 * Which entries an automatic pass is allowed to move.
 *
 * Automatic passes exist to archive and forget; they may never promote, restore or
 * un-supersede. The rules are:
 *   - a rule-layer fact, a pinned fact and an explicit write are always protected;
 *   - `protection: system|manual` protects anything;
 *   - only `active` entries may be archived; dormant ones are left alone so a
 *     decayed fact keeps its evidence instead of silently disappearing;
 *   - `archive.autoRetainDays` of 0 disables automatic archival entirely.
 *
 * @param {Array} entries
 * @param {object} [input]
 * @param {Map} [input.states]
 * @param {number} [input.now]
 * @param {number} [input.retainDays] - `archive.autoRetainDays`; 0 disables
 * @returns {Array<{ id: string, layer: string, ageDays: number, text: string }>}
 */
export function planAutoArchive(entries, { states = new Map(), now = Date.now(), retainDays = 0 } = {}) {
  if (!Number.isFinite(retainDays) || retainDays <= 0) return []
  const plan = []
  for (const entry of entries ?? []) {
    if (!isArchivable(entry)) continue
    const record = states.get(entry.id)
    const { protected: isProtected } = protectionOf(entry, record)
    if (isProtected) continue
    // Only active facts are candidates: an explicit dormant/archived state stands.
    if (record?.state && record.state !== 'active') continue
    if (typeof entry.updatedAt !== 'number') continue
    const ageDays = Math.floor((now - entry.updatedAt) / 86_400_000)
    if (ageDays < retainDays) continue
    plan.push({ id: entry.id, layer: entry.layer, ageDays, text: entry.text })
  }
  return plan
}

/**
 * Render the one-line lifecycle tag used in tool output and the panel, or null for
 * a plain active entry so the common case stays uncluttered.
 */
export function formatLifecycle(lifecycle) {
  if (!lifecycle) return null
  const parts = [lifecycle.state]
  if (lifecycle.protection !== PROTECTION.none) parts.push(`protected:${lifecycle.protection}`)
  if (lifecycle.reasons.length > 0) parts.push(lifecycle.reasons.join(','))
  if (lifecycle.state === 'active' && lifecycle.protection === PROTECTION.none) return null
  return parts.join(' ').trim()
}

/** Compare two lifecycle records: `a` wins when its state ranks higher. */
export function strongerState(a, b) {
  return (STATE_RANK[a] ?? 0) >= (STATE_RANK[b] ?? 0) ? a : b
}
