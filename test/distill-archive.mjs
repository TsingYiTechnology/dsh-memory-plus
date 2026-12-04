/**
 * Distillation child archiving.
 *
 * Each distilled turn starts a subagent. Left alone, every turn leaves one more session in
 * the workspace list, so the child is filed away as soon as its result has been read. These
 * checks cover the three ways that can go wrong: no registry, an activity refusal, and a
 * child id that never existed.
 */
import assert from 'node:assert/strict'
import { archiveDistillChild } from '../lib/distill.js'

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

/** Build a context exposing one registry double. */
function ctxWith(registry) {
  return { get: (name) => (name === 'workspaceRegistry' ? registry : undefined) }
}

await test('the finished child is archived with stopActivity', async () => {
  const calls = []
  const registry = {
    async archiveSession(sessionId, options) {
      calls.push({ sessionId, options })
    },
  }
  const archived = await archiveDistillChild(ctxWith(registry), 'session-child-1')
  assert.equal(archived, true)
  assert.deepEqual(calls, [{ sessionId: 'session-child-1', options: { stopActivity: true } }])
})

await test('stopActivity is not optional: the child was live a moment ago', async () => {
  // The default archive path asks the activity waterfall and refuses a session that still
  // reports work. Without the flag the archive would silently never happen.
  let received
  const registry = { async archiveSession(_id, options) { received = options } }
  await archiveDistillChild(ctxWith(registry), 'session-child-2')
  assert.equal(received?.stopActivity, true)
})

await test('a missing registry is a no-op, not a failure', async () => {
  assert.equal(await archiveDistillChild({ get: () => undefined }, 'session-child-3'), false)
  assert.equal(await archiveDistillChild({ get: () => ({}) }, 'session-child-3'), false)
  assert.equal(await archiveDistillChild({}, 'session-child-3'), false)
})

await test('an unknown or missing child id is refused before touching the registry', async () => {
  let called = false
  const registry = { async archiveSession() { called = true } }
  assert.equal(await archiveDistillChild(ctxWith(registry), undefined), false)
  assert.equal(await archiveDistillChild(ctxWith(registry), ''), false)
  assert.equal(called, false)
})

await test('an archive refusal is reported but never thrown at the turn', async () => {
  const warnings = []
  const registry = {
    async archiveSession() {
      throw new Error('workspace: session is active')
    },
  }
  const archived = await archiveDistillChild(
    ctxWith(registry),
    'session-child-4',
    { warn: (message) => warnings.push(message) },
  )
  assert.equal(archived, false, 'the caller learns it did not happen')
  assert.equal(warnings.length, 1)
  assert.match(warnings[0], /archive distill child failed/)
})

console.log(`\n${passed} passed, ${failures.length} failed`)
if (failures.length > 0) {
  for (const failure of failures) console.error(failure.error)
  process.exitCode = 1
}
