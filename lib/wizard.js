/**
 * First-run wizard state (docs/WIZARD.md).
 *
 * The card lives in the client, but the decision "should it appear" and the durable
 * completion marker belong to the Host: they must survive a page reload and must not
 * depend on which surface asks first.
 *
 * The marker is `_meta/wizard.json`. An installation that already holds memories is
 * migrated to completed on the first status query, so an upgrade never greets an
 * existing user with a first-run card; they can still open the wizard manually.
 */
import { join } from 'node:path'
import { LAYOUT, readJsonSafe, writeJsonAtomic } from './paths.js'

export const WIZARD_VERSION = 1

/** Config paths the card may change, in display order. */
export const WIZARD_KEYS = ['recall.enabled', 'distill.enabled', 'reminders.enabled']

/** Absolute path of the completion marker for one global root. */
export function wizardPath(root) {
  return join(root, LAYOUT.wizard)
}

/** Read the marker; null means "no marker yet" (also for a malformed file). */
export async function readWizardState(root) {
  const raw = await readJsonSafe(wizardPath(root), null)
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  return raw
}

/** Persist completion. `migrated` records that no card was shown. */
export async function completeWizard(root, { choices = null, migrated = false, now = new Date() } = {}) {
  const state = {
    version: WIZARD_VERSION,
    completed: true,
    completedAt: new Date(now).toISOString(),
    ...(choices ? { choices } : {}),
    ...(migrated ? { migrated: true } : {}),
  }
  await writeJsonAtomic(wizardPath(root), state)
  return state
}

/** Whether the automatic card should appear for this config and marker. */
export function wizardDue(config, state) {
  if (config?.ui?.wizard === false) return false
  if (config?.unattended === true) return false
  return state?.completed !== true
}

/** Current values of the three capabilities, as the card seeds its switches. */
export function wizardCurrent(config) {
  return {
    recall: config?.recall?.enabled !== false,
    distill: config?.distill?.enabled !== false,
    reminders: config?.reminders?.enabled !== false,
  }
}

/** Coerce a submitted choice set; unknown keys and non-booleans fall back to current. */
export function normalizeWizardChoices(raw, config) {
  const current = wizardCurrent(config)
  const source = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}
  const out = {}
  for (const name of Object.keys(current)) {
    out[name] = typeof source[name] === 'boolean' ? source[name] : current[name]
  }
  return out
}

/**
 * Resolve the marker for this installation, migrating a non-empty store.
 *
 * @param {object} options
 * @param {string} options.root - global memory root
 * @param {object} options.config - live plugin Config
 * @param {object} [options.store] - MemoryStore; its snapshot decides migration
 * @returns {Promise<{state: object, due: boolean, migrated: boolean}>}
 */
export async function ensureWizardState({ root, config, store } = {}) {
  const existing = await readWizardState(root)
  if (existing) return { state: existing, due: wizardDue(config, existing), migrated: false }

  let entries = 0
  try {
    const snapshot = await store?.load?.({ global: root, project: null, wsKey: 'global' })
    entries = Array.isArray(snapshot?.entries) ? snapshot.entries.length : 0
  } catch {
    entries = 0
  }
  if (entries > 0) {
    const state = await completeWizard(root, { migrated: true })
    return { state, due: false, migrated: true }
  }
  const state = { version: WIZARD_VERSION, completed: false }
  return { state, due: wizardDue(config, state), migrated: false }
}
