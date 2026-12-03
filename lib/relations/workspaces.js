/**
 * Workspace discovery and workspace-to-workspace relations
 * (docs/RELATION-DISCOVERY.md §6).
 *
 * A workspace is a project root that carries a `.dsh-memory` store. Until now the
 * plugin only ever knew the workspace of the session it was running in; there was
 * no way to answer "what else have I worked on, and how does it relate to this?".
 *
 * This module keeps a small registry of seen workspaces and derives relations
 * between them from content, not from names: two projects are related when their
 * memories share concrete anchors (a file, a command, a symbol) or concrete
 * topics, never merely because both mention "config".
 */
import { existsSync } from 'node:fs'
import { readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { appendJsonl, readJsonSafe, readTextSafe, writeJsonAtomic, LAYOUT, PROJECT_DIR_NAME } from '../paths.js'
import { RELATION_LIMITS } from '../tuning.js'

/** Registry file, relative to the global root. */
const REGISTRY = `${LAYOUT.meta}/workspaces.jsonl`

/** Relations below this weight are not reported. */
const DEFAULT_MIN_WEIGHT = RELATION_LIMITS.minWorkspaceWeight

/**
 * Minimum shared anchors for a SHARES_STACK relation.
 *
 * Measured failure: a three-key workspace shared one generic term ("验证") with two
 * unrelated projects and, measured against so small a set, scored 0.33 — above the
 * weight threshold. A single shared word is never evidence of a shared stack.
 */
const DEFAULT_MIN_SHARED_ANCHORS = RELATION_LIMITS.minSharedAnchors

/** Normalize a path for comparison across platforms and separators. */
function normalizePath(path) {
  return resolve(String(path)).replaceAll('\\', '/').toLowerCase()
}

/**
 * Read the workspace registry.
 * @param {string} globalRoot
 * @returns {Promise<Array<{ wsKey: string, projectBase: string, name: string, lastSeen: number }>>}
 */
export async function loadWorkspaces(globalRoot) {
  const text = (await readTextSafe(join(globalRoot, LAYOUT.meta, 'workspaces.jsonl'), '')) ?? ''
  const byKey = new Map()
  for (const line of text.split('\n')) {
    if (line.trim() === '') continue
    let record
    try {
      record = JSON.parse(line)
    } catch {
      continue
    }
    if (!record || typeof record.wsKey !== 'string' || record.wsKey === '') continue
    const previous = byKey.get(record.wsKey)
    // Last write wins, but keep the strongest information from earlier records.
    byKey.set(record.wsKey, {
      wsKey: record.wsKey,
      projectBase: record.projectBase ?? previous?.projectBase ?? '',
      name: record.name ?? previous?.name ?? '',
      lastSeen: Math.max(Number(record.lastSeen) || 0, Number(previous?.lastSeen) || 0),
    })
  }
  return [...byKey.values()]
}

/**
 * Record that a workspace exists. Append-only and idempotent by wsKey: the file
 * grows, the registry does not duplicate.
 * @param {string} globalRoot
 * @param {{ wsKey: string, projectBase: string }} roots
 * @param {number} [now]
 */
export async function noteWorkspace(globalRoot, roots, now = Date.now()) {
  if (!roots?.wsKey || roots.wsKey === 'global' || !roots?.projectBase) return null
  const record = {
    wsKey: roots.wsKey,
    projectBase: roots.projectBase,
    name: workspaceName(roots.projectBase),
    lastSeen: now,
  }
  await appendJsonl(join(globalRoot, LAYOUT.meta, 'workspaces.jsonl'), record)
  return record
}

/** Display name of a workspace: its directory name, not the full path. */
export function workspaceName(projectBase) {
  if (!projectBase) return '(unknown)'
  const parts = String(projectBase).replaceAll('\\', '/').split('/').filter(Boolean)
  return parts[parts.length - 1] ?? '(unknown)'
}

/**
 * Read one workspace's own fact texts.
 *
 * Reads the store's own layout rather than going through `MemoryStore`, because
 * this runs for workspaces no session is attached to.
 * @returns {Promise<{ facts: Array<{ text: string }>, notes: number }>}
 */
export function readWorkspaceFacts(projectBase) {
  const facts = []
  let notes = 0
  if (!projectBase) return { facts, notes }
  const storeDir = join(projectBase, PROJECT_DIR_NAME)
  if (!existsSync(storeDir)) return { facts, notes }

  const splitBullets = (text) =>
    text
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line !== '' && !line.startsWith('#') && !line.startsWith('//'))
      .map((line) => line.replace(/^[-*]\s+/, '').replace(/\s*<!--.*?-->\s*$/, '').trim())
      .filter(Boolean)

  const readDir = (dir, onBullet) => {
    if (!existsSync(dir)) return
    for (const name of readdirSync(dir).filter((entry) => entry.endsWith('.md')).sort()) {
      try {
        onBullet(readFileSync(join(dir, name), 'utf8'))
      } catch {
        // One unreadable file must not hide the workspace.
      }
    }
  }

  readDir(join(storeDir, 'journal', 'daily'), (text) => {
    for (const fact of splitBullets(text)) facts.push({ text: fact })
  })
  readDir(join(storeDir, LAYOUT.notes), (text) => {
    notes += 1
    for (const fact of splitBullets(text)) facts.push({ text: fact })
  })
  const rules = join(storeDir, LAYOUT.rulesProject)
  if (existsSync(rules)) {
    for (const fact of splitBullets(readFileSync(rules, 'utf8'))) facts.push({ text: fact })
  }
  return { facts, notes }
}

/**
 * Derive relations between workspaces from their content keys.
 *
 * @param {Array<{ wsKey: string, projectBase: string, name: string, keys: string[], topics: string[] }>} workspaces
 * @param {object} [options]
 * @returns {Array<{ source: string, target: string, kind: string, weight: number, evidence: string[] }>}
 */
export function workspaceRelations(workspaces, options = {}) {
  const minWeight = options.minWeight ?? DEFAULT_MIN_WEIGHT
  const minSharedAnchors = options.minSharedAnchors ?? DEFAULT_MIN_SHARED_ANCHORS
  const list = (workspaces ?? []).filter((workspace) => workspace && workspace.wsKey)
  const relations = []

  // How many workspaces mention each key: a key shared by many is background noise.
  const keyCount = new Map()
  for (const workspace of list) {
    for (const key of new Set(workspace.keys ?? [])) keyCount.set(key, (keyCount.get(key) ?? 0) + 1)
  }

  for (let a = 0; a < list.length; a += 1) {
    for (let b = a + 1; b < list.length; b += 1) {
      const left = list[a]
      const right = list[b]
      const leftKeys = new Set(left.keys ?? [])
      const rightKeys = new Set(right.keys ?? [])

      // --- SHARES_STACK: concrete anchors in common -----------------------
      const shared = [...leftKeys].filter((key) => rightKeys.has(key))
      // A key mentioned by most workspaces says nothing about a particular pair.
      // With only two workspaces every shared key appears in "all" of them, so the
      // background rule only applies once there are enough workspaces to make
      // "common to many" meaningful.
      const specific = list.length > 2
        ? shared.filter((key) => (keyCount.get(key) ?? 0) < list.length)
        : shared
      // Two independent thresholds, both required:
      //  - enough anchors in absolute terms: one shared generic word ("验证") must
      //    never relate two projects, however small they are;
      //  - enough overlap in relative terms, measured against the SMALLER workspace
      //    so a workspace with a long memory list cannot dilute a real relationship
      //    into oblivion.
      const stackWeight = specific.length / (Math.min(leftKeys.size, rightKeys.size) || 1)
      const enoughAnchors = specific.length >= minSharedAnchors
      if (stackWeight >= minWeight && enoughAnchors) {
        relations.push({
          source: left.wsKey,
          target: right.wsKey,
          kind: 'SHARES_STACK',
          weight: Number(stackWeight.toFixed(3)),
          evidence: specific.sort().slice(0, 8),
        })
      }

      // --- SHARES_TOPIC: community vocabulary in common --------------------
      const leftTopics = new Set(left.topics ?? [])
      const sharedTopics = [...leftTopics].filter((topic) => (right.topics ?? []).includes(topic))
      if (sharedTopics.length > 0) {
        relations.push({
          source: left.wsKey,
          target: right.wsKey,
          kind: 'SHARES_TOPIC',
          weight: Number((sharedTopics.length / Math.max(leftTopics.size || 1, (right.topics ?? []).length || 1)).toFixed(3)),
          evidence: sharedTopics.sort().slice(0, 6),
        })
      }

      // --- SIBLING: same parent directory ----------------------------------
      const leftParent = normalizePath(left.projectBase ?? '').split('/').slice(0, -1).join('/')
      const rightParent = normalizePath(right.projectBase ?? '').split('/').slice(0, -1).join('/')
      if (leftParent !== '' && leftParent === rightParent) {
        relations.push({
          source: left.wsKey,
          target: right.wsKey,
          kind: 'SIBLING',
          weight: 1,
          evidence: [leftParent],
        })
      }

      // --- DEPENDS_ON: one workspace names the other ----------------------
      const leftName = String(left.name ?? '').toLowerCase()
      const rightName = String(right.name ?? '').toLowerCase()
      const leftMentions = leftKeys.has('pkg:' + rightName) || [...leftKeys].some((key) => key.endsWith('/' + rightName))
      const rightMentions = rightKeys.has('pkg:' + leftName) || [...rightKeys].some((key) => key.endsWith('/' + leftName))
      if (leftMentions && leftName) {
        relations.push({ source: left.wsKey, target: right.wsKey, kind: 'DEPENDS_ON', weight: 0.8, evidence: [rightName] })
      } else if (rightMentions && rightName) {
        relations.push({ source: right.wsKey, target: left.wsKey, kind: 'DEPENDS_ON', weight: 0.8, evidence: [leftName] })
      }
    }
  }
  return relations.sort((x, y) => y.weight - x.weight || x.source.localeCompare(y.source))
}

/**
 * Build the workspace graph for a global root: every registered, still-existing
 * workspace, with the keys extracted from its facts.
 *
 * @param {string} globalRoot
 * @param {{ extractKeys: (text: string) => { strong: string[], terms: string[], grams: string[] }, termDict?: Set<string> }} deps
 */
export async function buildWorkspaceGraph(globalRoot, deps) {
  const registered = await loadWorkspaces(globalRoot)
  const workspaces = []
  for (const record of registered) {
    if (!record.projectBase || !existsSync(record.projectBase)) continue
    const { facts, notes } = readWorkspaceFacts(record.projectBase)
    const keys = new Set()
    const texts = []
    for (const fact of facts) {
      texts.push(fact.text)
      const extracted = deps.extractKeys(fact.text)
      for (const key of extracted.strong) keys.add(key)
      for (const key of extracted.terms) keys.add(key)
    }
    // Topic vocabulary: the labels of the communities this workspace's own facts
    // would form. Computed by the caller's graph builder so both sides agree.
    let topics = []
    if (typeof deps.communityLabels === 'function' && texts.length > 0) {
      topics = deps.communityLabels(texts) ?? []
    }
    workspaces.push({
      wsKey: record.wsKey,
      projectBase: record.projectBase,
      name: record.name || workspaceName(record.projectBase),
      factCount: facts.length,
      noteFiles: notes,
      keys: [...keys],
      topics,
    })
  }
  return {
    workspaces,
    relations: workspaceRelations(workspaces),
    generatedAt: Date.now(),
  }
}

/** Persist a workspace graph snapshot under the derived index. */
export async function saveWorkspaceGraph(globalRoot, graph) {
  await writeJsonAtomic(join(globalRoot, LAYOUT.index, 'workspace-graph.json'), graph)
  return core(globalRoot, 'workspace-graph.json')
}

/** Read a previously saved snapshot, or null. */
export async function loadWorkspaceGraph(globalRoot) {
  return readJsonSafe(join(globalRoot, LAYOUT.index, 'workspace-graph.json'), null)
}

function core(globalRoot, name) {
  return join(globalRoot, LAYOUT.index, name)
}
