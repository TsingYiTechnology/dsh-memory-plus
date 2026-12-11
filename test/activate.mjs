/**
 * Smoke-activate the plugin entry outside the Host.
 *
 * `index.js` is what the loader imports; every pure-function suite in this repo tests
 * `lib/*` and therefore cannot see a crash in the entry itself. This harness supplies the
 * smallest context that survives `apply()`, so an import-time or activation-time failure
 * surfaces here instead of on a running install.
 *
 * The stubs implement only what `apply()` touches: `effect`, `on`, `inject`, `get`,
 * `sessions`, `agents`, `workingDirectory`, `systemPrompt`, `tools`, `commands`, `logger`.
 */
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const root = await mkdtemp(join(tmpdir(), 'gy-activate-'))

/** Minimal fake Cordis context. */
function fakeContext() {
  const effects = []
  const listeners = []
  const registrations = []
  const fetchRoutes = new Map()
  const connection = {
    fetch: {
      register(route) {
        // Mirror the real service: one path may be registered once, and the insertion is
        // what "registered" means — a returned disposer alone proves nothing.
        if (fetchRoutes.has(route.path)) throw new Error(`already registered: ${route.path}`)
        fetchRoutes.set(route.path, route)
        registrations.push({ kind: 'route', path: route.path })
        return () => { fetchRoutes.delete(route.path) }
      },
    },
    fetchRoutes,
    authenticatedUrl: (url) => url,
  }
  const base = {
    logger: { warn() {}, info() {}, error() {} },
    connection,
    effect(fn) {
      const disposer = typeof fn === 'function' ? fn() : undefined
      effects.push(disposer)
      return disposer
    },
    on(name, handler) {
      listeners.push({ name, handler })
      return () => {}
    },
    inject(deps, callback) {
      // Run the callback with the same context so optional services resolve through get().
      callback(base)
      return () => {}
    },
    get(name) {
      if (name === 'connection') return connection
      if (name === 'tokenMeter') return { contextPressure: () => ({ pressureTokens: 0, contextWindow: 1000 }) }
      if (name === 'subagents') return { getProvider: () => undefined }
      if (name === 'schedule') return undefined
      if (name === 'sessionQuery') return undefined
      if (name === 'settings') return { mutate: async () => {} }
      return undefined
    },
    sessions: {
      get: () => undefined,
      flush: async () => true,
    },
    agents: {
      get: () => undefined,
    },
    workingDirectory: { get: () => undefined },
    systemPrompt: {
      section: () => {
        registrations.push({ kind: 'section' })
        return () => {}
      },
      context: () => () => {},
    },
    tools: {
      register(definition) {
        registrations.push({ kind: 'tool', name: definition.name })
        return () => {}
      },
      guard: () => () => {},
    },
    commands: {
      register(definition) {
        registrations.push({ kind: 'command', name: definition.name })
        return () => {}
      },
    },
    configForms: undefined,
  }
  base.inject = (deps, callback) => {
    callback(base)
    return () => {}
  }
  return { ctx: base, effects, listeners, registrations }
}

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

process.env.HOME = root
process.env.USERPROFILE = root
// Both halves trace under the configured store root: index.js writes activation.log before
// the engine exists, and the engine appends routes.log afterwards. Creating the directory
// makes those traces observable, which is how this suite asserts activation *completed*
// rather than merely "did not throw".
await mkdir(join(root, '.dsh-memory', '_meta'), { recursive: true })

/** Read the activation trace the engine has written so far. */
async function traceLog() {
  try {
    return await readFile(join(root, '.dsh-memory', '_meta', 'routes.log'), 'utf8')
  } catch {
    return ''
  }
}

let module
await test('the plugin entry imports without throwing', async () => {
  module = await import('../index.js')
  assert.equal(typeof module.apply, 'function')
  assert.ok(module.Config, 'Config is exported for the settings schema')
  assert.ok(Array.isArray(module.inject), 'inject lists hard dependencies')
})

await test('apply() runs to completion against a minimal context', async () => {
  const { ctx, listeners, registrations } = fakeContext()
  const config = {
    enabled: true,
    store: { globalRoot: join(root, '.dsh-memory'), projectDirName: '.dsh-memory', useProjectRoot: true },
    recall: { enabled: true },
    distill: { enabled: false },
    relations: { enabled: true },
    reminders: { enabled: true },
    astra: { enabled: true },
    gate: {},
    ui: { diagnostics: false, wizard: false },
  }
  module.apply(ctx, config)
  const log = await traceLog()
  assert.match(log, /start:exit/, 'activation reached its final stage')
  assert.ok(!/apply:start-failed/.test(log), 'start() did not throw')
})

await test('diagnostics follow the configured global root', async () => {
  // A profile that moves its store must still be able to find its own trail; a hard-coded
  // ~/.dsh-memory would leave the evidence in a directory nothing reads.
  const custom = join(root, 'custom-store')
  const { ctx } = fakeContext()
  module.apply(ctx, {
    enabled: true,
    store: { globalRoot: custom, projectDirName: '.dsh-memory', useProjectRoot: true },
    recall: { enabled: true },
    distill: { enabled: false },
    relations: { enabled: true },
    reminders: { enabled: true },
    astra: { enabled: true },
    gate: {},
    ui: { diagnostics: false, wizard: false },
  })
  const activation = await readFile(join(custom, '_meta', 'activation.log'), 'utf8').catch(() => '')
  const routes = await readFile(join(custom, '_meta', 'routes.log'), 'utf8').catch(() => '')
  assert.match(activation, /apply:enter/, 'activation.log lands under the configured root')
  assert.match(routes, /start:exit/, 'routes.log lands under the configured root')
})

await test('apply() honours the master switch', async () => {
  const { ctx, listeners, registrations } = fakeContext()
  module.apply(ctx, { enabled: false })
  assert.equal(listeners.length, 0)
  assert.equal(registrations.length, 0)
})

await test('a throwing optional stage does not remove the routes', async () => {
  // The failure that cost the most time: a stage after route registration threw, start()
  // aborted, the plugin fiber was discarded, and the routes registered a moment earlier
  // vanished. Every request then answered "not found" while the trace looked healthy.
  const { ctx, registrations } = fakeContext()
  const realOn = ctx.on
  ctx.on = (name, handler) => {
    if (name === 'webserver/index-inject') throw new Error('stage boom')
    return realOn(name, handler)
  }
  const config = {
    enabled: true,
    store: { globalRoot: join(root, '.dsh-memory'), projectDirName: '.dsh-memory', useProjectRoot: true },
    recall: { enabled: true },
    distill: { enabled: true },
    relations: { enabled: true },
    reminders: { enabled: true },
    astra: { enabled: true },
    gate: {},
    ui: { diagnostics: false, wizard: false },
  }
  module.apply(ctx, config)
  const routes = registrations.filter((entry) => entry.kind === 'route').map((entry) => entry.path)
  assert.ok(routes.includes('/api/memory-plus.overview'), 'the overview route survives a failing stage')
  assert.ok(routes.includes('/api/memory-plus.settings'), 'the settings route survives a failing stage')
})

await rm(root, { recursive: true, force: true })

console.log(`\n${passed} passed, ${failures.length} failed`)
if (failures.length > 0) {
  for (const failure of failures) console.error(failure.error)
  process.exitCode = 1
}
