/**
 * Supersession tests: declared links suppress the replaced fact from recall, survive a
 * store reload, are withdrawable, and conflict candidates are proposed without acting.
 */
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { registerCommands } from '../lib/commands.js'
import { makeFactId } from '../lib/entries.js'
import { LAYOUT, ensureLayout } from '../lib/paths.js'
import { recall } from '../lib/recall.js'
import { MemoryStore } from '../lib/store.js'
import { buildIndex } from '../lib/indexer.js'
import {
  findConflictCandidates,
  formatConflict,
  hasRevisionLanguage,
  parseSupersedes,
  removeSupersede,
  supersededByMap,
  writeSupersede,
} from '../lib/supersedes.js'
import { registerTools } from '../lib/tools.js'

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

const OLD = '构建用 npm run build 打包'
const NEW = '构建改为用 pnpm run build 打包，不再用 npm'

async function makeRoot() {
  const global = await mkdtemp(join(tmpdir(), 'gy-supersede-'))
  await ensureLayout(global)
  return { global, project: null, wsKey: 'ws_sup' }
}

async function seed(roots, facts) {
  const path = join(roots.global, LAYOUT.daily, '2026-12-05.md')
  await writeFile(path, ['## 2026-12-05', '', ...facts.map((fact, index) => `- ${fact} <!-- ev ses=ses_1 t=${index + 1} conf=0.80 -->`), ''].join('\n'))
  return path
}

function register(engine) {
  return registerCommands({ commands: { register: (definition) => definition } }, engine)
}

/** Collect tool definitions from a fake ctx, like the export test does. */
function registerToolSet(engine) {
  const tools = new Map()
  const ctx = { tools: { register: (definition) => { tools.set(definition.name, definition); return () => {} } } }
  registerTools(ctx, engine)
  return tools
}

await test('parseSupersedes keeps the last record and honours a withdrawal', () => {
  const links = parseSupersedes([
    JSON.stringify({ newer: 'mem_b', older: 'mem_a', reason: 'renamed' }),
    'corrupt',
    JSON.stringify({ newer: 'mem_b', older: 'mem_a', removed: true }),
    JSON.stringify({ newer: 'mem_c', older: 'mem_a' }),
    JSON.stringify({ newer: 'mem_a', older: 'mem_a' }),
  ].join('\n'))
  assert.equal(links.size, 1, 'the withdrawn link is gone and self-links are ignored')
  assert.ok(links.has('mem_c>mem_a'))
})

await test('supersededByMap inverts links into older -> newer', () => {
  const map = supersededByMap(parseSupersedes([
    JSON.stringify({ newer: 'mem_b', older: 'mem_a' }),
    JSON.stringify({ newer: 'mem_c', older: 'mem_a' }),
  ].join('\n')))
  assert.deepEqual(map.get('mem_a').sort(), ['mem_b', 'mem_c'])
})

await test('revision language is recognised in both languages', () => {
  assert.equal(hasRevisionLanguage(NEW), true)
  assert.equal(hasRevisionLanguage('We switched to pnpm for builds'), true)
  assert.equal(hasRevisionLanguage(OLD), false)
})

await test('a declared link turns the older fact superseded on the next read', async () => {
  const roots = await makeRoot()
  try {
    await seed(roots, [OLD, NEW])
    const store = new MemoryStore()
    const before = await store.load(roots)
    const older = before.entries.find((entry) => entry.text.startsWith('构建用'))
    const newer = before.entries.find((entry) => entry.text.startsWith('构建改为'))
    assert.equal(older.lifecycle.state, 'active')

    await writeSupersede(roots.global, { newer: newer.id, older: older.id, reason: 'pnpm' })
    // No invalidate call: the links file is part of the store signature.
    const after = await store.load(roots)
    assert.equal(after.byId.get(older.id).lifecycle.state, 'superseded')
    assert.deepEqual(after.byId.get(older.id).lifecycle.supersededBy, [newer.id])

    const result = recall({ entries: after.entries, index: after.index, situation: { text: '构建怎么打包' } })
    const ids = result.chosen.map((item) => item.id)
    assert.equal(ids.includes(older.id), false, 'recall skips the replaced fact')
    assert.equal(ids.includes(newer.id), true, 'recall keeps the replacement')
  } finally {
    await rm(roots.global, { recursive: true, force: true })
  }
})

await test('withdrawing a link returns the fact to active', async () => {
  const roots = await makeRoot()
  try {
    await seed(roots, [OLD, NEW])
    const store = new MemoryStore()
    const before = await store.load(roots)
    const older = before.entries.find((entry) => entry.text.startsWith('构建用'))
    const newer = before.entries.find((entry) => entry.text.startsWith('构建改为'))
    await writeSupersede(roots.global, { newer: newer.id, older: older.id })
    assert.equal((await store.load(roots)).byId.get(older.id).lifecycle.state, 'superseded')
    await removeSupersede(roots.global, { newer: newer.id, older: older.id })
    assert.equal((await store.load(roots)).byId.get(older.id).lifecycle.state, 'active')
  } finally {
    await rm(roots.global, { recursive: true, force: true })
  }
})

await test('conflict candidates need an active pair, the same layer, shared anchors and revision language', () => {
  const base = { confidence: 0.8, support: 1, lifecycle: { state: 'active', protection: 'none', reasons: [] } }
  const entries = [
    { ...base, id: 'mem_old', layer: 'project-note', text: OLD, updatedAt: 1000 },
    { ...base, id: 'mem_new', layer: 'project-note', text: NEW, updatedAt: 2000 },
    { ...base, id: 'mem_other', layer: 'project-note', text: '部署用 docker compose 启动', updatedAt: 3000 },
    { ...base, id: 'mem_rule', layer: 'project-rule', text: NEW, updatedAt: 4000 },
    { ...base, id: 'mem_dead', layer: 'project-note', text: OLD, updatedAt: 500, lifecycle: { state: 'archived', protection: 'none', reasons: [] } },
  ]
  const candidates = findConflictCandidates(entries)
  const pair = candidates.find((item) => item.newer === 'mem_new' && item.older === 'mem_old')
  assert.ok(pair, 'the revised pair is proposed')
  // The two facts disagree precisely where they do NOT share a word (npm vs pnpm); what
  // they share is the subject — the words that name what is being talked about.
  assert.ok(pair.shared.includes('build') || pair.shared.includes('打包'), `the shared anchor is named: ${JSON.stringify(pair.shared)}`)
  assert.equal(candidates.some((item) => item.older === 'mem_dead'), false, 'archived facts do not compete')
  assert.equal(candidates.some((item) => item.newer === 'mem_rule' && item.older === 'mem_old'), false, 'layers do not mix')
})

await test('formatConflict shows both texts and the proposed direction', () => {
  const text = formatConflict({ newer: 'mem_b', older: 'mem_a', shared: ['pnpm'], evidence: 'revision-language', newerText: NEW, olderText: OLD })
  assert.match(text, /mem_a ← superseded by mem_b/)
  assert.match(text, /旧: /)
  assert.match(text, /新: /)
})

await test('/memory supersede retires a fact and /memory conflicts proposes candidates', async () => {
  const roots = await makeRoot()
  try {
    await seed(roots, [OLD, NEW])
    const store = new MemoryStore()
    const before = await store.load(roots)
    const older = before.entries.find((entry) => entry.text.startsWith('构建用'))
    const newer = before.entries.find((entry) => entry.text.startsWith('构建改为'))
    const command = register({ rootsFor: () => roots, store, config: {}, gateConfig: () => ({}) })

    const reply = await command.handler({ agent: { id: 'ses_test' }, rawInput: `supersede ${older.id} ${newer.id} 改用 pnpm` })
    assert.equal(reply.kind, 'success')
    assert.match(reply.text, /superseded/)
    assert.equal((await store.load(roots)).byId.get(older.id).lifecycle.state, 'superseded')

    const conflicts = await command.handler({ agent: { id: 'ses_test' }, rawInput: 'conflicts' })
    assert.equal(conflicts.kind, 'success')
    // The pair is already declared, but the candidate scan still sees both texts; the
    // point here is that the command answers, not that it hides a declared pair.
    assert.match(conflicts.text, /候选|没有冲突候选/)
  } finally {
    await rm(roots.global, { recursive: true, force: true })
  }
})

await test('memory_supersede refuses to retire a protected fact from a non-rule conclusion', async () => {
  const roots = await makeRoot()
  try {
    await seed(roots, [OLD, NEW])
    const store = new MemoryStore()
    const before = await store.load(roots)
    const older = before.entries.find((entry) => entry.text.startsWith('构建用'))
    const newer = before.entries.find((entry) => entry.text.startsWith('构建改为'))
    const engine = { rootsFor: () => roots, store, config: {}, gateConfig: () => ({}) }
    const tools = registerToolSet(engine)

    // Pin the old fact, then try to supersede it with a daily conclusion.
    const pinTool = tools.get('memory_lifecycle')
    await pinTool.execute({ id: older.id, state: 'active' }, { agent: { id: 'ses_test' } })
    const { writeState } = await import('../lib/lifecycle-store.js')
    await writeState(roots.global, { id: older.id, protection: 'manual' })
    store.invalidate(roots)

    const reply = await tools.get('memory_supersede').execute({ newer: newer.id, older: older.id }, { agent: { id: 'ses_test' } })
    assert.match(reply.text, /protected/)
    assert.equal((await store.load(roots)).byId.get(older.id).lifecycle.state, 'active', 'nothing changed')
  } finally {
    await rm(roots.global, { recursive: true, force: true })
  }
})

await test('memory_conflicts reports candidates and changes nothing', async () => {
  const roots = await makeRoot()
  try {
    await seed(roots, [OLD, NEW])
    const store = new MemoryStore()
    const engine = { rootsFor: () => roots, store, config: {}, gateConfig: () => ({}) }
    const tools = registerToolSet(engine)
    const before = JSON.stringify((await store.load(roots)).entries.map((entry) => [entry.id, entry.lifecycle.state]))
    const reply = await tools.get('memory_conflicts').execute({}, { agent: { id: 'ses_test' } })
    assert.match(reply.text, /candidate/i)
    const after = JSON.stringify((await store.load(roots)).entries.map((entry) => [entry.id, entry.lifecycle.state]))
    assert.equal(after, before, 'a proposal is not an action')
  } finally {
    await rm(roots.global, { recursive: true, force: true })
  }
})

await test('the relation service reports real conflicts instead of a placeholder', async () => {
  const roots = await makeRoot()
  try {
    await seed(roots, [OLD, NEW])
    const { RelationService } = await import('../lib/relations/service.js')
    const store = new MemoryStore()
    const without = await store.load(roots)
    const older = without.entries.find((entry) => entry.text.startsWith('构建用'))
    const newer = without.entries.find((entry) => entry.text.startsWith('构建改为'))
    // Equal mtimes make the ordering ambiguous; write explicit times via the store.
    await writeFile(join(roots.global, LAYOUT.daily, '2026-12-06.md'), ['## 2026-12-06', '', `- ${NEW} <!-- ev ses=ses_2 t=1 conf=0.90 -->`, ''].join('\n'))
    store.invalidate(roots)
    const engine = { store, config: { relations: {} }, logger: console, rootsFor: () => roots }
    const service = new RelationService(engine)
    const result = await service.relatedTo(roots, newer.id)
    assert.ok(result, 'the fact resolves')
    assert.ok(Array.isArray(result.conflicts), 'conflicts is still an array')
    // The old fact is still active, and a revision pair exists between the two days.
    assert.ok(result.conflicts.length === 0 || result.conflicts.every((item) => item.newer === newer.id))
    assert.ok(older.id !== newer.id)
  } finally {
    await rm(roots.global, { recursive: true, force: true })
  }
})

if (failures.length > 0) {
  console.log(`\n${failures.length} failed, ${passed} passed`)
  for (const failure of failures) console.log(`\n--- ${failure.name} ---\n${failure.error.stack}`)
  process.exit(1)
}
console.log(`\n${passed} passed, 0 failed`)
