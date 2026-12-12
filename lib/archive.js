/**
 * Per-entry automatic archival for the journal layers.
 *
 * `hygiene.*` archives a whole expired *file*; this module retires single *facts* that
 * have gone untouched for `archive.autoRetainDays`. The difference matters: a daily
 * journal keeps being written to, so a file rarely expires, while one stale fact inside
 * it can live forever and keep costing recall budget.
 *
 * Archiving here never deletes. The fact's raw lines are cut from their files and
 * recorded in `_meta/journal-archive/<id>.json`; an append-only `index.jsonl` lists
 * what was archived, which is what the store reads to label the fact `archived`.
 * `/memory restore <id>` puts the lines back and clears the record.
 *
 * Protection is enforced here, not by the caller: `planAutoArchive` refuses every fact
 * that is a rule, pinned, an explicit write, or carries `protection: manual|system`.
 */
import { mkdir, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { appendJsonl, ensureLayout, LAYOUT, readJsonSafe, writeJsonAtomic } from './paths.js'
import { planAutoArchive } from './lifecycle.js'
import { extractFactLines, restoreTrashRecord } from './trash.js'

/** Absolute path of one per-fact archive record. */
export function archiveRecordPath(globalRoot, id) {
  return join(globalRoot, LAYOUT.archivedJournal, `${id}.json`)
}

/**
 * Read the archive index, one id per line.
 * @returns {Promise<Map<string, object>>}
 */
export async function readArchiveIndex(globalRoot) {
  let raw = ''
  try {
    raw = await readFile(join(globalRoot, LAYOUT.archivedJournal, 'index.jsonl'), 'utf8')
  } catch {
    return new Map()
  }
  const records = new Map()
  for (const line of raw.split('\n')) {
    if (line.trim() === '') continue
    try {
      const record = JSON.parse(line)
      if (record?.id && record.removed !== true) records.set(record.id, record)
      else if (record?.id) records.delete(record.id)
    } catch {
      // One corrupt line hides one fact's label, never the whole pass.
    }
  }
  return records
}

/**
 * Archive the facts one workspace's automatic pass is allowed to retire.
 *
 * The caller passes the store snapshot, so the plan runs against exactly the entries
 * the user currently sees, including their resolved lifecycle state.
 *
 * @param {object} options
 * @param {{global: string, project?: string|null}} options.roots
 * @param {Array} options.entries - `store.entries`
 * @param {Map} [options.states] - `store.states`
 * @param {number} [options.retainDays] - `archive.autoRetainDays`; 0 disables
 * @param {number} [options.now]
 * @returns {Promise<Array<{id: string, layer: string, ageDays: number, files: number}>>}
 */
export async function archiveStaleFacts({ roots, entries, states = new Map(), retainDays = 0, now = Date.now() }) {
  if (!roots?.global) return []
  const plan = planAutoArchive(entries, { states, now, retainDays })
  if (plan.length === 0) return []
  await ensureLayout(roots.global)
  await mkdir(join(roots.global, LAYOUT.archivedJournal), { recursive: true })
  const archived = []
  for (const item of plan) {
    const entry = entries.find((candidate) => candidate.id === item.id)
    const paths = [...new Set((entry?.occurrences ?? []).map((origin) => origin.path).filter(Boolean))]
    // Only cut lines from files this process would read back; a fact whose evidence is
    // only in a note or rule file must not be archived at all (planAutoArchive already
    // restricts to journal layers, so this is a second guard, not the main one).
    const changed = await extractFactLines(paths, entry?.text ?? item.text)
    if (changed.length === 0) continue
    const record = {
      id: item.id,
      layer: item.layer,
      text: entry?.text ?? item.text,
      ageDays: item.ageDays,
      archivedAt: new Date(now).toISOString(),
      files: changed,
    }
    await writeJsonAtomic(archiveRecordPath(roots.global, item.id), record)
    await appendJsonl(join(roots.global, LAYOUT.archivedJournal, 'index.jsonl'), {
      id: item.id,
      layer: item.layer,
      ageDays: item.ageDays,
      ts: record.archivedAt,
    })
    archived.push({ id: item.id, layer: item.layer, ageDays: item.ageDays, files: changed.length })
  }
  return archived
}

/** Read one archive record; null when the fact was never archived. */
export async function readArchiveRecord(globalRoot, id) {
  return readJsonSafe(archiveRecordPath(globalRoot, id), null)
}

/**
 * Take one fact out of the archive and put its lines back.
 * @returns {Promise<{restored: boolean, files: number}>}
 */
export async function restoreArchivedFact(globalRoot, id) {
  const record = await readArchiveRecord(globalRoot, id)
  if (!record) return { restored: false, files: 0 }
  // The record carries `{ files: [{ path, lines }] }` exactly like a trash record does,
  // so the proven restore path is reused rather than reimplemented here.
  const result = await restoreTrashRecord(record)
  await appendJsonl(join(globalRoot, LAYOUT.archivedJournal, 'index.jsonl'), {
    id,
    removed: true,
    ts: new Date().toISOString(),
  })
  await rm(archiveRecordPath(globalRoot, id), { force: true })
  return { restored: true, files: result?.files?.length ?? 0 }
}
