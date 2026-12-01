/**
 * The store: reads both roots into one flat, scoreable entry list and writes new
 * facts back into the right layer.
 *
 * Reads are cached per roots-pair and invalidated by (mtime, size), so two open
 * workspaces each keep their own cache entry and can never overwrite each other.
 */
import { readdir, stat } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { appendJournalFacts, formatDocument, makeEntryId, parseDocument, parseJournal } from './entries.js'
import { buildIndex } from './indexer.js'
import { estimateTokens } from './recall.js'
import { LAYOUT, appendJsonl, ensureLayout, readTextSafe, writeTextAtomic } from './paths.js'

const DAY_MS = 86_400_000
/** Journal files older than this are ignored for auto-recall (still searchable). */
const HOT_DAYS = 14
/** Weekly files considered "hot" for auto-recall. */
const HOT_WEEKS = 4

/** Short stable id for one fact: path + text, so reloading (and moving a line) keeps identity. */
function factId(path, text) {
  return makeEntryId(`${path}#${text}`)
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
  constructor(logger = undefined) {
    this.logger = logger
    /** Cache key -> { signature, entries, index, loadedAt } */
    this.cache = new Map()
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
    for (const file of await recentFiles(join(roots.global, LAYOUT.daily), HOT_DAYS)) files.push(file)
    for (const file of await recentFiles(join(roots.global, LAYOUT.weekly), HOT_WEEKS)) files.push(file)
    if (roots.project) {
      await push(join(roots.project, LAYOUT.rulesProject))
      let notes = []
      try {
        notes = (await readdir(join(roots.project, LAYOUT.notes))).filter((name) => name.endsWith('.md'))
      } catch {
        notes = []
      }
      for (const name of notes.sort()) files.push(join(roots.project, LAYOUT.notes, name))
      for (const file of await recentFiles(join(roots.project, LAYOUT.daily), HOT_DAYS)) files.push(file)
      for (const file of await recentFiles(join(roots.project, LAYOUT.weekly), HOT_WEEKS)) files.push(file)
    }
    return files
  }

  /**
   * Load the whole store for one roots pair, reusing parsed entries while the
   * signature is unchanged.
   * @returns {Promise<{ entries: Array, index: object, byId: Map, counts: Record<string, number> }>}
   */
  async load(roots, now = Date.now()) {
    const key = `${roots.global}::${roots.project ?? ''}`
    const signature = await this.signature(roots)
    const cached = this.cache.get(key)
    if (cached && cached.signature === signature) return cached.value

    const entries = []
    const push = (entry) => entries.push(entry)

    const readFacts = async (path, layer, { scope, topic }) => {
      const text = await readTextSafe(path, null)
      if (text === null) return
      const info = await statSafe(path)
      const updatedAt = info?.mtimeMs ?? now
      splitRuleText(text).forEach((fact, index) => {
        push({
          id: factId(path, fact),
          layer,
          scope,
          topic,
          text: fact,
          confidence: layer.endsWith('rule') ? 0.95 : 0.8,
          support: 1,
          updatedAt,
          pinned: false,
          source: 'file',
          path,
          tokens: estimateTokens(fact),
        })
      })
    }

    const readJournal = async (path, layer, { scope }) => {
      const text = await readTextSafe(path, null)
      if (text === null) return
      const info = await statSafe(path)
      const updatedAt = info?.mtimeMs ?? now
      const parsed = parseJournal(text)
      parsed.facts.forEach((fact, index) => {
        push({
          id: factId(path, fact.text),
          layer,
          scope,
          topic: fact.heading ?? undefined,
          text: fact.text,
          confidence: typeof fact.evidence?.confidence === 'number' ? fact.evidence.confidence : 0.5,
          support: typeof fact.evidence?.support === 'number' ? fact.evidence.support : 1,
          updatedAt,
          pinned: false,
          source: 'journal',
          sessionId: fact.evidence?.sessionId,
          turn: fact.evidence?.turn,
          path,
          tokens: estimateTokens(fact.text),
        })
      })
    }

    await readFacts(join(roots.global, LAYOUT.rulesUser), 'user-rule', { scope: 'global', topic: '用户偏好' })
    for (const file of await recentFiles(join(roots.global, LAYOUT.daily), HOT_DAYS)) {
      await readJournal(file, 'daily', { scope: 'global' })
    }
    for (const file of await recentFiles(join(roots.global, LAYOUT.weekly), HOT_WEEKS)) {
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
        splitRuleText(body).forEach((fact, index) => {
          push({
            id: factId(path, fact),
            docId: typeof data.id === 'string' ? data.id : undefined,
            layer: 'project-note',
            scope: roots.wsKey,
            topic: typeof data.topic === 'string' ? data.topic : name.replace(/\.md$/, ''),
            text: fact,
            confidence: typeof data.confidence === 'number' ? data.confidence : 0.7,
            support: typeof data.support === 'number' ? data.support : 1,
            updatedAt,
            pinned: data.pinned === true,
            source: typeof data.source === 'string' ? data.source : 'file',
            path,
            tokens: estimateTokens(fact),
          })
        })
      }
      for (const file of await recentFiles(join(roots.project, LAYOUT.daily), HOT_DAYS)) {
        await readJournal(file, 'daily', { scope: roots.wsKey })
      }
      for (const file of await recentFiles(join(roots.project, LAYOUT.weekly), HOT_WEEKS)) {
        await readJournal(file, 'weekly', { scope: roots.wsKey })
      }
    }

    const counts = {}
    // Tombstones keep deletion auditable: the fact stays in its journal line, but
    // recall and search never see it again.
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
    const visible = forgotten.size > 0 ? entries.filter((entry) => !forgotten.has(entry.id)) : entries
    for (const entry of visible) counts[entry.layer] = (counts[entry.layer] ?? 0) + 1
    const value = {
      entries: visible,
      index: buildIndex(visible),
      byId: new Map(visible.map((e) => [e.id, e])),
      counts,
      forgotten: forgotten.size,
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
   * @returns {Promise<{ path: string, added: string[], duplicates: string[] }>}
   */
  async appendJournal(roots, { scope = 'project', facts, heading, evidence, now = new Date() }) {
    const base = scope === 'global' || !roots.project ? roots.global : roots.project
    await ensureLayout(base)
    const day = now.toISOString().slice(0, 10)
    const path = join(base, LAYOUT.daily, `${day}.md`)
    const existing = (await readTextSafe(path, '')) ?? ''
    const result = appendJournalFacts(existing, { heading, facts, date: day })
    if (result.added.length > 0) await writeTextAtomic(path, result.text)
    this.invalidate(roots)
    return { path, added: result.added, duplicates: result.duplicates }
  }

  /** Write or replace one project note document. */
  async writeNote(roots, { topic, facts, confidence = 0.7, source = 'manual' }) {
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
