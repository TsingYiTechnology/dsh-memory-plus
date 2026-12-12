/**
 * Consolidation tests: journal facts about one subject become one note that links back
 * to every fact, deterministically, and a second pass updates rather than duplicates.
 */
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { registerCommands } from '../lib/commands.js'
import {
  CONSOLIDATION_DEFAULTS,
  abstractConclusion,
  buildConsolidationPrompt,
  consolidate,
  groupForConsolidation,
  planConsolidation,
  subjectSlug,
} from '../lib/consolidation.js'
import { parseDocument } from '../lib/entries.js'
import { LAYOUT, ensureLayout } from '../lib/paths.js'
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

const DAY = 86_400_000
const FACTS = [
  'pnpm-lock.yaml 必须提交到仓库',
  'pnpm-lock.yaml 冲突时不要手改，重新 install',
  'pnpm-lock.yaml 更新后要跑一次构建验证',
  '部署用 docker compose 启动',
]

async function makeRoots() {
  const global = await mkdtemp(join(tmpdir(), 'gy-consol-g-'))
  const project = await mkdtemp(join(tmpdir(), 'gy-consol-p-'))
  await ensureLayout(global)
  await ensureLayout(project)
  return { global, project, wsKey: 'ws_consol' }
}

// The store only reads recent journals, so a fixture must be dated "now" or the
// facts silently fall outside the hot window and every assertion below becomes vacuous.
async function seed(roots, { facts = FACTS, day = new Date().toISOString().slice(0, 10) } = {}) {
  const path = join(roots.project, LAYOUT.daily, `${day}.md`)
  await writeFile(path, ['## ' + day, '', ...facts.map((fact, index) => `- ${fact} <!-- ev ses=ses_${index} t=1 conf=0.80 -->`), ''].join('\n'))
  return path
}

await test('facts about one subject group together and unrelated facts stay out', () => {
  const now = Date.now()
  const entries = FACTS.map((text, index) => ({
    id: `mem_${index}`,
    layer: 'daily',
    text,
    updatedAt: now + index * DAY,
    lifecycle: { state: 'active', protection: 'none', reasons: [] },
  }))
  const groups = groupForConsolidation(entries)
  assert.ok(groups.length >= 1)
  const lock = groups.find((group) => group.anchors.some((anchor) => anchor.includes('pnpm-lock')))
  assert.ok(lock, 'the lockfile facts form a group')
  assert.equal(lock.entries.length, 3)
  assert.equal(lock.entries.some((entry) => entry.text.includes('docker')), false, 'the deploy fact is not evidence')
})

await test('retired facts are never consolidated', () => {
  const entries = FACTS.map((text, index) => ({
    id: `mem_${index}`,
    layer: 'daily',
    text,
    updatedAt: Date.now(),
    lifecycle: { state: index === 0 ? 'archived' : 'active', protection: 'none', reasons: [] },
  }))
  // Two of the three lockfile facts survive as active, one short of the threshold.
  const groups = groupForConsolidation(entries).filter((item) => item.anchors.some((anchor) => anchor.includes('pnpm-lock')))
  assert.equal(groups.length, 0, 'a retired fact must not carry a conclusion')
})

await test('the conclusion is an abstraction and does not copy the raw facts', () => {
  const group = { subject: 'pnpm-lock.yaml', anchors: ['pnpm-lock.yaml', 'pnpm'], entries: FACTS.slice(0, 3).map((text, index) => ({ id: `m${index}`, text })) }
  const lines = abstractConclusion(group)
  assert.equal(lines.length, 1, 'one abstract line, not a copy of the journal')
  assert.match(lines[0], /关于「pnpm-lock\.yaml」/, 'the subject names the conclusion')
  assert.match(lines[0], /pnpm/, 'the shared anchors are named')
  // Copying a fact verbatim would let the store merge the note and the journal fact
  // under one id, losing the journal occurrence's provenance.
  for (const fact of FACTS.slice(0, 3)) assert.equal(lines.some((line) => line.includes(fact)), false)
})

await test('planConsolidation points every note at the facts that produced it', () => {
  const entries = FACTS.map((text, index) => ({
    id: `mem_${index}`,
    layer: 'daily',
    text,
    updatedAt: Date.now() + index * DAY,
    lifecycle: { state: 'active', protection: 'none', reasons: [] },
  }))
  const plans = planConsolidation(entries)
  const lock = plans.find((plan) => plan.topic.includes('pnpm-lock'))
  assert.equal(lock.derivedFrom.length, 3)
  assert.deepEqual(lock.derivedFrom, lock.entries.map((entry) => entry.id))
})

await test('consolidate writes one note with derived_from and keeps the journal untouched', async () => {
  const roots = await makeRoots()
  try {
    const journal = await seed(roots)
    const original = await readFile(journal, 'utf8')
    const store = new MemoryStore()
    const result = await consolidate({ store, roots })
    assert.ok(result.consolidated.length >= 1)

    const lock = result.consolidated.find((item) => item.topic.includes('pnpm-lock'))
    assert.ok(lock, 'the lockfile subject was consolidated')
    const doc = parseDocument(await readFile(lock.path, 'utf8'))
    assert.equal(doc.data.layer, 'project-note')
    assert.equal(doc.data.source, 'consolidated')
    assert.equal(doc.data.derived_from.length, 3, 'all three facts are recorded as evidence')
    assert.match(doc.body, /关于「pnpm-lock\.yaml」/)

    assert.equal(await readFile(journal, 'utf8'), original, 'the original journal is byte-identical')

    // The note is a real store entry with its evidence attached.
    const snapshot = await store.load(roots)
    const note = snapshot.entries.find((entry) => entry.text.startsWith('关于「pnpm-lock.yaml」'))
    assert.ok(note, 'the conclusion line is an entry')
    assert.equal(note.derivedFrom.length, 3)
  } finally {
    await rm(roots.global, { recursive: true, force: true })
    await rm(roots.project, { recursive: true, force: true })
  }
})

await test('consolidating an unchanged store twice writes nothing the second time', async () => {
  const roots = await makeRoots()
  try {
    await seed(roots)
    const store = new MemoryStore()
    const first = await consolidate({ store, roots })
    const firstLock = first.consolidated.find((item) => item.topic.includes('pnpm-lock'))
    assert.ok(firstLock)
    const before = await readFile(firstLock.path, 'utf8')

    // The subject is already summarised: the second pass must not write a second
    // conclusion, and must not feed its own output back in as new evidence.
    const second = await consolidate({ store, roots })
    const secondLock = second.consolidated.find((item) => item.topic.includes('pnpm-lock'))
    assert.equal(secondLock, undefined, 'a consolidated subject is not consolidated again')
    assert.equal(await readFile(firstLock.path, 'utf8'), before, 'the note is unchanged')
    const tally = before.split('\n').filter((line) => line.startsWith('- 关于「pnpm-lock.yaml」')).length
    assert.equal(tally, 1, 'the conclusion line appears once')
  } finally {
    await rm(roots.global, { recursive: true, force: true })
    await rm(roots.project, { recursive: true, force: true })
  }
})

await test('a new fact about an already-consolidated subject updates that same note', async () => {
  const roots = await makeRoots()
  try {
    await seed(roots)
    const store = new MemoryStore()
    const first = await consolidate({ store, roots })
    const firstLock = first.consolidated.find((item) => item.topic.includes('pnpm-lock'))
    // A fourth fact about the same subject arrives.
    await writeFile(join(roots.project, LAYOUT.daily, `${new Date().toISOString().slice(0, 10)}.md`), [
      '## more', '', '- pnpm-lock.yaml 每次依赖变动都要重新生成 <!-- ev ses=ses_9 t=1 conf=0.80 -->', '',
    ].join(String.fromCharCode(10)), { flag: 'a' })
    store.invalidate(roots)
    const second = await consolidate({ store, roots })
    const secondLock = second.consolidated.find((item) => item.topic.includes('pnpm-lock'))
    assert.ok(secondLock, 'the subject is consolidated again once new evidence exists')
    assert.equal(secondLock.path, firstLock.path, 'one subject keeps one document')
    const doc = parseDocument(await readFile(secondLock.path, 'utf8'))
    // The new fact is evidence, not quoted text: the note points at it via derived_from.
    assert.equal(doc.data.derived_from.length, 4, 'all four facts are now evidence')
    const snapshot = await store.load(roots)
    const newFact = snapshot.entries.find((entry) => entry.text.includes('每次依赖变动'))
    assert.ok(newFact, 'the new fact is still a journal entry of its own')
    assert.ok(doc.data.derived_from.includes(newFact.id), 'the note names it as evidence')
  } finally {
    await rm(roots.global, { recursive: true, force: true })
    await rm(roots.project, { recursive: true, force: true })
  }
})

await test('an abstractor may reword the conclusion but never the evidence set', async () => {
  const roots = await makeRoots()
  try {
    await seed(roots)
    const store = new MemoryStore()
    const result = await consolidate({
      store,
      roots,
      abstractor: async () => ['锁文件是团队共享的构建契约。'],
    })
    const lock = result.consolidated.find((item) => item.topic.includes('pnpm-lock'))
    const doc = parseDocument(await readFile(lock.path, 'utf8'))
    assert.match(doc.body, /锁文件是团队共享的构建契约/)
    assert.equal(doc.data.derived_from.length, 3, 'the model cannot change what the note points at')
  } finally {
    await rm(roots.global, { recursive: true, force: true })
    await rm(roots.project, { recursive: true, force: true })
  }
})

await test('a failing abstractor falls back to the deterministic conclusion', async () => {
  const roots = await makeRoots()
  try {
    await seed(roots)
    const store = new MemoryStore()
    const result = await consolidate({
      store,
      roots,
      abstractor: async () => { throw new Error('model unavailable') },
    })
    const lock = result.consolidated.find((item) => item.topic.includes('pnpm-lock'))
    assert.match(parseDocument(await readFile(lock.path, 'utf8')).body, /关于「pnpm-lock\.yaml」/)
  } finally {
    await rm(roots.global, { recursive: true, force: true })
    await rm(roots.project, { recursive: true, force: true })
  }
})

await test('consolidation refuses to run without a project root or when disabled', async () => {
  const roots = await makeRoots()
  try {
    const store = new MemoryStore()
    const noProject = await consolidate({ store, roots: { global: roots.global, project: null, wsKey: 'x' } })
    assert.equal(noProject.skipped, 'no-project')
    const disabled = await consolidate({ store, roots, config: { enabled: false } })
    assert.equal(disabled.skipped, 'disabled')
  } finally {
    await rm(roots.global, { recursive: true, force: true })
    await rm(roots.project, { recursive: true, force: true })
  }
})

await test('/memory consolidate reports the notes and the facts behind them', async () => {
  const roots = await makeRoots()
  try {
    await seed(roots)
    const store = new MemoryStore()
    const command = registerCommands({ commands: { register: (definition) => definition } }, { rootsFor: () => roots, store, config: {}, gateConfig: () => ({}) })
    const reply = await command.handler({ agent: { id: 'ses_test' }, rawInput: 'consolidate' })
    assert.equal(reply.kind, 'success')
    assert.match(reply.text, /已巩固 \d+ 个主题/)
    assert.match(reply.text, /pnpm-lock/)
  } finally {
    await rm(roots.global, { recursive: true, force: true })
    await rm(roots.project, { recursive: true, force: true })
  }
})

await test('the abstraction prompt forbids inventing facts', () => {
  const prompt = buildConsolidationPrompt({ topic: 'pnpm-lock.yaml', entries: [{ text: FACTS[0] }] })
  assert.match(prompt, /不要引入任何事实中不存在的信息/)
  assert.match(prompt, new RegExp(FACTS[0].replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))
})

await test('subjectSlug keeps two different subjects apart', () => {
  assert.notEqual(subjectSlug('pnpm-lock.yaml'), subjectSlug('构建'))
  assert.equal(subjectSlug('构建'), '构建')
})

await test('the consolidation threshold is a named default, not a literal', () => {
  assert.equal(true, Number.isInteger(CONSOLIDATION_DEFAULTS.minFacts))
  assert.ok(CONSOLIDATION_DEFAULTS.minFacts >= 2)
})

if (failures.length > 0) {
  console.log(`\n${failures.length} failed, ${passed} passed`)
  for (const failure of failures) console.log(`\n--- ${failure.name} ---\n${failure.error.stack}`)
  process.exit(1)
}
console.log(`\n${passed} passed, 0 failed`)
