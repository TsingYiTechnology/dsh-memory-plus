/**
 * Trash tests: forgetting removes the source line, keeps a restorable record, and restore
 * puts the exact line back while clearing both tombstone shapes.
 */
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { registerCommands } from '../lib/commands.js'
import { makeLegacyFactId } from '../lib/entries.js'
import { LAYOUT, ensureLayout } from '../lib/paths.js'
import { MemoryStore } from '../lib/store.js'
import { clearTombstones, extractFactLines, readTrashRecord, restoreTrashRecord, trashPath } from '../lib/trash.js'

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

const FACT_A = '项目禁止直接修改 dist 目录'
const FACT_B = '提交前需要先跑构建'

async function makeRoot() {
  const global = await mkdtemp(join(tmpdir(), 'gy-trash-'))
  await ensureLayout(global)
  return { global, project: null, wsKey: 'ws_trash' }
}

async function seedJournal(roots) {
  const path = join(roots.global, LAYOUT.daily, '2026-12-05.md')
  await writeFile(path, [
    '## 2026-12-05',
    '',
    `- ${FACT_A} <!-- ev ses=ses_1 t=1 conf=0.50 -->`,
    `- ${FACT_B} <!-- ev ses=ses_1 t=2 conf=0.50 -->`,
    '',
  ].join('\n'))
  return path
}

/** Minimal command context: register() returns the definition, like the export test. */
function register(engine) {
  return registerCommands({ commands: { register: (definition) => definition } }, engine)
}

await test('forget removes the line, writes trash, and hides the fact', async () => {
  const roots = await makeRoot()
  try {
    const journal = await seedJournal(roots)
    const store = new MemoryStore()
    const before = await store.load(roots)
    const entry = before.entries.find((item) => item.text === FACT_A)
    assert.ok(entry, 'the fact is readable before forgetting')

    const engine = { rootsFor: () => roots, store, config: {}, gateConfig: () => ({}) }
    const reply = await register(engine).handler({ agent: { id: 'ses_test' }, rawInput: `forget ${entry.id}` })
    assert.equal(reply.kind, 'success')
    assert.match(reply.text, /removed 1 line/)

    const text = await readFile(journal, 'utf8')
    assert.ok(!text.includes(FACT_A), 'the fact line is gone')
    assert.ok(text.includes(FACT_B), 'other facts stay')

    const record = await readTrashRecord(roots.global, entry.id)
    assert.ok(record, 'a trash record exists')
    assert.equal(record.text, FACT_A)
    assert.equal(record.files.length, 1)
    assert.match(record.files[0].lines[0], /dist 目录/)

    const hidden = await store.load(roots)
    assert.equal(hidden.byId.has(entry.id), false, 'the read path no longer sees it')
  } finally {
    await rm(roots.global, { recursive: true, force: true })
  }
})

await test('restore puts the exact line back and clears the marker', async () => {
  const roots = await makeRoot()
  try {
    const journal = await seedJournal(roots)
    const store = new MemoryStore()
    const before = await store.load(roots)
    const entry = before.entries.find((item) => item.text === FACT_A)
    const engine = { rootsFor: () => roots, store, config: {}, gateConfig: () => ({}) }
    const command = register(engine)

    await command.handler({ agent: { id: 'ses_test' }, rawInput: `forget ${entry.id}` })
    const reply = await command.handler({ agent: { id: 'ses_test' }, rawInput: `restore ${entry.id}` })
    assert.equal(reply.kind, 'success')
    assert.match(reply.text, /restored|Restored/i)

    const text = await readFile(journal, 'utf8')
    assert.ok(text.includes(FACT_A), 'the fact is back')
    assert.match(text, /<!-- ev ses=ses_1 t=1 conf=0.50 -->/, 'evidence travels with it')

    const gone = await readTrashRecord(roots.global, entry.id)
    assert.equal(gone, null, 'the trash record is consumed')

    const after = await store.load(roots)
    assert.ok(after.byId.has(entry.id), 'recall sees it again')
  } finally {
    await rm(roots.global, { recursive: true, force: true })
  }
})

await test('restore is idempotent for lines already present', async () => {
  const roots = await makeRoot()
  try {
    const journal = await seedJournal(roots)
    const files = await extractFactLines([journal], FACT_A)
    assert.equal(files.length, 1)
    assert.ok(!(await readFile(journal, 'utf8')).includes(FACT_A))

    const record = { id: 'mem_test', text: FACT_A, files }
    const first = await restoreTrashRecord(record)
    assert.equal(first.lines, 1)
    const second = await restoreTrashRecord(record)
    assert.equal(second.lines, 0, 'a second restore does not duplicate the line')
    const text = await readFile(journal, 'utf8')
    assert.equal(text.split(FACT_A).length - 1, 1)
  } finally {
    await rm(roots.global, { recursive: true, force: true })
  }
})

await test('clearing tombstones handles the entry id and the legacy file id', async () => {
  const roots = await makeRoot()
  try {
    const journal = await seedJournal(roots)
    const meta = join(roots.global, LAYOUT.meta, 'forgotten.jsonl')
    const legacy = makeLegacyFactId(journal, FACT_A)
    await writeFile(meta, [
      JSON.stringify({ id: 'mem_entry' }),
      JSON.stringify({ id: legacy }),
      JSON.stringify({ id: 'mem_other' }),
      '',
    ].join('\n'))
    const removed = await clearTombstones(roots.global, {
      id: 'mem_entry',
      text: FACT_A,
      files: [{ path: journal, lines: [] }],
    })
    assert.equal(removed, 2)
    const remaining = await readFile(meta, 'utf8')
    assert.match(remaining, /mem_other/)
    assert.ok(!remaining.includes('mem_entry'))
    assert.ok(!remaining.includes(legacy))
  } finally {
    await rm(roots.global, { recursive: true, force: true })
  }
})

await test('a missing trash record is reported, not invented', async () => {
  const roots = await makeRoot()
  try {
    const store = new MemoryStore()
    const engine = { rootsFor: () => roots, store, config: {}, gateConfig: () => ({}) }
    const reply = await register(engine).handler({ agent: { id: 'ses_test' }, rawInput: 'restore mem_missing' })
    assert.equal(reply.kind, 'error')
    // Restore now also looks in the per-fact archive, so the wording names both places.
    assert.match(reply.text, /No trash or archive record/)
    assert.equal(await readTrashRecord(roots.global, 'mem_missing'), null)
    assert.equal(trashPath(roots.global, 'mem_missing').endsWith('mem_missing.json'), true)
  } finally {
    await rm(roots.global, { recursive: true, force: true })
  }
})

console.log(`\n${passed} passed, ${failures.length} failed`)
if (failures.length > 0) {
  for (const failure of failures) console.error(failure.error)
  process.exitCode = 1
}
