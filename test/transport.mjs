/**
 * Transport tests for the view's own routes.
 *
 * The page is served from an application origin (`dsh-app://app/`) while the listener is
 * plain HTTP, so every request the view makes is cross-origin. The shared `/api` carrier
 * adds no CORS headers, and the browser reports the rejection as `Failed to fetch` with no
 * status — which is exactly how this bug reached the user.
 *
 * Static checks: the engine builds `Response` objects deep inside fetch handlers, so the
 * rule is asserted on the source shape rather than by mocking the whole Host.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

let passed = 0
const failures = []
function test(name, fn) {
  try {
    fn()
    passed += 1
    console.log(`ok   ${name}`)
  } catch (error) {
    failures.push({ name, error })
    console.log(`FAIL ${name}: ${error.message}`)
  }
}

const engine = readFileSync('lib/engine.js', 'utf8')
const client = readFileSync('client.js', 'utf8')

/** The helper body, from its signature to the end of the method. */
function corsHelper() {
  const start = engine.indexOf('#corsEcho(request, response) {')
  assert.ok(start >= 0, 'corsEcho must exist')
  const end = engine.indexOf('\n  }\n', start)
  return engine.slice(start, end)
}

test('the CORS helper echoes the request origin and allows credentials', () => {
  const body = corsHelper()
  assert.match(body, /access-control-allow-origin/)
  assert.match(body, /access-control-allow-credentials/)
  assert.match(body, /Vary|vary/)
  assert.match(body, /origin/, 'the origin is read from the request')
})

test('every route response goes through the helper or a reply built from it', () => {
  // `reply(...)` is defined inside the settings writer as a corsEcho wrapper, so a call to
  // it is already covered. Anything else must be wrapped explicitly.
  const offenders = []
  for (const match of engine.matchAll(/return (new Response\(|reply\()/g)) {
    const line = engine.slice(match.index, engine.indexOf('\n', match.index))
    const isInsideHelper = engine.lastIndexOf('#corsEcho(request, response) {', match.index) > engine.lastIndexOf('\n  }\n', match.index)
    if (isInsideHelper) continue
    if (match[1] === 'reply(') {
      // Allowed only when `reply` was declared from corsEcho.
      assert.match(
        engine,
        /const reply = \(status, body\) => this\.#corsEcho\(request,/,
        'reply must be declared as a corsEcho wrapper',
      )
      continue
    }
    const before = engine.slice(Math.max(0, match.index - 80), match.index)
    if (!before.includes('corsEcho(request')) offenders.push(line.trim())
  }
  assert.deepEqual(offenders, [], `unwrapped responses: ${offenders.join(' | ')}`)
})

test('every registered route handler accepts the request', () => {
  const handlers = [...engine.matchAll(/fetch: async \(([^)]*)\) =>/g)].map((match) => match[1].trim())
  assert.ok(handlers.length >= 4, 'several routes are registered')
  for (const params of handlers) {
    assert.ok(params.length > 0, 'a route handler without a request parameter cannot do CORS')
  }
})

test('the client sends credentials so the echo is meaningful', () => {
  assert.ok(client.includes("credentials: 'include'"), 'cross-origin requests must include credentials')
  assert.ok(!/credentials: 'same-origin'/.test(client), 'same-origin credentials never reach a cross-origin route')
})

test('the client never falls back to a portless loopback origin', () => {
  assert.ok(!/'http:\/\/127\.0\.0\.1'/.test(client), 'a portless loopback means port 80')
  assert.match(client, /hasUsablePort/, 'origins without an explicit port are rejected')
})

test('routes register on the plugin fiber, not a nested inject scope', () => {
  // HostConnectionService.register() performs the insertion inside `owner.effect(...)`,
  // where `owner` is the context that reached the service. From a nested ctx.inject
  // callback that scope does not outlive the call, so the effect never ran, register()
  // raised nothing, and every route was silently dropped — a 404 with a clean log.
  assert.ok(!/this\.ctx\.inject\(\s*\[\s*'connection'/.test(engine), 'connection must not be injected from a callback')
  assert.ok(!/\bscope\.connection\b/.test(engine), 'routes must not be registered through an inject scope')
  assert.match(engine, /const connection = this\.ctx\.connection/, 'the service is read off the plugin context')
})

test('the route method proves registration by reading the registry back', () => {
  assert.match(engine, /fetchRoutes/, 'registration is verified against the live registry')
})

test('each route path is registered exactly once', () => {
  // The registry is keyed by path, so a second row for the same path throws
  // "exact Fetch route ... is already registered" and aborts the entire registration
  // block — which is how GET and POST on /settings silently killed every route.
  const paths = [...engine.matchAll(/path: '(\/api\/[^']+)'/g)].map((match) => match[1])
  assert.ok(paths.length >= 4, 'several routes are registered')
  const duplicates = paths.filter((path, index) => paths.indexOf(path) !== index)
  assert.deepEqual(duplicates, [], `duplicate route paths: ${duplicates.join(', ')}`)
})

test('the settings route serves both verbs from one registration', () => {
  const block = /path: '\/api\/memory-plus\.settings',[\s\S]{0,120}?methods: (\[[^\]]*\])/.exec(engine)
  assert.ok(block, 'the settings route is registered')
  assert.match(block[1], /GET/)
  assert.match(block[1], /POST/)
})

test('the route registrar returns a disposer array, never a single disposer', () => {
  // Flattening the nested callback left a `return overview` in the method body, so the
  // registrar returned one disposer function. The caller does
  // `disposers.push(...this.#registerOverviewRoute())`, which threw
  // "Spread syntax requires ...iterable[Symbol.iterator] to be a function", activation
  // aborted, and the fiber teardown removed the routes registered moments earlier.
  const start = engine.indexOf('#registerOverviewRoute() {')
  assert.ok(start >= 0)
  const end = engine.indexOf('\n  /**', start)
  const body = engine.slice(start, end > 0 ? end : engine.length)
  assert.ok(!/^\s*return overview\s*$/m.test(body), 'the registrar must not return a single disposer')
  const returns = [...body.matchAll(/return\s+([^\n(]+)/g)].map((match) => match[1].trim())
  const last = returns[returns.length - 1]
  assert.equal(last, 'disposers', `the registrar must end by returning the list, not ${last}`)
})

test('the Host publishes a snapshot the desktop window can render', () => {
  // The desktop window runs the page under an application origin, so Electron withholds the
  // localhost cookie, the carrier answers 401 and, with no CORS headers on that 401, the
  // browser can only report "Failed to fetch". The snapshot is the surface-independent path.
  assert.match(engine, /__GY_MEMORY_SNAPSHOT__/, 'the Host injects a snapshot global')
  assert.match(engine, /#refreshSnapshot\(\)/, 'the snapshot is rebuilt, not captured once')
  assert.match(engine, /this\.snapshot = \{/, 'the snapshot carries the view payload')
  assert.match(engine, /describeSettings\(this\.config\)/, 'the snapshot includes the settings list')
})

test('the client falls back to the injected snapshot when the route is unreachable', () => {
  assert.match(client, /function injectedSnapshot\(\)/, 'one reader for the injected payload')
  assert.match(client, /window\.__GY_MEMORY_SNAPSHOT__/, 'the client reads the published global')
  // Both the memory view and the parameter editor must survive a failed request.
  const fallbacks = [...client.matchAll(/snapshot\.overview|snapshot\.settings/g)].map((match) => match[0])
  assert.ok(fallbacks.includes('snapshot.overview'), 'the memory view falls back')
  assert.ok(fallbacks.includes('snapshot.settings'), 'the parameter editor falls back')
  assert.match(client, /fromSnapshot/, 'the view marks snapshot data so it can say so')
})

test('the view transport is token-authenticated and serves both verbs', () => {
  // The desktop window cannot present the loopback session cookie, so the view has its own
  // route: registered directly on the web server, authenticated by an injected token,
  // answering with its own CORS policy. Without it, writes are impossible in that window.
  const rpc = readFileSync('lib/rpc-route.js', 'utf8')
  assert.match(rpc, /export const RPC_PATH = '\/memory-plus\.rpc'/, 'a route outside /api, so no carrier shadow')
  assert.match(rpc, /randomBytes\(/, 'the token is unpredictable')
  assert.match(rpc, /stableToken/, 'the token survives a plugin restart, so an open page keeps working')
  assert.match(rpc, /access-control-allow-origin/, 'the route answers its own CORS')
  assert.match(rpc, /loopback-only|isLoopback/, 'only local peers are admitted')
  assert.match(rpc, /'set'/, 'the route can write configuration')
  // Writes go to the plugin's own layer: the loader's config editor restarts the plugin on
  // every ordinary field, which broke the second save in the same page.
  assert.match(rpc, /applyOverride/, 'writes apply immediately through the override layer')
  assert.ok(!/configEditor\.edit|editor\.edit\(/.test(rpc), 'the route does not restart the plugin to save')
  assert.match(engine, /__GY_MEMORY_RPC__/, 'the page receives the endpoint and token')
  assert.match(client, /__GY_MEMORY_RPC__/, 'the client reads them')
  assert.match(client, /text\/plain/, 'writes use a CORS-safelisted content type, so no preflight')
})

test('both settings transports write through the override layer', () => {
  // Two transports must not disagree on persistence: the /api writer used to go through
  // the loader's config editor while the view transport wrote overrides, so a save could
  // succeed and still leave an older override in force.
  assert.match(engine, /this\.applyOverride\(spec\.path, coerced\.value\)/, 'the /api settings writer applies an override')
  assert.ok(!/settings\.mutate/.test(engine), 'the loader config editor is not used for settings writes')
  assert.ok(!/ctx\.get\('settings'\)/.test(engine), 'the settings service is not consulted for writes')
})

console.log(`\n${passed} passed, ${failures.length} failed`)
if (failures.length > 0) {
  for (const failure of failures) console.error(failure.error)
  process.exitCode = 1
}
