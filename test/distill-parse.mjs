/**
 * Distiller reply parsing tests: the model's JSON must survive prose, fences and
 * partial output without ever being trusted blindly.
 */
import assert from 'node:assert/strict'
import { parseModelOutputForTest, userTextsOfForTest } from '../lib/distill.js'

const groups = [{ topic: '构建', facts: ['本仓库用 pnpm'] }]
const reminders = [{ text: '下周三前交周报', dueAt: '2026-12-09T15:59:00.000Z' }]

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

test('plain JSON object', () => {
  const out = parseModelOutputForTest({ groups, reminders })
  assert.deepEqual(out.groups, groups)
  assert.deepEqual(out.reminders, reminders)
})

test('JSON wrapped in prose and fences', () => {
  const payload = `好的，结果如下：\n\`\`\`json\n${JSON.stringify({ groups, reminders })}\n\`\`\`\n以上。`
  const out = parseModelOutputForTest(payload)
  assert.deepEqual(out.groups, groups)
  assert.equal(out.reminders.length, 1)
})

test('groups only and reminders only are both accepted', () => {
  assert.deepEqual(parseModelOutputForTest({ groups }).reminders, [])
  const onlyReminders = parseModelOutputForTest({ groups: [], reminders })
  assert.equal(onlyReminders.groups.length, 0)
  assert.equal(onlyReminders.reminders.length, 1)
})

test('malformed reminder entries are dropped, not fatal', () => {
  const out = parseModelOutputForTest({ groups, reminders: [{ text: 'no date' }, { dueAt: '2026-12-09T00:00:00Z' }, { text: 'ok', dueAt: '2026-12-09T00:00:00Z' }] })
  assert.equal(out.reminders.length, 1)
  assert.equal(out.reminders[0].text, 'ok')
})

test('an unusable reply returns null so the caller can fall back', () => {
  assert.equal(parseModelOutputForTest('完全没有 JSON'), null)
  assert.equal(parseModelOutputForTest('{ broken'), null)
  assert.equal(parseModelOutputForTest({}), null)
})

test('injected memory blocks are not treated as user input', () => {
  const events = [
    { type: 'user/message', data: { content: [{ type: 'text', text: '明天下午三点前给我设计稿' }] } },
    { type: 'user/message', data: { content: [{ type: 'text', text: '<memory-recall from="auto">x</memory-recall>' }] } },
    { type: 'user/message', data: { content: [{ type: 'text', text: '<memory-reminders count="1">y</memory-reminders>' }] } },
  ]
  assert.deepEqual(userTextsOfForTest(events), ['明天下午三点前给我设计稿'])
})

console.log(`\n${passed} passed, ${failures.length} failed`)
if (failures.length > 0) {
  for (const failure of failures) console.error(failure.error)
  process.exitCode = 1
}
