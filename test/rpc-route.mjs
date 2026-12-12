/**
 * The view transport: token gate, CORS, loopback fence, and action dispatch.
 *
 * Exercised through the real registered handler with a fake engine and a fake response, so
 * the contract the page relies on is verified without starting a server or the Host.
 */
import assert from 'node:assert/strict'
import { RPC_PATH, registerViewRpc } from '../lib/rpc-route.js'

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

/** Register against a fake web server and hand back the captured handler. */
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

/** Minimal node-style request/response pair. */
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
      headers: null,
      payload: '',
      writeHead(status, outgoing) {
        response.status = status
        response.headers = outgoing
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

const engine = {
  config: { recall: { minScore: 0.35 }, enabled: true },
  store: { audit: async () => {}, load: async () => ({ entries: [] }) },
  defaultRoots: () => ({ global: '/tmp', project: null }),
  rootsFor: () => ({ global: '/tmp', project: null }),
  rootsForSession: () => ({ global: '/tmp', project: null }),
  ctx: {},
  logger: { warn() {} },
}

await test('the token gate rejects a wrong or missing token', async () => {
  const { registered, route } = mount(engine)
  const missing = await exchange(route, { url: `${RPC_PATH}?action=settings` })
  assert.equal(missing.status, 401)
  assert.equal(JSON.parse(missing.payload).error, 'bad-token')
  const wrong = await exchange(route, { url: `${RPC_PATH}?token=nope&action=settings` })
  assert.equal(wrong.status, 401)
  assert.ok(registered.token.length >= 32, 'the token is long enough to be unguessable')
})

await test('only loopback peers are served', async () => {
  const { registered, route } = mount(engine)
  const response = await exchange(route, {
    url: `${RPC_PATH}?token=${registered.token}&action=settings`,
    remoteAddress: '192.168.1.20',
  })
  assert.equal(response.status, 403)
})

await test('responses carry the CORS the page needs', async () => {
  const { registered, route } = mount(engine)
  const response = await exchange(route, {
    url: `${RPC_PATH}?token=${registered.token}&action=settings`,
    headers: { origin: 'dsh-app://app' },
  })
  assert.equal(response.status, 200)
  assert.equal(response.headers['access-control-allow-origin'], 'dsh-app://app', 'the origin is echoed')
  assert.match(response.headers['access-control-allow-methods'], /POST/)
  assert.equal(response.headers.vary, 'origin')
})

await test('OPTIONS answers without touching the action', async () => {
  const { route } = mount(engine)
  const response = await exchange(route, { url: `${RPC_PATH}?action=set`, method: 'OPTIONS' })
  assert.equal(response.status, 204)
  assert.match(response.headers['access-control-allow-headers'], /content-type/)
})

await test('the settings action returns the editable groups', async () => {
  const { registered, route } = mount(engine)
  const response = await exchange(route, {
    url: `${RPC_PATH}?token=${registered.token}&action=settings`,
  })
  const payload = JSON.parse(response.payload)
  assert.equal(payload.ok, true)
  assert.ok(Array.isArray(payload.groups) && payload.groups.length > 0, 'groups are returned')
  assert.ok(payload.groups.some((group) => group.items.length > 0), 'groups carry items')
})

await test('an unknown action is refused, not guessed at', async () => {
  const { registered, route } = mount(engine)
  const response = await exchange(route, {
    url: `${RPC_PATH}?token=${registered.token}&action=delete-everything`,
  })
  assert.equal(response.status, 400)
  assert.equal(JSON.parse(response.payload).error, 'unknown-action')
})

await test('a refresh rebuilds the injected snapshot instead of waiting for the timer', async () => {
  // The page shows what the Host cached at render time. Without this, a view left open
  // keeps rendering a copy up to 30 seconds old: the reload has nothing newer to show.
  let rebuilt = 0
  const refreshable = { ...engine, refreshSnapshot: async () => { rebuilt += 1 } }
  const { registered, route } = mount(refreshable)
  const refreshed = await exchange(route, {
    url: `${RPC_PATH}?token=${registered.token}&action=overview&refresh=1`,
  })
  assert.equal(refreshed.status, 200)
  assert.equal(JSON.parse(refreshed.payload).ok, true)
  assert.equal(rebuilt, 1, 'the cache is rebuilt on an explicit refresh')
})

await test('opening the view does not rebuild the snapshot', async () => {
  // A rebuild scans the whole store, and opening the panel happens far more often than a
  // person pressing refresh, so only an explicit request pays for it.
  let rebuilt = 0
  const refreshable = { ...engine, refreshSnapshot: async () => { rebuilt += 1 } }
  const { registered, route } = mount(refreshable)
  await exchange(route, { url: `${RPC_PATH}?token=${registered.token}&action=overview` })
  await exchange(route, { url: `${RPC_PATH}?token=${registered.token}&action=settings` })
  assert.equal(rebuilt, 0)
})

await test('a failed snapshot rebuild does not fail the read it followed', async () => {
  // The live overview was already built for this response; a cache write failing after it
  // is a degraded next page load, not a failed one now.
  const broken = { ...engine, refreshSnapshot: async () => { throw new Error('ENOSPC') } }
  const { registered, route } = mount(broken)
  const response = await exchange(route, {
    url: `${RPC_PATH}?token=${registered.token}&action=overview&refresh=1`,
  })
  assert.equal(response.status, 200)
  assert.equal(JSON.parse(response.payload).ok, true)
})

await test('set validates the key and the value before writing', async () => {
  const { registered, route } = mount(engine)
  const unknown = await exchange(route, {
    url: `${RPC_PATH}?token=${registered.token}&action=set`,
    method: 'POST',
    headers: { 'content-type': 'text/plain;charset=UTF-8' },
    body: JSON.stringify({ key: 'recall.nope', value: 1 }),
  })
  assert.equal(unknown.status, 400)
  assert.equal(JSON.parse(unknown.payload).error, 'unknown-key')

  const outOfRange = await exchange(route, {
    url: `${RPC_PATH}?token=${registered.token}&action=set`,
    method: 'POST',
    headers: { 'content-type': 'text/plain;charset=UTF-8' },
    body: JSON.stringify({ key: 'recall.minScore', value: 9 }),
  })
  assert.equal(outOfRange.status, 400)
  assert.match(JSON.parse(outOfRange.payload).error, /above-max/)
})

await test('set reports when the profile cannot persist a change', async () => {
  const { registered, route } = mount(engine)
  const response = await exchange(route, {
    url: `${RPC_PATH}?token=${registered.token}&action=set`,
    method: 'POST',
    headers: { 'content-type': 'text/plain;charset=UTF-8' },
    body: JSON.stringify({ key: 'recall.minScore', value: 0.4 }),
  })
  // No override layer in this fake: the route must say so rather than claiming a save that
  // did not happen, and it must say it in a sentence the page can show.
  assert.equal(response.status, 503)
  const payload = JSON.parse(response.payload)
  assert.equal(payload.error, 'config-write-unavailable')
  assert.match(payload.message, /cordis\.patch\.yml/)
})

await test('a failed override write explains the refusal instead of a bare code', async () => {
  const broken = {
    ...engine,
    applyOverride() {
      throw new Error('EACCES: permission denied')
    },
  }
  const { registered, route } = mount(broken)
  const response = await exchange(route, {
    url: `${RPC_PATH}?token=${registered.token}&action=set`,
    method: 'POST',
    headers: { 'content-type': 'text/plain;charset=UTF-8' },
    body: JSON.stringify({ key: 'recall.minScore', value: 0.4 }),
  })
  const payload = JSON.parse(response.payload)
  assert.equal(response.status, 500)
  assert.equal(payload.error, 'write-failed')
  assert.match(payload.message, /没有做任何改动/, 'the page receives a sentence, not just a code')
})

await test('set applies through the override layer without restarting the plugin', async () => {
  const applied = []
  const withOverrides = {
    ...engine,
    applyOverride(path, value) {
      applied.push({ path, value })
    },
  }
  const { registered, route } = mount(withOverrides)
  const response = await exchange(route, {
    url: `${RPC_PATH}?token=${registered.token}&action=set`,
    method: 'POST',
    headers: { 'content-type': 'text/plain;charset=UTF-8' },
    body: JSON.stringify({ key: 'recall.minScore', value: '0.55' }),
  })
  const payload = JSON.parse(response.payload)
  assert.equal(response.status, 200)
  assert.equal(payload.ok, true)
  assert.equal(payload.value, 0.55, 'the value is coerced, not stored as text')
  assert.deepEqual(applied, [{ path: ['recall', 'minScore'], value: 0.55 }])
  assert.ok(Array.isArray(payload.groups), 'the response carries the refreshed rows')
})

console.log(`\n${passed} passed, ${failures.length} failed`)
if (failures.length > 0) {
  for (const failure of failures) console.error(failure.error)
  process.exitCode = 1
}
