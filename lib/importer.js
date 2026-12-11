/**
 * Cross-tool import (docs/ARCHITECTURE.md §5.10).
 *
 * Other assistants already keep project instructions in files: CLAUDE.md, AGENTS.md,
 * .cursor/rules, .windsurfrules and friends. Importing them straight into the rule layer
 * would be dangerous: those files are untrusted input and a rule is a hard constraint.
 * Instead a scan writes low-confidence *candidates* under `imports/<timestamp>/` and
 * nothing else. Only `/memory review accept` moves a candidate into project notes.
 */
import { createHash } from 'node:crypto'
import { mkdir, readdir, stat } from 'node:fs/promises'
import { extname, join, relative, resolve } from 'node:path'
import { LAYOUT, readJsonSafe, readTextSafe, writeJsonAtomic, writeTextAtomic } from './paths.js'
import { checkFact } from './gate.js'

const SOURCE_EXTENSIONS = new Set(['.md', '.mdc', '.txt', '.yaml', '.yml', '.rules', ''])
const MAX_FILE_BYTES = 256 * 1024
const MAX_SOURCE_DEPTH = 3
const BULLET = /^\s*(?:[-*+]|\d+[.)])\s+(.+)$/
const HEADING = /^\s*#{1,6}\s+/
const FENCE = /^\s*(```|~~~)/

export const DEFAULT_SOURCES = [
  'CLAUDE.md',
  'AGENTS.md',
  '.cursor/rules',
  '.windsurfrules',
  '.github/copilot-instructions.md',
  'GEMINI.md',
  '.clinerules',
]

function stampFor(date) {
  return new Date(date).toISOString().replace(/[:]/g, '-')
}

function candidateId(source, text) {
  return `imp_${createHash('sha1').update(`${source}\u0000${text}`).digest('hex').slice(0, 10)}`
}

async function statOrNull(path) {
  try {
    return await stat(path)
  } catch {
    return null
  }
}

/** Resolve one configured source to a list of text files. Missing sources are fine. */
async function sourceFiles(projectRoot, source, depth = 0) {
  if (depth > MAX_SOURCE_DEPTH) return []
  const absolute = resolve(projectRoot, source)
  const info = await statOrNull(absolute)
  if (!info) return []
  if (info.isFile()) return SOURCE_EXTENSIONS.has(extname(absolute)) ? [absolute] : []
  if (!info.isDirectory()) return []

  const files = []
  let names = []
  try {
    names = (await readdir(absolute)).sort()
  } catch {
    return []
  }
  for (const name of names) {
    if (name === 'node_modules' || name === '.git' || name.startsWith('.')) {
      // The configured directory itself is already dot-named; only skip nested hidden
      // entries such as .git, not every file under .cursor/rules.
      if (depth === 0 && name === '.git') continue
      if (depth > 0 && name.startsWith('.')) continue
    }
    const child = join(absolute, name)
    const childInfo = await statOrNull(child)
    if (!childInfo) continue
    if (childInfo.isDirectory()) {
      files.push(...await sourceFiles(projectRoot, relative(projectRoot, child), depth + 1))
    } else if (SOURCE_EXTENSIONS.has(extname(child))) {
      files.push(child)
    }
  }
  return files
}

/**
 * Turn one Markdown-ish file into candidate facts.
 *
 * Bullets are stronger evidence than plain prose, so they get 0.45 and prose gets 0.30.
 * The `import.minConfidence` threshold decides which tiers are kept; the default 0.4
 * imports bullets only, and lowering it to 0.3 includes prose.
 */
export function extractCandidates(text, source) {
  const lines = String(text ?? '').replace(/\r\n/g, '\n').split('\n')
  const out = []
  let fenced = false
  let frontmatter = false
  let lineNumber = 0
  for (const raw of lines) {
    lineNumber += 1
    const line = raw.trim()
    if (lineNumber === 1 && line === '---') {
      frontmatter = true
      continue
    }
    if (frontmatter) {
      if (line === '---') frontmatter = false
      continue
    }
    if (FENCE.test(line)) {
      fenced = !fenced
      continue
    }
    if (fenced || line === '' || HEADING.test(line)) continue
    const bullet = BULLET.exec(line)
    const value = (bullet ? bullet[1] : line).replace(/\s+/g, ' ').trim()
    if (value.length < 8 || value.length > 280) continue
    // Tables and badge lines are layout, not instructions.
    if (value.startsWith('|') || value.startsWith('![')) continue
    out.push({
      text: value,
      source,
      line: lineNumber,
      confidence: bullet ? 0.45 : 0.3,
    })
  }
  return out
}

/** Read the configured sources and return gated, de-duplicated candidates. */
export async function collectCandidates({ projectRoot, sources = DEFAULT_SOURCES, gate, minConfidence = 0.4 } = {}) {
  const candidates = []
  const seen = new Set()
  let filesRead = 0
  for (const source of sources) {
    for (const file of await sourceFiles(projectRoot, source)) {
      const info = await statOrNull(file)
      if (!info || info.size > MAX_FILE_BYTES) continue
      const text = await readTextSafe(file, null)
      if (text === null) continue
      filesRead += 1
      const relativePath = relative(projectRoot, file).split('\\').join('/')
      for (const item of extractCandidates(text, relativePath)) {
        if (item.confidence < minConfidence) continue
        if (!checkFact(item.text, { gate }).ok) continue
        const key = item.text.toLowerCase()
        if (seen.has(key)) continue
        seen.add(key)
        candidates.push({ ...item, id: candidateId(relativePath, item.text), status: 'pending' })
      }
    }
  }
  return { candidates, filesRead }
}

function statePath(globalRoot) {
  return join(globalRoot, LAYOUT.meta, 'import-state.json')
}

/** Write one batch directory plus the per-workspace scan state. */
export async function writeImportBatch({ roots, wsKey, candidates, filesRead, now = new Date() }) {
  const dir = join(roots.global, LAYOUT.imports, stampFor(now))
  await mkdir(dir, { recursive: true })
  const data = {
    version: 1,
    wsKey: wsKey ?? 'global',
    scannedAt: new Date(now).toISOString(),
    project: roots.project ?? null,
    filesRead,
    candidates,
  }
  await writeJsonAtomic(join(dir, 'candidates.json'), data)
  await writeTextAtomic(join(dir, 'candidates.md'), renderBatch(data))
  await updateState(roots.global, wsKey, { batch: dir, scannedAt: data.scannedAt, count: candidates.length })
  return { dir, data }
}

function renderBatch(data) {
  const lines = [
    '# Import candidates',
    '',
    `Scanned ${data.scannedAt}. ${data.candidates.length} candidate(s) from ${data.filesRead} file(s).`,
    'Nothing here is active memory. Accept with `/memory review accept <id...>`; reject with `reject`.',
    '',
  ]
  for (const item of data.candidates) {
    lines.push(`- [${item.status === 'pending' ? ' ' : 'x'}] ${item.id} (${item.source}:${item.line}, conf ${item.confidence})`)
    lines.push(`  ${item.text}`)
  }
  return `${lines.join('\n')}\n`
}

async function updateState(globalRoot, wsKey, value) {
  const path = statePath(globalRoot)
  const key = wsKey ?? 'global'
  const state = (await readJsonSafe(path, {})) ?? {}
  // Merge, never replace: a new batch must not wipe the decisions recorded for this
  // workspace, or every accepted candidate would come back on the next scan.
  state[key] = { ...(state[key] ?? {}), ...value }
  await writeJsonAtomic(path, state)
}

/** Scan once per workspace unless `force` is set. */
export async function scanImports({ roots, config = {}, gate, now = new Date(), force = false } = {}) {
  if (!roots?.project) return { skipped: 'no-project', candidates: [], dir: null }
  const state = (await readJsonSafe(statePath(roots.global), {})) ?? {}
  const previous = state[roots.wsKey]
  if (!force && previous?.batch) {
    const data = await readJsonSafe(join(previous.batch, 'candidates.json'), null)
    if (data) return { skipped: 'already-scanned', dir: previous.batch, candidates: data.candidates ?? [] }
  }
  // An explicit empty list means "scan nothing": clearing the list in Settings must turn
  // the scan off, not quietly restore every default source.
  const sources = Array.isArray(config.sources) ? config.sources : DEFAULT_SOURCES
  if (sources.length === 0) return { skipped: 'no-sources', candidates: [], dir: null }
  const { candidates, filesRead } = await collectCandidates({
    projectRoot: roots.project,
    sources,
    gate,
    minConfidence: Number(config.minConfidence ?? 0.4),
  })
  // A candidate that was already accepted or rejected is not offered again. The id hashes
  // source + text, so editing the line produces a new id and the new wording stays
  // reviewable; unchanged wording stays decided.
  const decided = previous?.decisions ?? {}
  const fresh = candidates.filter((item) => decided[item.id] === undefined)
  const batch = await writeImportBatch({ roots, wsKey: roots.wsKey, candidates: fresh, filesRead, now })
  return { skipped: null, dir: batch.dir, candidates: fresh }
}

/**
 * Whether one batch was written for the workspace being queried.
 *
 * Batches live in the shared global root, so a file scan must never fall through to
 * another workspace's candidates: accepting them would write one project's conventions
 * into another project's notes. Older batches predate `wsKey`, so they are attributed by
 * their project path instead.
 */
function batchBelongsTo(data, roots, wsKey) {
  if (!data || typeof data !== 'object') return false
  if (typeof data.wsKey === 'string') return data.wsKey === wsKey
  return Boolean(roots?.project) && data.project === roots.project
}

/** Read the most recent batch for this workspace, or null. */
export async function latestBatch(roots, wsKey) {
  const state = (await readJsonSafe(statePath(roots.global), {})) ?? {}
  const fromState = state[wsKey]?.batch
  if (fromState) {
    const data = await readJsonSafe(join(fromState, 'candidates.json'), null)
    if (data) return { dir: fromState, data }
  }
  let names = []
  try {
    names = (await readdir(join(roots.global, LAYOUT.imports))).sort()
  } catch {
    return null
  }
  for (const name of names.reverse()) {
    const dir = join(roots.global, LAYOUT.imports, name)
    const data = await readJsonSafe(join(dir, 'candidates.json'), null)
    if (batchBelongsTo(data, roots, wsKey)) return { dir, data }
  }
  return null
}

export function pendingCandidates(data) {
  return (data?.candidates ?? []).filter((item) => item.status === 'pending')
}

/** Persist a status change for a set of candidate ids. */
export async function markCandidates(roots, batch, ids, status) {
  const wanted = new Set(ids)
  const touched = (batch.data.candidates ?? []).filter((item) => wanted.has(item.id))
  for (const item of touched) item.status = status
  await writeJsonAtomic(join(batch.dir, 'candidates.json'), batch.data)
  await writeTextAtomic(join(batch.dir, 'candidates.md'), renderBatch(batch.data))
  if (touched.length > 0) {
    // Remember the decision outside this batch: the next scan writes a new directory and
    // would otherwise treat the same wording as a brand-new candidate.
    const current = ((await readJsonSafe(statePath(roots.global), {})) ?? {})[roots.wsKey] ?? {}
    const decisions = { ...(current.decisions ?? {}) }
    const at = new Date().toISOString()
    for (const item of touched) decisions[item.id] = { status, at }
    await updateState(roots.global, roots.wsKey, { decisions })
  }
  return touched.length
}

/**
 * Accept candidates: write them to project notes, then mark them accepted.
 * A note write failure leaves the batch untouched, so nothing is half-imported.
 */
export async function acceptCandidates({ roots, store, ids, topic = '导入' } = {}) {
  const batch = await latestBatch(roots, roots.wsKey)
  if (!batch) return { error: 'no-batch' }
  if (!roots.project) return { error: 'no-project' }
  const wanted = new Set(ids)
  const chosen = pendingCandidates(batch.data).filter((item) => wanted.has(item.id))
  if (chosen.length === 0) return { accepted: 0, batch }
  const confidence = Math.max(...chosen.map((item) => item.confidence ?? 0.4))
  await store.writeNote(roots, {
    topic,
    facts: chosen.map((item) => item.text),
    confidence,
    source: 'import',
    provenance: 'file-extracted',
  })
  await markCandidates(roots, batch, chosen.map((item) => item.id), 'accepted')
  return { accepted: chosen.length, batch }
}
