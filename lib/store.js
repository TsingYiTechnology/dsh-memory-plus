/**
 * The store: reads both roots into one flat, scoreable entry list and writes new
 * facts back into the right layer.
 *
 * Reads are cached per roots-pair and invalidated by (mtime, size), so two open
 * workspaces each keep their own cache entry and can never overwrite each other.
 */
import { readdir, stat } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { join, resolve } from 'node:path'
import { appendJournalFacts, formatDocument, makeEntryId, makeFactId, makeLegacyFactId, normalizeFact, parseDocument, parseJournal } from './entries.js'
import { buildIndex } from './indexer.js'
import { provenanceRank, scanSecrets } from './gate.js'
import { estimateTokens } from './recall.js'
import { lifecycleOf, parseStates } from './lifecycle.js'
import { LAYOUT, appendJsonl, ensureLayout, readTextSafe, writeTextAtomic } from './paths.js'
import { parseSupersedes, supersededByMap } from './supersedes.js'
import { STORE_HOT } from './tuning.js'

const DAY_MS = 86_400_000

/**
 * Collapse one fact seen in several places into a single entry.
 *
 * `occurrences` is the evidence trail: every file, session and turn that stated
 * the fact. `support` is derived from it rather than read from disk, because a
 * fact restated across days is exactly what consolidation and promotion need to
 * see, and the on-disk `support:` field is a per-file constant that cannot
 * express it.
 *
 * Confidence takes the strongest observation: an explicit user confirmation on
 * one day is not weakened by a hedged re-distillation on another.
 */
function mergeOccurrence(entry, occurrence) {
  if (!entry) {
    return { ...occurrence.entry, occurrences: [{ ...occurrence.origin }] }
  }
  // A fact repeated twice inside one file (`## a` and `## b` sections) is one
  // sighting from two headings, not two independent statements: counting it twice
  // would inflate support and fake the evidence a promotion needs.
  const key = occurrenceKey(occurrence.origin)
  const seen = entry.occurrences.find((origin) => occurrenceKey(origin) === key)
  if (!seen) {
    entry.occurrences.push({ ...occurrence.origin })
  } else if (typeof occurrence.origin.confidence === 'number' && occurrence.origin.confidence > (seen.confidence ?? 0)) {
    seen.confidence = occurrence.origin.confidence
    seen.sessionId = occurrence.origin.sessionId ?? seen.sessionId
    seen.turn = occurrence.origin.turn ?? seen.turn
    seen.service = occurrence.origin.service ?? seen.service
  }
  if (occurrence.entry.pinned) entry.pinned = true
  if (typeof occurrence.entry.confidence === 'number' && occurrence.entry.confidence > entry.confidence) {
    entry.confidence = occurrence.entry.confidence
  }
  if (occurrence.entry.updatedAt > entry.updatedAt) entry.updatedAt = occurrence.entry.updatedAt
  // The strongest source wins: a fact the user confirmed stays user-confirmed even
  // if a later inference restates it.
  if (provenanceRank(occurrence.entry.provenance) > provenanceRank(entry.provenance)) {
    entry.provenance = occurrence.entry.provenance
  }
  // A fact promoted to a more authoritative layer keeps that layer.
  if ((LAYER_TRUST[occurrence.entry.layer] ?? 0) > (LAYER_TRUST[entry.layer] ?? 0)) {
    entry.layer = occurrence.entry.layer
    entry.source = occurrence.entry.source
  }
  return entry
}

/**
 * Which layer wins when the same fact appears in more than one.
 * Rules outrank notes, notes outrank raw journal; this mirrors `LAYER_WEIGHTS`
 * but is kept local so the store has no dependency on the ranking module.
 */
const LAYER_TRUST = {
  'user-rule': 6,
  'project-rule': 5,
  'project-note': 4,
  skill: 3,
  weekly: 2,
  daily: 1,
}

/** Parse rules documents: bullets and plain paragraphs are facts. */
function splitRuleText(text) {
  const facts = []
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim()
    if (line === '' || line.startsWith('#') || line.startsWith('//')) continue
    const bullet = /^[-*]\s+(.+)$/.exec(line)
    const value = bullet ? bullet[1].trim() : line
    if (value !== '') facts.push(value)
  }
  return facts
}

function isoDate(time) {
  return new Date(time).toISOString()
}

/** Identity of one file, used to avoid counting the same file twice as evidence. */
function fileKey(path) {
  return path ? resolve(String(path)).replaceAll('\\', '/').toLowerCase() : ''
}

/** Identity of one sightings trail entry: the file it came from. */
function occurrenceKey(origin) {
  return fileKey(origin?.path)
}

/** Read the newest N file names of a directory, ignoring non-markdown. */
async function recentFiles(dir, limit) {
  let names
  try {
    names = await readdir(dir)
  } catch {
    return []
  }
  const markdown = names.filter((name) => name.endsWith('.md')).sort().reverse()
  return markdown.slice(0, limit).map((name) => join(dir, name))
}

/** Stat a path, returning null when it does not exist. */
async function statSafe(path) {
  try {
    return await stat(path)
  } catch {
    return null
  }
}

export class MemoryStore {
  /**
   * @param {object} [options]
   * @param {object} [options.logger]
   * @param {number} [options.hotDays] - daily journals considered for auto-recall
   * @param {number} [options.hotWeeks] - weekly journals considered for auto-recall
   */
  constructor({ logger = undefined, hotDays = STORE_HOT.dailyDays, hotWeeks = STORE_HOT.weeklyWeeks, credentialScan = true, dormantAfterDays = 0 } = {}) {
    this.logger = logger
    this.hotDays = hotDays
    this.hotWeeks = hotWeeks
    /** Age (days) after which an untouched journal fact reads as dormant; 0 = never. */
    this.dormantAfterDays = dormantAfterDays
    /**
     * Read-path credential filter. The write gate rejects secrets, but the store is
     * plain files anything on the machine can edit, and older entries or imports may
     * predate the gate. On by default; the hygiene setting can turn it off.
     */
    this.credentialScan = credentialScan !== false
    /** Cache key -> { signature, entries, index, loadedAt } */
    this.cache = new Map()
  }

  /** Apply a live setting change and drop caches so the next read reflects it. */
  setCredentialScan(enabled) {
    const next = enabled !== false
    if (next === this.credentialScan) return
    this.credentialScan = next
    this.cache.clear()
  }

  /** Signature of every file that contributes to the store; cheap change detection. */
  async signature(roots) {
    const parts = [roots.global, roots.project ?? '']
    const files = await this.#listFiles(roots)
    for (const file of files) {
      const info = await statSafe(file)
      parts.push(`${file}:${info?.mtimeMs ?? 0}:${info?.size ?? 0}`)
    }
    return createHash('sha1').update(parts.join('|')).digest('hex')
  }

  async #listFiles(roots) {
    const files = []
    const push = async (path) => {
      if (await statSafe(path)) files.push(path)
    }
    await push(join(roots.global, LAYOUT.rulesUser))
    await push(join(roots.global, LAYOUT.reminders))
    // Tombstones filter the entry list, so they belong to the change signature too;
    // otherwise a forgotten fact stays in the cached snapshot and keeps being recalled.
    await push(join(roots.global, LAYOUT.meta, 'forgotten.jsonl'))
    // Lifecycle records (and the retention archive) change what recall may see, so a
    // state edit must invalidate the cached snapshot just like a tombstone does.
    await push(join(roots.global, LAYOUT.states))
    await push(join(roots.global, LAYOUT.supersedes))
    await push(join(roots.global, LAYOUT.archivedJournal, 'index.jsonl'))
    for (const file of await recentFiles(join(roots.global, LAYOUT.daily), this.hotDays)) files.push(file)
    for (const file of await recentFiles(join(roots.global, LAYOUT.weekly), this.hotWeeks)) files.push(file)
    if (roots.project) {
      await push(join(roots.project, LAYOUT.rulesProject))
      let notes = []
      try {
        notes = (await readdir(join(roots.project, LAYOUT.notes))).filter((name) => name.endsWith('.md'))
      } catch {
        notes = []
      }
      for (const name of notes.sort()) files.push(join(roots.project, LAYOUT.notes, name))
      for (const file of await recentFiles(join(roots.project, LAYOUT.daily), this.hotDays)) files.push(file)
      for (const file of await recentFiles(join(roots.project, LAYOUT.weekly), this.hotWeeks)) files.push(file)
    }
    return files
  }

  /**
   * Load the whole store for one roots pair, reusing parsed entries while the
   * signature is unchanged.
   *
   * Every fact is keyed by its normalized text, not by the file holding it, so one
   * fact restated in several journals is one entry with several occurrences.
   * @returns {Promise<{ entries: Array, index: object, byId: Map, counts: Record<string, number> }>}
   */
  async load(roots, now = Date.now()) {
    const key = `${roots.global}::${roots.project ?? ''}`
    const signature = await this.signature(roots)
    const cached = this.cache.get(key)
    if (cached && cached.signature === signature) return cached.value

    const merged = new Map()
    /** Register one observation of a fact; identical facts collapse into one entry. */
    const observe = (entry, origin) => {
      const id = makeFactId(entry.text)
      const existing = merged.get(id)
      if (!existing) merged.set(id, mergeOccurrence(null, { entry: { ...entry, id }, origin }))
      else mergeOccurrence(existing, { entry, origin })
    }

    const readFacts = async (path, layer, { scope, topic }) => {
      const text = await readTextSafe(path, null)
      if (text === null) return
      const info = await statSafe(path)
      const updatedAt = info?.mtimeMs ?? now
      for (const fact of splitRuleText(text)) {
        observe({
          layer,
          scope,
          topic,
          text: fact,
          confidence: layer.endsWith('rule') ? 0.95 : 0.8,
          updatedAt,
          pinned: false,
          source: 'file',
          path,
          tokens: estimateTokens(fact),
        }, { path, at: updatedAt, confidence: layer.endsWith('rule') ? 0.95 : 0.8 })
      }
    }

    const readJournal = async (path, layer, { scope }) => {
      const text = await readTextSafe(path, null)
      if (text === null) return
      const info = await statSafe(path)
      const updatedAt = info?.mtimeMs ?? now
      for (const fact of parseJournal(text).facts) {
        const confidence = typeof fact.evidence?.confidence === 'number' ? fact.evidence.confidence : 0.5
        observe({
          layer,
          scope,
          topic: fact.heading ?? undefined,
          text: fact.text,
          confidence,
          updatedAt,
          pinned: false,
          source: 'journal',
          provenance: fact.evidence?.service,
          sessionId: fact.evidence?.sessionId,
          turn: fact.evidence?.turn,
          path,
          tokens: estimateTokens(fact.text),
        }, {
          path,
          at: updatedAt,
          confidence,
          sessionId: fact.evidence?.sessionId,
          turn: fact.evidence?.turn,
          service: fact.evidence?.service,
        })
      }
    }

    await readFacts(join(roots.global, LAYOUT.rulesUser), 'user-rule', { scope: 'global', topic: '用户偏好' })
    // Skills are global, durable how-to entries. They sit above the journals in trust,
    // so a promoted fact keeps the skill layer when the same text also remains in a daily.
    let skillFiles = []
    try {
      skillFiles = (await readdir(join(roots.global, LAYOUT.skills))).filter((name) => name.endsWith('.md'))
    } catch {
      skillFiles = []
    }
    for (const name of skillFiles.sort()) {
      const path = join(roots.global, LAYOUT.skills, name)
      const text = await readTextSafe(path, null)
      if (text === null) continue
      const info = await statSafe(path)
      const { data, body } = parseDocument(text)
      const updatedAt = Date.parse(data.updated ?? '') || info?.mtimeMs || now
      const confidence = typeof data.confidence === 'number' ? data.confidence : 0.8
      for (const fact of splitRuleText(body)) {
        observe({
          docId: typeof data.id === 'string' ? data.id : undefined,
          layer: 'skill',
          scope: 'global',
          topic: typeof data.topic === 'string' ? data.topic : name.replace(/\.md$/, ''),
          text: fact,
          confidence,
          updatedAt,
          pinned: data.pinned === true,
          source: typeof data.source === 'string' ? data.source : 'file',
          service: typeof data.provenance === 'string' ? data.provenance : undefined,
          path,
          tokens: estimateTokens(fact),
        }, {
          path,
          at: updatedAt,
          confidence,
          service: typeof data.provenance === 'string' ? data.provenance : undefined,
        })
      }
    }
    for (const file of await recentFiles(join(roots.global, LAYOUT.daily), this.hotDays)) {
      await readJournal(file, 'daily', { scope: 'global' })
    }
    for (const file of await recentFiles(join(roots.global, LAYOUT.weekly), this.hotWeeks)) {
      await readJournal(file, 'weekly', { scope: 'global' })
    }
    if (roots.project) {
      await readFacts(join(roots.project, LAYOUT.rulesProject), 'project-rule', { scope: roots.wsKey, topic: '项目规则' })
      let notes = []
      try {
        notes = (await readdir(join(roots.project, LAYOUT.notes))).filter((name) => name.endsWith('.md'))
      } catch {
        notes = []
      }
      for (const name of notes.sort()) {
        const path = join(roots.project, LAYOUT.notes, name)
        const text = await readTextSafe(path, null)
        if (text === null) continue
        const info = await statSafe(path)
        const { data, body } = parseDocument(text)
        const updatedAt = Date.parse(data.updated ?? '') || info?.mtimeMs || now
        const confidence = typeof data.confidence === 'number' ? data.confidence : 0.7
        for (const fact of splitRuleText(body)) {
          observe({
            docId: typeof data.id === 'string' ? data.id : undefined,
            layer: 'project-note',
            scope: roots.wsKey,
            topic: typeof data.topic === 'string' ? data.topic : name.replace(/\.md$/, ''),
            text: fact,
            confidence,
            updatedAt,
            pinned: data.pinned === true,
            source: typeof data.source === 'string' ? data.source : 'file',
            service: typeof data.provenance === 'string' ? data.provenance : undefined,
            // Provenance of the document, not of one line: without it a consolidated note
            // could not be traced back to the facts it summarises.
            derivedFrom: Array.isArray(data.derived_from) ? data.derived_from : undefined,
            supersedes: Array.isArray(data.supersedes) ? data.supersedes : undefined,
            path,
            tokens: estimateTokens(fact),
          }, {
            path,
            at: updatedAt,
            confidence,
            service: typeof data.provenance === 'string' ? data.provenance : undefined,
          })
        }
      }
      for (const file of await recentFiles(join(roots.project, LAYOUT.daily), this.hotDays)) {
        await readJournal(file, 'daily', { scope: roots.wsKey })
      }
      for (const file of await recentFiles(join(roots.project, LAYOUT.weekly), this.hotWeeks)) {
        await readJournal(file, 'weekly', { scope: roots.wsKey })
      }
    }

    // Support is the number of independent sightings, which is what makes a
    // repeated conclusion promotable. A single observation still reads as 1.
    const entries = []
    for (const entry of merged.values()) {
      entry.occurrences.sort((a, b) => a.at - b.at)
      entry.support = Math.max(1, entry.occurrences.length)
      // Keep the newest file as the display path; the full trail is in occurrences.
      const newest = entry.occurrences[entry.occurrences.length - 1]
      if (newest?.path) entry.path = newest.path
      entries.push(entry)
    }

    const counts = {}
    // Tombstones keep deletion auditable: the fact stays in its journal line, but
    // recall and search never see it again. Old tombstones were written against
    // the per-file id, so a fact is hidden when ANY of its ids is tombstoned.
    const forgottenRaw = (await readTextSafe(join(roots.global, LAYOUT.meta, 'forgotten.jsonl'), '')) ?? ''
    const forgotten = new Set()
    for (const line of forgottenRaw.split('\n')) {
      if (line.trim() === '') continue
      try {
        const record = JSON.parse(line)
        if (record?.id) forgotten.add(record.id)
      } catch {
        // A corrupt tombstone line must not hide the whole store.
      }
    }
    const isForgotten = (entry) =>
      forgotten.has(entry.id)
      || entry.occurrences.some((origin) => origin.path && forgotten.has(makeLegacyFactId(origin.path, entry.text)))
    const tombstoned = forgotten.size > 0 ? entries.filter((entry) => !isForgotten(entry)) : entries
    // The read-path credential filter runs after tombstones: a forgotten entry is
    // already invisible, and counting it twice would inflate the "blocked" number.
    let credentialBlocked = 0
    const visible = this.credentialScan
      ? tombstoned.filter((entry) => {
          if (scanSecrets(entry.text).length === 0) return true
          credentialBlocked += 1
          return false
        })
      : tombstoned
    for (const entry of visible) counts[entry.layer] = (counts[entry.layer] ?? 0) + 1

    // Lifecycle is resolved last, from three sources that may each be absent: the
    // append-only state file, the retention archive index, and `supersedes` links
    // declared by other entries. Every entry gets a state so no caller has to know
    // which of the three explains it.
    const states = parseStates((await readTextSafe(join(roots.global, LAYOUT.states), '')) ?? '')
    const archivedIds = new Set()
    const archivedRaw = (await readTextSafe(join(roots.global, LAYOUT.archivedJournal, 'index.jsonl'), '')) ?? ''
    for (const line of archivedRaw.split('\n')) {
      if (line.trim() === '') continue
      try {
        const record = JSON.parse(line)
        if (record?.id) archivedIds.add(record.id)
      } catch {
        // A corrupt archive line costs one entry its `archived` label, nothing more.
      }
    }
    // Declared links are the durable form: a record in `_meta/supersedes.jsonl` survives
    // the entry being edited or re-distilled. An entry that carries `supersedes: [...]`
    // in its own document (a note written by consolidation) contributes too.
    const declared = parseSupersedes((await readTextSafe(join(roots.global, LAYOUT.supersedes), '')) ?? '')
    const supersededBy = supersededByMap(declared)
    const supersedesOf = (entry) => (Array.isArray(entry.supersedes) ? entry.supersedes : [])
    for (const entry of visible) {
      for (const target of supersedesOf(entry)) {
        const list = supersededBy.get(target) ?? []
        if (!list.includes(entry.id)) list.push(entry.id)
        supersededBy.set(target, list)
      }
    }
    for (const entry of visible) {
      entry.lifecycle = lifecycleOf(entry, {
        states,
        supersededBy,
        archivedIds,
        dormantAfterDays: this.dormantAfterDays,
      })
    }
    const value = {
      entries: visible,
      index: buildIndex(visible),
      byId: new Map(visible.map((e) => [e.id, e])),
      counts,
      forgotten: forgotten.size,
      credentialBlocked,
      states,
      supersededBy,
      archivedIds,
    }
    this.cache.set(key, { signature, value })
    return value
  }

  /** Drop one cached roots pair (used after a write). */
  invalidate(roots) {
    this.cache.delete(`${roots.global}::${roots.project ?? ''}`)
  }

  /**
   * Append facts to the project (or global) journal for today.
   *
   * A fact that already exists on a different day, in a different file, or in a
   * note is not written again: it is the same memory restated. Re-distilling it
   * would duplicate the line, inflate the store, and split its evidence across
   * two ids. The caller sees it in `duplicates` and can treat it as support
   * instead of a new fact.
   *
   * @param {object} options
   * @param {Set<string>} [options.knownFactIds] - ids already present in the store, if the caller has them
   * @returns {Promise<{ path: string, added: string[], duplicates: string[] }>}
   */
  async appendJournal(roots, { scope = 'project', facts, heading, evidence, now = new Date(), knownFactIds = null }) {
    const base = scope === 'global' || !roots.project ? roots.global : roots.project
    await ensureLayout(base)
    const day = now.toISOString().slice(0, 10)
    const path = join(base, LAYOUT.daily, `${day}.md`)
    const existing = (await readTextSafe(path, '')) ?? ''

    // Facts already published anywhere in this workspace. Taken from the cached
    // store when available so the whole workspace is checked, not just this file.
    const known = knownFactIds ?? new Set((await this.load(roots)).entries.map((entry) => entry.id))
    const candidates = []
    const duplicates = []
    for (const fact of facts ?? []) {
      const text = String(fact?.text ?? '')
      if (text.trim() === '') continue
      if (known.has(makeFactId(text))) {
        duplicates.push(normalizeFact(text))
        continue
      }
      candidates.push(fact)
    }

    const result = appendJournalFacts(existing, { heading, facts: candidates, date: day })
    if (result.added.length > 0) await writeTextAtomic(path, result.text)
    this.invalidate(roots)
    return { path, added: result.added, duplicates: [...duplicates, ...result.duplicates] }
  }

  /** Write or replace one project note document. */
  async writeNote(roots, { topic, facts, confidence = 0.7, source = 'manual', provenance = undefined, derivedFrom = [], supersedes = [] }) {
    if (!roots.project) throw new Error('no project root available')
    await ensureLayout(roots.project)
    const slug = String(topic).trim().replace(/[\\/:*?"<>|\s]+/g, '-').slice(0, 60) || 'note'
    const path = join(roots.project, LAYOUT.notes, `${slug}.md`)
    const existing = await readTextSafe(path, null)
    const previous = existing ? parseDocument(existing) : { data: {}, body: '' }
    const previousFacts = splitRuleText(previous.body)
    const merged = [...new Set([...previousFacts, ...facts])]
    const now = new Date().toISOString()
    const text = formatDocument({
      data: {
        id: typeof previous.data.id === 'string' ? previous.data.id : makeEntryId(path),
        layer: 'project-note',
        scope: roots.wsKey,
        topic,
        created: typeof previous.data.created === 'string' ? previous.data.created : now,
        updated: now,
        source,
        confidence,
        support: Math.max(1, Number(previous.data.support) || 1),
        ...(provenance ? { provenance } : {}),
        // A re-consolidation replaces the evidence set rather than growing it: the note is
        // a statement about the facts as they are now, and stale links would claim proof
        // from facts that no longer say what the line says.
        ...(derivedFrom.length > 0 ? { derived_from: derivedFrom } : {}),
        ...(supersedes.length > 0 ? { supersedes } : {}),
        tags: [],
        pinned: previous.data.pinned === true,
        sensitive: false,
      },
      body: merged.map((fact) => `- ${fact}`).join('\n'),
    })
    await writeTextAtomic(path, text)
    this.invalidate(roots)
    return { path, facts: merged }
  }

  /** Write or replace one global skill document. */
  async writeSkill(roots, { topic, facts, confidence = 0.7, source = 'manual', provenance = undefined, derivedFrom = [], support = 1 }) {
    await ensureLayout(roots.global)
    const slug = String(topic).trim().replace(/[\\/:*?"<>|\s]+/g, '-').slice(0, 60) || 'skill'
    const path = join(roots.global, LAYOUT.skills, `${slug}.md`)
    const existing = await readTextSafe(path, null)
    const previous = existing ? parseDocument(existing) : { data: {}, body: '' }
    const previousFacts = splitRuleText(previous.body)
    const merged = [...new Set([...previousFacts, ...facts])]
    const now = new Date().toISOString()
    const text = formatDocument({
      data: {
        id: typeof previous.data.id === 'string' ? previous.data.id : makeEntryId(path),
        layer: 'skill',
        scope: 'global',
        topic,
        created: typeof previous.data.created === 'string' ? previous.data.created : now,
        updated: now,
        source,
        confidence,
        support: Math.max(Number(previous.data.support) || 1, support),
        ...(provenance ? { provenance } : {}),
        ...(derivedFrom.length > 0 ? { derived_from: derivedFrom } : {}),
        tags: [],
        pinned: previous.data.pinned === true,
        sensitive: false,
      },
      body: merged.map((fact) => `- ${fact}`).join('\n'),
    })
    await writeTextAtomic(path, text)
    this.invalidate(roots)
    return { path, facts: merged }
  }

  /** Append one structured audit record (activation / write / gate decision). */
  async audit(roots, kind, record) {
    const path = join(roots.global, LAYOUT.meta, `${kind}.jsonl`)
    await ensureLayout(roots.global)
    await appendJsonl(path, { ts: isoDate(Date.now()), ...record })
  }
}
