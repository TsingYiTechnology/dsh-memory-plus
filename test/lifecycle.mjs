/**
 * Lifecycle tests: protection, the state machine, per-fact automatic archival and the
 * recall gate that reads all three.
 */
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { archiveRecordPath, archiveStaleFacts, readArchiveIndex } from '../lib/archive.js'
import { registerCommands } from '../lib/commands.js'
import { makeFactId } from '../lib/entries.js'
import { formatLifecycle, lifecycleOf, parseStates, planAutoArchive, protectionOf } from '../lib/lifecycle.js'
import { LAYOUT, ensureLayout } from '../lib/paths.js'
import { recall } from '../lib/recall.js'
import { MemoryStore } from '../lib/store.js'
import { buildIndex } from '../lib/indexer.js'
import { writeState } from '../lib/lifecycle-store.js'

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

const DAY = 86_400_000
const FACT_A = '项目禁止直接修改 dist 目录'
const FACT_B = '提交前需要先跑构建'

async function makeRoot() {
  const global = await mkdtemp(join(tmpdir(), 'gy-lifecycle-'))
  await ensureLayout(global)
  return { global, project: null, wsKey: 'ws_life' }
}

/** A daily journal whose mtime is `ageDays` old, so retention sees real age. */
async function seedJournal(roots, { ageDays = 0, name = '2026-12-05' } = {}) {
  const path = join(roots.global, LAYOUT.daily, `${name}.md`)
  await writeFile(path, [
    `## ${name}`,
    '',
    `- ${FACT_A} <!-- ev ses=ses_1 t=1 conf=0.50 -->`,
    `- ${FACT_B} <!-- ev ses=ses_1 t=2 conf=0.50 -->`,
    '',
  ].join('\n'))
  const { utimes } = await import('node:fs/promises')
  const when = new Date(Date.now() - ageDays * DAY)
  await utimes(path, when, when)
  return path
}

function register(engine) {
  return registerCommands({ commands: { register: (definition) => definition } }, engine)
}

function fakeEngine(roots, store) {
  return { rootsFor: () => roots, store, config: {}, gateConfig: () => ({}) }
}

await test('parseStates keeps the last record per id and ignores corrupt lines', () => {
  const states = parseStates([
    JSON.stringify({ id: 'mem_a', state: 'dormant' }),
    'not json at all',
    JSON.stringify({ id: 'mem_a', state: 'archived' }),
    JSON.stringify({ id: 'mem_b', protection: 'manual' }),
    JSON.stringify({ id: 'mem_c', state: 'bogus-state' }),
  ].join('\n'))
  assert.equal(states.get('mem_a').state, 'archived', 'last record wins')
  assert.equal(states.get('mem_b').protection, 'manual')
  assert.equal(states.get('mem_c').state, 'active', 'an unknown state falls back to active')
  assert.equal(states.size, 3)
})

await test('rules, pinned facts and explicit writes are protected', () => {
  assert.equal(protectionOf({ layer: 'user-rule' }).protected, true)
  assert.equal(protectionOf({ layer: 'project-rule' }).reason, 'rule-layer')
  assert.equal(protectionOf({ layer: 'daily', pinned: true }).reason, 'pinned')
  assert.equal(protectionOf({ layer: 'project-note', source: 'tool' }).reason, 'explicit-write')
  assert.equal(protectionOf({ layer: 'daily', source: 'journal' }).protected, false)
  assert.equal(protectionOf({ layer: 'daily', source: 'journal' }, { protection: 'manual' }).reason, 'protection=manual')
})

await test('a fact can only be archived from a plain active state', () => {
  const now = Date.now()
  const entries = [
    { id: 'a', layer: 'daily', text: 'x', updatedAt: now - 200 * DAY, source: 'journal' },
    { id: 'b', layer: 'daily', text: 'y', updatedAt: now - 200 * DAY, source: 'journal', pinned: true },
    { id: 'c', layer: 'project-note', text: 'z', updatedAt: now - 900 * DAY, source: 'journal' },
    { id: 'd', layer: 'daily', text: 'w', updatedAt: now - DAY, source: 'journal' },
  ]
  const states = new Map([['a', { state: 'dormant', protection: 'none' }]])
  const plan = planAutoArchive(entries, { now, retainDays: 90, states })
  assert.deepEqual(plan.map((item) => item.id), [], 'nothing moves: dormant, pinned, note and fresh all refused')
  const plan2 = planAutoArchive([entries[0]], { now, retainDays: 90 })
  assert.deepEqual(plan2.map((item) => item.id), ['a'])
  assert.deepEqual(planAutoArchive([entries[0]], { now, retainDays: 0 }), [], '0 disables archival')
})

await test('lifecycleOf derives superseded, archived and dormant from the store itself', () => {
  const now = Date.now()
  const entry = { id: 'mem_1', layer: 'daily', updatedAt: now - 40 * DAY }
  assert.equal(lifecycleOf(entry, { now }).state, 'active')
  assert.equal(lifecycleOf(entry, { now, dormantAfterDays: 30 }).state, 'dormant')
  assert.equal(lifecycleOf(entry, { now, dormantAfterDays: 30 }).reasons[0], 'stale=40d')
  const supersededBy = new Map([['mem_1', ['mem_2']]])
  assert.equal(lifecycleOf(entry, { supersededBy, now }).state, 'superseded')
  assert.equal(lifecycleOf(entry, { archivedIds: new Set(['mem_1']), now }).state, 'archived')
  // An explicit state beats everything derived.
  assert.equal(lifecycleOf(entry, { archivedIds: new Set(['mem_1']), now, states: new Map([['mem_1', { state: 'active', protection: 'none' }]]) }).state, 'active')
})

await test('a state record is visible on the store entry and survives a reload', async () => {
  const roots = await makeRoot()
  try {
    await seedJournal(roots)
    const store = new MemoryStore()
    const before = await store.load(roots)
    const entry = before.entries.find((item) => item.text === FACT_A)
    assert.equal(entry.lifecycle.state, 'active')

    await writeState(roots.global, { id: entry.id, state: 'dormant' })
    // No explicit invalidate: the signature includes the state file, so the next load
    // must notice the change on its own.
    const after = await store.load(roots)
    assert.equal(after.byId.get(entry.id).lifecycle.state, 'dormant')
  } finally {
    await rm(roots.global, { recursive: true, force: true })
  }
})

await test('recall skips dormant, archived and superseded entries but search still finds them', async () => {
  const now = Date.now()
  const entries = [
    { id: 'mem_a', layer: 'daily', topic: '构建与测试', text: '构建与测试 用 pnpm test', confidence: 0.8, updatedAt: now, lifecycle: { state: 'active', protection: 'none', reasons: [] } },
    { id: 'mem_b', layer: 'daily', topic: '构建与测试', text: '构建与测试 用 npm test', confidence: 0.8, updatedAt: now, lifecycle: { state: 'dormant', protection: 'none', reasons: [] } },
    { id: 'mem_c', layer: 'daily', topic: '构建与测试', text: '构建与测试 用 yarn test', confidence: 0.8, updatedAt: now, lifecycle: { state: 'superseded', protection: 'none', reasons: [] } },
  ]
  const index = buildIndex(entries)
  const result = recall({ entries, index, situation: { text: '构建与测试怎么跑' }, now })
  assert.deepEqual(result.chosen.map((item) => item.id), ['mem_a'])
  const gated = result.dropped.filter((item) => String(item.reason).startsWith('lifecycle:'))
  assert.deepEqual(gated.map((item) => item.reason).sort(), ['lifecycle:dormant', 'lifecycle:superseded'])
})

await test('auto archival cuts stale facts, keeps protected ones, and is restorable', async () => {
  const roots = await makeRoot()
  try {
    const journal = await seedJournal(roots, { ageDays: 200 })
    const store = new MemoryStore()
    const before = await store.load(roots)
    const a = before.entries.find((item) => item.text === FACT_A)
    const b = before.entries.find((item) => item.text === FACT_B)
    // Protect one of the two facts; only the other may be archived.
    await writeState(roots.global, { id: b.id, protection: 'manual' })
    const snapshot = await store.load(roots)

    const archived = await archiveStaleFacts({ roots, entries: snapshot.entries, states: snapshot.states, retainDays: 90 })
    assert.deepEqual(archived.map((item) => item.id), [a.id])

    const text = await readFile(journal, 'utf8')
    assert.ok(!text.includes(FACT_A), 'the archived fact line is gone from the journal')
    assert.ok(text.includes(FACT_B), 'the protected fact stays')

    store.invalidate(roots)
    const after = await store.load(roots)
    assert.equal(after.byId.has(a.id), false, 'the archived fact is no longer a live entry')
    assert.equal((await readArchiveIndex(roots.global)).has(a.id), true)
    const record = JSON.parse(await readFile(archiveRecordPath(roots.global, a.id), 'utf8'))
    assert.equal(record.text, FACT_A)

    const engine = fakeEngine(roots, store)
    const reply = await register(engine).handler({ agent: { id: 'ses_test' }, rawInput: `restore ${a.id}` })
    assert.equal(reply.kind, 'success')
    assert.match(reply.text, /archive/i)
    assert.match(await readFile(journal, 'utf8'), /dist 目录/, 'restore puts the fact back')
    assert.equal((await readArchiveIndex(roots.global)).has(a.id), false, 'the archive record is cleared')
  } finally {
    await rm(roots.global, { recursive: true, force: true })
  }
})

await test('an archived fact that is still recorded reads as archived once re-seeded', async () => {
  const roots = await makeRoot()
  try {
    await seedJournal(roots, { ageDays: 200 })
    const store = new MemoryStore()
    const before = await store.load(roots)
    const a = before.entries.find((item) => item.text === FACT_A)
    await archiveStaleFacts({ roots, entries: before.entries, states: before.states, retainDays: 90 })
    // Put the same fact back in a fresh journal without clearing the index: the label
    // must follow the index, not the file that happens to hold the text.
    await seedJournal(roots, { ageDays: 0, name: '2026-12-06' })
    store.invalidate(roots)
    const after = await store.load(roots)
    assert.equal(after.byId.get(a.id).lifecycle.state, 'archived')
  } finally {
    await rm(roots.global, { recursive: true, force: true })
  }
})

await test('/memory state reads and changes a state; /memory pin protects and unpin releases', async () => {
  const roots = await makeRoot()
  try {
    await seedJournal(roots)
    const store = new MemoryStore()
    const entry = (await store.load(roots)).entries.find((item) => item.text === FACT_A)
    const command = register(fakeEngine(roots, store))

    const read = await command.handler({ agent: { id: 'ses_test' }, rawInput: `state ${entry.id}` })
    assert.match(read.text, /active/)

    const changed = await command.handler({ agent: { id: 'ses_test' }, rawInput: `state ${entry.id} dormant` })
    assert.equal(changed.kind, 'success')
    assert.match(changed.text, /dormant/)
    assert.equal((await store.load(roots)).byId.get(entry.id).lifecycle.state, 'dormant')

    const bad = await command.handler({ agent: { id: 'ses_test' }, rawInput: `state ${entry.id} forgotten` })
    assert.equal(bad.kind, 'error', 'forgotten is not a settable state')

    const pinned = await command.handler({ agent: { id: 'ses_test' }, rawInput: `pin ${entry.id}` })
    assert.match(pinned.text, /保护/)
    assert.equal((await store.load(roots)).byId.get(entry.id).lifecycle.protection, 'manual')

    await command.handler({ agent: { id: 'ses_test' }, rawInput: `unpin ${entry.id}` })
    assert.equal((await store.load(roots)).byId.get(entry.id).lifecycle.protection, 'none')
  } finally {
    await rm(roots.global, { recursive: true, force: true })
  }
})

await test('/memory state with no id summarises what is not active', async () => {
  const roots = await makeRoot()
  try {
    await seedJournal(roots)
    const store = new MemoryStore()
    const entry = (await store.load(roots)).entries.find((item) => item.text === FACT_A)
    await writeState(roots.global, { id: entry.id, state: 'archived' })
    const reply = await register(fakeEngine(roots, store)).handler({ agent: { id: 'ses_test' }, rawInput: 'state' })
    assert.match(reply.text, /archived 1/)
    assert.match(reply.text, new RegExp(entry.id))
  } finally {
    await rm(roots.global, { recursive: true, force: true })
  }
})

await test('formatLifecycle stays silent for a plain active entry', () => {
  assert.equal(formatLifecycle({ state: 'active', protection: 'none', reasons: [] }), null)
  assert.match(formatLifecycle({ state: 'dormant', protection: 'none', reasons: ['stale=40d'] }), /dormant/)
  assert.match(formatLifecycle({ state: 'active', protection: 'manual', reasons: ['protection=manual'] }), /protected:manual/)
})

await test('the state of a fact follows its content id, not the file name', () => {
  assert.equal(makeFactId(FACT_A), makeFactId(`  ${FACT_A} <!-- ev ses=other t=9 conf=0.90 -->`))
})

if (failures.length > 0) {
  console.log(`\n${failures.length} failed, ${passed} passed`)
  for (const failure of failures) console.log(`\n--- ${failure.name} ---\n${failure.error.stack}`)
  process.exit(1)
}
console.log(`\n${passed} passed, 0 failed`)
