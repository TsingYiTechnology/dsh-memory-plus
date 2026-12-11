/**
 * Reminder tests: storage, due-window filtering, rendering and status transitions.
 * Filesystem tests run against a temp directory, not the real store.
 */
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  attachSchedule,
  dueSoon,
  ingestReminders,
  loadReminders,
  reminderDeliveryPlan,
  remindersPath,
  renderReminderBlock,
  setReminderStatus,
  upsertReminder,
} from '../lib/reminders.js'

// Pin the zone the expectations are written in (see test/reminders.mjs).
process.env.TZ = 'Asia/Shanghai'

const NOW = Date.parse('2026-12-04T00:06:00+08:00')
const DAY = 86_400_000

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

const root = await mkdtemp(join(tmpdir(), 'gy-reminders-'))

try {
  await test('ingest stores regex candidates and is idempotent', async () => {
    const first = await ingestReminders(root, {
      userTexts: ['明天下午三点前把设计稿给我'],
      modelReminders: [],
      now: NOW,
      context: { sessionId: 'ses_1', turn: 3 },
    })
    assert.equal(first.created.length, 1)
    const second = await ingestReminders(root, {
      userTexts: ['明天下午三点前把设计稿给我'],
      modelReminders: [],
      now: NOW,
      context: { sessionId: 'ses_1', turn: 4 },
    })
    assert.equal(second.created.length, 0, 'the same commitment must not duplicate')
    const records = await loadReminders(root)
    assert.equal(records.length, 1)
    assert.equal(records[0].status, 'pending')
    assert.equal(records[0].text, '明天下午三点前把设计稿给我')
  })

  await test('a later deadline for the same text keeps the earliest due', async () => {
    const later = new Date(Date.parse('2026-12-05T07:00:00.000Z') + 3 * DAY).toISOString()
    await upsertReminder(root, { text: '明天下午三点前把设计稿给我', dueAt: later, source: 'distill' }, {})
    const records = await loadReminders(root)
    assert.equal(records.length, 1)
    assert.equal(records[0].dueAt, '2026-12-05T07:00:00.000Z')
  })

  await test('model candidates merge with regex results', async () => {
    const { created } = await ingestReminders(root, {
      userTexts: [],
      modelReminders: [{ text: '和产品确认下周演示顺序', dueAt: '2026-12-08T02:00:00.000Z', source: 'distill' }],
      now: NOW,
      context: { sessionId: 'ses_2', turn: 1 },
    })
    assert.equal(created.length, 1)
    assert.equal(created[0].source, 'distill')
  })

  await test('dueSoon keeps only open reminders inside the lookahead', async () => {
    const records = [
      { id: 'a', dueAt: new Date(NOW + 2 * 3600_000).toISOString(), status: 'pending' },
      { id: 'b', dueAt: new Date(NOW + 3 * DAY).toISOString(), status: 'pending' },
      { id: 'c', dueAt: new Date(NOW - 3600_000).toISOString(), status: 'notified' },
      { id: 'd', dueAt: new Date(NOW + 3600_000).toISOString(), status: 'done' },
    ]
    const ids = dueSoon(records, NOW).map((record) => record.id)
    assert.deepEqual(ids, ['c', 'a'], 'overdue and imminent sort first, closed ones are gone')
  })

  await test('the reminder block renders only when something is due', async () => {
    // The stored deadline is 15:00 tomorrow, about 39h ahead: outside the 24h lookahead,
    // so a session started now would not surface it yet.
    const stored = await loadReminders(root)
    assert.equal(renderReminderBlock(stored, NOW), null)
    // Two hours before that deadline it enters the window and renders.
    const nearDue = Date.parse(stored[0].dueAt) - 2 * 3600_000
    const block = renderReminderBlock(stored, nearDue)
    assert.ok(block.startsWith('<memory-reminders count='))
    assert.ok(block.includes('今天到期'))
    assert.ok(block.trimEnd().endsWith('</memory-reminders>'))
    assert.equal(renderReminderBlock([{ id: 'x', dueAt: new Date(NOW + 10 * DAY).toISOString(), status: 'pending' }], NOW), null)
  })

  await test('a reminder just outside the lookahead stays hidden', async () => {
    const outside = [{ id: 'far', text: '下周演示', dueAt: new Date(NOW + 25 * 3600_000).toISOString(), status: 'pending' }]
    assert.equal(renderReminderBlock(outside, NOW), null)
  })

  await test('overdue reminders read as expired, not as future ones', async () => {
    const block = renderReminderBlock(
      [{ id: 'old', text: '交周报', dueAt: new Date(NOW - 2 * 3600_000).toISOString(), status: 'pending' }],
      NOW,
    )
    assert.ok(block.includes('已到期'))
  })

  await test('reminders.extract=off silences both the regex and the model pass', async () => {
    const isolated = await mkdtemp(join(tmpdir(), 'gy-reminders-off-'))
    try {
      const result = await ingestReminders(isolated, {
        userTexts: ['明天下午三点前把设计稿给我'],
        modelReminders: [{ text: '模型抽取的承诺', dueAt: '2026-12-05T07:00:00.000Z', source: 'distill' }],
        now: NOW,
        context: { sessionId: 'ses_off', turn: 1 },
        extract: 'off',
      })
      assert.equal(result.created.length, 0)
      assert.equal(result.found, 0, 'a clear deadline must not be extracted either')
      assert.equal((await loadReminders(isolated)).length, 0)
    } finally {
      await rm(isolated, { recursive: true, force: true })
    }
  })

  await test('unattended turns off the two human-facing reminder surfaces only', () => {
    const defaults = reminderDeliveryPlan({})
    assert.deepEqual(defaults, { enabled: true, createSchedule: true, sessionHelloInject: true })

    const unattended = reminderDeliveryPlan({ unattended: true })
    assert.equal(unattended.enabled, true, 'recording and querying keep working')
    assert.equal(unattended.createSchedule, false)
    assert.equal(unattended.sessionHelloInject, false)

    assert.equal(reminderDeliveryPlan({ reminders: { enabled: false } }).enabled, false)
    const quiet = reminderDeliveryPlan({ reminders: { createSchedule: false } })
    assert.equal(quiet.createSchedule, false)
    assert.equal(quiet.sessionHelloInject, true, 'the two delivery switches stay independent')
  })

  await test('status transitions persist', async () => {
    const [first] = await loadReminders(root)
    const notified = await setReminderStatus(root, first.id, 'notified')
    assert.equal(notified.status, 'notified')
    assert.ok(notified.deliveredAt, 'delivery time is recorded')
    await setReminderStatus(root, first.id, 'done')
    const reread = await loadReminders(root)
    assert.equal(reread.find((record) => record.id === first.id).status, 'done')
    assert.equal(await setReminderStatus(root, 'rem_missing', 'done'), null)
  })

  await test('schedule id attaches for later cancel', async () => {
    const [first] = await loadReminders(root)
    const updated = await attachSchedule(root, first.id, 'sched_abc')
    assert.equal(updated.scheduleId, 'sched_abc')
  })

  await test('a corrupt line does not hide the rest of the store', async () => {
    const path = remindersPath(root)
    const text = await readFile(path, 'utf8')
    await (await import('node:fs/promises')).writeFile(path, `{not json}\n${text}`, 'utf8')
    const records = await loadReminders(root)
    assert.ok(records.length >= 1)
  })
} finally {
  await rm(root, { recursive: true, force: true })
}

console.log(`\n${passed} passed, ${failures.length} failed`)
if (failures.length > 0) {
  for (const failure of failures) console.error(failure.error)
  process.exitCode = 1
}
