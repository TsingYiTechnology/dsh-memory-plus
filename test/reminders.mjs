/**
 * Reminder extraction tests. Dates are asserted in Asia/Shanghai so a machine in another
 * zone still exercises the same calendar logic.
 */
import assert from 'node:assert/strict'
import {
  daysUntil,
  extractReminders,
  mergeReminders,
  parseDatePhrase,
  parseTimeOfDay,
} from '../lib/reminders-extract.js'

// Pin the zone the expectations are written in, so running this file directly on a UTC
// host tests the same calendar logic the runner does.
process.env.TZ = 'Asia/Shanghai'

// Friday 2026-12-04 00:06 Asia/Shanghai
const NOW = Date.parse('2026-12-04T00:06:00+08:00')

const fmt = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Shanghai',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
})

function local(iso) {
  const parts = Object.fromEntries(fmt.formatToParts(new Date(iso)).map((p) => [p.type, p.value]))
  return `${parts.year}/${parts.month}/${parts.day} ${parts.hour}:${parts.minute}`
}

function due(text) {
  const [first] = extractReminders([text], { now: NOW })
  return first ? local(first.dueAt) : null
}

const CASES = [
  ['明天下午三点前把设计稿给我', '2026/12/05 15:00'],
  ['下周三前需要提交周报', '2026/12/09 23:59'],
  ['下周五提交报告', '2026/12/11 23:59'],
  ['这周五之前完成验收', '2026/12/04 23:59'],
  ['这个月底之前要交测试报告', '2026/12/31 23:59'],
  ['12月20日之前完成迁移', '2026/12/20 23:59'],
  ['2027-01-05 之前交付', '2027/01/05 23:59'],
  ['please send the report by next friday', '2026/12/11 23:59'],
  ['记住后天上午十点开会', '2026/12/06 10:00'],
  ['大后天之前给我答复', '2026/12/07 23:59'],
  ['月底前必须上线', '2026/12/31 23:59'],
  ['三天后截止报名', '2026/12/07 23:59'],
  ['今晚八点前发我终稿', '2026/12/04 20:00'],
]

const NEGATIVE = [
  '今天天气不错',
  '下周我们聊聊',
  '这是个不错的选择',
  '帮我看看这段代码',
  '<memory-recall>明天之前记得</memory-recall>',
]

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

for (const [text, expected] of CASES) {
  test(`dueAt: ${text}`, () => assert.equal(due(text), expected))
}

for (const text of NEGATIVE) {
  test(`no reminder: ${text}`, () => assert.equal(due(text), null))
}

test('clock parsing respects the day period', () => {
  assert.deepEqual(parseTimeOfDay('下午三点'), { hours: 15, minutes: 0 })
  assert.deepEqual(parseTimeOfDay('三点半'), { hours: 3, minutes: 30 })
  assert.deepEqual(parseTimeOfDay('14:45 前'), { hours: 14, minutes: 45 })
  assert.equal(parseTimeOfDay('随便什么时候'), null)
})

test('past dates never produce a reminder', () => {
  assert.equal(parseDatePhrase('昨天', NOW), null)
  const list = extractReminders(['昨天之前就该交了'], { now: NOW })
  assert.equal(list.length, 0)
})

test('merge keeps the earliest due for the same text', () => {
  const merged = mergeReminders(
    [{ text: '提交周报', dueAt: '2026-12-09T15:59:00.000Z', source: 'regex' }],
    [{ text: '提交周报', dueAt: '2026-12-08T15:59:00.000Z', source: 'distill' }],
    { now: NOW },
  )
  assert.equal(merged.length, 1)
  assert.equal(merged[0].dueAt, '2026-12-08T15:59:00.000Z')
  assert.equal(merged[0].source, 'distill')
})

test('merge drops invalid and past entries', () => {
  const merged = mergeReminders(
    [{ text: '过去的', dueAt: '2026-01-01T00:00:00.000Z' }],
    [{ text: '坏的', dueAt: 'not-a-date' }, { text: '未来', dueAt: '2026-12-31T00:00:00.000Z' }],
    { now: NOW },
  )
  assert.deepEqual(merged.map((item) => item.text), ['未来'])
})

test('daysUntil rounds to whole days', () => {
  assert.equal(daysUntil('2026-12-05T00:06:00+08:00', NOW), 1)
  assert.equal(daysUntil('2026-12-04T12:06:00+08:00', NOW), 1)
})

console.log(`\n${passed} passed, ${failures.length} failed`)
if (failures.length > 0) {
  for (const failure of failures) console.error(failure.error)
  process.exitCode = 1
}
