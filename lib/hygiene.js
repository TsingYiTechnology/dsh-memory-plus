/**
 * Retention for the journal layers (docs/DETAIL.md "Deadlines remembered for you",
 * Config `hygiene.*`).
 *
 * "Retention" here means archive, never delete: an expired daily or weekly journal is
 * moved under `archive/<layer>/` in the same root. The file stays grep-able and
 * human-readable, the store stops reading it because it only scans `journal/`, and a
 * mistake is reversible with a plain `mv`.
 *
 * Age is taken from the file's modification time. A journal entry's date is in its
 * filename, but touching an old file (or a sync client rewriting it) changes the mtime,
 * so the rule is documented as "not modified for N days" rather than "dated N days ago".
 */
import { mkdir, readdir, rename, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { LAYOUT } from './paths.js'

const DAY_MS = 86_400_000
const LAYERS = [
  ['daily', 'dailyRetentionDays'],
  ['weekly', 'weeklyRetentionDays'],
]

async function listJournals(dir) {
  try {
    return (await readdir(dir)).filter((name) => name.endsWith('.md') && !name.startsWith('.')).sort()
  } catch {
    return []
  }
}

async function statOrNull(path) {
  try {
    return await stat(path)
  } catch {
    return null
  }
}

/** Pick a target that does not overwrite an earlier archive of the same name. */
async function freeTarget(dir, name) {
  const direct = join(dir, name)
  if ((await statOrNull(direct)) === null) return direct
  const base = name.replace(/\.md$/, '')
  let index = 1
  for (;;) {
    const candidate = join(dir, `${base}.${index}.md`)
    if ((await statOrNull(candidate)) === null) return candidate
    index += 1
  }
}

/**
 * Move expired journals of one root into `archive/<layer>/`.
 *
 * @param {object} options
 * @param {string} options.root - a global or project root
 * @param {number} [options.now] - injectable clock
 * @param {number} [options.dailyRetentionDays]
 * @param {number} [options.weeklyRetentionDays]
 * @returns {Promise<Array<{layer: string, name: string, from: string, to: string}>>}
 */
export async function archiveExpiredJournals({ root, now = Date.now(), dailyRetentionDays, weeklyRetentionDays } = {}) {
  if (typeof root !== 'string' || root === '') return []
  const days = { daily: dailyRetentionDays, weekly: weeklyRetentionDays }
  const moved = []

  for (const [layer, key] of LAYERS) {
    const retention = days[layer]
    if (typeof retention !== 'number' || !Number.isFinite(retention) || retention <= 0) continue
    const cutoff = now - retention * DAY_MS
    const sourceDir = join(root, LAYOUT[layer])
    for (const name of await listJournals(sourceDir)) {
      const from = join(sourceDir, name)
      const info = await statOrNull(from)
      if (!info || info.mtimeMs > cutoff) continue
      const targetDir = join(root, LAYOUT.archive, layer)
      await mkdir(targetDir, { recursive: true })
      const to = await freeTarget(targetDir, name)
      await rename(from, to)
      moved.push({ layer, name, from, to })
    }
  }

  return moved
}

/**
 * Archive expired journals in both roots of one workspace.
 *
 * @param {object} options
 * @param {{global: string, project?: string|null}} options.roots
 * @param {object} [options.config] - `hygiene` section
 * @param {number} [options.now]
 */
export async function runRetention({ roots, config = {}, now = Date.now() } = {}) {
  const dailyRetentionDays = config?.dailyRetentionDays
  const weeklyRetentionDays = config?.weeklyRetentionDays
  const results = []
  for (const root of [roots?.global, roots?.project]) {
    if (!root) continue
    const moved = await archiveExpiredJournals({ root, now, dailyRetentionDays, weeklyRetentionDays })
    if (moved.length > 0) results.push({ root, moved })
  }
  return results
}
