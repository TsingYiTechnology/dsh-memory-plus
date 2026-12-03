/**
 * Workspace relation tests (M5.4).
 * Uses temp directories as real project roots, so discovery reads actual files.
 */
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, rm, writeFile, appendFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildTermDict, extractKeys } from '../lib/relations/keys.js'
import {
  buildWorkspaceGraph,
  loadWorkspaces,
  noteWorkspace,
  readWorkspaceFacts,
  saveWorkspaceGraph,
  loadWorkspaceGraph,
  workspaceName,
  workspaceRelations,
} from '../lib/relations/workspaces.js'
import { workspaceKey } from '../lib/paths.js'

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

const dict = buildTermDict()
const deps = { extractKeys: (text) => extractKeys(text, dict) }

/** Create a fake project root with a memory journal. */
async function makeProject(parent, name, facts) {
  const base = join(parent, name)
  const journal = join(base, '.dsh-memory', 'journal', 'daily')
  await mkdir(journal, { recursive: true })
  await writeFile(join(journal, '2026-12-01.md'), ['# 2026-12-01', '', '## 记录', ...facts.map((f) => `- ${f}`), ''].join('\n'), 'utf8')
  return base
}

const root = await mkdtemp(join(tmpdir(), 'gy-ws-'))
const globalRoot = join(root, 'global')
await mkdir(globalRoot, { recursive: true })

try {
  await test('a workspace is registered once even when noted repeatedly', async () => {
    const base = await makeProject(root, 'alpha', ['用 pnpm 构建'])
    const roots = { wsKey: workspaceKey(base), projectBase: base }
    await noteWorkspace(globalRoot, roots, 1000)
    await noteWorkspace(globalRoot, roots, 2000)
    await noteWorkspace(globalRoot, roots, 3000)
    const list = await loadWorkspaces(globalRoot)
    assert.equal(list.filter((entry) => entry.wsKey === roots.wsKey).length, 1)
    // The newest sighting wins.
    assert.equal(list.find((entry) => entry.wsKey === roots.wsKey).lastSeen, 3000)
  })

  await test('the global root itself is never registered as a workspace', async () => {
    const before = (await loadWorkspaces(globalRoot)).length
    await noteWorkspace(globalRoot, { wsKey: 'global', projectBase: 'C:/somewhere' })
    await noteWorkspace(globalRoot, { wsKey: 'x', projectBase: '' })
    assert.equal((await loadWorkspaces(globalRoot)).length, before)
  })

  await test('workspace facts are read from its journal and notes', async () => {
    const base = await makeProject(root, 'reader', ['第一条事实', '第二条事实'])
    await mkdir(join(base, '.dsh-memory', 'notes'), { recursive: true })
    await writeFile(join(base, '.dsh-memory', 'notes', '构建.md'), '---\ntopic: 构建\n---\n\n- 笔记里的事实\n', 'utf8')
    const { facts, notes } = readWorkspaceFacts(base)
    assert.equal(notes, 1)
    assert.ok(facts.some((fact) => fact.text === '第一条事实'))
    assert.ok(facts.some((fact) => fact.text === '笔记里的事实'))
    // Evidence comments never leak into the fact body.
    assert.ok(facts.every((fact) => !fact.text.includes('<!--')))
  })

  await test('workspaces sharing a stack are related with named evidence', async () => {
    const a = { wsKey: 'ws_a', projectBase: 'C:/p/a', name: 'a', keys: ['file:lib/store.js', 'cmd:pnpm -r build', 'sym:makeFactId', 'term:截断'] }
    const b = { wsKey: 'ws_b', projectBase: 'C:/p/b', name: 'b', keys: ['file:lib/store.js', 'cmd:pnpm -r build', 'sym:makeFactId', 'term:分支'] }
    const relations = workspaceRelations([a, b])
    const stack = relations.find((relation) => relation.kind === 'SHARES_STACK')
    assert.ok(stack, JSON.stringify(relations))
    assert.ok(stack.evidence.includes('file:lib/store.js'))
  })

  await test('unrelated workspaces produce no SHARES_STACK relation', async () => {
    const a = { wsKey: 'ws_a', projectBase: 'C:/p/a', name: 'a', keys: ['file:lib/store.js', 'term:截断'] }
    const b = { wsKey: 'ws_c', projectBase: 'C:/q/c', name: 'c', keys: ['sym:renderCodec', 'term:编解码'] }
    const relations = workspaceRelations([a, b])
    assert.equal(relations.filter((relation) => relation.kind === 'SHARES_STACK').length, 0, JSON.stringify(relations))
  })

  await test('a key shared by every workspace is background, not evidence', async () => {
    const shared = { wsKey: 'ws_x', projectBase: 'C:/p/x', name: 'x', keys: ['term:配置', 'file:a.js'] }
    const other = { wsKey: 'ws_y', projectBase: 'C:/p/y', name: 'y', keys: ['term:配置', 'file:b.js'] }
    const third = { wsKey: 'ws_z', projectBase: 'C:/p/z', name: 'z', keys: ['term:配置', 'file:c.js'] }
    const relations = workspaceRelations([shared, other, third])
    const stack = relations.find((relation) => relation.kind === 'SHARES_STACK')
    assert.equal(stack, undefined, 'a key present in all workspaces must not relate them')
  })

  await test('sibling workspaces are detected from structure alone', async () => {
    const a = { wsKey: 'ws_a', projectBase: 'C:/parent/one', name: 'one', keys: ['file:x.js'] }
    const b = { wsKey: 'ws_b', projectBase: 'C:/parent/two', name: 'two', keys: ['file:y.js'] }
    const relations = workspaceRelations([a, b])
    const sibling = relations.find((relation) => relation.kind === 'SIBLING')
    assert.ok(sibling, JSON.stringify(relations))
  })

  await test('shared topics are detected separately from shared stack', async () => {
    const a = { wsKey: 'ws_a', projectBase: 'C:/p/a', name: 'a', keys: [], topics: ['memory', 'git'] }
    const b = { wsKey: 'ws_b', projectBase: 'C:/p/b', name: 'b', keys: [], topics: ['memory'] }
    const relations = workspaceRelations([a, b])
    const topic = relations.find((relation) => relation.kind === 'SHARES_TOPIC')
    assert.ok(topic)
    assert.deepEqual(topic.evidence, ['memory'])
  })

  await test('a single shared generic word does not relate two workspaces', async () => {
    // Measured false positive: a 3-key project shared only "验证" with two unrelated
    // projects and, measured against so small a set, scored above the weight gate.
    const tiny = { wsKey: 'ws_tiny', projectBase: 'C:/p/tiny', name: 'tiny', keys: ['term:验证'] }
    const rich = { wsKey: 'ws_rich', projectBase: 'C:/p/rich', name: 'rich', keys: ['term:验证', 'file:lib/store.js', 'sym:makeFactId', 'cmd:pnpm -r build'] }
    const relations = workspaceRelations([tiny, rich])
    assert.equal(relations.filter((relation) => relation.kind === 'SHARES_STACK').length, 0, JSON.stringify(relations))
  })

  await test('a workspace naming another dependency is DEPENDS_ON', async () => {
    const a = { wsKey: 'ws_a', projectBase: 'C:/p/a', name: 'app', keys: ['pkg:dsh-memory-plus', 'file:main.js'] }
    const b = { wsKey: 'ws_b', projectBase: 'C:/p/b', name: 'dsh-memory-plus', keys: ['file:lib/store.js'] }
    const relations = workspaceRelations([a, b])
    const dep = relations.find((relation) => relation.kind === 'DEPENDS_ON')
    assert.ok(dep, JSON.stringify(relations))
    assert.equal(dep.source, 'ws_a')
    assert.equal(dep.target, 'ws_b')
  })

  await test('the workspace graph only includes roots that still exist', async () => {
    const live = await makeProject(root, 'live-project', ['用 pnpm 构建，修改 lib/store.js', '截断按码点修复', '分支合并用 squash'])
    await noteWorkspace(globalRoot, { wsKey: workspaceKey(live), projectBase: live })
    await noteWorkspace(globalRoot, { wsKey: 'ws_gone', projectBase: join(root, 'deleted-project') })
    const graph = await buildWorkspaceGraph(globalRoot, deps)
    assert.ok(graph.workspaces.some((workspace) => workspace.projectBase === live))
    assert.ok(!graph.workspaces.some((workspace) => workspace.wsKey === 'ws_gone'), 'missing roots are skipped')
    const liveWorkspace = graph.workspaces.find((workspace) => workspace.projectBase === live)
    assert.ok(liveWorkspace.keys.includes('file:lib/store.js'), liveWorkspace.keys.join(','))
    assert.equal(liveWorkspace.factCount, 3)
  })

  await test('workspace graph round-trips through the derived index', async () => {
    const graph = await buildWorkspaceGraph(globalRoot, deps)
    await saveWorkspaceGraph(globalRoot, graph)
    const loaded = await loadWorkspaceGraph(globalRoot)
    assert.ok(loaded, 'snapshot must exist')
    assert.equal(loaded.workspaces.length, graph.workspaces.length)
  })
} finally {
  await rm(root, { recursive: true, force: true })
}

await test('workspaceName is the directory name, not the full path', () => {
  assert.equal(workspaceName('E:\\Projects\\dsh-memory-plus'), 'dsh-memory-plus')
  assert.equal(workspaceName('/home/u/code/tool'), 'tool')
  assert.equal(workspaceName(''), '(unknown)')
})

await test('a corrupt registry line does not hide the rest', async () => {
  const localRoot = await mkdtemp(join(tmpdir(), 'gy-ws2-'))
  try {
    await mkdir(join(localRoot, '_meta'), { recursive: true })
    await writeFile(join(localRoot, '_meta', 'workspaces.jsonl'), '{"wsKey":"a","projectBase":"/a"}\nnot json\n{"wsKey":"b","projectBase":"/b"}\n', 'utf8')
    const list = await loadWorkspaces(localRoot)
    assert.deepEqual(list.map((entry) => entry.wsKey).sort(), ['a', 'b'])
  } finally {
    await rm(localRoot, { recursive: true, force: true })
  }
})

console.log(`\n${passed} passed, ${failures.length} failed`)
if (failures.length > 0) {
  for (const failure of failures) console.error(failure.error)
  process.exitCode = 1
}
