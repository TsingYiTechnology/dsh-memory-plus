/**
 * Host engine: wires the pure store/recall core into DSH lifecycle events.
 *
 * Boundaries used (docs/ARCHITECTURE.md §3.1):
 *  A. stable section  — `agent.ctx.systemPrompt.section()` per agent, text frozen by content
 *  B. tail injection  — `agent.inject()` of a `notice`-form user message, never waking the driver
 */
import { resolveRoots, ensureLayout } from './paths.js'
import { MemoryStore } from './store.js'
import { recall as runRecall } from './recall.js'
import { recallNoticeSummary, renderRecallBlock, renderStableSection } from './render.js'
import { GATE_DEFAULTS } from './gate.js'
import { registerTools } from './tools.js'
import { promoteSkills } from './skills.js'
import { scanImports } from './importer.js'
import { registerCommands } from './commands.js'
import { Distiller } from './distill.js'
import { buildOverview } from './overview.js'
import { PANEL_CSS } from './panel-css.js'
import { dueSoon, loadReminders, reminderDeliveryPlan, renderReminderBlock } from './reminders.js'
import { runRetention } from './hygiene.js'
import { archiveStaleFacts } from './archive.js'
import { maybeWriteHandoff } from './astra.js'
import { SITUATION, withDefaults } from './tuning.js'
import { GROUP_ORDER, coerceValue, describeSettings, explainWriteFailure, specFor } from './settings.js'
import { registerViewRpc } from './rpc-route.js'
import { DIAG_SCRIPT } from './diag-script.js'
import { RelationService } from './relations/service.js'
import { registerRelationTools } from './relations/tools.js'
import { writeJsonAtomic } from './paths.js'
import { mergeOverrides, readOverrides, saveOverride } from './overrides.js'
import { appendFileSync } from 'node:fs'
import { join } from 'node:path'

/** Sort position of the stable rules section inside the assembled system prompt. */
const SECTION_ORDER = 1500

/** Only the last few user messages shape the situation; older context is noise. */
const PATH_PATTERN = /[\w./\\-]+\.(?:[cm]?[jt]sx?|json|md|ya?ml|toml|py|rs|go|java|css|html)\b/g
/** Message source label stamped on every block this plugin injects. */
const MEMORY_SOURCE_KIND = 'memory-plus'

/** Extract plain text from a message's content blocks. */
function messageText(message) {
  if (!message || !Array.isArray(message.content)) return ''
  return message.content
    .filter((block) => block && block.type === 'text' && typeof block.text === 'string')
    .map((block) => block.text)
    .join('\n')
}

/** Build a minimal inbox message without depending on a factory import. */
function noticeMessage(text, idFactory, summary) {
  return {
    id: idFactory(),
    role: 'user',
    // Never persist a non-string payload: DSH reads `block.text.length` while folding the
    // surface, so one `null` here breaks history loading for the entire Session (not just
    // this row).
    content: [{ type: 'text', text: typeof text === 'string' ? text : '' }],
    // Chat shows `source.summary` in the collapsed notice row; only the recall badge sets
    // it, so reminder and handoff rows are not mislabelled as recall.
    source: { kind: MEMORY_SOURCE_KIND, form: 'notice', ...(summary ? { summary } : {}) },
  }
}

export class MemoryEngine {
  constructor(ctx, config) {
    this.ctx = ctx
    // The panel's own layer sits above the profile's config, so a saved value survives a
    // restart and takes effect immediately without the loader rewriting cordis.patch.yml.
    this.baseConfig = config
    this.config = config
    this.logger = ctx.logger ?? console
    const storeOptions = {
      logger: this.logger,
      credentialScan: this.config.hygiene?.credentialScan !== false,
    }
    // Undefined means "keep the store's own default"; passing it explicitly would
    // overwrite the destructuring default with undefined.
    if (typeof this.config.recall?.hotDailyDays === 'number') storeOptions.hotDays = this.config.recall.hotDailyDays
    if (typeof this.config.recall?.hotWeeklyWeeks === 'number') storeOptions.hotWeeks = this.config.recall.hotWeeklyWeeks
    if (typeof this.config.archive?.dormantAfterDays === 'number') storeOptions.dormantAfterDays = this.config.archive.dormantAfterDays
    this.store = new MemoryStore(storeOptions)
    /** roots keys whose retention pass already ran in this process */
    this.hygieneDone = new Set()
    this.reminders = { enabled: this.config.reminders?.enabled !== false }
    /** Relation discovery: fact graph and workspace graph (docs/RELATION-DISCOVERY.md). */
    this.relations = config.relations?.enabled === false ? null : new RelationService(this)
    /** agentId -> per-agent state */
    this.agents = new Map()
    /** roots keys whose skill promotion / import scan already ran in this process */
    this.knowledgeDone = new Set()
    this.messageIdSeq = 0
  }

  /** Recompute the effective config from the profile config plus the panel's own layer. */
  #loadOverrides() {
    let overrides = {}
    try {
      this.overridesRoot = this.defaultRoots().global
      overrides = readOverrides(this.overridesRoot)
    } catch {
      overrides = {}
    }
    this.overrides = overrides
    this.config = mergeOverrides(this.baseConfig ?? this.config, overrides)
    this.store?.setCredentialScan(this.config.hygiene?.credentialScan !== false)
    if (this.store && typeof this.config.archive?.dormantAfterDays === 'number') {
      // State is derived on read, so a changed threshold needs only a cache drop.
      if (this.store.dormantAfterDays !== this.config.archive.dormantAfterDays) this.store.cache.clear()
      this.store.dormantAfterDays = this.config.archive.dormantAfterDays
    }
  }

  /**
   * Persist one setting and make it effective without a reload.
   * @param {string[]} path - dotted key path
   * @param {unknown} value - already validated value
   */
  applyOverride(path, value) {
    const root = this.overridesRoot ?? this.defaultRoots().global
    this.overridesRoot = root
    this.overrides = saveOverride(root, path, value)
    this.config = mergeOverrides(this.baseConfig ?? this.config, this.overrides)
    this.store?.setCredentialScan(this.config.hygiene?.credentialScan !== false)
    this.#refreshSnapshot()
    return this.config
  }

  /** Append one line to _meta/routes.log; diagnostics must never throw into the Host. */
  #trace(stage) {
    try {
      // The configured root, not the default one: a profile that moved its store would
      // otherwise leave its only diagnostic trail in a directory it no longer reads.
      const root = this.defaultRoots().global
      appendFileSync(join(root, '_meta', 'routes.log'), `${new Date().toISOString()} ${stage}\n`, 'utf8')
    } catch {
      // Ignore: tracing is best effort.
    }
  }

  /** Register every listener this feature needs; each returns through the plugin effect. */
  start() {
    const disposers = []
    this.#trace('start:begin')
    this.#loadOverrides()
    disposers.push(this.ctx.on('agent/created', (payload) => this.#onAgentCreated(payload.agent)))
    disposers.push(this.ctx.on('agent/disposed', (payload) => this.#onAgentDisposed(payload.agent)))
    if (this.config.recall?.enabled !== false) {
      disposers.push(this.ctx.on('agent/pre-step', (payload, next) => this.#onPreStep(payload, next)))
    }
    this.#trace('start:listeners')
    if (this.ctx.tools) disposers.push(registerTools(this.ctx, this))
    if (this.ctx.tools && this.relations) disposers.push(registerRelationTools(this.ctx, this))
    this.#trace('start:tools')
    if (this.ctx.commands) disposers.push(registerCommands(this.ctx, this))
    this.#trace('start:commands')
    disposers.push(...this.#registerOverviewRoute())
    // Optional surfaces below must never take the activation with them: one throwing
    // stage used to abort start(), the plugin's fiber was then discarded, and the routes
    // registered a moment earlier disappeared — every request answered "not found" while
    // the trace showed a successful registration.
    const stage = (label, run) => {
      try {
        const disposer = run()
        if (disposer) disposers.push(disposer)
        this.#trace(`stage:${label} ok`)
      } catch (error) {
        this.#trace(`stage:${label} FAILED ${String(error)}`)
      }
    }
    stage('index-inject', () => {
      const install = (listenerCtx) => listenerCtx.on('webserver/index-inject', (table) => {
        if (!Array.isArray(table)) return
        table.push({ kind: 'style', text: PANEL_CSS })
        // The page can be served from an app protocol whose origin is not the HTTP
        // listener, so the client cannot derive the API origin by itself. Publish it here.
        let origin = ''
        try {
          origin = this.ctx.get('webServer')?.getOrigin?.() ?? listenerCtx.get('webServer')?.getOrigin?.() ?? ''
        } catch {
          origin = ''
        }
        if (/^https?:\/\//.test(origin)) {
          table.push({ kind: 'global', name: '__GY_MEMORY_API_ORIGIN__', value: origin })
        }
        // The desktop window runs the page under an application origin, so its requests are
        // cross-site: Electron will not attach the localhost session cookie, every request
        // comes back 401, and a 401 carries no CORS headers — the view can only report
        // "Failed to fetch". A browser tab from the same listener has no such problem.
        // Publishing the snapshot makes the view render in both surfaces; the HTTP route
        // stays the fresher path wherever it is reachable.
        if (this.snapshot) {
          table.push({ kind: 'global', name: '__GY_MEMORY_SNAPSHOT__', value: this.snapshot })
        }
        // The view's own transport: a token-authenticated route that does not need the
        // browser session cookie, so the same code path serves both surfaces.
        if (this.viewRpc) {
          table.push({
            kind: 'global',
            name: '__GY_MEMORY_RPC__',
            value: { url: this.viewRpc.url, token: this.viewRpc.token },
          })
        }
        if (this.config.ui?.diagnostics !== false) {
          table.push({ kind: 'script', placement: 'body', text: DIAG_SCRIPT })
        }
        // Probe: one line per page render, so a missing stylesheet can be traced to
        // "the host never asked" instead of being guessed at. The client asset revision is
        // recorded too: it is the only way to tell whether a refresh picks up new client
        // code, since the running page keeps the bundle it already loaded.
        let clientRev = ''
        try {
          const srcs = table
            .filter((row) => row && typeof row.src === 'string' && row.src.includes('memory-plus'))
            .map((row) => row.src)
          const match = srcs.join(' ').match(/rev=([0-9a-f]+)/)
          clientRev = match ? match[1] : ''
        } catch {
          clientRev = ''
        }
        void this.store
          .audit(this.defaultRoots(), 'index-inject', { rows: table.length, bytes: PANEL_CSS.length, origin, clientRev })
          .catch(() => {})
      })
      try {
        return install(this.ctx)
      } catch (error) {
        // Declaring a hard dependency narrows what `this.ctx` may listen to, so the
        // stylesheet falls back to the documented optional-service idiom.
        this.#trace(`stage:index-inject retry-via-inject ${String(error)}`)
        return this.ctx.inject(['webServer'], (webCtx) => install(webCtx))
      }
    })
    stage('distill', () => {
      if (this.config.distill?.enabled === false) return undefined
      this.distiller = new Distiller(this)
      const off = []
      // Primary trigger: fired in the turn-closing path and awaited by the loop, so it is
      // the reliable signal. The work itself is detached; the turn never waits for it.
      off.push(this.ctx.on('agent/turn-stopping', (payload) => this.distiller.handleTurnStopping(payload)))
      // Secondary trigger: the durable event, deduplicated against the one above.
      off.push(this.ctx.on('session/event', (session, event) => {
        if (event?.type !== 'turn/end') return
        this.distiller.handleTurnEnd(session, event)
      }))
      return () => { for (const dispose of off) { try { dispose?.() } catch {} } }
    })
    this.#trace('start:exit')
    stage('hygiene', () => {
      // Best effort: a slow disk must not delay activation, and a failure is audited
      // by #runHygiene instead of aborting start().
      void this.#runHygiene(this.defaultRoots())
      return undefined
    })
    stage('snapshot', () => {
      this.#refreshSnapshot()
      const timer = setInterval(() => this.#refreshSnapshot(), 30000)
      timer.unref?.()
      return () => clearInterval(timer)
    })
    // The view's own transport: a token-authenticated route with its own CORS policy, so
    // the desktop window can read and write without a browser session cookie.
    stage('view-rpc', () => {
      const registered = registerViewRpc(this)
      if (!registered) return undefined
      this.viewRpc = registered
      this.#trace(`view-rpc ok path=${registered.path}`)
      return () => {
        try {
          registered.dispose?.()
        } catch {
          // Unloading the plugin must not fail on a route that already left its server.
        }
        this.viewRpc = null
      }
    })
    this.disposers = disposers
    return () => {
      for (const dispose of disposers) {
        try {
          dispose?.()
        } catch {
          // A listener that already left its context must not break plugin teardown.
        }
      }
      this.agents.clear()
    }
  }

  /**
   * JSON endpoint behind the 光忆 tab.
   *
   * Registered on the shared `/api` connection channel so it inherits the app's own
   * trust and auth: the shared handler answers only owner peers and rejects every other
   * principal, which a raw `webServer` route would not do. Read-only, GET only.
   */
  #registerOverviewRoute() {
    const disposers = []
    const trace = (stage) => this.#trace(stage)
    trace('routes:begin')
    try {
      // Register on this plugin's own fiber. HostConnectionService.register() performs the
      // actual insertion inside `owner.effect(...)`, where `owner` is the context that
      // reached the service: from a nested `ctx.inject` callback that scope does not
      // outlive the call, so the effect never ran and every route was dropped without an
      // error. `connection` is therefore a declared dependency (see `inject` in index.js)
      // and the service is read straight off this context.
      const connection = this.ctx.connection
      if (!connection) {
        trace('routes:no-connection-service')
        return disposers
      }
      trace('routes:connection-present')
      {
        const overview = connection.fetch.register({
          path: '/api/memory-plus.overview',
          methods: ['GET'],
          requestBody: 'buffered',
          fetch: async (request) => {
            const url = new URL(request.url, 'http://localhost')
            try {
              const body = await buildOverview(this, url.searchParams.get('session') ?? undefined)
              return this.#corsEcho(request, new Response(JSON.stringify(body), {
                headers: {
                  'content-type': 'application/json; charset=utf-8',
                  'cache-control': 'no-store',
                },
              }))
            } catch (error) {
              this.logger.warn?.(`memory-plus: overview failed: ${String(error)}`)
              return this.#corsEcho(request, new Response(JSON.stringify({ error: 'overview-failed' }), {
                status: 500,
                headers: { 'content-type': 'application/json; charset=utf-8' },
              }))
            }
          },
        })
        // The client pulls the stylesheet itself. Index injection is attempted too, but
        // this route is the deterministic path: same-origin, authenticated, no dependency
        // on how the host happens to render the document.
        const style = connection.fetch.register({
          path: '/api/memory-plus.style',
          methods: ['GET'],
          requestBody: 'buffered',
          fetch: async (request) => {
            void this.store
              .audit(this.defaultRoots(), 'style-served', { bytes: PANEL_CSS.length })
              .catch(() => {})
            return this.#corsEcho(request, new Response(PANEL_CSS, {
              headers: {
                'content-type': 'text/css; charset=utf-8',
                'cache-control': 'no-store',
              },
            }))
          },
        })
        // Diagnostic sink: the page reports its own stacking situation here so a bad
        // z-index can be diagnosed from evidence instead of guesses.
        const diag = connection.fetch.register({
          path: '/api/memory-plus.diag',
          methods: ['POST'],
          requestBody: 'buffered',
          fetch: async (request) => {
            try {
              const body = await request.text()
              const parsed = JSON.parse(body)
              await writeJsonAtomic(`${this.defaultRoots().global}/_meta/diag.json`, parsed)
              return this.#corsEcho(request, new Response('{"ok":true}', {
                headers: { 'content-type': 'application/json; charset=utf-8' },
              }))
            } catch (error) {
              this.logger.warn?.(`memory-plus: diag failed: ${String(error)}`)
              return this.#corsEcho(request, new Response('{"ok":false}', { status: 400 }))
            }
          },
        })
        // Settings surface for the 光忆 tab. GET lists the editable parameters, POST applies
        // one change through the plugin's own override layer — the same layer the view
        // transport uses, so both transports share one precedence rule and neither restarts
        // the plugin. One registration for both verbs: the registry is keyed by path, so a
        // second row for the same path would throw and abort the whole block.
        const settingsRoute = connection.fetch.register({
          path: '/api/memory-plus.settings',
          methods: ['GET', 'POST'],
          requestBody: 'buffered',
          fetch: async (request) => {
            const groups = () => describeSettings(this.config)
            if (request.method === 'GET') {
              return this.#corsEcho(request, new Response(JSON.stringify({ groups: groups(), order: GROUP_ORDER }), {
                headers: {
                  'content-type': 'application/json; charset=utf-8',
                  'cache-control': 'no-store',
                },
              }))
            }
            const reply = (status, body) => this.#corsEcho(request, new Response(JSON.stringify(body), {
              status,
              headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
            }))
            try {
              const body = JSON.parse(await request.text())
              const spec = specFor(String(body?.key ?? ''))
              if (!spec) return reply(400, { ok: false, error: 'unknown-key' })
              const coerced = coerceValue(spec, body?.value)
              if (!coerced.ok) return reply(400, { ok: false, error: coerced.reason })
              // One leaf, one write. The loader's config editor is deliberately not used:
              // it restarts the plugin per field, which is what made a second save in the
              // same page fail with a stale token.
              if (typeof this.applyOverride !== 'function') {
                return reply(503, { ok: false, error: 'config-write-unavailable' })
              }
              this.applyOverride(spec.path, coerced.value)
              await this.store
                .audit(this.defaultRoots(), 'settings', { key: body.key, value: coerced.value, layer: 'override' })
                .catch(() => {})
              return reply(200, { ok: true, key: body.key, value: coerced.value, groups: describeSettings(this.config) })
            } catch (error) {
              this.logger.warn?.(`memory-plus: settings write failed: ${String(error)}`)
              return reply(500, { ok: false, error: 'write-failed', message: explainWriteFailure('other') })
            }
          },
        })
        disposers.push(overview, style, diag, settingsRoute)
        // `register()` only schedules the insertion inside the caller's own effect, so a
        // fiber that is already gone drops the route without raising. Read the registry
        // back to prove the route is live rather than assuming the call meant success.
        const live = connection.fetchRoutes
        const liveCount = live && typeof live.has === 'function' ? String(live.has('/api/memory-plus.overview')) : 'unreadable'
        trace(`routes:registered overview-live=${liveCount}`)
        this.#trace(`routes:registered keys=${(() => {
          try {
            return live && typeof live.keys === 'function' ? Array.from(live.keys()).join(',') : 'n/a'
          } catch {
            return 'n/a'
          }
        })()}`)
      }
    } catch (error) {
      trace(`routes:failed ${String(error)}`)
      this.logger.warn?.(`memory-plus: overview route registration failed: ${String(error)}`)
    }
    return disposers
  }
  /**
   * Rebuild the cached snapshot and resolve once it holds the new data.
   *
   * The panel calls this after a change of its own so a refresh shows that change instead of
   * waiting up to 30 seconds for the timer. Never rejects: a failed rebuild leaves the
   * previous snapshot in place.
   * @returns {Promise<void>}
   */
  refreshSnapshot() {
    this.#refreshSnapshot()
    return this.#snapshotRefresh ?? Promise.resolve()
  }

  /**
   * The rebuild currently in flight, at most one at a time.
   *
   * Rebuilds are triggered by the 30-second timer, by activation, and by the view right after
   * it writes a setting or is explicitly refreshed. Concurrent rebuilds would race to install
   * their snapshot, and a slow older read could win over a newer one, so a caller that asks
   * while one is running joins it. Joining is enough here: the timer refreshes what a joined
   * rebuild missed, and an explicit refresh is a 30-second-stale read at worst.
   */
  #snapshotRefresh = null

  /**
   * Rebuild the payload the view renders from when it has no HTTP access.
   *
   * `webserver/index-inject` is synchronous, so the data has to be ready before the page is
   * rendered: this caches one snapshot and refreshes it on a timer. A failure here leaves
   * the previous snapshot in place rather than blanking the view.
   */
  #refreshSnapshot() {
    this.#snapshotRefresh = this.#buildSnapshot()
  }

  /** One rebuild, shared with `refreshSnapshot()` so a caller can await it. */
  async #buildSnapshot() {
    try {
      const overview = await buildOverview(this, undefined)
      this.snapshot = {
        at: new Date().toISOString(),
        overview,
        settings: describeSettings(this.config),
      }
    } catch (error) {
      this.#trace(`snapshot:failed ${String(error)}`)
    }
  }

  /**
   * Wrap one route response with the CORS headers this page needs.
   *
   * The view is served from an application origin, so its requests are cross-origin even
   * though both sides are local. The shared /api carrier adds no CORS headers; without
   * them the browser rejects the response before the status is visible ("Failed to fetch").
   * Credentials are included, so the origin is echoed rather than wildcarded.
   */
  #corsEcho(request, response) {
    const origin = request?.headers?.get?.('origin')
    if (!origin) return response
    const headers = new Headers(response.headers)
    headers.set('access-control-allow-origin', origin)
    headers.set('access-control-allow-credentials', 'true')
    headers.set('vary', 'origin')
    return new Response(response.body, { status: response.status, statusText: response.statusText, headers })
  }

  /** Resolve both roots for one agent, honouring its effective working directory. */
  rootsFor(agent) {
    const cached = this.agents.get(agent.id)?.roots
    if (cached) return cached
    const session = agent.session ?? this.ctx.sessions?.get?.(agent.id)
    return this.rootsForSession(session)
  }

  /** Same resolution for a bare session (the Web panel may have no live agent). */
  rootsForSession(session) {
    const agent = session ? this.ctx.agents.get(session.id) : undefined
    if (agent) {
      const cached = this.agents.get(agent.id)?.roots
      if (cached) return cached
    }
    let cwd = session?.header?.cwd
    try {
      if (session) cwd = this.ctx.workingDirectory.get(session) ?? cwd
    } catch {
      // Fall back to the header cwd when the directory service has no answer yet.
    }
    return this.#resolveRootsFor(cwd)
  }

  /** Roots for the Host's default directory, used when no session is in play. */
  defaultRoots() {
    let cwd
    try {
      cwd = this.ctx.workingDirectory?.defaultDirectory
    } catch {
      cwd = undefined
    }
    return this.#resolveRootsFor(cwd ?? process.cwd())
  }

  #resolveRootsFor(cwd) {
    return resolveRoots({
      cwd: cwd ?? process.cwd(),
      globalRoot: this.config.store?.globalRoot ?? '~/.dsh-memory',
      projectDirName: this.config.store?.projectDirName ?? '.dsh-memory',
      useProjectRoot: this.config.store?.useProjectRoot !== false,
    })
  }

  /** A subagent (including our own distiller) must never read or write memory. */
  #isSubagent(agent) {
    const session = agent.session ?? this.ctx.sessions?.get?.(agent.id)
    return session?.header?.origin === 'subagent'
  }

  /**
   * Move expired journals into `archive/` once per roots pair per process.
   *
   * The set is keyed by both roots, so opening a second workspace still gets its own
   * project journal pruned, while reopening the same workspace does not rescan.
   */
  async #runHygiene(roots) {
    if (!roots?.global) return
    const key = `${roots.global}::${roots.project ?? ''}`
    if (this.hygieneDone.has(key)) return
    this.hygieneDone.add(key)
    try {
      const results = await runRetention({ roots, config: this.config.hygiene ?? {} })
      const moved = results.flatMap((result) => result.moved)
      if (moved.length === 0) return
      await this.store.audit(this.defaultRoots(), 'retention', {
        roots: { global: roots.global, project: roots.project ?? null },
        moved: moved.length,
        files: moved.map((file) => ({ layer: file.layer, name: file.name })),
      })
    } catch (error) {
      this.logger.warn?.(`memory-plus: retention failed: ${String(error)}`)
    }
    await this.#runAutoArchive(roots, key)
  }

  /**
   * Retire stale individual journal facts (`archive.autoRetainDays`).
   *
   * Runs after the file-level retention pass on the same once-per-workspace schedule.
   * It reads the store snapshot so the same lifecycle resolution the user sees decides
   * what may move; a failure here must never stop the session from starting.
   */
  async #runAutoArchive(roots, key) {
    const retainDays = this.config.archive?.autoRetainDays
    if (this.config.archive?.enabled === false) return
    if (typeof retainDays !== 'number' || retainDays <= 0) return
    try {
      const snapshot = await this.store.load(roots)
      const archived = await archiveStaleFacts({
        roots,
        entries: snapshot.entries,
        states: snapshot.states,
        retainDays,
      })
      if (archived.length === 0) return
      this.store.invalidate(roots)
      await this.store.audit(this.defaultRoots(), 'lifecycle', {
        ws: key,
        action: 'auto-archive',
        retainDays,
        archived,
      })
    } catch (error) {
      this.logger.warn?.(`memory-plus: auto-archive failed: ${String(error)}`)
    }
  }

  async #onAgentCreated(agent) {
    if (this.config.enabled === false) return
    try {
      await this.#ensureAgent(agent)
      void this.#runHygiene(this.rootsFor(agent))
    } catch (error) {
      this.logger.warn?.(`memory-plus: agent init failed: ${String(error)}`)
    }
  }

  /**
   * Create this agent's state on first use. Sessions that were already open when the
   * plugin was installed (including the one that installed it) initialize lazily at
   * their first turn boundary instead of silently going without memory.
   */
  async #ensureAgent(agent) {
    const existing = this.agents.get(agent.id)
    if (existing) return existing
    const roots = this.rootsFor(agent)
    await ensureLayout(roots.global)
    if (roots.project) await ensureLayout(roots.project)
    const situation = withDefaults(SITUATION, {
      messages: this.config.recall?.situationMessages,
      chars: this.config.recall?.situationChars,
      files: this.config.recall?.situationFiles,
    })
    const state = { roots, rulesText: '', rulesSignature: '', situation }
    this.agents.set(agent.id, state)
    await this.#refreshRules(agent, state)
    if (this.config.rules?.systemSection !== false && this.ctx.systemPrompt && agent.ctx?.systemPrompt) {
      state.sectionDisposer = agent.ctx.systemPrompt.section({
        name: 'memory-plus.rules',
        order: SECTION_ORDER,
        // The provider re-reads the cache every assembly; unchanged content means an
        // unchanged string, which is what keeps the provider prefix cache warm.
        text: () => state.rulesText,
      })
    }
    await this.#loadRemindersForSession(agent, state)
    // Record this workspace once per session so workspaces can be related to each
    // other even when no other session is open in them.
    if (this.relations) void this.relations.noteCurrent(roots)
    void this.#runKnowledgeMaintenance(roots)
    return state
  }

  /**
   * Promote repeated journal facts into skills and scan external convention files once
   * per workspace. Both write files, so they run detached: a slow disk must not delay the
   * first turn, and a failure is logged instead of breaking agent creation.
   */
  async #runKnowledgeMaintenance(roots) {
    const key = `${roots.global}::${roots.project ?? ''}`
    if (this.knowledgeDone.has(key)) return
    this.knowledgeDone.add(key)
    try {
      const promoted = await promoteSkills({
        store: this.store,
        roots,
        config: this.config.skills ?? {},
        gate: this.gateConfig(),
      })
      if (promoted.promoted.length > 0) {
        await this.store.audit(roots, 'skills', {
          promoted: promoted.promoted.length,
          paths: promoted.paths,
          ids: promoted.promoted.map((entry) => entry.id),
        })
      }
      if (this.config.import?.scanOnFirstRun !== false && roots.project) {
        const scan = await scanImports({
          roots,
          config: this.config.import ?? {},
          gate: this.gateConfig(),
        })
        if (scan?.dir && scan.candidates.length > 0) {
          await this.store.audit(roots, 'import', {
            batch: scan.dir,
            candidates: scan.candidates.length,
            skipped: scan.skipped ?? null,
          })
        }
      }
    } catch (error) {
      this.logger.warn?.(`memory-plus: knowledge maintenance failed: ${String(error)}`)
    }
  }

  /**
   * Load reminders once per session start and keep the rendered block ready.
   *
   * Reminders ride the same tail-injection path as recall (`#onPreStep`), so they cost
   * nothing until a step actually enters the model, and a session that was closed when a
   * deadline passed still sees it the next time it speaks.
   */
  async #loadRemindersForSession(agent, state) {
    const plan = reminderDeliveryPlan(this.config)
    if (!plan.enabled || !plan.sessionHelloInject) {
      state.reminderBlock = null
      return
    }
    if (this.#isSubagent(agent)) {
      state.reminderBlock = null
      return
    }
    try {
      const records = await loadReminders(state.roots.global)
      state.reminderBlock = renderReminderBlock(records, Date.now())
      state.reminderIds = dueSoon(records, Date.now()).map((record) => record.id)
    } catch (error) {
      state.reminderBlock = null
      this.logger.warn?.(`memory-plus: reminder load failed: ${String(error)}`)
    }
  }

  #onAgentDisposed(agent) {
    const state = this.agents.get(agent.id)
    try {
      state?.sectionDisposer?.()
    } catch {
      // Already disposed with the agent scope.
    }
    this.agents.delete(agent.id)
  }

  /** Re-read both rule files and update the cache when their content changed. */
  async #refreshRules(agent, state) {
    const roots = state.roots
    const { readTextSafe } = await import('./paths.js')
    const { parseDocument } = await import('./entries.js')
    const userText = (await readTextSafe(`${roots.global}/rules/user.md`, '')) ?? ''
    const projectText = roots.project ? (await readTextSafe(`${roots.project}/rules.md`, '')) ?? '' : ''
    const signature = `${userText.length}:${projectText.length}:${userText.length > 0 ? userText.charCodeAt(0) : 0}:${userText.slice(-32)}|${projectText.slice(-32)}`
    if (signature === state.rulesSignature) return
    const split = (text) => text
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line !== '' && !line.startsWith('#'))
      .map((line) => line.replace(/^[-*]\s+/, ''))
    const text = renderStableSection({
      userRules: this.config.rules?.injectUserRules === false ? [] : split(userText),
      projectRules: this.config.rules?.injectProjectRules === false ? [] : split(parseDocument(projectText).body),
    })
    state.rulesText = text
    state.rulesSignature = signature
    state.userText = userText
    state.projectText = projectText
  }

  /**
   * Build the situation fingerprint for recall.
   * The messages entering this step are the freshest signal, so they lead; older
   * user turns from the session add continuity. Our own recalled blocks are excluded
   * or retrieval would feed on itself and drift toward whatever it already recalled.
   */
  #situation(agent, incoming = [], state = this.agents.get(agent.id)) {
    const session = agent.session ?? this.ctx.sessions?.get?.(agent.id)
    const isRecall = (message) => message?.source?.kind === MEMORY_SOURCE_KIND
    const messages = incoming.filter((message) => !isRecall(message)).map((message) => messageText(message)).filter(Boolean)
    let files = messages.flatMap((text) => text.match(PATH_PATTERN) ?? [])
    try {
      const derived = session?.deriveMessages?.() ?? []
      const recent = derived
        .filter((message) => message.role === 'user' && !isRecall(message))
        .slice(-(state.situation?.messages ?? SITUATION.messages))
      for (const message of recent) messages.push(messageText(message))
    } catch (error) {
      this.logger.warn?.(`memory-plus: could not read session content: ${String(error)}`)
    }
    files = [...new Set(files)].slice(-(state.situation?.files ?? SITUATION.files))
    const text = messages.filter(Boolean).join('\n').slice(-(state.situation?.chars ?? SITUATION.chars))
    return { text, files, wsKey: this.agents.get(agent.id)?.roots.wsKey ?? 'global' }
  }

  /**
   * Recall for the step about to enter the model.
   *
   * Delivery happens here rather than at the turn boundary: an inbox injection only
   * lands in a *later* step, and a step can be opened with no user input at all —
   * which silently spends a model round on nothing. Rewriting the entering messages
   * keeps the block inside the same model call the user triggered, appended at the
   * tail so the prefix stays byte-identical.
   */
  async #onPreStep(payload, next) {
    const decision = await next()
    if (!decision || decision.kind !== 'enter') return decision
    const { agent, turn } = payload
    const config = this.config.recall ?? {}
    if (this.config.enabled === false) return decision
    if (this.#isSubagent(agent)) return decision

    const started = Date.now()
    try {
      // Only a step carrying real input deserves work; a step opened purely by tool
      // results, or by another plugin's notice, has nothing new to match against.
      const hasRealInput = decision.messages.some(
        (message) => message?.source?.kind !== MEMORY_SOURCE_KIND && messageText(message).trim() !== '',
      )
      if (!hasRealInput) return decision
      const state = await this.#ensureAgent(agent)
      if (!state) return decision

      const appended = []
      const reminderText = this.#takeReminderBlock(state)
      if (reminderText) appended.push({ text: reminderText })

      if (config.enabled !== false && state.lastRecallTurn !== turn) {
        // One recall per turn: follow-up steps of the same turn already carry the block.
        state.lastRecallTurn = turn
        const recall = await this.#recallText(agent, state, decision.messages, turn, config, started)
        // `#recallText` reports `{ count: 0 }` with a null block when nothing was chosen,
        // and this guard used to test the object rather than the text. That appended a
        // notice whose `text` was null; DSH's surface fold reads `block.text.length`, so
        // one such row made the whole Session unreadable ("failed to project session").
        // The rendered text is the only thing worth appending, so it is what we test.
        if (recall?.text) {
          appended.push({
            text: recall.text,
            summary: recallNoticeSummary({
              count: recall.count,
              enabled: this.config.ui?.recallBadges !== false,
            }),
          })
        }
      }

      const handoff = await this.#handoffBlock(agent, state, turn)
      if (handoff) appended.push({ text: handoff })

      if (appended.length === 0) return decision
      // Belt and braces for every producer, not just recall: a notice whose text is not a
      // non-empty string is a malformed surface event the Host cannot fold.
      const messages = appended
        .filter((entry) => typeof entry.text === 'string' && entry.text !== '')
        .map((entry) => noticeMessage(entry.text, () => this.#nextMessageId(agent.id), entry.summary))
      if (messages.length === 0) return decision
      return { ...decision, messages: [...decision.messages, ...messages] }
    } catch (error) {
      this.logger.warn?.(`memory-plus: pre-step injection failed: ${String(error)}`)
      return decision
    }
  }

  /**
   * Remembered deadlines ride the same tail as recall. They are delivered once per
   * session start, so a long conversation is not reminded on every single message.
   */
  #takeReminderBlock(state) {
    const text = state?.reminderBlock
    if (!text) return null
    state.reminderBlock = null
    state.lastReminderIds = state.reminderIds ?? []
    return text
  }

  /**
   * Write a handoff note when the context is nearly full and hand the model a short
   * pointer to it. The note never replaces history: automatic compaction belongs to the
   * host, so `coexist` leaves it alone and `prefer` only writes earlier and declares the
   * note authoritative.
   */
  async #handoffBlock(agent, state, turn) {
    if (this.config.astra?.enabled === false) return null
    state.lastTurn = turn
    try {
      const outcome = await maybeWriteHandoff(this, agent, state)
      if (!outcome.written) return null
      // `astra.archiveSearch` governs the model-facing history search, not this pointer:
      // the note is written and injected either way.
      return outcome.block
    } catch (error) {
      this.logger.warn?.(`memory-plus: handoff failed: ${String(error)}`)
      return null
    }
  }

  /** Score stored entries for this step and render the recall block, or null. */
  async #recallText(agent, state, messages, turn, config, started) {
    await this.#refreshRules(agent, state)
    const store = await this.store.load(state.roots)
    if (store.entries.length === 0) return null

    const situation = this.#situation(agent, messages)
    if (situation.text.trim() === '') return null

    const excludeIds = this.#recentlyInjected(agent.id, turn, config.dedupeWindowTurns ?? 8)
    const result = runRecall({
      entries: store.entries,
      index: store.index,
      situation,
      options: {
        maxItems: config.maxItemsPerTurn ?? 5,
        maxTokens: config.maxTokensPerTurn ?? 600,
        minScore: config.minScore,
        minLexical: config.minLexical,
        minTopic: config.minTopic,
        requireTopicMatch: config.requireTopicMatch,
        layers: config.layers ?? {},
        excludeIds,
        // Score weights and layer trust are settings too; undefined keys fall back.
        tuning: {
          weights: config.weights,
          layerWeights: config.layerWeights,
          halfLifeDays: config.halfLifeDays,
        },
      },
    })

    await this.store.audit(state.roots, 'activation', {
      session: agent.id,
      turn,
      ws: state.roots.wsKey,
      situation: { chars: situation.text.length, files: situation.files.length },
      candidates: result.candidates,
      chosen: result.chosen.map((entry) => ({
        id: entry.id,
        score: entry.score,
        parts: entry.parts,
        tokens: entry.tokens,
      })),
      dropped: result.dropped.slice(0, 20),
      budgetUsed: result.budgetUsed,
      budgetMax: config.maxTokensPerTurn ?? 600,
      elapsedMs: Date.now() - started,
    })

    for (const entry of result.chosen) excludeIds.note?.(entry.id, turn)
    // `renderRecallBlock` already answers "is there anything to say" with null. Return that
    // null unchanged instead of a `{ text: null, count: 0 }` object: the block text and the
    // block's existence must be the same fact, or a caller that only checks truthiness
    // will append an empty notice that later breaks the Session's history projection.
    const text = renderRecallBlock(result.chosen, {
      budgetUsed: result.budgetUsed,
      budgetMax: config.maxTokensPerTurn ?? 600,
    })
    return text ? { text, count: result.chosen.length } : null
  }

  #nextMessageId(agentId) {
    this.messageIdSeq += 1
    return `mem-${String(agentId).replace(/[^\w-]/g, '').slice(-12)}-${Date.now().toString(36)}-${this.messageIdSeq}`
  }

  /** Track injected ids per agent so one entry is not repeated within the window. */
  #recentlyInjected(agentId, turn, windowTurns) {
    const state = this.agents.get(agentId)
    if (!state) return new Set()
    const seen = state.injected ?? new Map()
    const ids = new Set()
    for (const [id, usedTurn] of seen) {
      if (turn - usedTurn <= windowTurns) ids.add(id)
      else seen.delete(id)
    }
    state.injected = seen
    ids.note = (id, currentTurn) => {
      seen.set(id, currentTurn)
    }
    return ids
  }

  /** Effective gate config, shared by every write path. */
  gateConfig() {
    return { ...GATE_DEFAULTS, ...(this.config.gate ?? {}) }
  }
}
