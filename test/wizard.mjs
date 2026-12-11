/**
 * First-run wizard tests: the due rule, the completion marker, the migration for an
 * existing store, and the two RPC actions the client calls.
 */
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { RPC_PATH, registerViewRpc } from '../lib/rpc-route.js'
import {
  completeWizard,
  ensureWizardState,
  normalizeWizardChoices,
  readWizardState,
  wizardCurrent,
  wizardDue,
  wizardPath,
} from '../lib/wizard.js'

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

/** Minimal node-style request/response pair, same shape the RPC route receives. */
function exchange(route, options) {
  const { url, method = 'GET', headers = {}, remoteAddress = '127.0.0.1', body = '' } = options
  return new Promise((resolve) => {
    const listeners = {}
    const request = {
      url,
      method,
      headers,
      socket: { remoteAddress },
      on(event, handler) {
        listeners[event] = handler
        return request
      },
      destroy() {},
    }
    const response = {
      status: 0,
      payload: '',
      writeHead(status) {
        response.status = status
      },
      end(chunk) {
        response.payload = chunk ?? ''
        resolve(response)
      },
    }
    route.handler(request, response)
    if (listeners.data) {
      if (body) listeners.data(Buffer.from(body, 'utf8'))
      listeners.end()
    }
  })
}

/** Mount the real handler against a fake web server, like the RPC suite does. */
function mount(engine) {
  let route
  const webServer = {
    register(definition) {
      route = definition
      return () => {}
    },
    getOrigin: () => 'http://127.0.0.1:1234',
  }
  const ctx = {
    get: (name) => (name === 'webServer' ? webServer : undefined),
    fiber: { entry: { id: 'memory-plus' } },
  }
  const registered = registerViewRpc({ ...engine, ctx })
  assert.ok(registered, 'the route registers')
  return { registered, route }
}

async function makeRoot() {
  return mkdtemp(join(tmpdir(), 'gy-wizard-'))
}

function fakeEngine({ root, entries = [], config = {} }) {
  return {
    config: { ui: { wizard: true }, ...config },
    store: {
      load: async () => ({ entries }),
      audit: async () => {},
    },
    defaultRoots: () => ({ global: root, project: null, wsKey: 'ws_test' }),
    logger: { warn() {} },
  }
}

await test('the due rule honours the switch, unattended and the marker', () => {
  assert.equal(wizardDue({ ui: { wizard: true } }, null), true)
  assert.equal(wizardDue({ ui: { wizard: false } }, null), false)
  assert.equal(wizardDue({ ui: { wizard: true }, unattended: true }, null), false)
  assert.equal(wizardDue({ ui: { wizard: true } }, { completed: true }), false)
})

await test('current values follow the live config rather than defaults', () => {
  assert.deepEqual(wizardCurrent({}), { recall: true, distill: true, reminders: true })
  assert.deepEqual(
    wizardCurrent({ recall: { enabled: false }, distill: { enabled: true }, reminders: { enabled: false } }),
    { recall: false, distill: true, reminders: false },
  )
})

await test('an empty store is due; completing writes a durable marker', async () => {
  const root = await makeRoot()
  try {
    const engine = fakeEngine({ root })
    const first = await ensureWizardState({ root, config: engine.config, store: engine.store })
    assert.equal(first.due, true)
    assert.equal(first.migrated, false)
    assert.equal(await readWizardState(root), null, 'a status query does not write for a new store')

    await completeWizard(root, { choices: { recall: false, distill: true, reminders: true }, now: new Date('2026-12-12T00:00:00Z') })
    const state = JSON.parse(await readFile(wizardPath(root), 'utf8'))
    assert.equal(state.completed, true)
    assert.equal(state.completedAt, '2026-12-12T00:00:00.000Z')
    assert.deepEqual(state.choices, { recall: false, distill: true, reminders: true })

    const second = await ensureWizardState({ root, config: engine.config, store: engine.store })
    assert.equal(second.due, false)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

await test('a non-empty store is migrated without showing the card', async () => {
  const root = await makeRoot()
  try {
    const engine = fakeEngine({ root, entries: [{ id: 'mem_a' }] })
    const result = await ensureWizardState({ root, config: engine.config, store: engine.store })
    assert.equal(result.due, false)
    assert.equal(result.migrated, true)
    const state = await readWizardState(root)
    assert.equal(state.completed, true)
    assert.equal(state.migrated, true)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

await test('submitted choices reject unknown keys and non-booleans', () => {
  const current = { recall: true, distill: true, reminders: true }
  assert.deepEqual(normalizeWizardChoices({ recall: false, other: false }, { recall: { enabled: true }, distill: { enabled: true }, reminders: { enabled: true } }), {
    recall: false,
    distill: current.distill,
    reminders: current.reminders,
  })
  assert.deepEqual(normalizeWizardChoices(null, {}), { recall: true, distill: true, reminders: true })
})

await test('the wizard action reports due, current values and state', async () => {
  const root = await makeRoot()
  try {
    const engine = fakeEngine({ root })
    const { registered, route } = mount(engine)
    const response = await exchange(route, { url: `${RPC_PATH}?token=${registered.token}&action=wizard` })
    const payload = JSON.parse(response.payload)
    assert.equal(response.status, 200)
    assert.equal(payload.ok, true)
    assert.equal(payload.due, true)
    assert.deepEqual(payload.current, { recall: true, distill: true, reminders: true })
    assert.equal(payload.state.completed, false)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

await test('wizard-complete writes the marker with clamped choices', async () => {
  const root = await makeRoot()
  try {
    const engine = fakeEngine({ root })
    const { registered, route } = mount(engine)
    const response = await exchange(route, {
      url: `${RPC_PATH}?token=${registered.token}&action=wizard-complete`,
      method: 'POST',
      headers: { 'content-type': 'text/plain;charset=UTF-8' },
      body: JSON.stringify({ choices: { recall: false, surprise: true } }),
    })
    assert.equal(response.status, 200)
    assert.equal(JSON.parse(response.payload).completed, true)
    const state = await readWizardState(root)
    assert.deepEqual(state.choices, { recall: false, distill: true, reminders: true })
    const after = await exchange(route, { url: `${RPC_PATH}?token=${registered.token}&action=wizard` })
    assert.equal(JSON.parse(after.payload).due, false)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

await test('a non-empty store migrates through the action too', async () => {
  const root = await makeRoot()
  try {
    const engine = fakeEngine({ root, entries: [{ id: 'mem_a' }] })
    const { registered, route } = mount(engine)
    const response = await exchange(route, { url: `${RPC_PATH}?token=${registered.token}&action=wizard` })
    const payload = JSON.parse(response.payload)
    assert.equal(payload.due, false)
    assert.equal(payload.state.migrated, true)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

await test('the client registers the frame-level card and a manual entry', () => {
  // Rendering is manual-verified, but the wiring is checkable: without these the feature
  // is dead even when the Host side is correct.
  const client = readFileSync('client.js', 'utf8')
  assert.match(client, /function WizardOverlay/, 'the card component exists')
  assert.match(client, /'shell\.overlay'/, 'the card mounts at the frame level')
  assert.match(client, /'wizard-complete'/, 'both buttons complete through the Host action')
  assert.match(client, /'首启向导'/, 'the panel opens it manually')
  assert.match(client, /payload\?\.due/, 'automatic open follows the Host decision')
  // The card must not depend on the page-level style row: an entry reload can hot-swap
  // the bundle while the document's <style> still comes from the previous CSS.
  assert.match(client, /const WIZARD_CSS/, 'the card carries its own stylesheet')
  assert.match(client, /'data-gy': 'wizard'/, 'the stylesheet travels with the card')
})

console.log(`\n${passed} passed, ${failures.length} failed`)
if (failures.length > 0) {
  for (const failure of failures) console.error(failure.error)
  process.exitCode = 1
}
