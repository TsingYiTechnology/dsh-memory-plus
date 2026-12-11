/**
 * Import tests: external convention files become reviewable candidates, never rules.
 * Acceptance writes to project notes; rejection only changes the batch.
 */
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { GATE_DEFAULTS } from '../lib/gate.js'
import {
  acceptCandidates,
  extractCandidates,
  latestBatch,
  markCandidates,
  pendingCandidates,
  scanImports,
} from '../lib/importer.js'
import { ensureLayout } from '../lib/paths.js'
import { MemoryStore } from '../lib/store.js'

let passed = 0
const failures = []
async function test(name, fn) {
  try {
    await fn()
    passed += 1
    console.log(`ok   ${name}`)
  } catch (error) {
    failures.push({ name, error })
    console.log(`FAIL ${name}: ${error.message}`)
  }
}

const NOW = new Date('2026-12-06T10:00:00Z')

async function makeRoots() {
  const global = await mkdtemp(join(tmpdir(), 'gy-import-global-'))
  const project = await mkdtemp(join(tmpdir(), 'gy-import-project-'))
  await ensureLayout(global)
  await ensureLayout(project)
  return { global, project, wsKey: 'ws_test' }
}

const CONFIG = { sources: ['CLAUDE.md', 'AGENTS.md'], minConfidence: 0.4 }

await test('extractCandidates skips headings, fences and weak prose', () => {
  const items = extractCandidates([
    '# Rules',
    '- Always run pnpm test before committing.',
    'This project uses pnpm for everything.',
    '```',
    '- not a rule, a code sample',
    '```',
  ].join('\n'), 'CLAUDE.md')
  assert.equal(items.length, 2)
  assert.equal(items[0].confidence, 0.45)
  assert.equal(items[1].confidence, 0.3)
})

await test('a scan writes a batch, keeps bullets and drops secrets', async () => {
  const roots = await makeRoots()
  try {
    await writeFile(join(roots.project, 'CLAUDE.md'), [
      '# Project rules',
      '',
      '- Always run pnpm test before committing.',
      '- password=abcdef123',
    ].join('\n'))
    await writeFile(join(roots.project, 'AGENTS.md'), [
      '# Agent notes',
      '',
      'This project uses pnpm for everything.',
    ].join('\n'))

    const result = await scanImports({ roots, config: CONFIG, gate: GATE_DEFAULTS, now: NOW })
    assert.equal(result.skipped, null)
    assert.equal(result.candidates.length, 1)
    assert.match(result.candidates[0].text, /pnpm test/)
    assert.equal(result.candidates[0].status, 'pending')

    const data = JSON.parse(await readFile(join(result.dir, 'candidates.json'), 'utf8'))
    assert.equal(data.candidates.length, 1)
    assert.match(await readFile(join(result.dir, 'candidates.md'), 'utf8'), /pnpm test/)
  } finally {
    await rm(roots.global, { recursive: true, force: true })
    await rm(roots.project, { recursive: true, force: true })
  }
})

await test('a second scan without force reuses the existing batch', async () => {
  const roots = await makeRoots()
  try {
    await writeFile(join(roots.project, 'CLAUDE.md'), '- Always run pnpm test before committing.\n')
    const first = await scanImports({ roots, config: CONFIG, gate: GATE_DEFAULTS, now: NOW })
    const second = await scanImports({ roots, config: CONFIG, gate: GATE_DEFAULTS, now: NOW })
    assert.equal(second.skipped, 'already-scanned')
    assert.equal(second.dir, first.dir)
  } finally {
    await rm(roots.global, { recursive: true, force: true })
    await rm(roots.project, { recursive: true, force: true })
  }
})

await test('accepting a candidate writes a project note and marks the batch', async () => {
  const roots = await makeRoots()
  try {
    await writeFile(join(roots.project, 'CLAUDE.md'), '- Always run pnpm test before committing.\n')
    const scan = await scanImports({ roots, config: CONFIG, gate: GATE_DEFAULTS, now: NOW })
    const ids = scan.candidates.map((item) => item.id)
    const store = new MemoryStore()
    const result = await acceptCandidates({ roots, store, ids })
    assert.equal(result.accepted, 1)

    const note = await readFile(join(roots.project, 'notes', '导入.md'), 'utf8')
    assert.match(note, /pnpm test/)
    assert.match(note, /provenance: file-extracted/)

    const batch = await latestBatch(roots, roots.wsKey)
    assert.equal(pendingCandidates(batch.data).length, 0)
    assert.equal(batch.data.candidates[0].status, 'accepted')

    // The imported fact is visible in the project-note layer, not the rule layer.
    const snapshot = await store.load(roots)
    const entry = snapshot.entries.find((item) => item.text.includes('pnpm test'))
    assert.equal(entry.layer, 'project-note')
  } finally {
    await rm(roots.global, { recursive: true, force: true })
    await rm(roots.project, { recursive: true, force: true })
  }
})

await test('rejecting a candidate changes its status without a note', async () => {
  const roots = await makeRoots()
  try {
    await writeFile(join(roots.project, 'CLAUDE.md'), '- Always run pnpm test before committing.\n')
    const scan = await scanImports({ roots, config: CONFIG, gate: GATE_DEFAULTS, now: NOW })
    const batch = await latestBatch(roots, roots.wsKey)
    const changed = await markCandidates(roots, batch, [scan.candidates[0].id], 'rejected')
    assert.equal(changed, 1)
    const after = await latestBatch(roots, roots.wsKey)
    assert.equal(after.data.candidates[0].status, 'rejected')
    const missing = await readFile(join(roots.project, 'notes', '导入.md'), 'utf8').catch(() => null)
    assert.equal(missing, null)
  } finally {
    await rm(roots.global, { recursive: true, force: true })
    await rm(roots.project, { recursive: true, force: true })
  }
})

await test('one workspace never sees another workspace\'s pending batch', async () => {
  const roots = await makeRoots()
  try {
    await writeFile(join(roots.project, 'CLAUDE.md'), '- Always run pnpm test before committing.\n')
    const scan = await scanImports({ roots, config: CONFIG, gate: GATE_DEFAULTS, now: NOW })
    assert.ok(scan.dir)

    // Batches share the global root; a workspace with no state must not inherit a
    // neighbour's candidates, or accepting them writes into the wrong project's notes.
    const other = { ...roots, wsKey: 'ws_other' }
    assert.equal(await latestBatch(other, 'ws_other'), null)

    const own = await latestBatch(roots, roots.wsKey)
    assert.equal(own.dir, scan.dir)
  } finally {
    await rm(roots.global, { recursive: true, force: true })
    await rm(roots.project, { recursive: true, force: true })
  }
})

await test('accepted and rejected candidates do not resurface on a force re-scan', async () => {
  const roots = await makeRoots()
  try {
    await writeFile(join(roots.project, 'CLAUDE.md'), [
      '- Always run pnpm test before committing.',
      '- Never edit generated files by hand.',
    ].join('\n'))
    const first = await scanImports({ roots, config: CONFIG, gate: GATE_DEFAULTS, now: NOW })
    assert.equal(first.candidates.length, 2)
    const [accept, reject] = first.candidates
    const store = new MemoryStore()
    await acceptCandidates({ roots, store, ids: [accept.id] })
    await markCandidates(roots, await latestBatch(roots, roots.wsKey), [reject.id], 'rejected')

    const second = await scanImports({
      roots,
      config: CONFIG,
      gate: GATE_DEFAULTS,
      now: new Date(NOW.getTime() + 1000),
      force: true,
    })
    assert.equal(second.candidates.length, 0, 'both decisions carry over to the new batch')

    // Candidate identity is source + text: editing the wording makes it reviewable again.
    await writeFile(join(roots.project, 'CLAUDE.md'), [
      '- Always run pnpm test before committing.',
      '- Keep pnpm-lock in sync.',
    ].join('\n'))
    const third = await scanImports({
      roots,
      config: CONFIG,
      gate: GATE_DEFAULTS,
      now: new Date(NOW.getTime() + 2000),
      force: true,
    })
    assert.equal(third.candidates.length, 1)
    assert.match(third.candidates[0].text, /pnpm-lock/)
  } finally {
    await rm(roots.global, { recursive: true, force: true })
    await rm(roots.project, { recursive: true, force: true })
  }
})

await test('an explicitly empty source list scans nothing instead of restoring defaults', async () => {
  const roots = await makeRoots()
  try {
    await writeFile(join(roots.project, 'CLAUDE.md'), '- Always run pnpm test before committing.\n')
    const empty = await scanImports({ roots, config: { sources: [] }, gate: GATE_DEFAULTS, now: NOW })
    assert.equal(empty.skipped, 'no-sources')
    assert.equal(empty.candidates.length, 0)
    assert.equal(empty.dir, null, 'no batch directory is written when nothing can be scanned')

    // A config that never mentions sources still uses the built-in defaults.
    const defaults = await scanImports({
      roots,
      config: { minConfidence: 0.4 },
      gate: GATE_DEFAULTS,
      now: new Date(NOW.getTime() + 1000),
      force: true,
    })
    assert.ok(defaults.candidates.length > 0, 'omitting the list keeps the default sources')
  } finally {
    await rm(roots.global, { recursive: true, force: true })
    await rm(roots.project, { recursive: true, force: true })
  }
})

await test('a workspace without a project root is skipped instead of scanning cwd', async () => {
  const roots = await makeRoots()
  try {
    const result = await scanImports({
      roots: { global: roots.global, project: null, wsKey: roots.wsKey },
      config: CONFIG,
      gate: GATE_DEFAULTS,
    })
    assert.equal(result.skipped, 'no-project')
    assert.equal(result.candidates.length, 0)
  } finally {
    await rm(roots.global, { recursive: true, force: true })
    await rm(roots.project, { recursive: true, force: true })
  }
})

console.log(`\n${passed} passed, ${failures.length} failed`)
if (failures.length > 0) {
  for (const failure of failures) console.error(failure.error)
  process.exitCode = 1
}
