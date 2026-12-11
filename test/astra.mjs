/**
 * Astra wiring tests: the note lands on disk under the workspace/session bucket, the
 * sequence continues across notes, and a missing meter or a low ratio writes nothing.
 * Runs against a temp directory; no Host services are involved.
 */
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { existingSequences, handoffDir, maybeWriteHandoff, readLatestHandoff } from '../lib/astra.js'
import { runLogSearch } from '../lib/tools.js'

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

const root = await mkdtemp(join(tmpdir(), 'gy-astra-'))

/** Minimal engine double: only what the handoff path reads. */
function fakeEngine({ pressure, config = {} } = {}) {
  const audits = []
  return {
    audits,
    config: { astra: { enabled: true, threshold: 0.8, ...config } },
    logger: { warn() {} },
    ctx: {
      get: (name) => (name === 'tokenMeter' && pressure ? { contextPressure: () => pressure } : undefined),
    },
    store: {
      audit: async (_roots, kind, record) => audits.push({ kind, record }),
    },
  }
}

function fakeAgent() {
  return {
    id: 'ses_test',
    session: {
      deriveMessages: () => [
        { role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: '给插件加 Astra 交接笔记' }] },
        { role: 'assistant', source: { kind: 'model' }, content: [{ type: 'text', text: '决定拆成纯函数模块 lib/handoff.js' }] },
        { role: 'user', source: { kind: 'memory-plus' }, content: [{ type: 'text', text: '<memory-recall>注入块</memory-recall>' }] },
      ],
    },
  }
}

const roots = { global: root, project: join(root, 'proj'), wsKey: 'wsabc123' }

try {
  await test('no meter means no note', async () => {
    const engine = fakeEngine({})
    const state = { roots }
    const outcome = await maybeWriteHandoff(engine, fakeAgent(), state)
    assert.equal(outcome.written, false)
  })

  await test('pressure below the threshold writes nothing', async () => {
    const engine = fakeEngine({ pressure: { pressureTokens: 500, contextWindow: 1000 } })
    const outcome = await maybeWriteHandoff(engine, fakeAgent(), { roots })
    assert.equal(outcome.written, false)
    assert.ok(outcome.ratio < 0.8)
  })

  await test('a full context writes seg-01 under workspace/session', async () => {
    const engine = fakeEngine({ pressure: { pressureTokens: 900, contextWindow: 1000 } })
    const state = { roots, lastTurn: 7, recalledIds: ['mem_x'] }
    const outcome = await maybeWriteHandoff(engine, fakeAgent(), state)
    assert.equal(outcome.written, true)
    assert.equal(outcome.sequence, 1)
    const text = await readFile(outcome.path, 'utf8')
    assert.ok(text.startsWith('# 交接笔记 · 第 1 段'))
    assert.ok(text.includes('## 目标与约束'))
    assert.ok(text.includes('给插件加 Astra 交接笔记'))
    assert.ok(!text.includes('<memory-recall>'), 'our own injected block is not user speech')
    assert.ok(text.includes('@mem_x'))
    assert.equal(handoffDir(roots, 'ses_test'), join(root, 'handoffs', 'wsabc123', 'ses_test'))
    assert.equal(state.lastHandoffTokens, 900)
    const audit = engine.audits.find((entry) => entry.kind === 'handoff')
    assert.ok(audit, 'a written note is audited')
    assert.equal(audit.record.sequence, 1)
  })

  await test('the injection block is a pointer, not a copy', async () => {
    const engine = fakeEngine({ pressure: { pressureTokens: 910, contextWindow: 1000 } })
    const state = { roots, lastTurn: 8 }
    const outcome = await maybeWriteHandoff(engine, fakeAgent(), state)
    assert.equal(outcome.written, true)
    assert.ok(outcome.block.startsWith('<memory-handoff sequence="2"'))
    assert.ok(outcome.block.includes('seg-02.md'))
    assert.ok(!outcome.block.includes('给插件加 Astra 交接笔记'), 'the note body must not be duplicated')
  })

  await test('a second note continues the sequence on disk', async () => {
    const sequences = await existingSequences(handoffDir(roots, 'ses_test'))
    assert.deepEqual(sequences.sort(), [1, 2])
    const latest = await readLatestHandoff(roots, 'ses_test')
    assert.equal(latest.sequence, 2)
    assert.ok(latest.text.includes('接续：seg-01.md'))
  })

  await test('no new pressure after the last note stays quiet', async () => {
    const engine = fakeEngine({ pressure: { pressureTokens: 920, contextWindow: 1000 } })
    const state = { roots, lastHandoffTokens: 900 }
    const outcome = await maybeWriteHandoff(engine, fakeAgent(), state)
    assert.equal(outcome.written, false, '20 tokens is not enough to justify another note')
  })

  await test('astra.enabled false short-circuits', async () => {
    const engine = fakeEngine({ pressure: { pressureTokens: 990, contextWindow: 1000 }, config: { enabled: false } })
    assert.equal((await maybeWriteHandoff(engine, fakeAgent(), { roots })).written, false)
  })

  await test('astra.archiveSearch gates the raw-history search tool', async () => {
    let calls = 0
    const sessionQuery = {
      searchSessions: async () => {
        calls += 1
        return {
          items: [{
            bestMatch: {
              sessionId: 'ses_old',
              seq: 3,
              time: Date.UTC(2026, 11, 1),
              snippet: 'pnpm test before committing',
            },
          }],
        }
      },
    }

    const disabled = await runLogSearch({
      config: { astra: { archiveSearch: false } },
      sessionQuery,
      query: 'pnpm',
      limit: 8,
    })
    assert.match(disabled.text, /disabled/i)
    assert.equal(calls, 0, 'a disabled search must not reach the Host service')

    const enabled = await runLogSearch({
      config: { astra: { archiveSearch: true } },
      sessionQuery,
      query: 'pnpm',
      limit: 8,
    })
    assert.equal(calls, 1)
    assert.match(enabled.text, /ses_old/)
    assert.equal(enabled.data.hits[0].sessionId, 'ses_old')

    const unavailable = await runLogSearch({ config: { astra: {} }, sessionQuery: undefined, query: 'x', limit: 1 })
    assert.match(unavailable.text, /unavailable/i)
  })

  await test('prefer writes a handoff before the default threshold', async () => {
    // 70% pressure: below the default 80% trigger, above the prefer 65% trigger.
    const preferRoot = join(root, 'prefer')
    const preferEngine = fakeEngine({
      pressure: { pressureTokens: 700, contextWindow: 1000 },
      config: { mode: 'prefer' },
    })
    const state = { roots: { global: preferRoot, project: null, wsKey: 'wsprefer' }, lastTurn: 3 }
    const outcome = await maybeWriteHandoff(preferEngine, fakeAgent(), state)
    assert.equal(outcome.written, true)
    assert.match(outcome.block, /交接优先/)
    const audit = preferEngine.audits.find((entry) => entry.kind === 'handoff')
    assert.equal(audit.record.mode, 'prefer')
    assert.equal(audit.record.threshold, 0.65)

    // The same pressure under coexist does nothing.
    const coexistEngine = fakeEngine({ pressure: { pressureTokens: 700, contextWindow: 1000 } })
    const quiet = await maybeWriteHandoff(coexistEngine, fakeAgent(), {
      roots: { global: join(root, 'coexist'), project: null, wsKey: 'wscoexist' },
      lastTurn: 3,
    })
    assert.equal(quiet.written, false)
  })

  await test('an unknown astra.mode falls back to coexist', async () => {
    const engine = fakeEngine({
      pressure: { pressureTokens: 900, contextWindow: 1000 },
      config: { mode: 'bogus' },
    })
    const state = { roots: { global: join(root, 'badmode'), project: null, wsKey: 'wsbad' }, lastTurn: 1 }
    const outcome = await maybeWriteHandoff(engine, fakeAgent(), state)
    assert.equal(outcome.written, true, 'the invalid value must not disable the feature')
    assert.ok(!outcome.block.includes('交接优先'))
    const audit = engine.audits.find((entry) => entry.kind === 'handoff')
    assert.equal(audit.record.mode, 'coexist')
    assert.equal(audit.record.invalidMode, 'bogus')
  })

  await test('readLatestHandoff is null before any note exists', async () => {
    assert.equal(await readLatestHandoff(roots, 'ses_never'), null)
  })
} finally {
  await rm(root, { recursive: true, force: true })
}

console.log(`\n${passed} passed, ${failures.length} failed`)
if (failures.length > 0) {
  for (const failure of failures) console.error(failure.error)
  process.exitCode = 1
}
