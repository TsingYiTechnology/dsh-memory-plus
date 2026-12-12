/**
 * Lifecycle records on disk: which state an entry was put in, and whether it is protected.
 *
 * Append-only `_meta/states.jsonl`, one record per change. The last record for an id
 * wins, so moving an entry between states never rewrites history and the file stays
 * merge-friendly. The reader lives in `lib/lifecycle.js`; this module only writes and
 * reads the file so commands, tools and automatic passes share one format.
 */
import { join } from 'node:path'
import { appendJsonl, ensureLayout, readTextSafe } from './paths.js'
import { LAYOUT } from './paths.js'
import { LIFECYCLE_STATES, PROTECTION, parseStates } from './lifecycle.js'

/** Absolute path of the state file for one global root. */
export function statesPath(globalRoot) {
  return join(globalRoot, LAYOUT.states)
}

/** Read the merged state map for one global root. */
export async function readStates(globalRoot) {
  return parseStates((await readTextSafe(statesPath(globalRoot), '')) ?? '')
}

/**
 * Record one state change.
 *
 * @param {string} globalRoot
 * @param {object} record
 * @param {string} record.id - entry id (`mem_*`)
 * @param {string} [record.state] - one of LIFECYCLE_STATES except `forgotten`
 * @param {string} [record.protection] - `none | manual | system`
 * @param {string} [record.note] - why the change happened, shown by `/memory state`
 * @param {object} [options]
 * @param {string} [options.by] - who made the change (`user`, a command name, `auto`)
 * @returns {Promise<object>} the record as written
 */
export async function writeState(globalRoot, record, { by = 'user' } = {}) {
  if (!record?.id) throw new Error('a lifecycle record needs an entry id')
  if (record.state !== undefined && !LIFECYCLE_STATES.includes(record.state)) {
    throw new Error(`unknown state "${record.state}"`)
  }
  if (record.protection !== undefined && !Object.values(PROTECTION).includes(record.protection)) {
    throw new Error(`unknown protection "${record.protection}"`)
  }
  await ensureLayout(globalRoot)
  const written = {
    ts: new Date().toISOString(),
    ...record,
    by,
  }
  await appendJsonl(statesPath(globalRoot), written)
  return written
}
