/**
 * Astra handoff tests: segment building, rendering, and the trigger decision.
 */
import assert from 'node:assert/strict'
import {
  PREFER_THRESHOLD,
  SEGMENTS,
  buildSegments,
  effectiveHandoffThreshold,
  nextSequence,
  normalizeHandoffMode,
  renderHandoff,
  renderHandoffBlock,
  renderSegment,
  shouldHandoff,
} from '../lib/handoff.js'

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

const sample = {
  userTexts: ['帮我给插件加一个 Astra 交接笔记', '顺便把测试补齐', '不要动 M5 的分支'],
  assistantTexts: ['我先看了 engine 的结构，决定把交接拆成纯函数模块', '测试覆盖到触发阈值'],
  reminders: ['下周三前交周报'],
  memoryIds: ['mem_aaa', 'mem_bbb'],
  files: ['lib/engine.js', 'test/handoff.mjs'],
  turn: 12,
}

test('every segment is present even when its input is empty', () => {
  const segments = buildSegments({ userTexts: [], assistantTexts: [], files: [], turn: 1 })
  for (const segment of SEGMENTS) {
    assert.ok(Array.isArray(segments[segment.id]), `${segment.id} must exist`)
  }
  const text = renderHandoff(segments, { sessionId: 's', turn: 1, createdAt: 'now', sequence: 1 })
  for (const segment of SEGMENTS) {
    assert.ok(text.includes(`## ${segment.title}`), `missing section ${segment.title}`)
  }
  assert.equal(segments.goal.length, 0)
  assert.ok(text.includes('- 无'), 'an empty segment must say so explicitly')
})

test('goal takes the opening requests; late corrections stay out of the goal', () => {
  // `recentMessages` defaults to 3, so the fourth message is a correction, not a goal.
  const segments = buildSegments({
    userTexts: ['Astra 交接', '补齐测试', '第三件事'],
    assistantTexts: [],
    files: [],
    turn: 1,
  })
  assert.deepEqual(segments.goal, ['Astra 交接', '补齐测试', '第三件事'])
  const late = buildSegments({
    userTexts: ['Astra 交接', '补齐测试', '第三件事', '不要动 M5 的分支'],
    assistantTexts: [],
    files: [],
    turn: 1,
  })
  assert.deepEqual(late.goal, ['Astra 交接', '补齐测试', '第三件事'], 'a fourth message is not a goal')
  assert.ok(late.state.includes('不要动 M5 的分支'), 'the correction belongs to state')
})

test('the goal is a fixed opening window; recentMessages sizes state instead', () => {
  const texts = ['一', '二', '三', '四']
  const wide = buildSegments({ userTexts: texts, assistantTexts: [], files: [], turn: 1, options: { recentMessages: 4 } })
  assert.deepEqual(wide.goal, ['一', '二', '三'], 'the goal window does not follow the state window')
  assert.deepEqual(wide.state, texts, 'state widens with recentMessages')
  const narrow = buildSegments({ userTexts: texts, assistantTexts: [], files: [], turn: 1, options: { recentMessages: 1 } })
  assert.deepEqual(narrow.goal, ['一', '二', '三'])
  assert.deepEqual(narrow.state, ['四'])
})

test('an item cannot appear in both goal and open', () => {
  const segments = buildSegments({
    userTexts: ['Astra 交接'],
    assistantTexts: [],
    files: [],
    reminders: ['下周三前交周报'],
    turn: 1,
  })
  assert.deepEqual(segments.goal, ['Astra 交接'])
  assert.ok(!segments.open.includes('Astra 交接'), 'the goal already carries it')
  assert.ok(segments.open.includes('下周三前交周报'))
})

test('decisions pick replies that state a choice', () => {
  const segments = buildSegments(sample)
  assert.ok(segments.decisions.some((line) => line.includes('决定把交接拆成纯函数模块')))
})

test('references only carry concrete paths', () => {
  const segments = buildSegments(sample)
  assert.deepEqual(segments.references, ['lib/engine.js', 'test/handoff.mjs'])
})

test('memory pointers and open items come from their own inputs', () => {
  const segments = buildSegments(sample)
  assert.deepEqual(segments.memory, ['@mem_aaa', '@mem_bbb'], 'ids are marked so they read as pointers')
  assert.ok(segments.open.some((line) => line.includes('下周三前交周报')))
})

test('long items are clamped and duplicates collapse', () => {
  const segments = buildSegments({
    userTexts: ['x'.repeat(400), '同一句话', '同一句话'],
    assistantTexts: [],
    files: [],
    turn: 1,
  })
  assert.ok(segments.goal[0].length <= 200)
  assert.equal(segments.goal.filter((line) => line === '同一句话').length, 1)
})

test('bullets per segment are capped', () => {
  const segments = buildSegments({ userTexts: Array.from({ length: 20 }, (_, i) => `请求 ${i}`), assistantTexts: [], files: [], turn: 1 })
  assert.ok(segments.goal.length <= 8)
})

test('handoff renders header, sequence and continuation link', () => {
  const segments = buildSegments(sample)
  const text = renderHandoff(segments, {
    sessionId: 'ses_1', turn: 12, createdAt: '2026-12-04T00:00:00Z', sequence: 2, previous: 'seg-01.md',
  })
  assert.ok(text.startsWith('# 交接笔记 · 第 2 段'))
  assert.ok(text.includes('接续：seg-01.md'))
  assert.ok(text.includes('截至第 12 轮'))
})

test('first note says it has no predecessor', () => {
  const text = renderHandoff(buildSegments(sample), { sessionId: 's', turn: 1, createdAt: 'now', sequence: 1 })
  assert.ok(text.includes('接续：无'))
})

test('injection block stays short and points at the file', () => {
  const block = renderHandoffBlock(buildSegments(sample), { sequence: 3, turn: 40, path: 'handoffs/ws/ses/seg-03.md' })
  assert.ok(block.startsWith('<memory-handoff sequence="3"'))
  assert.ok(block.includes('seg-03.md'))
  assert.ok(block.trimEnd().endsWith('</memory-handoff>'))
  assert.ok(block.split('\n').length <= 5, 'the block must not become a second copy of the note')
})

test('renderSegment labels an empty segment instead of dropping it', () => {
  assert.equal(renderSegment('goal', []), '## 目标与约束\n- 无')
})

test('shouldHandoff fires only at or above the threshold', () => {
  assert.deepEqual(shouldHandoff({ pressureTokens: 100, contextWindow: 1000, threshold: 0.8 }), { needed: false, ratio: 0.1 })
  assert.equal(shouldHandoff({ pressureTokens: 800, contextWindow: 1000, threshold: 0.8 }).needed, true)
  assert.equal(shouldHandoff({ pressureTokens: 799, contextWindow: 1000, threshold: 0.8 }).needed, false)
})

test('a second note waits for real new pressure', () => {
  const base = { pressureTokens: 850, contextWindow: 1000, threshold: 0.8 }
  assert.equal(shouldHandoff({ ...base, lastHandoffTokens: 800, minDelta: 50 }).needed, false, '50 exactly is not enough')
  assert.equal(shouldHandoff({ ...base, lastHandoffTokens: 800, minDelta: 40 }).needed, true)
})

test('missing measurements never trigger a note', () => {
  assert.equal(shouldHandoff({ pressureTokens: undefined, contextWindow: 1000, threshold: 0.8 }).needed, false)
  assert.equal(shouldHandoff({ pressureTokens: 900, contextWindow: 0, threshold: 0.8 }).needed, false)
  assert.equal(shouldHandoff({ pressureTokens: Number.NaN, contextWindow: 1000, threshold: 0.8 }).needed, false)
})

test('nextSequence continues after the highest existing note', () => {
  assert.equal(nextSequence([]), 1)
  assert.equal(nextSequence([1, 2, 3]), 4)
  assert.equal(nextSequence([3, 1]), 4)
  assert.equal(nextSequence([Number.NaN, 2]), 3)
})

test('prefer lowers the trigger but respects an explicitly lower threshold', () => {
  assert.equal(effectiveHandoffThreshold({ mode: 'coexist', threshold: 0.8 }), 0.8)
  assert.equal(effectiveHandoffThreshold({ mode: 'prefer', threshold: 0.8 }), PREFER_THRESHOLD)
  assert.equal(effectiveHandoffThreshold({ mode: 'prefer', threshold: 0.5 }), 0.5, 'an earlier explicit value is kept')
  assert.equal(effectiveHandoffThreshold({ mode: 'prefer' }), PREFER_THRESHOLD)
  assert.equal(effectiveHandoffThreshold({}), 0.8)
})

test('the prefer block states its precedence; coexist wording is unchanged', () => {
  const segments = buildSegments(sample)
  const meta = { sequence: 2, turn: 12, path: 'handoffs/ws/ses/seg-02.md' }
  const coexist = renderHandoffBlock(segments, meta)
  assert.ok(!coexist.includes('交接优先'))
  const prefer = renderHandoffBlock(segments, { ...meta, mode: 'prefer' })
  assert.match(prefer, /交接优先/)
  assert.match(prefer, /压缩摘要只作补充/)
  assert.equal(prefer.split('\n')[0], coexist.split('\n')[0])
})

test('only the two documented modes survive normalisation', () => {
  assert.equal(normalizeHandoffMode('prefer'), 'prefer')
  assert.equal(normalizeHandoffMode('coexist'), 'coexist')
  assert.equal(normalizeHandoffMode('bogus'), 'coexist')
  assert.equal(normalizeHandoffMode(undefined), 'coexist')
})

console.log(`\n${passed} passed, ${failures.length} failed`)
if (failures.length > 0) {
  for (const failure of failures) console.error(failure.error)
  process.exitCode = 1
}
