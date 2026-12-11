/**
 * Regression: an empty recall must not be appended as a notice.
 *
 * The Host folds every `user/message` event into the Session surface and reads
 * `block.text.length`. The plugin used to append a recall notice whenever `#recallText`
 * returned an object — including `{ text: null, count: 0 }` when nothing was chosen — so a
 * single such row made the whole Session history fail to project:
 * "failed to project session ... Cannot read properties of null (reading 'length')".
 *
 * These tests drive the real `agent/pre-step` hook, because the bug lived in the glue
 * between recall selection and the injected message, not in either pure function.
 */
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { MemoryEngine } from '../lib/engine.js'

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

/** Minimal context the engine's start() and pre-step path actually touch. */
function fakeContext(defaultDirectory) {
  const listeners = new Map()
  return {
    listeners,
    logger: { warn() {}, info() {}, error() {} },
    on(name, handler) {
      listeners.set(name, handler)
      return () => listeners.delete(name)
    },
    get() {
      return undefined
    },
    sessions: { get: () => undefined },
    agents: { get: () => undefined },
    workingDirectory: { get: () => undefined, defaultDirectory },
  }
}

/**
 * Start one engine over a throwaway store root and return its pre-step hook.
 * @param {string[]} facts - bullets written to the global rules file
 * @param {object} recall - recall config overrides
 */
async function harness(facts, recall = {}) {
  const root = await mkdtemp(join(tmpdir(), 'gy-recall-'))
  await mkdir(join(root, 'rules'), { recursive: true })
  await writeFile(join(root, 'rules', 'user.md'), `${facts.map((fact) => `- ${fact}`).join('\n')}\n`, 'utf8')

  const ctx = fakeContext(root)
  const engine = new MemoryEngine(ctx, {
    enabled: true,
    store: { globalRoot: root, useProjectRoot: false },
    recall: { enabled: true, ...recall },
    distill: { enabled: false },
    relations: { enabled: false },
    reminders: { enabled: false },
    astra: { enabled: false },
    gate: {},
    ui: { diagnostics: false, wizard: false },
  })
  const stop = engine.start()
  const hook = ctx.listeners.get('agent/pre-step')
  assert.equal(typeof hook, 'function', 'the engine registers the pre-step hook')

  const agent = { id: `session-${Math.random().toString(36).slice(2)}`, ctx: {} }
  const step = async (text, turn) => {
    const decision = {
      kind: 'enter',
      messages: [{ role: 'user', content: [{ type: 'text', text }] }],
    }
    const result = await hook({ agent, turn }, async () => decision)
    return { decision, result }
  }
  const cleanup = async () => {
    try {
      stop?.()
    } catch {
      // Teardown must never mask a test assertion.
    }
    await rm(root, { recursive: true, force: true }).catch(() => {})
  }
  return { step, cleanup }
}

/** Every text block a Host would fold must be a real string, never null/undefined. */
function assertFoldable(messages) {
  for (const message of messages) {
    for (const block of message?.content ?? []) {
      if (block?.type !== 'text') continue
      assert.equal(typeof block.text, 'string', `block text must be a string, got ${JSON.stringify(block.text)}`)
      assert.notEqual(block.text, '', 'an injected notice must carry text')
    }
  }
}

await test('nothing chosen appends nothing (the null-text notice regression)', async () => {
  // One stored fact proves the store is non-empty, so recall really runs; a zero-item
  // budget is the exact shape the bug needed: `chosen` empty while entries exist.
  const { step, cleanup } = await harness(['项目使用 pnpm 管理依赖'], { maxItemsPerTurn: 0 })
  try {
    const { decision, result } = await step('今天天气怎么样', 1)
    assert.equal(result, decision, 'an empty recall must leave the decision untouched')
    assert.equal(result.messages.length, 1, 'no notice may be appended')
    assertFoldable(result.messages)
    assert.ok(!JSON.stringify(result.messages).includes('"text":null'))
  } finally {
    await cleanup()
  }
})

await test('a real recall still injects a string block and its badge', async () => {
  const { step, cleanup } = await harness(['我喜欢用 pnpm 管理依赖'])
  try {
    const { result } = await step('pnpm 依赖装好了吗', 1)
    assert.equal(result.messages.length, 2, 'the recall notice is appended at the tail')
    assertFoldable(result.messages)

    const notice = result.messages.at(-1)
    assert.equal(notice.source?.kind, 'memory-plus')
    assert.equal(notice.source?.form, 'notice')
    assert.equal(notice.source?.summary, '记忆召回 1 条')
    assert.match(notice.content[0].text, /<memory-recall from="auto" count="1"/)
  } finally {
    await cleanup()
  }
})

console.log(`\n${passed} passed, ${failures.length} failed`)
if (failures.length > 0) {
  for (const failure of failures) console.error(failure.error)
  process.exitCode = 1
}
