/**
 * Distiller reply parsing tests: the model's JSON must survive prose, fences and
 * partial output without ever being trusted blindly.
 */
import assert from 'node:assert/strict'
import { buildDistillPrompt, buildOutputSchema, isInjectedMemoryEvent, parseModelOutputForTest, userTextsOfForTest } from '../lib/distill.js'

const groups = [{ topic: '构建', facts: ['本仓库用 pnpm'] }]
const reminders = [{ text: '下周三前交周报', dueAt: '2026-12-09T15:59:00.000Z' }]
// Groups now carry a provenance tier; a reply that omits it is assumed weakest.
const withProvenance = (list) => list.map((group) => ({ ...group, provenance: 'llm-inferred' }))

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
  assert.deepEqual(out.groups, withProvenance(groups))
  assert.deepEqual(out.reminders, reminders)
})

test('an undeclared or unknown provenance is downgraded, never trusted', () => {
  // The model forgetting to declare its source must not look like a user fact.
  assert.equal(parseModelOutputForTest({ groups }).groups[0].provenance, 'llm-inferred')
  assert.equal(parseModelOutputForTest({ groups: [{ topic: 't', facts: ['f'], provenance: 'made-up' }] }).groups[0].provenance, 'llm-inferred')
  // A declared tier is preserved.
  const declared = parseModelOutputForTest({ groups: [{ topic: 't', facts: ['f'], provenance: 'user-confirmed' }] })
  assert.equal(declared.groups[0].provenance, 'user-confirmed')
})

test('JSON wrapped in prose and fences', () => {
  const payload = `好的，结果如下：\n\`\`\`json\n${JSON.stringify({ groups, reminders })}\n\`\`\`\n以上。`
  const out = parseModelOutputForTest(payload)
  assert.deepEqual(out.groups, withProvenance(groups))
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

test('an injected block is recognised by its source, not by its text', () => {
  // The real shape this plugin injects: role user, source kind memory-plus.
  const injected = { type: 'user/message', data: { content: [{ type: 'text', text: '任意内容' }], source: { kind: 'memory-plus', form: 'notice' } } }
  assert.equal(isInjectedMemoryEvent(injected), true)
  // A user who genuinely discusses the markup must NOT be mistaken for injection.
  const genuine = { type: 'user/message', data: { content: [{ type: 'text', text: '为什么 <memory-recall> 块要放在尾部？' }] } }
  assert.equal(isInjectedMemoryEvent(genuine), false)
  // Nor is a tool result or an assistant message.
  assert.equal(isInjectedMemoryEvent({ type: 'tool/result', data: { source: { kind: 'tool' } } }), false)
  assert.equal(isInjectedMemoryEvent({ type: 'user/message', data: { content: [{ type: 'text', text: '普通用户输入' }] } }), false)
})

test('the reminder instruction and schema property switch together', () => {
  // Asking for a field the caller will discard spends output tokens and pulls attention
  // away from fact extraction; asking for a field the schema lacks invites malformed JSON.
  const withReminders = buildDistillPrompt({ reminders: true })
  const without = buildDistillPrompt({ reminders: false })
  assert.match(withReminders, /reminders 数组/)
  assert.ok(!without.includes('reminders 数组'), 'the instruction is gone when the switch is off')
  assert.match(without, /只输出 JSON/)

  assert.equal(buildOutputSchema({ reminders: true }).properties.reminders.type, 'array')
  assert.equal(buildOutputSchema({ reminders: false }).properties.reminders, undefined)
  assert.ok(buildOutputSchema({ reminders: false }).properties.groups, 'fact extraction is untouched')
  // Parsing still tolerates a model that volunteers reminders; the caller decides.
  assert.equal(parseModelOutputForTest({ groups: [], reminders }).reminders.length, 1)
})

console.log(`\n${passed} passed, ${failures.length} failed`)
if (failures.length > 0) {
  for (const failure of failures) console.error(failure.error)
  process.exitCode = 1
}
