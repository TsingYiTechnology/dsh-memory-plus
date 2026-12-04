/**
 * The panel's override layer: merge precedence, persistence, and the guarantee that a saved
 * value survives a restart.
 *
 * Saving used to go through the loader's config editor, which restarts the plugin on every
 * ordinary field. That is why the first save worked and the rest failed: the page still held
 * the previous activation's token. The layer below replaces that path.
 */
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile, mkdir } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { mergeOverrides, overridesPath, readOverrides, saveOverride } from '../lib/overrides.js'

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

const root = await mkdtemp(join(tmpdir(), 'gy-overrides-'))

await test('a missing file reads as no overrides', () => {
  assert.deepEqual(readOverrides(root), {})
})

await test('merge replaces scalars and merges nested objects', () => {
  const base = { recall: { minScore: 0.35, weights: { layer: 0.3, lexical: 0.25 } }, enabled: true }
  const merged = mergeOverrides(base, { recall: { minScore: 0.7, weights: { lexical: 0.5 } } })
  assert.equal(merged.recall.minScore, 0.7, 'the override wins')
  assert.equal(merged.recall.weights.lexical, 0.5, 'a nested override wins')
  assert.equal(merged.recall.weights.layer, 0.3, 'untouched siblings survive')
  assert.equal(merged.enabled, true, 'untouched top-level keys survive')
})

await test('merge does not mutate its inputs', () => {
  const base = { recall: { minScore: 0.35 } }
  const overrides = { recall: { minScore: 0.7 } }
  mergeOverrides(base, overrides)
  assert.equal(base.recall.minScore, 0.35)
  assert.equal(overrides.recall.minScore, 0.7)
})

await test('saving one path persists it and keeps the others', async () => {
  saveOverride(root, ['recall', 'minScore'], 0.42)
  saveOverride(root, ['relations', 'maxDfRatio'], 0.3)
  const stored = JSON.parse(await readFile(overridesPath(root), 'utf8'))
  assert.equal(stored.recall.minScore, 0.42)
  assert.equal(stored.relations.maxDfRatio, 0.3)
  assert.deepEqual(readOverrides(root), stored, 'reading agrees with what was written')
})

await test('saving a sibling key leaves the first one alone', async () => {
  saveOverride(root, ['recall', 'minScore'], 0.5)
  const stored = JSON.parse(await readFile(overridesPath(root), 'utf8'))
  assert.equal(stored.recall.minScore, 0.5)
  assert.equal(stored.relations.maxDfRatio, 0.3, 'the other group is untouched')
})

await test('a malformed file degrades to no overrides instead of throwing', async () => {
  const scratch = await mkdtemp(join(tmpdir(), 'gy-overrides-bad-'))
  try {
    await mkdir(join(scratch, '_meta'), { recursive: true })
    await writeFile(overridesPath(scratch), '{ not json', 'utf8')
    assert.deepEqual(readOverrides(scratch), {})
  } finally {
    await rm(scratch, { recursive: true, force: true })
  }
})

await test('the file is written where the plugin documents it', () => {
  assert.ok(existsSync(overridesPath(root)))
  assert.match(overridesPath('/x'), /[\\/]_meta[\\/]overrides\.json$/)
})

await rm(root, { recursive: true, force: true })

console.log(`\n${passed} passed, ${failures.length} failed`)
if (failures.length > 0) {
  for (const failure of failures) console.error(failure.error)
  process.exitCode = 1
}
