/**
 * Id migration (M3.5).
 *
 * Facts used to be identified by `hash(path#text)`, so one fact had as many ids as
 * the files it appeared in. Identities are now `hash(normalize(text))`. This tool
 * rewrites the references that embed the old ids so nothing is orphaned:
 *
 *   forgotten.jsonl   old id -> new fact id for every occurrence of that fact
 *   activation.jsonl  chosen/dropped ids rewritten to the current fact id
 *
 * It is read-only unless `--apply` is passed. Files are rewritten atomically, and a
 * timestamped backup of each rewritten file lands in `_meta/migrate-backup-<ts>/`.
 *
 * Run: node tools/migrate-ids.mjs [--apply] [--global <dir>] [--project <dir>]
 */
import { copyFile, readFile, readdir, mkdir, writeFile, rename } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { makeFactId, makeLegacyFactId, parseDocument, parseJournal } from '../lib/entries.js'

const args = process.argv.slice(2)
const APPLY = args.includes('--apply')
const argValue = (name, fallback) => {
  const index = args.indexOf(name)
  return index >= 0 && args[index + 1] ? args[index + 1] : fallback
}

const globalRoot = resolve(argValue('--global', join(homedir(), '.dsh-memory')))
const projectRoot = resolve(argValue('--project', join(process.cwd(), '.dsh-memory')))

const RULE_LAYER = new Set(['user.md', 'rules.md'])
const HOT_DAYS = 14
const HOT_WEEKS = 4

/** Every fact currently on disk, with the legacy id each occurrence carried. */
async function collectOccurrences(roots) {
  const out = []
  const splitBullets = (text) =>
    text
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line !== '' && !line.startsWith('#') && !line.startsWith('//'))
      .map((line) => line.replace(/^[-*]\s+/, '').trim())
      .filter(Boolean)

  const readJournalDir = async (dir) => {
    if (!existsSync(dir)) return
    const names = (await readdir(dir)).filter((name) => name.endsWith('.md')).sort()
    // Only the files the store actually loads matter; older ones are not recalled.
    const isWeekly = dir.endsWith('weekly')
    const hot = isWeekly
      ? (n) => names.slice(-HOT_WEEKS).includes(n)
      : (n) => n >= names.slice(-HOT_DAYS)[0]
    for (const name of names.filter(hot)) {
      const path = join(dir, name)
      const text = await readFile(path, 'utf8')
      for (const fact of parseJournal(text).facts) out.push({ path, text: fact.text })
    }
  }

  for (const root of roots) {
    if (!existsSync(root)) continue
    for (const file of ['rules/user.md', 'rules.md']) {
      const path = join(root, file)
      if (!existsSync(path)) continue
      void RULE_LAYER
      for (const text of splitBullets(await readFile(path, 'utf8'))) out.push({ path, text })
    }
    const notesDir = join(root, 'notes')
    if (existsSync(notesDir)) {
      for (const name of (await readdir(notesDir)).filter((n) => n.endsWith('.md')).sort()) {
        const path = join(notesDir, name)
        const { body } = parseDocument(await readFile(path, 'utf8'))
        for (const text of splitBullets(body)) out.push({ path, text })
      }
    }
    await readJournalDir(join(root, 'journal', 'daily'))
    await readJournalDir(join(root, 'journal', 'weekly'))
  }
  return out
}

/** legacy id -> new fact id, for every occurrence found on disk. */
function buildMap(occurrences) {
  const map = new Map()
  for (const { path, text } of occurrences) {
    const legacy = makeLegacyFactId(path, text)
    const next = makeFactId(text)
    if (legacy !== next) map.set(legacy, next)
  }
  return map
}

async function rewriteJsonl(path, map, backupDir) {
  if (!existsSync(path)) return { path, lines: 0, changed: 0 }
  const original = await readFile(path, 'utf8')
  const lines = original.split('\n')
  let changed = 0
  const next = lines.map((line) => {
    if (line.trim() === '') return line
    let record
    try {
      record = JSON.parse(line)
    } catch {
      return line
    }
    let touched = false
    // A run interrupted after writing leaves NUL-marked ids that must not be
    // migrated twice: the marker says "already rewritten once".
    const unmark = (value) => (typeof value === 'string' ? value.replace(/^\u0000+/, '') : value)
    // Tombstones carry the id at the top level; activation records carry id lists.
    const id = unmark(record.id)
    if (typeof id === 'string' && map.has(id)) {
      record.legacy_id = id
      record.id = map.get(id)
      touched = true
    } else if (record.id !== id) {
      record.id = id
      touched = true
    }
    for (const key of ['chosen', 'dropped']) {
      if (!Array.isArray(record[key])) continue
      record[key] = record[key].map((item) => {
        if (!item) return item
        const itemId = unmark(item.id)
        if (typeof itemId === 'string' && map.has(itemId) && !item.legacy_id) {
          touched = true
          // Keep the old id so the rewrite is auditable after the fact.
          return { ...item, legacy_id: itemId, id: map.get(itemId) }
        }
        if (item.id !== itemId) {
          touched = true
          return { ...item, id: itemId }
        }
        return item
      })
    }
    if (!touched) return line
    changed += 1
    return JSON.stringify(record)
  })
  if (changed === 0) return { path, lines: lines.length, changed: 0, next }
  if (APPLY) {
    await mkdir(backupDir, { recursive: true })
    await copyFile(path, join(backupDir, path.split(/[\\/]/).pop()))
    const tmp = `${path}.migrate.tmp`
    await writeFile(tmp, next.join('\n'), 'utf8')
    await rename(tmp, path)
  }
  return { path, lines: lines.length, changed, next }
}

const roots = [...new Set([globalRoot, projectRoot])]
const occurrences = await collectOccurrences(roots)
const map = buildMap(occurrences)
const stamp = new Date().toISOString().replace(/[:.]/g, '-')
const backupDir = join(globalRoot, '_meta', `migrate-backup-${stamp}`)

console.log(`mode      : ${APPLY ? 'APPLY' : 'dry-run (pass --apply to write)'}`)
console.log(`roots     : ${roots.join('  ,  ')}`)
console.log(`occurrence: ${occurrences.length} facts on disk`)
console.log(`distinct  : ${new Set(occurrences.map((o) => makeFactId(o.text))).size} facts after merge`)
console.log(`id map    : ${map.size} legacy ids -> fact ids`)

const targets = [
  join(globalRoot, '_meta', 'forgotten.jsonl'),
  join(globalRoot, '_meta', 'activation.jsonl'),
]
for (const target of targets) {
  const result = await rewriteJsonl(target, map, backupDir)
  console.log(`  ${result.changed === 0 ? 'no change' : `${result.changed} rewritten`}  ${target}`)
}
if (!APPLY && map.size > 0) console.log(`\nbackups would go to: ${backupDir}`)
