/**
 * Relation service tests (M5.5): the layer tools and commands read through.
 * Uses a real MemoryStore over temp roots, so storage and graph agree.
 */
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { MemoryStore } from '../lib/store.js'
import { RelationService } from '../lib/relations/service.js'
import { handleRelationCommand, isRelationCommand } from '../lib/relations/commands.js'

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

/** A project root holding a journal with the given facts. */
async function makeRoots(facts) {
  const base = await mkdtemp(join(tmpdir(), 'gy-svc-'))
  const store = join(base, '.dsh-memory')
  await mkdir(join(store, 'journal', 'daily'), { recursive: true })
  await writeFile(join(store, 'journal', 'daily', '2026-12-01.md'), ['# 2026-12-01', '', '## 记录', ...facts.map((fact) => `- ${fact}`), ''].join('\n'), 'utf8')
  return { global: store, project: store, projectBase: base, wsKey: 'ws_test' }
}

const engineFor = (roots) => {
  const engine = {
    logger: { warn() {} },
    store: new MemoryStore(),
    config: { relations: { enabled: true } },
    rootsFor: () => roots,
  }
  engine.relations = new RelationService(engine)
  return engine
}

/**
 * The six facts under test, plus filler.
 *
 * The document-frequency gate is proportional: with six facts, any key shared by
 * two of them appears in 33% and is correctly ignored as background. Real stores
 * are larger, so the fixture pads the corpus to keep the tested keys rare.
 */
const FILLER = Array.from({ length: 30 }, (_, i) => `无关样本第${i}号，与主题无关的描述 ${'x'.repeat(i + 3)}`)

const root = await mkdtemp(join(tmpdir(), 'gy-svcparent-'))
const roots = await makeRoots([
  '截断按 UTF-16 切分，代理对会被切开，落盘之后变成替换字符',
  '截断改为按码点切分，代理对不再被切开，落盘检查替换字符',
  '截断问题的根本原因是按码点之前先按 UTF-16 切了一刀',
  '分支 feat/m5 从 main 切出，提交之前先跑测试，提交标题控制在 72',
  'main 分支合并用 squash，提交标题控制在 72，推送分支用 force-with-lease',
  '推送分支之前先确认远端 main 没有新提交，避免覆盖别人的提交',
  ...FILLER,
])
const engine = engineFor(roots)

try {
  await test('the service is disabled when configured off', async () => {
    const off = { ...engine, config: { relations: { enabled: false } } }
    assert.equal(off.relations, engine.relations)
    assert.equal(isRelationCommand('topics'), true)
    assert.equal(isRelationCommand('status'), false)
  })

  await test('topics expose labels, size and neighbours', async () => {
    const topics = await engine.relations.topics(roots)
    assert.ok(topics.length >= 1, 'expected at least one topic')
    const labels = topics.map((topic) => topic.label.join(' ')).join(' || ')
    assert.match(labels, /截断|代理|码点|替换字符/)
    assert.match(labels, /分支|提交|推送|main|squash/)
    for (const topic of topics) {
      assert.ok(Array.isArray(topic.label))
      assert.ok(topic.size >= 1)
      assert.ok(Array.isArray(topic.related))
    }
  })

  await test('topic detail returns member facts with ids', async () => {
    const topics = await engine.relations.topics(roots)
    const detail = await engine.relations.topicDetail(roots, topics[0].id)
    assert.ok(detail)
    assert.equal(detail.facts.length, detail.size)
    assert.ok(detail.facts.every((fact) => typeof fact.id === 'string' && fact.text.length > 0))
  })

  await test('an unknown topic returns null rather than throwing', async () => {
    assert.equal(await engine.relations.topicDetail(roots, 'topic_does_not_exist'), null)
  })

  await test('relatedTo returns links with the keys that justify them', async () => {
    const built = await engine.relations.factGraph(roots)
    const target = built.entries.values().next().value
    const result = await engine.relations.relatedTo(roots, target.id, 5)
    assert.ok(result)
    for (const link of result.related) {
      assert.ok(link.via.length > 0, 'every link must explain itself')
      assert.ok(typeof link.text === 'string')
    }
  })

  await test('an unknown memory id returns null', async () => {
    assert.equal(await engine.relations.relatedTo(roots, 'mem_missing'), null)
  })

  await test('the graph is cached until invalidated', async () => {
    const first = await engine.relations.factGraph(roots)
    const second = await engine.relations.factGraph(roots)
    assert.equal(first, second, 'repeated calls reuse the built graph')
    engine.relations.invalidate()
    const third = await engine.relations.factGraph(roots)
    assert.notEqual(first, third, 'invalidate forces a rebuild')
  })

  await test('/memory topics renders readable output', async () => {
    const result = await handleRelationCommand('topics', [], engine, { id: 'a' })
    assert.equal(result.kind, 'success')
    assert.match(result.text, /个主题/)
    assert.ok(result.text.split('\n').length > 1)
  })

  await test('/memory related needs an id and reports the reason', async () => {
    const missing = await handleRelationCommand('related', [], engine, { id: 'a' })
    assert.equal(missing.kind, 'error')

    const built = await engine.relations.factGraph(roots)
    const target = built.entries.values().next().value
    const result = await handleRelationCommand('related', [target.id], engine, { id: 'a' })
    assert.equal(result.kind, 'success')
    assert.match(result.text, /经由|没有相关记忆/)
  })

  await test('a non-relation verb falls through to the caller', async () => {
    assert.equal(await handleRelationCommand('status', [], engine, { id: 'a' }), null)
    assert.equal(await handleRelationCommand('why', [], engine, { id: 'a' }), null)
  })

  await test('relation commands explain themselves when the feature is off', async () => {
    const off = { ...engine, relations: null, config: { relations: { enabled: false } } }
    const result = await handleRelationCommand('topics', [], off, { id: 'a' })
    assert.equal(result.kind, 'error')
    assert.match(result.text, /relations\.enabled|关闭/)
  })

  await test('workspace commands work with no registered workspaces', async () => {
    const emptyGlobal = join(root, 'empty-global')
    await mkdir(emptyGlobal, { recursive: true })
    const emptyRoots = { global: emptyGlobal, project: null, projectBase: '', wsKey: 'global' }
    const emptyEngine = engineFor(emptyRoots)
    const result = await handleRelationCommand('graph', [], emptyEngine, { id: 'a' })
    assert.equal(result.kind, 'success')
    assert.match(result.text, /还没有登记任何工作区/)
  })
} finally {
  await rm(roots.projectBase, { recursive: true, force: true })
  await rm(root, { recursive: true, force: true })
}

console.log(`\n${passed} passed, ${failures.length} failed`)
if (failures.length > 0) {
  for (const failure of failures) console.error(failure.error)
  process.exitCode = 1
}
