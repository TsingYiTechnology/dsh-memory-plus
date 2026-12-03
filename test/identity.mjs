/**
 * Fact identity tests (M3.5).
 *
 * A memory is its normalized text, not the file that happens to hold it. These
 * tests pin that down: the same fact written on two days, or twice inside one
 * file, is one entry with an evidence trail — never two entries that can never
 * merge, and never a budget spent twice in one recall block.
 *
 * Filesystem tests run against a temp directory, not the real store.
 */
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  makeFactId,
  makeLegacyFactId,
  normalizeFact,
  parseEvidence,
} from '../lib/entries.js'
import { buildIndex } from '../lib/indexer.js'
import { checkFact, GATE_DEFAULTS, hasLoneSurrogate, truncateCodePoints } from '../lib/gate.js'
import { recall } from '../lib/recall.js'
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

/** A throwaway roots pair: one directory used as both global and project root. */
async function makeRoots() {
  const dir = await mkdtemp(join(tmpdir(), 'gy-identity-'))
  await mkdir(join(dir, 'journal', 'daily'), { recursive: true })
  await mkdir(join(dir, '_meta'), { recursive: true })
  return { global: dir, project: dir, wsKey: 'ws_test' }
}

const FACT = 'H.264 的运动矢量推导必须按 8x8 与 8x4 分区分别验证。'

await test('normalizeFact folds whitespace, width and the evidence comment', () => {
  assert.equal(normalizeFact(`  ${FACT}  `), FACT)
  assert.equal(normalizeFact(`${FACT} <!-- ev ses=a t=1 conf=0.70 -->`), FACT)
  // Full-width punctuation normalizes to half-width, so two renderings share an id.
  assert.equal(makeFactId('构建ＡＢＣ，完成'), makeFactId('构建ABC,完成'))
  assert.equal(normalizeFact('   '), '')
})

await test('fact id ignores the file it was written to', () => {
  const a = makeFactId(FACT)
  const b = makeFactId(`${FACT} `)
  assert.equal(a, b)
  // The legacy scheme did NOT: two files produced two ids.
  assert.notEqual(makeLegacyFactId('a.md', FACT), makeLegacyFactId('b.md', FACT))
  assert.match(a, /^mem_[0-9a-f]{8}$/)
})

await test('the same fact in two daily files is one entry with support 2', async () => {
  const roots = await makeRoots()
  try {
    const daily = join(roots.global, 'journal', 'daily')
    await writeFile(join(daily, '2026-12-01.md'), `# 2026-12-01\n\n## 编解码\n- ${FACT} <!-- ev ses=A t=3 conf=0.70 -->\n`, 'utf8')
    await writeFile(join(daily, '2026-12-02.md'), `# 2026-12-02\n\n## 编解码\n- ${FACT} <!-- ev ses=B t=9 conf=0.80 -->\n`, 'utf8')

    const store = await new MemoryStore().load(roots)
    assert.equal(store.entries.length, 1, 'one fact must be one entry')

    const entry = store.entries[0]
    assert.equal(entry.support, 2, 'support is the number of sightings')
    assert.equal(entry.occurrences.length, 2)
    assert.deepEqual(entry.occurrences.map((o) => o.sessionId).sort(), ['A', 'B'])
    // The strongest observation wins; a later hedged restatement must not weaken it.
    assert.equal(entry.confidence, 0.8)
    assert.equal(entry.id, makeFactId(FACT))
  } finally {
    await rm(roots.global, { recursive: true, force: true })
  }
})

await test('a fact repeated twice in one file counts as one sighting', async () => {
  const roots = await makeRoots()
  try {
    const path = join(roots.global, 'journal', 'daily', '2026-12-01.md')
    await writeFile(path, `# d\n\n## 一\n- ${FACT} <!-- ev ses=A t=1 -->\n\n## 二\n- ${FACT} <!-- ev ses=A t=2 -->\n`, 'utf8')
    const store = await new MemoryStore().load(roots)
    assert.equal(store.entries.length, 1)
    // Two headings in one file are one file's opinion, not two independent ones.
    assert.equal(store.entries[0].support, 1)
  } finally {
    await rm(roots.global, { recursive: true, force: true })
  }
})

await test('recall never spends the budget twice on one fact', async () => {
  const now = Date.now()
  const one = { id: makeFactId(FACT), layer: 'daily', topic: '编解码', text: FACT, confidence: 0.7, updatedAt: now }
  // A caller-assembled list can still contain the same fact twice.
  const entries = [{ ...one }, { ...one, id: 'mem_forced', layer: 'project-note' }]
  const result = recall({
    entries,
    index: buildIndex(entries),
    situation: { text: 'H.264 运动矢量 8x4 分区还是失败', files: [] },
    options: { maxItems: 5, maxTokens: 2000, minScore: 0.2 },
  })
  assert.equal(result.chosen.length, 1)
  assert.ok(result.dropped.some((item) => item.reason === 'duplicate-of'))
})

await test('appendJournal does not restate a fact already in another file', async () => {
  const roots = await makeRoots()
  try {
    const store = new MemoryStore()
    const first = await store.appendJournal(roots, {
      scope: 'global', heading: '编解码', facts: [{ text: FACT }], now: new Date('2026-12-01T10:00:00Z'),
    })
    assert.deepEqual(first.added.length, 1)

    // Next day, the distiller proposes the same conclusion again.
    const second = await store.appendJournal(roots, {
      scope: 'global', heading: '编解码', facts: [{ text: `  ${FACT}  ` }], now: new Date('2026-12-02T10:00:00Z'),
    })
    assert.deepEqual(second.added, [], 'a restated fact must not be appended again')
    assert.equal(second.duplicates.length, 1)

    const loaded = await store.load(roots)
    assert.equal(loaded.entries.length, 1)
    assert.equal(loaded.entries[0].occurrences.length, 1)
  } finally {
    await rm(roots.global, { recursive: true, force: true })
  }
})

await test('a tombstone written against the legacy per-file id still hides the fact', async () => {
  const roots = await makeRoots()
  try {
    const path = join(roots.global, 'journal', 'daily', '2026-12-01.md')
    await writeFile(path, `# d\n\n## 编解码\n- ${FACT}\n`, 'utf8')
    // Deletion happened before the migration, so it recorded the old id.
    const legacy = makeLegacyFactId(path, FACT)
    await writeFile(
      join(roots.global, '_meta', 'forgotten.jsonl'),
      `${JSON.stringify({ id: legacy, ts: new Date().toISOString() })}\n`,
      'utf8',
    )
    const store = await new MemoryStore().load(roots)
    assert.equal(store.entries.length, 0, 'legacy tombstones must survive the id migration')
  } finally {
    await rm(roots.global, { recursive: true, force: true })
  }
})

await test('a tombstone on the new fact id hides every copy of it', async () => {
  const roots = await makeRoots()
  try {
    const daily = join(roots.global, 'journal', 'daily')
    await writeFile(join(daily, '2026-12-01.md'), `# a\n\n## x\n- ${FACT}\n`, 'utf8')
    await writeFile(join(daily, '2026-12-02.md'), `# b\n\n## x\n- ${FACT}\n`, 'utf8')
    await writeFile(
      join(roots.global, '_meta', 'forgotten.jsonl'),
      `${JSON.stringify({ id: makeFactId(FACT), ts: new Date().toISOString() })}\n`,
      'utf8',
    )
    const store = await new MemoryStore().load(roots)
    assert.equal(store.entries.length, 0)
  } finally {
    await rm(roots.global, { recursive: true, force: true })
  }
})

await test('support is derived from disk sightings, not the per-file constant', async () => {
  const roots = await makeRoots()
  try {
    const daily = join(roots.global, 'journal', 'daily')
    // Older code wrote `support=1` on the line even when the fact recurred.
    await writeFile(join(daily, '2026-12-01.md'), `# a\n\n## x\n- ${FACT} <!-- ev ses=A t=1 support=1 -->\n`, 'utf8')
    await writeFile(join(daily, '2026-12-02.md'), `# b\n\n## x\n- ${FACT} <!-- ev ses=B t=2 support=1 -->\n`, 'utf8')
    await writeFile(join(daily, '2026-12-03.md'), `# c\n\n## x\n- ${FACT} <!-- ev ses=C t=3 support=1 -->\n`, 'utf8')
    const store = await new MemoryStore().load(roots)
    assert.equal(store.entries[0].support, 3)
  } finally {
    await rm(roots.global, { recursive: true, force: true })
  }
})

await test('truncation cuts by code point and never leaves a lone surrogate', () => {
  // An emoji straddles the UTF-16 boundary that `.slice()` used to cut through.
  const raw = `${'a'.repeat(279)}😀 tail`
  assert.equal([...raw].length, 285)
  const cut = truncateCodePoints(raw, 280)
  assert.equal([...cut].length, 280)
  assert.doesNotMatch(cut, /[\uD800-\uDBFF](?![\uDC00-\uDFFF])/u, 'no unpaired high surrogate')
  assert.doesNotMatch(cut, /(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u, 'no unpaired low surrogate')
  // CJK Ext-B (U+20000) is also two code units; a 281-point input must lose its tail.
  const extB = truncateCodePoints(`${'b'.repeat(280)}𠀀`, 280)
  assert.equal([...extB].length, 280)
  assert.ok(extB.endsWith('b'), 'the split character is dropped whole')
  assert.ok(!extB.includes('𠀀'))

  // Short facts are untouched, including their internal spacing.
  assert.equal(truncateCodePoints('  构建  前先跑 pnpm  ', 280), '构建 前先跑 pnpm')
  assert.equal(truncateCodePoints('', 280), '')
})

await test('the gate rejects a lone surrogate instead of storing replacement chars', () => {
  const gate = GATE_DEFAULTS
  assert.equal(checkFact('这是一条足够长的事实内容用来避免符号比例检查干扰', { gate }).ok, true)
  // Long enough that the symbol-heavy check cannot be what rejects it: the lone
  // surrogate alone must trip the encoding rule.
  const lone = checkFact(`这是一条足够长的事实内容用来避免符号比例检查干扰\uD83D`, { gate })
  assert.equal(lone.ok, false)
  assert.equal(lone.code, 'G1-encoding')
  assert.equal(lone.reason, 'lone-surrogate')
  // Ordinary emoji are legal content, not an encoding error. (Matching the raw
  // code-unit range without the `u` flag rejected these; such a pair is correct.)
  assert.equal(checkFact('这条记录里包含表情😀以及说明', { gate }).ok, true)
  assert.equal(hasLoneSurrogate('表情😀合法'), false)
  assert.equal(hasLoneSurrogate('表情\uD83D'), true)
})

await test('a truncated fact keeps a parseable evidence comment', async () => {
  const roots = await makeRoots()
  try {
    const long = `${FACT}${'补充说明'.repeat(80)}`
    const cut = truncateCodePoints(long, 280)
    const store = new MemoryStore()
    await store.appendJournal(roots, {
      scope: 'global', heading: '编解码',
      facts: [{ text: cut, evidence: { sessionId: 'ses_A', turn: 3, confidence: 0.7 } }],
      now: new Date('2026-12-01T10:00:00Z'),
    })
    const { readFile } = await import('node:fs/promises')
    const text = await readFile(join(roots.global, 'journal', 'daily', '2026-12-01.md'), 'utf8')
    const bullet = text.split('\n').find((line) => line.startsWith('- '))
    const evidence = parseEvidence(bullet)
    assert.ok(evidence, 'evidence survives truncation')
    assert.equal(evidence.sessionId, 'ses_A')
    assert.ok([...cut].length <= 280)
  } finally {
    await rm(roots.global, { recursive: true, force: true })
  }
})

console.log(`\n${passed} passed, ${failures.length} failed`)
if (failures.length > 0) {
  for (const failure of failures) console.error(failure.error)
  process.exitCode = 1
}
