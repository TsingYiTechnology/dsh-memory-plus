/**
 * Tuning table tests: the single table must cover every behavioural default, and a
 * partial override must never erase the values it does not mention.
 */
import assert from 'node:assert/strict'
import {
  DISTILL_LIMITS,
  GATE_LIMITS,
  HALF_LIFE_DAYS,
  HANDOFF_LIMITS,
  LAYER_WEIGHTS,
  RECALL_GATES,
  RECALL_RANKING,
  RELATION_LIMITS,
  REMINDER_LIMITS,
  SCORE_WEIGHTS,
  SITUATION,
  STORE_HOT,
  withDefaults,
} from '../lib/tuning.js'
import { GRAPH_DEFAULTS } from '../lib/relations/graph.js'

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

test('relation discovery reads its defaults from the shared table', () => {
  // GRAPH_DEFAULTS is a view of RELATION_LIMITS, so a changed default cannot drift
  // between the graph builder and the Settings form.
  for (const key of ['maxDfRatio', 'minEdgeScore', 'minSharedKeys', 'maxBucket', 'minCommunitySize', 'maxRounds', 'gramWeight']) {
    assert.equal(GRAPH_DEFAULTS[key], RELATION_LIMITS[key], `GRAPH_DEFAULTS.${key}`)
  }
  assert.ok(RELATION_LIMITS.minSharedAnchors >= 2, 'one shared word is never a shared stack')
  assert.ok(RELATION_LIMITS.labelSupportRatio > 0 && RELATION_LIMITS.labelSupportRatio <= 1)
})

test('score weights sum to one', () => {
  const total = Object.values(SCORE_WEIGHTS).reduce((sum, value) => sum + value, 0)
  assert.ok(Math.abs(total - 1) < 1e-9, `weights sum to ${total}`)
})

test('every layer has a trust weight and a half-life', () => {
  const layers = ['user-rule', 'project-rule', 'project-note', 'skill', 'daily', 'weekly']
  for (const layer of layers) {
    assert.equal(typeof LAYER_WEIGHTS[layer], 'number', `${layer} weight`)
    assert.ok(layer in HALF_LIFE_DAYS, `${layer} half-life`)
  }
})

test('every table is fully populated', () => {
  const tables = { RECALL_GATES, RECALL_RANKING, SITUATION, STORE_HOT, GATE_LIMITS, DISTILL_LIMITS, HANDOFF_LIMITS, REMINDER_LIMITS, RELATION_LIMITS }
  for (const [name, table] of Object.entries(tables)) {
    const keys = Object.keys(table)
    assert.ok(keys.length > 0, `${name} is empty`)
    for (const key of keys) {
      const value = table[key]
      assert.notEqual(value, undefined, `${name}.${key} is undefined`)
      assert.ok(
        typeof value === 'number' || typeof value === 'boolean',
        `${name}.${key} must be a number or boolean, got ${typeof value}`,
      )
    }
  }
  assert.equal(typeof RECALL_GATES.requireTopicMatch, 'boolean')
})

test('partial overrides keep the untouched defaults', () => {
  const merged = withDefaults(SCORE_WEIGHTS, { lexical: 0.5 })
  assert.equal(merged.lexical, 0.5)
  assert.equal(merged.layer, SCORE_WEIGHTS.layer)
  assert.equal(merged.topic, SCORE_WEIGHTS.topic)
})

test('undefined and null overrides fall back instead of erasing a default', () => {
  const merged = withDefaults(HANDOFF_LIMITS, { itemChars: undefined, files: null, itemsPerSegment: 3 })
  assert.equal(merged.itemChars, HANDOFF_LIMITS.itemChars)
  assert.equal(merged.files, HANDOFF_LIMITS.files)
  assert.equal(merged.itemsPerSegment, 3)
})

test('withDefaults never mutates the table it starts from', () => {
  const before = { ...GATE_LIMITS }
  withDefaults(GATE_LIMITS, { maxEntryChars: 10 })
  assert.deepEqual(GATE_LIMITS, before)
})

console.log(`\n${passed} passed, ${failures.length} failed`)
if (failures.length > 0) {
  for (const failure of failures) console.error(failure.error)
  process.exitCode = 1
}
