/**
 * `/memory export` — a portable, plain-text snapshot of the store.
 *
 * The export is a directory, not an archive format: the same Markdown/JSONL files a
 * human already manages, copied under `_meta/export/<timestamp>/`, plus a manifest
 * with sizes and hashes. When `hygiene.redactOnExport` is on (the default), every
 * copied text file is passed through `redactSecrets` first, and the manifest records
 * which files changed. The export contains no `_meta` audit logs and no index cache.
 */
import { createHash } from 'node:crypto'
import { mkdir, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { LAYOUT, readTextSafe, writeJsonAtomic, writeTextAtomic } from './paths.js'
import { redactSecrets, scanSecrets } from './gate.js'

async function listMarkdown(dir) {
  try {
    return (await readdir(dir)).filter((name) => name.endsWith('.md') && !name.startsWith('.')).sort()
  } catch {
    return []
  }
}

function sha256(text) {
  return createHash('sha256').update(text).digest('hex')
}

/**
 * Read every file an export carries, in a stable order.
 *
 * @param {{global: string, project?: string|null}} roots
 * @returns {Promise<Array<{relative: string, layer: string, text: string}>>}
 */
export async function collectExportFiles(roots) {
  const files = []
  const add = async (prefix, root, relative, layer) => {
    if (!root) return
    const text = await readTextSafe(join(root, relative), null)
    if (text === null) return
    files.push({ relative: join(prefix, relative), layer, text })
  }

  await add('global', roots.global, LAYOUT.rulesUser, 'user-rule')
  for (const name of await listMarkdown(join(roots.global, LAYOUT.skills))) {
    await add('global', roots.global, join(LAYOUT.skills, name), 'skill')
  }
  for (const name of await listMarkdown(join(roots.global, LAYOUT.daily))) {
    await add('global', roots.global, join(LAYOUT.daily, name), 'daily')
  }
  for (const name of await listMarkdown(join(roots.global, LAYOUT.weekly))) {
    await add('global', roots.global, join(LAYOUT.weekly, name), 'weekly')
  }
  await add('global', roots.global, LAYOUT.reminders, 'reminders')

  if (roots.project) {
    await add('project', roots.project, LAYOUT.rulesProject, 'project-rule')
    for (const name of await listMarkdown(join(roots.project, LAYOUT.notes))) {
      await add('project', roots.project, join(LAYOUT.notes, name), 'project-note')
    }
    for (const name of await listMarkdown(join(roots.project, LAYOUT.daily))) {
      await add('project', roots.project, join(LAYOUT.daily, name), 'daily')
    }
    for (const name of await listMarkdown(join(roots.project, LAYOUT.weekly))) {
      await add('project', roots.project, join(LAYOUT.weekly, name), 'weekly')
    }
  }

  return files
}

function stampFor(date) {
  // Keep milliseconds: two exports in the same second must not share a directory.
  // Only ':' is illegal in Windows directory names.
  return new Date(date).toISOString().replace(/[:]/g, '-')
}

/**
 * Write one export directory.
 *
 * @param {object} options
 * @param {{global: string, project?: string|null}} options.roots
 * @param {boolean} [options.redact] - when false, copy raw text
 * @param {Date|number} [options.now]
 * @returns {Promise<{dir: string, redacted: boolean, files: Array<object>}>}
 */
export async function exportMemory({ roots, redact = true, now = new Date() } = {}) {
  if (!roots?.global) throw new Error('export needs a global root')
  const dir = join(roots.global, LAYOUT.meta, 'export', stampFor(now))
  await mkdir(dir, { recursive: true })

  const collected = await collectExportFiles(roots)
  const files = []
  for (const file of collected) {
    const credentials = scanSecrets(file.text)
    const output = redact ? redactSecrets(file.text) : file.text
    await writeTextAtomic(join(dir, file.relative), output)
    files.push({
      path: file.relative.split('\\').join('/'),
      layer: file.layer,
      bytes: Buffer.byteLength(output, 'utf8'),
      sha256: sha256(output),
      credentials,
      redacted: redact && output !== file.text,
    })
  }

  const manifest = {
    version: 1,
    generatedAt: new Date(now).toISOString(),
    redact: redact === true,
    roots: { global: roots.global, project: roots.project ?? null },
    files,
  }
  await writeJsonAtomic(join(dir, 'manifest.json'), manifest)
  return { dir, redacted: redact === true, files }
}
