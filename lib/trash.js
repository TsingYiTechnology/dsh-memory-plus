/**
 * Trash for forgotten facts (docs/DETAIL.md, `/memory forget` / `/memory restore`).
 *
 * Forgetting used to write a tombstone and leave the line in place: recall stopped seeing
 * it, but the text stayed in the file. This module owns the move to `_meta/trash/<id>.json`
 * and the way back. The record keeps the exact source lines, so restore re-appends what
 * was removed instead of inventing a new fact.
 */
import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import { LAYOUT, readJsonSafe, readTextSafe, writeJsonAtomic, writeTextAtomic } from './paths.js'
import { makeLegacyFactId, normalizeFact } from './entries.js'

/** Absolute path of one trash record. The entry id is the filename. */
export function trashPath(root, id) {
  return join(root, LAYOUT.trash, `${id}.json`)
}

/** Compare one raw line with a fact: ignore the bullet and the evidence comment. */
function lineFact(line) {
  return normalizeFact(
    String(line ?? '')
      .replace(/<!--[\s\S]*?-->/g, '')
      .replace(/^\s*[-*]\s+/, '')
      .trim(),
  )
}

/**
 * Remove every source line that renders one fact, and keep the raw lines for restore.
 *
 * @param {Iterable<string>} paths - files the entry was observed in
 * @param {string} text - the fact's text
 * @returns {Promise<Array<{path: string, lines: string[]}>>} files that changed
 */
export async function extractFactLines(paths, text) {
  const wanted = normalizeFact(text)
  const changed = []
  const seen = new Set()
  for (const path of paths ?? []) {
    if (typeof path !== 'string' || path === '' || seen.has(path)) continue
    seen.add(path)
    const content = await readTextSafe(path, null)
    if (content === null) continue
    const kept = []
    const removed = []
    for (const line of content.split(/\r?\n/)) {
      if (line.trim() !== '' && lineFact(line) === wanted) removed.push(line)
      else kept.push(line)
    }
    if (removed.length === 0) continue
    await writeTextAtomic(path, kept.join('\n'))
    changed.push({ path, lines: removed })
  }
  return changed
}

/** Persist one trash record; a second forget of the same id replaces it. */
export async function writeTrashRecord(root, record) {
  await writeJsonAtomic(trashPath(root, record.id), record)
  return record
}

/** Read one record; null when missing or malformed. */
export async function readTrashRecord(root, id) {
  return readJsonSafe(trashPath(root, id), null)
}

/** Drop one record after a successful restore. */
export async function removeTrashRecord(root, id) {
  await rm(trashPath(root, id), { force: true })
}

/**
 * Put the recorded lines back where they came from.
 *
 * The same fact may have appeared in several files; each line is appended once and never
 * duplicated. A file that no longer exists is recreated with the remembered lines, which
 * the journal and bullet parsers both read.
 *
 * @param {object} record - a trash record written by `/memory forget`
 * @returns {Promise<{files: string[], lines: number}>}
 */
export async function restoreTrashRecord(record) {
  const wanted = normalizeFact(record?.text ?? '')
  const files = []
  let lines = 0
  for (const file of record?.files ?? []) {
    if (typeof file?.path !== 'string' || !Array.isArray(file.lines) || file.lines.length === 0) continue
    const existing = (await readTextSafe(file.path, '')) ?? ''
    const present = new Set(existing.split(/\r?\n/).filter((line) => line.trim() !== '').map(lineFact))
    const missing = file.lines.filter((line) => !present.has(lineFact(line)))
    if (missing.length === 0) continue
    const base = existing === '' ? '' : `${existing.replace(/\s*$/, '')}\n`
    await writeTextAtomic(file.path, `${base}${missing.join('\n')}\n`)
    files.push(file.path)
    lines += missing.length
  }
  return { files, lines }
}

/**
 * Remove tombstones that would keep the restored fact hidden.
 *
 * New tombstones use the entry id; old ones use the per-file legacy id. Both are cleared
 * for every file the record remembers, so a restore works against either shape.
 */
export async function clearTombstones(root, record) {
  const path = join(root, LAYOUT.meta, 'forgotten.jsonl')
  const raw = (await readTextSafe(path, '')) ?? ''
  if (raw.trim() === '') return 0
  const ids = new Set([record?.id].filter(Boolean))
  for (const file of record?.files ?? []) {
    if (typeof file?.path === 'string') ids.add(makeLegacyFactId(file.path, record.text ?? ''))
  }
  let removed = 0
  const kept = []
  for (const line of raw.split(/\r?\n/)) {
    if (line.trim() === '') continue
    try {
      const parsed = JSON.parse(line)
      if (parsed?.id && ids.has(parsed.id)) {
        removed += 1
        continue
      }
    } catch {
      // A malformed tombstone line stays; it hides nothing and must not be lost.
    }
    kept.push(line)
  }
  if (removed > 0) await writeTextAtomic(path, kept.length > 0 ? `${kept.join('\n')}\n` : '')
  return removed
}
