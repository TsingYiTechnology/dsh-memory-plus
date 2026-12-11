/**
 * Reminder storage and delivery (docs/ARCHITECTURE.md §5.5).
 *
 * A reminder is one JSONL record in the global root, so it survives restarts and stays
 * readable with any editor:
 *
 *   { id, text, dueAt, source, sessionId, turn, status, createdAt, updatedAt,
 *     deliveredAt?, scheduleId?, evidence }
 *
 * Delivery has two channels and they never duplicate each other:
 *  1. `ctx.schedule` arms a one-shot task at `dueAt - leadMinutes` that delivers into the
 *     originating session only (the user's choice: never create a session);
 *  2. when a session starts, reminders due within the next 24 hours are surfaced through
 *     the same tail-injection path as recall, so a missed background delivery cannot make
 *     a deadline disappear.
 *
 * Status is `pending` → `notified` → `done` | `dismissed`. `notified` is a delivery fact,
 * not a completion; only the user (or the model on their behalf) closes a reminder.
 */
import { appendJsonl, readTextSafe, writeTextAtomic, LAYOUT } from './paths.js'
import { daysUntil, extractReminders, mergeReminders } from './reminders-extract.js'

/** Statuses that still need attention. */
const OPEN = new Set(['pending', 'notified'])
/** How far ahead a session start looks for reminders. */
const LOOKAHEAD_MS = 24 * 60 * 60 * 1000

/** Absolute path of the reminder store. */
export function remindersPath(globalRoot) {
  return `${globalRoot}/${LAYOUT.reminders}`
}

/** Parse the JSONL store, tolerating a corrupt line. */
export async function loadReminders(globalRoot) {
  const text = (await readTextSafe(remindersPath(globalRoot), '')) ?? ''
  const out = []
  for (const line of text.split('\n')) {
    if (line.trim() === '') continue
    try {
      const record = JSON.parse(line.replace(/^\uFEFF/, ''))
      if (record && typeof record.id === 'string' && typeof record.dueAt === 'string') out.push(record)
    } catch {
      // One unreadable line must not hide every other reminder.
    }
  }
  return out
}

/** Rewrite the store after a status change. */
async function saveReminders(globalRoot, records) {
  const body = records.map((record) => JSON.stringify(record)).join('\n')
  await writeTextAtomic(remindersPath(globalRoot), body === '' ? '' : `${body}\n`)
}

/** Short stable id derived from the text, so re-seeing the same commitment is idempotent. */
function reminderId(text) {
  let hash = 0
  for (const char of text) hash = (hash * 31 + char.codePointAt(0)) >>> 0
  return `rem_${hash.toString(16).padStart(8, '0').slice(0, 8)}`
}

/** Record one candidate; returns the stored record, or null when it already exists. */
export async function upsertReminder(globalRoot, candidate, context) {
  const records = await loadReminders(globalRoot)
  const id = reminderId(candidate.text)
  const existing = records.find((record) => record.id === id)
  if (existing) {
    // Same commitment seen again: keep the earliest due and the strongest evidence.
    const dueAt = Date.parse(candidate.dueAt) < Date.parse(existing.dueAt) ? candidate.dueAt : existing.dueAt
    if (dueAt !== existing.dueAt) {
      existing.dueAt = dueAt
      existing.updatedAt = new Date().toISOString()
      await saveReminders(globalRoot, records)
    }
    return null
  }
  const now = new Date().toISOString()
  const record = {
    id,
    text: candidate.text,
    dueAt: candidate.dueAt,
    source: candidate.source ?? 'regex',
    status: 'pending',
    sessionId: context?.sessionId ?? null,
    turn: context?.turn ?? null,
    evidence: context?.evidence ?? null,
    createdAt: now,
    updatedAt: now,
  }
  await saveReminders(globalRoot, [...records, record])
  return record
}

/**
 * Merge regex and model candidates and store the new ones.
 *
 * `extract: 'off'` makes ingestion a no-op. The regex pass and the model's reminders are
 * two halves of the same feature, so turning extraction off must silence both rather
 * than leave the deterministic half running.
 */
export async function ingestReminders(globalRoot, { userTexts, modelReminders, now, context, extract = 'auto' }) {
  if (extract === 'off') return { created: [], found: 0 }
  const regexes = extractReminders(userTexts, { now })
  const merged = mergeReminders(regexes, modelReminders, { now })
  const created = []
  for (const candidate of merged) {
    const record = await upsertReminder(globalRoot, candidate, context)
    if (record) created.push(record)
  }
  return { created, found: merged.length }
}

/**
 * What reminder delivery is allowed to do for this configuration.
 *
 * `unattended` means no human is expected to act on a prompt, so the two surfaces that
 * reach a person later are turned off: scheduled tasks and the session-start block.
 * Recording and querying reminders keep working, and so do recall and handoff — those are
 * model context, not prompts.
 *
 * @param {object} [config] - the plugin Config (root, not the `reminders` section)
 * @returns {{enabled: boolean, createSchedule: boolean, sessionHelloInject: boolean}}
 */
export function reminderDeliveryPlan(config = {}) {
  const reminders = config.reminders ?? {}
  const enabled = reminders.enabled !== false
  const unattended = config.unattended === true
  return {
    enabled,
    createSchedule: enabled && !unattended && reminders.createSchedule !== false,
    sessionHelloInject: enabled && !unattended && reminders.sessionHelloInject !== false,
  }
}

/** Reminders worth surfacing at session start: open and due within the lookahead. */
export function dueSoon(records, now = Date.now(), lookahead = LOOKAHEAD_MS) {
  return records
    .filter((record) => OPEN.has(record.status))
    .filter((record) => {
      const due = Date.parse(record.dueAt)
      return !Number.isNaN(due) && due - now <= lookahead
    })
    .sort((a, b) => Date.parse(a.dueAt) - Date.parse(b.dueAt))
}

/** Render the session-start reminder block, or null when nothing is due. */
export function renderReminderBlock(records, now = Date.now()) {
  const list = dueSoon(records, now)
  if (list.length === 0) return null
  const lines = [`<memory-reminders count="${list.length}">`]
  for (const record of list) {
    const days = daysUntil(record.dueAt, now)
    const overdue = Date.parse(record.dueAt) < now
    const when = overdue
      ? '已到期'
      : days === 0
        ? '今天到期'
        : days === 1
          ? '明天到期'
          : `${days} 天后到期`
    lines.push(`[${record.id}] ${when} · ${new Date(record.dueAt).toISOString().slice(0, 16).replace('T', ' ')} UTC`)
    lines.push(record.text)
  }
  lines.push('</memory-reminders>')
  return lines.join('\n')
}

/** Update one reminder's status; returns the updated record or null when unknown. */
export async function setReminderStatus(globalRoot, id, status) {
  const records = await loadReminders(globalRoot)
  const record = records.find((item) => item.id === id)
  if (!record) return null
  record.status = status
  record.updatedAt = new Date().toISOString()
  if (status === 'notified') record.deliveredAt = record.updatedAt
  await saveReminders(globalRoot, records)
  return record
}

/** Attach the durable schedule id to one reminder, so it can be edited or cancelled later. */
export async function attachSchedule(globalRoot, id, scheduleId) {
  const records = await loadReminders(globalRoot)
  const record = records.find((item) => item.id === id)
  if (!record) return null
  record.scheduleId = scheduleId
  record.updatedAt = new Date().toISOString()
  await saveReminders(globalRoot, records)
  return record
}

/** Record one delivery attempt for auditing. */
export async function auditDelivery(globalRoot, record) {
  await appendJsonl(`${globalRoot}/${LAYOUT.meta}/reminders-audit.jsonl`, {
    ts: new Date().toISOString(),
    ...record,
  })
}
