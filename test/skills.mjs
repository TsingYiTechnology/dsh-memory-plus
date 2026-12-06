/**
 * Skill tests: the skill layer is read like any other layer, explicit writes land in
 * `skills/`, and promotion needs support + distinct sessions before it fires.
 */
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { formatFact } from '../lib/entries.js'
import { GATE_DEFAULTS } from '../lib/gate.js'
import { ensureLayout } from '../lib/paths.js'
import { promotionCandidates, promoteSkills, sessionCount } from '../lib/skills.js'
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

async function makeRoots() {
  const global = await mkdtemp(join(tmpdir(), 'gy-skills-global-'))
  const project = await mkdtemp(join(tmpdir(), 'gy-skills-project-'))
  await ensureLayout(global)
  await ensureLayout(project)
  return { global, project, wsKey: 'ws_test' }
}

const FACT = 'Always run pnpm test before committing'

async function seedSightings(roots) {
  await writeFile(
    join(roots.global, 'journal', 'daily', '2026-12-05.md'),
    `# 2026-12-05\n\n## 构建\n${formatFact(FACT, { sessionId: 's1', turn: 1, confidence: 0.8, service: 'user-confirmed' })}\n`,
  )
  await writeFile(
    join(roots.global, 'journal', 'daily', '2026-12-06.md'),
    `# 2026-12-06\n\n## 构建\n${formatFact(FACT, { sessionId: 's2', turn: 2, confidence: 0.8, service: 'user-confirmed' })}\n`,
  )
}

await test('a skill document is loaded as its own layer', async () => {
  const roots = await makeRoots()
  try {
    const store = new MemoryStore()
    await store.writeSkill(roots, { topic: '构建', facts: ['Run pnpm build for production'], confidence: 0.9, source: 'manual' })
    const snapshot = await store.load(roots)
    const skill = snapshot.entries.find((entry) => entry.layer === 'skill')
    assert.ok(skill)
    assert.match(skill.text, /pnpm build/)
    assert.equal(skill.topic, '构建')
  } finally {
    await rm(roots.global, { recursive: true, force: true })
    await rm(roots.project, { recursive: true, force: true })
  }
})

await test('two sessions give a stronger evidence trail than one', async () => {
  const roots = await makeRoots()
  try {
    await seedSightings(roots)
    const store = new MemoryStore()
    const snapshot = await store.load(roots)
    const entry = snapshot.entries.find((item) => item.text === FACT)
    assert.equal(entry.support, 2)
    assert.equal(sessionCount(entry), 2)
  } finally {
    await rm(roots.global, { recursive: true, force: true })
    await rm(roots.project, { recursive: true, force: true })
  }
})

await test('promotion writes a skill file and keeps the original journal', async () => {
  const roots = await makeRoots()
  try {
    await seedSightings(roots)
    const store = new MemoryStore()
    const result = await promoteSkills({
      store,
      roots,
      config: { promote: true, minSupport: 2, minSessions: 2, minConfidence: 0.6 },
      gate: GATE_DEFAULTS,
    })
    assert.equal(result.promoted.length, 1)
    assert.equal(result.paths.length, 1)
    const skill = await readFile(result.paths[0], 'utf8')
    assert.match(skill, /layer: skill/)
    assert.match(skill, /pnpm test before committing/)
    assert.match(skill, /derived_from:/)
    const original = await readFile(join(roots.global, 'journal', 'daily', '2026-12-05.md'), 'utf8')
    assert.match(original, /pnpm test before committing/)

    const after = await store.load(roots)
    assert.equal(after.counts.skill, 1)
    assert.equal(after.entries.find((entry) => entry.text === FACT).layer, 'skill')
  } finally {
    await rm(roots.global, { recursive: true, force: true })
    await rm(roots.project, { recursive: true, force: true })
  }
})

await test('one session or a high support floor blocks promotion', async () => {
  const roots = await makeRoots()
  try {
    await seedSightings(roots)
    const store = new MemoryStore()
    const snapshot = await store.load(roots)
    const single = promotionCandidates(
      snapshot.entries.map((entry) => ({ ...entry, occurrences: entry.occurrences.slice(0, 1) })),
      { minSupport: 1, minSessions: 2, minConfidence: 0.6 },
      GATE_DEFAULTS,
    )
    assert.equal(single.length, 0)

    const strict = promotionCandidates(snapshot.entries, { minSupport: 3, minSessions: 2, minConfidence: 0.6 }, GATE_DEFAULTS)
    assert.equal(strict.length, 0)

    const result = await promoteSkills({
      store,
      roots,
      config: { promote: false, minSupport: 1, minSessions: 1, minConfidence: 0 },
      gate: GATE_DEFAULTS,
    })
    assert.equal(result.promoted.length, 0)
  } finally {
    await rm(roots.global, { recursive: true, force: true })
    await rm(roots.project, { recursive: true, force: true })
  }
})

await test('a second promotion does not duplicate an already-promoted skill', async () => {
  const roots = await makeRoots()
  try {
    await seedSightings(roots)
    const config = { promote: true, minSupport: 2, minSessions: 2, minConfidence: 0.6 }
    const store = new MemoryStore()
    await promoteSkills({ store, roots, config, gate: GATE_DEFAULTS })
    const again = await promoteSkills({ store, roots, config, gate: GATE_DEFAULTS })
    assert.equal(again.promoted.length, 0)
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
