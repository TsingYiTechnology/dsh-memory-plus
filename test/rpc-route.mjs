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
  store: { audit: async () => {} },
  defaultRoots: () => ({ global: '/tmp', project: null }),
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
