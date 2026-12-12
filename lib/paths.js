/**
 * Path resolution and safe filesystem primitives for the memory store.
 *
 * Two roots (see docs/ARCHITECTURE.md §4):
 *  - global root  : `~/.dsh-memory` (user rules, cross-project journal, skills, reminders)
 *  - project root : `<project>/.dsh-memory` (project rules, notes, project journal)
 *
 * Every path derived from a workspace carries its `wsKey` so two open workspaces can
 * never write into one another's caches.
 */
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join, resolve, sep } from 'node:path'

/** Directory name used inside a project checkout. */
export const PROJECT_DIR_NAME = '.dsh-memory'

/** Expand a leading `~` and resolve to an absolute path. */
export function expandHome(input, home = homedir()) {
  if (typeof input !== 'string' || input.length === 0) return home
  if (input === '~') return home
  if (input.startsWith('~/') || input.startsWith('~\\')) return join(home, input.slice(2))
  return isAbsolute(input) ? input : resolve(input)
}

/**
 * Stable, short, collision-resistant key for one workspace root.
 * Computed from the real path so the same folder always maps to the same bucket.
 */
export function workspaceKey(projectRoot) {
  if (!projectRoot) return 'global'
  const normalized = resolve(projectRoot).replaceAll('\\', '/').toLowerCase()
  return createHash('sha1').update(normalized).digest('hex').slice(0, 12)
}

/**
 * Walk up from `cwd` looking for a project boundary: our own store dir, a `.git`,
 * or a workspace marker file. Returns the boundary directory or null.
 *
 * `exclude` is the global store root itself: without it, walking up from the user's
 * home directory would find `~/.dsh-memory` and mistake the global root for a project.
 */
export function findProjectRoot(cwd, dirName = PROJECT_DIR_NAME, maxDepth = 12, exclude = null) {
  if (typeof cwd !== 'string' || cwd.length === 0) return null
  const excluded = exclude ? resolve(exclude) : null
  let current = resolve(cwd)
  for (let depth = 0; depth < maxDepth; depth += 1) {
    const candidate = join(current, dirName)
    const usable = excluded === null || resolve(candidate) !== excluded
    if (usable && existsSync(candidate)) return current
    if (existsSync(join(current, '.git'))) return current
    const parent = dirname(current)
    if (parent === current) break
    current = parent
  }
  return null
}

/** Absolute layout of both roots plus the derived per-workspace buckets. */
export function resolveRoots({ cwd, globalRoot, projectDirName = PROJECT_DIR_NAME, useProjectRoot = true }) {
  const global = expandHome(globalRoot)
  const projectBase = useProjectRoot ? findProjectRoot(cwd, projectDirName, 12, global) : null
  const project = projectBase ? join(projectBase, projectDirName) : null
  const key = workspaceKey(projectBase)
  return {
    global,
    // A project root that resolves to the global root is not a project root.
    project: project && resolve(project) !== resolve(global) ? project : null,
    projectBase,
    wsKey: key,
  }
}

/** Sub-layout shared by both roots. */
export const LAYOUT = {
  rulesUser: 'rules/user.md',
  rulesProject: 'rules.md',
  notes: 'notes',
  daily: 'journal/daily',
  weekly: 'journal/weekly',
  skills: 'skills',
  reminders: 'reminders/reminders.jsonl',
  handoffs: 'handoffs',
  imports: 'imports',
  archive: 'archive',
  meta: '_meta',
  trash: '_meta/trash',
  activationLog: '_meta/activation.jsonl',
  writeLog: '_meta/writes.jsonl',
  pendingDistill: '_meta/pending-distill.jsonl',
  states: '_meta/states.jsonl',
  supersedes: '_meta/supersedes.jsonl',
  archivedJournal: '_meta/journal-archive',
  wizard: '_meta/wizard.json',
  schemaVersion: '_meta/schema-version.json',
  index: 'index',
}

/** Create the full directory skeleton for one root. Idempotent. */
export async function ensureLayout(root) {
  const dirs = [
    '',
    'rules',
    'notes',
    LAYOUT.daily,
    LAYOUT.weekly,
    LAYOUT.skills,
    'reminders',
    LAYOUT.handoffs,
    LAYOUT.imports,
    LAYOUT.meta,
    LAYOUT.trash,
    LAYOUT.archivedJournal,
    LAYOUT.index,
  ]
  for (const dir of dirs) await mkdir(join(root, dir), { recursive: true })
}

/** Read UTF-8 text, returning `fallback` for a missing file instead of throwing. */
export async function readTextSafe(path, fallback = null) {
  try {
    return await readFile(path, 'utf8')
  } catch (error) {
    if (error?.code === 'ENOENT') return fallback
    throw error
  }
}

/** Read and parse JSON, returning `fallback` on a missing or corrupt file. */
export async function readJsonSafe(path, fallback = null) {
  const text = await readTextSafe(path, null)
  if (text === null) return fallback
  try {
    return JSON.parse(text)
  } catch {
    return fallback
  }
}

/**
 * Write text through a temp file in the same directory, then rename.
 * A crash leaves either the old file or the new one, never a half-written one.
 */
export async function writeTextAtomic(path, text) {
  await mkdir(dirname(path), { recursive: true })
  const tmp = `${path}.${process.pid}.${Date.now().toString(36)}.tmp`
  await writeFile(tmp, text, 'utf8')
  await rename(tmp, path)
}

/** Write JSON atomically with stable pretty formatting. */
export async function writeJsonAtomic(path, value) {
  await writeTextAtomic(path, `${JSON.stringify(value, null, 2)}\n`)
}

/** Append one JSONL record. */
export async function appendJsonl(path, record) {
  await mkdir(dirname(path), { recursive: true })
  const line = `${JSON.stringify(record)}\n`
  const { appendFile } = await import('node:fs/promises')
  await appendFile(path, line, 'utf8')
}

/** True when `child` stays inside `parent` (guards against `..` escapes). */
export function isInside(parent, child) {
  const base = resolve(parent)
  const target = resolve(child)
  return target === base || target.startsWith(base.endsWith(sep) ? base : base + sep)
}
