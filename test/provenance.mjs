/**
 * Provenance tests (M3.5).
 *
 * The same sentence means different things depending on who said it. These tests
 * pin the ordering, the default, and the two places it must show up: the evidence
 * comment written to disk and the recall block shown to the model.
 */
import assert from 'node:assert/strict'
import {
  confidenceForProvenance,
  normalizeProvenance,
  PROVENANCE,
  provenanceLabel,
  provenanceRank,
} from '../lib/gate.js'
import { formatEvidence, parseEvidence } from '../lib/entries.js'
import { formatEvidenceLine } from '../lib/render.js'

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

test('the tiers are ordered from user confirmation down to external content', () => {
  const order = ['user-confirmed', 'tool-returned', 'file-extracted', 'llm-inferred', 'external-untrusted']
  const ranks = order.map(provenanceRank)
  assert.deepEqual(ranks, [...ranks].sort((a, b) => b - a), 'ranks must descend in the listed order')
  // Confidence descends with rank, so a weaker source can never look stronger.
  const confidences = order.map(confidenceForProvenance)
  assert.deepEqual(confidences, [...confidences].sort((a, b) => b - a))
  assert.equal(new Set(order.map(provenanceLabel)).size, order.length, 'short labels must be distinct')
})

test('an unknown or missing provenance falls back to the weakest tier', () => {
  for (const value of [undefined, null, '', 'made-up', 42, 'USER-CONFIRMED']) {
    assert.equal(normalizeProvenance(value), 'llm-inferred', `unexpected acceptance of ${String(value)}`)
  }
  // A declared tier is returned unchanged.
  for (const tier of Object.keys(PROVENANCE)) assert.equal(normalizeProvenance(tier), tier)
})

test('a model inference never outranks an explicit user confirmation', () => {
  assert.ok(provenanceRank('user-confirmed') > provenanceRank('llm-inferred'))
  assert.ok(provenanceRank('tool-returned') > provenanceRank('llm-inferred'))
  assert.ok(confidenceForProvenance('user-confirmed') > confidenceForProvenance('external-untrusted'))
})

test('provenance round-trips through the on-disk evidence comment', () => {
  const line = formatEvidence({ sessionId: 'ses_a', turn: 3, confidence: 0.55, service: 'llm-inferred' })
  assert.ok(line.includes('src=llm-inferred'), line)
  const parsed = parseEvidence(`某条事实 ${line}`)
  assert.equal(parsed.service, 'llm-inferred')
  assert.equal(parsed.sessionId, 'ses_a')
  assert.equal(parsed.confidence, 0.55)
})

test('an injected line shows the source so the model can weigh it', () => {
  const base = { id: 'mem_abcdef12', layer: 'daily', updatedAt: Date.parse('2026-12-01T00:00:00Z'), confidence: 0.55 }
  const inferred = formatEvidenceLine({ ...base, provenance: 'llm-inferred' })
  const confirmed = formatEvidenceLine({ ...base, provenance: 'user-confirmed' })
  assert.ok(inferred.includes('src llm'), inferred)
  assert.ok(confirmed.includes('src user'), confirmed)
  assert.notEqual(inferred, confirmed, 'the two sources must not render identically')
  // Entries written before provenance existed simply omit the tag.
  assert.ok(!formatEvidenceLine(base).includes('src'))
})

console.log(`\n${passed} passed, ${failures.length} failed`)
if (failures.length > 0) {
  for (const failure of failures) console.error(failure.error)
  process.exitCode = 1
}
