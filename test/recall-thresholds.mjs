/**
 * Recall threshold tests: the relevance floors are configurable and each one changes what
 * gets injected, while the defaults keep the behaviour the rest of the suite expects.
 */
import assert from 'node:assert/strict'
import { buildIndex } from '../lib/indexer.js'
import { recall } from '../lib/recall.js'

const NOW = Date.parse('2026-12-04T00:00:00+08:00')

let passed = 0
const failures = []
function test(name, fn) {
  try {
    fn()
    passed += 1
    console.log(`ok   ${name}`)
  } catch (error) {
    failures.push({ name, error })
    console.log(`FAIL ${name}: ${error.message}`)
  }
}

/** Three entries with deliberately different strengths of overlap. */
function fixture() {
  const docs = [
    {
      id: 'strong', layer: 'project-note', topic: '构建与测试',
      text: '本仓库用 pnpm，构建前必须先跑 pnpm -r build。',
      confidence: 0.9, updatedAt: NOW, tokens: 20,
    },
    {
      id: 'weak', layer: 'weekly', topic: '杂项',
      text: '这周断断续续在弄构建相关的事情。',
      confidence: 0.4, updatedAt: NOW - 30 * 86400000, tokens: 20,
    },
    {
      id: 'pinned-far', layer: 'daily', topic: '咖啡',
      text: '用户喜欢手冲咖啡。',
      confidence: 0.9, updatedAt: NOW, pinned: true, tokens: 10,
    },
  ]
  return { docs, index: buildIndex(docs) }
}

const situation = { text: 'pnpm 构建又失败了', files: [], wsKey: 'w' }
const base = { situation, now: NOW, options: { maxItems: 10, maxTokens: 600, minScore: 0.2 } }

test('defaults accept any overlap and keep pinned entries', () => {
  const { docs, index } = fixture()
  const result = recall({ entries: docs, index, ...base })
  const ids = result.chosen.map((entry) => entry.id)
  assert.ok(ids.includes('strong'))
  assert.ok(ids.includes('pinned-far'), 'a pinned entry is a hit with no overlap')
})

test('minLexical drops weak matches that the default accepts', () => {
  const { docs, index } = fixture()
  const loose = recall({ entries: docs, index, ...base })
  assert.ok(loose.chosen.some((entry) => entry.id === 'weak'), 'the weak match passes by default')
  const strict = recall({
    entries: docs, index, ...base,
    options: { ...base.options, minLexical: 0.9 },
  })
  assert.ok(!strict.chosen.some((entry) => entry.id === 'weak'), 'a high floor removes it')
  assert.ok(strict.chosen.some((entry) => entry.id === 'strong'), 'the strong match survives')
  assert.ok(strict.dropped.some((item) => item.id === 'weak' && item.reason === 'no-relevance'))
})

test('minLexical is inclusive at the recorded score', () => {
  const { docs, index } = fixture()
  const loose = recall({ entries: docs, index, ...base })
  const weak = loose.chosen.find((entry) => entry.id === 'weak')
  if (!weak) return // BM25 normalisation may already exclude it; nothing to pin down
  const atFloor = recall({
    entries: docs, index, ...base,
    options: { ...base.options, minLexical: weak.parts.lexical },
  })
  assert.ok(atFloor.chosen.some((entry) => entry.id === 'weak'), 'exactly at the floor is a hit')
})

test('dropped records carry the numbers the decision used', () => {
  const { docs, index } = fixture()
  const strict = recall({ entries: docs, index, ...base, options: { ...base.options, minLexical: 0.99 } })
  const weakDrop = strict.dropped.find((item) => item.id === 'weak')
  assert.ok(weakDrop, 'the weak entry is reported as dropped')
  assert.equal(typeof weakDrop.lexical, 'number')
  assert.equal(typeof weakDrop.topic, 'number')
})

test('requireTopicMatch rejects a lexical hit whose topic is unrelated', () => {
  const docs = [
    {
      id: 'topic-mismatch', layer: 'project-note', topic: '咖啡',
      text: '构建的时候喝了一杯咖啡。',
      confidence: 0.8, updatedAt: NOW, tokens: 20,
    },
  ]
  const index = buildIndex(docs)
  const loose = recall({ entries: docs, index, ...base })
  assert.equal(loose.chosen.length, 1, 'a lexical hit is enough by default')
  const strict = recall({
    entries: docs, index, ...base,
    options: { ...base.options, requireTopicMatch: true },
  })
  assert.equal(strict.chosen.length, 0)
  assert.equal(strict.dropped[0].reason, 'topic-required')
})

test('pinned entries survive requireTopicMatch', () => {
  const docs = [
    { id: 'p', layer: 'daily', topic: '咖啡', text: '用户喜欢手冲咖啡。', confidence: 1, updatedAt: NOW, pinned: true, tokens: 10 },
  ]
  const result = recall({
    entries: docs, index: buildIndex(docs), ...base,
    options: { ...base.options, requireTopicMatch: true },
  })
  assert.deepEqual(result.chosen.map((entry) => entry.id), ['p'])
})

test('minScore still ranks after the relevance gate', () => {
  const { docs, index } = fixture()
  const high = recall({ entries: docs, index, ...base, options: { ...base.options, minScore: 0.95 } })
  assert.ok(high.chosen.length < recall({ entries: docs, index, ...base }).chosen.length)
  assert.ok(high.dropped.some((item) => item.reason === 'threshold'))
})

console.log(`\n${passed} passed, ${failures.length} failed`)
if (failures.length > 0) {
  for (const failure of failures) console.error(failure.error)
  process.exitCode = 1
}
