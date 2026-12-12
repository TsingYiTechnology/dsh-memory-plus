/**
 * The view's own transport, independent of the browser session.
 *
 * The 光忆 panel runs in two surfaces. A browser tab is same-origin with the listener and
 * can use `/api`. The desktop window serves the page from `dsh-app://app/`, which makes its
 * requests cross-site: Electron withholds the loopback session cookie, the shared carrier
 * answers 401, and a 401 carries no CORS headers — the page can only report
 * "Failed to fetch". Cookies cannot be fixed from inside a plugin.
 *
 * So this route does not use the shared carrier. It is registered directly on the web
 * server, authenticates with a random per-process token that the Host injects into the
 * document, and answers with the CORS headers the page needs. Any local process that can
 * read the page could use the token, and nothing else is protected, so the route also
 * refuses non-loopback peers and only accepts the two verbs it needs.
 *
 * Requests avoid a CORS preflight entirely: reads are GET with the token in the query, and
 * writes are POST with a CORS-safelisted `text/plain` body carrying JSON.
 */
import { randomBytes } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { buildOverview } from './overview.js'
import { GROUP_ORDER, coerceValue, describeSettings, explainWriteFailure, specFor } from './settings.js'
import { completeWizard, ensureWizardState, normalizeWizardChoices, wizardCurrent } from './wizard.js'

/** Path of the view transport; deliberately outside /api so no carrier route can shadow it. */
export const RPC_PATH = '/memory-plus.rpc'

/**
 * The token the page holds, kept across plugin restarts.
 *
 * Saving a setting no longer restarts the plugin, but a page can outlive an activation for
 * other reasons (a manual reload of the entry). A freshly generated token would then reject
 * every later request from the page that is still open — the first save worked and the rest
 * failed with a bare "bad-token". Persisting one token makes the panel survive that.
 * @param {string} root - global memory root
 */
function stableToken(root) {
  const file = join(root, '_meta', 'rpc-token')
  try {
    const existing = readFileSync(file, 'utf8').trim()
    if (/^[0-9a-f]{32,}$/.test(existing)) return existing
  } catch {
    // No token yet, or unreadable: mint one below.
  }
  const token = randomBytes(24).toString('hex')
  try {
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, `${token}\n`, { encoding: 'utf8', mode: 0o600 })
  } catch {
    // A read-only root still leaves the process with a usable in-memory token.
  }
  return token
}

/** Loopback peers only: the token travels in a URL the page already holds. */
function isLoopback(address) {
  if (typeof address !== 'string') return false
  return address === '::1' || address === 'localhost' || address.startsWith('127.') || address.startsWith('::ffff:127.')
}

/** Read the whole request body with a small cap; the view never sends more than a few KB. */
function readBody(request, limit = 64 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    request.on('data', (chunk) => {
      size += chunk.length
      if (size > limit) {
        reject(new Error('body too large'))
        request.destroy()
        return
      }
      chunks.push(chunk)
    })
    request.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    request.on('error', reject)
  })
}

/**
 * Register the route and return what the page needs to call it.
 * @param {object} engine - the memory engine (config, store, roots)
 * @returns {{ token: string, url: string, path: string, dispose: () => void } | null}
 */
export function registerViewRpc(engine) {
  let webServer
  try {
    webServer = engine.ctx.get('webServer')
  } catch {
    webServer = undefined
  }
  if (!webServer || typeof webServer.register !== 'function') return null

  let tokenRoot
  try {
    tokenRoot = engine.defaultRoots().global
  } catch {
    tokenRoot = undefined
  }
  const token = tokenRoot ? stableToken(tokenRoot) : randomBytes(24).toString('hex')

  const send = (response, status, payload, request) => {
    const origin = request.headers.origin
    const headers = {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'access-control-allow-origin': typeof origin === 'string' && origin !== '' ? origin : '*',
      'access-control-allow-methods': 'GET, POST, OPTIONS',
      'access-control-allow-headers': 'content-type, x-gy-token',
      'access-control-max-age': '600',
      vary: 'origin',
    }
    response.writeHead(status, headers)
    response.end(JSON.stringify(payload))
  }

  const handler = async (request, response) => {
    const url = new URL(request.url ?? RPC_PATH, 'http://localhost')
    if (request.method === 'OPTIONS') {
      send(response, 204, {}, request)
      return
    }
    if (!isLoopback(request.socket?.remoteAddress)) {
      send(response, 403, { ok: false, error: 'loopback-only' }, request)
      return
    }
    const supplied = url.searchParams.get('token') ?? String(request.headers['x-gy-token'] ?? '')
    if (supplied !== token) {
      send(response, 401, { ok: false, error: 'bad-token' }, request)
      return
    }
    const action = url.searchParams.get('action') ?? ''
    try {
      if (action === 'overview') {
        const overview = await buildOverview(engine, url.searchParams.get('session') ?? undefined)
        // `refresh=1` reflects a change the page itself just made (a setting saved, an entry
        // written through the panel). The Host rebuilds the document snapshot on that call
        // instead of waiting for the 30-second timer, so the next page load is current too.
        if (url.searchParams.get('refresh') === '1') {
          try {
            await engine.refreshSnapshot?.()
          } catch {
            // The response is already live data; a failed cache refresh must not fail it.
          }
        }
        send(response, 200, { ok: true, overview }, request)
        return
      }
      if (action === 'settings') {
        send(response, 200, { ok: true, groups: describeSettings(engine.config), order: GROUP_ORDER }, request)
        return
      }
      if (action === 'wizard') {
        // The first status query may write a migration marker for a non-empty store, so
        // an upgrade never shows a first-run card to an existing user.
        const roots = engine.defaultRoots()
        const { state, due } = await ensureWizardState({ root: roots.global, config: engine.config, store: engine.store })
        send(response, 200, {
          ok: true,
          due,
          current: wizardCurrent(engine.config),
          state: {
            completed: state.completed === true,
            completedAt: state.completedAt ?? null,
            migrated: state.migrated === true,
          },
        }, request)
        return
      }
      if (action === 'wizard-complete') {
        const body = request.method === 'POST' ? await readBody(request) : ''
        let parsed
        try {
          parsed = JSON.parse(body)
        } catch {
          send(response, 400, { ok: false, error: 'bad-json' }, request)
          return
        }
        const choices = normalizeWizardChoices(parsed?.choices, engine.config)
        const roots = engine.defaultRoots()
        const state = await completeWizard(roots.global, { choices })
        try {
          await engine.store?.audit?.(roots, 'wizard', { completedAt: state.completedAt, choices, migrated: false })
        } catch {
          // The marker is written; a failed audit must not undo it.
        }
        send(response, 200, { ok: true, completed: true }, request)
        return
      }
      if (action === 'set') {
        const body = request.method === 'POST' ? await readBody(request) : ''
        let parsed
        try {
          parsed = JSON.parse(body)
        } catch {
          send(response, 400, { ok: false, error: 'bad-json' }, request)
          return
        }
        const spec = specFor(String(parsed?.key ?? ''))
        if (!spec) {
          send(response, 400, { ok: false, error: 'unknown-key' }, request)
          return
        }
        const coerced = coerceValue(spec, parsed?.value)
        if (!coerced.ok) {
          send(response, 400, { ok: false, error: coerced.reason }, request)
          return
        }
        // The panel's own layer, not the loader's config editor: the editor restarts the
        // plugin on every ordinary field, which made the first save work and every later one
        // fail because the page then held a stale token. This applies immediately and
        // survives a restart.
        if (typeof engine.applyOverride !== 'function') {
          send(response, 503, {
            ok: false,
            error: 'config-write-unavailable',
            message: explainWriteFailure('settings-unavailable'),
          }, request)
          return
        }
        try {
          engine.applyOverride(spec.path, coerced.value)
        } catch (error) {
          engine.logger?.warn?.(`memory-plus: view rpc write failed: ${String(error)}`)
          send(response, 500, { ok: false, error: 'write-failed', message: explainWriteFailure('other') }, request)
          return
        }
        await engine.store
          .audit(engine.defaultRoots(), 'settings', { key: parsed.key, value: coerced.value, layer: 'override' })
          .catch(() => {})
        // A setting can change what the overview shows (a switch, a budget), so rebuild the
        // document snapshot now rather than leaving a stale copy for the next page load.
        try {
          await engine.refreshSnapshot?.()
        } catch {
          // The override is already applied and durable; the timer will catch up.
        }
        send(response, 200, {
          ok: true,
          key: parsed.key,
          value: coerced.value,
          groups: describeSettings(engine.config),
        }, request)
        return
      }
      send(response, 400, { ok: false, error: 'unknown-action' }, request)
    } catch (error) {
      engine.logger?.warn?.(`memory-plus: view rpc failed: ${String(error)}`)
      send(response, 500, { ok: false, error: 'handler-failed', message: explainWriteFailure('other') }, request)
    }
  }

  const dispose = webServer.register({ kind: 'exact', path: RPC_PATH, handler })
  const origin = typeof webServer.getOrigin === 'function' ? webServer.getOrigin() : ''
  return { token, url: `${origin}${RPC_PATH}`, path: RPC_PATH, dispose }
}
