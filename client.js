/**
 * Web half of 光忆.
 *
 * A real conversation View (`conversation.view`, order 50 → right of 统计) rendered as a
 * full-bleed page under the host's tab row: left sub-page menu with the plugin name on
 * top, right content pane. Portalled to `document.body` so no ancestor transform or
 * `overflow: hidden` can clip it, and stretched to the viewport bottom so the composer is
 * covered — switching tabs reads as switching pages.
 *
 * Styling is the Host half's stylesheet (`/api/memory-plus.style`), fetched once here.
 */
window.__ModuleLoader__.load({
  id: '@local/dsh-memory-plus',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } = React

    const ROUTE = 'memory-plus.overview'
    const STYLE_ROUTE = 'memory-plus.style'
    const STYLE_ID = 'gy-memory-plus-style'
    const TAB_ROW_SELECTOR = '[data-conversation-tabs]'

    /**
     * The wizard card's own stylesheet.
     *
     * It travels with the component instead of relying on the page-level style row: after
     * an entry reload the client bundle can hot-swap while the document's <style> still
     * comes from the previous PANEL_CSS, which is exactly how the first version rendered
     * an unstyled card. Theme tokens keep fallbacks so the card stays readable outside the
     * themed frame too.
     */
    const WIZARD_CSS = `
.gy-wizard-backdrop { position: fixed; inset: 0; z-index: 80; display: flex; align-items: center;
  justify-content: center; padding: 24px; background: rgba(0, 0, 0, .45); }
.gy-wizard-card { width: min(460px, 100%); max-height: calc(100vh - 48px); overflow-y: auto;
  box-sizing: border-box; padding: 22px; border-radius: 14px;
  background: var(--dsw-alias-bg-layer-1, #1b1c1f); color: var(--dsw-alias-label-primary, #f2f3f5);
  border: 0.5px solid var(--dsw-alias-border-l2, rgba(255, 255, 255, .18));
  box-shadow: 0 18px 50px rgba(0, 0, 0, .35); font: inherit; text-align: left; }
.gy-wizard-kicker { font-size: 11px; letter-spacing: .12em; text-transform: uppercase;
  color: var(--dsw-alias-label-secondary, #a2a5ad); }
.gy-wizard-title { margin-top: 6px; font-size: 18px; line-height: 26px; font-weight: 600; }
.gy-wizard-text { margin-top: 8px; line-height: 20px; color: var(--dsw-alias-label-secondary, #a2a5ad); }
.gy-wizard-rows { margin-top: 16px; display: flex; flex-direction: column; gap: 8px; }
.gy-wizard-row { display: flex; align-items: center; gap: 12px; padding: 10px 12px;
  border-radius: 10px; background: var(--dsw-alias-bg-layer-2, #232428);
  border: 0.5px solid var(--dsw-alias-border-l1, rgba(255, 255, 255, .10)); cursor: pointer; }
.gy-wizard-row-text { flex: 1; min-width: 0; }
.gy-wizard-row-title { font-weight: 500; }
.gy-wizard-row-desc { margin-top: 2px; font-size: 12px; color: var(--dsw-alias-label-secondary, #a2a5ad); }
.gy-wizard-check { flex: none; width: 15px; height: 15px; margin: 0;
  accent-color: var(--dsw-alias-brand-primary, #4d6bfe); }
.gy-wizard-actions { margin-top: 18px; display: flex; justify-content: flex-end; gap: 8px; }
.gy-wizard-button { flex: none; height: 30px; padding: 0 14px; border-radius: 8px; cursor: pointer;
  border: 0.5px solid var(--dsw-alias-border-l1, rgba(255, 255, 255, .10));
  background: var(--dsw-alias-bg-layer-2, #232428);
  color: var(--dsw-alias-label-secondary, #a2a5ad); font: inherit; }
.gy-wizard-button:hover { color: var(--dsw-alias-label-primary, #f2f3f5);
  border-color: var(--dsw-alias-border-l2, rgba(255, 255, 255, .18)); }
.gy-wizard-button[disabled] { opacity: .6; cursor: default; }
.gy-wizard-button-primary { color: #fff; background: var(--dsw-alias-brand-primary, #4d6bfe);
  border-color: transparent; }
.gy-wizard-button-primary:hover { color: #fff; opacity: .9; }
.gy-wizard-error { margin-top: 12px; color: var(--dsw-alias-state-error-primary, #ff6b6b); }
`

    /**
     * Absolute URL for one Host route.
     *
     * The page can be served from an application origin (`dsh-app://app/`) that is not the
     * HTTP listener owning `/api`, so a relative fetch never reaches the server. The base
     * comes from, in order:
     *   1. the origin the Host published into this page,
     *   2. an explicitly ported loopback origin on the boot payload or the page,
     *   3. the host and port of the page's own WebSocket, which the app protocol does use.
     *
     * A portless `http://127.0.0.1` is rejected on purpose: it means port 80, which is how
     * this page ended up with ERR_CONNECTION_REFUSED against a listener on another port.
     */
    function hasUsablePort(value) {
      try {
        const url = new URL(value)
        return /^https?:$/.test(url.protocol) && url.port !== ''
      } catch {
        return false
      }
    }

    function socketOrigin() {
      try {
        const ws = window.__GY_WS__ || window.__DSH_WS__
        if (ws && typeof ws.url === 'string') {
          const url = new URL(ws.url)
          if (url.port) return `${url.protocol === 'wss:' ? 'https' : 'http'}://${url.hostname}:${url.port}`
        }
      } catch {
        // Fall through to the remaining candidates.
      }
      return undefined
    }

    /**
     * The payload the Host injected into this document, if any.
     *
     * The desktop window serves the page from an application origin, so its requests are
     * cross-site and Electron withholds the localhost session cookie: the carrier answers
     * 401, and a 401 carries no CORS headers, so the browser can only say "Failed to
     * fetch". The Host publishes a snapshot into the page at render time, and the view
     * falls back to it whenever the live route is unreachable.
     */
    /**
     * The view's own transport, injected by the Host.
     *
     * The desktop window serves the page from an application origin, so requests to the
     * loopback listener are cross-site: Electron withholds the session cookie, the shared
     * carrier answers 401 and that 401 carries no CORS headers. This route authenticates
     * with the token below instead of a cookie, and the Host gives it the CORS headers the
     * page needs, so the same call works in both surfaces.
     */
    function viewRpc() {
      const value = typeof window !== 'undefined' ? window.__GY_MEMORY_RPC__ : undefined
      if (!value || typeof value.url !== 'string' || typeof value.token !== 'string') return null
      if (!/^https?:\/\//.test(value.url)) return null
      return value
    }

    /** Call one action on the view transport. Resolves to the parsed JSON payload. */
    function callRpc(action, options) {
      const rpc = viewRpc()
      if (!rpc) return Promise.reject(new Error('rpc-unavailable'))
      const settings = options ?? {}
      const query = new URLSearchParams({ token: rpc.token, action })
      if (settings.session) query.set('session', String(settings.session))
      // Never set for a value of `false`: the option only ever adds a rebuild request.
      if (settings.refresh) query.set('refresh', '1')
      const init = { method: settings.body ? 'POST' : 'GET', credentials: 'omit' }
      if (settings.body) {
        // A CORS-safelisted content type keeps this a simple request: no preflight, which
        // the desktop origin would otherwise have to negotiate.
        init.headers = { 'content-type': 'text/plain;charset=UTF-8' }
        init.body = JSON.stringify(settings.body)
      }
      return fetch(`${rpc.url}?${query.toString()}`, init).then((response) =>
        response.json().then((payload) => {
          if (!response.ok || payload?.ok !== true) {
            // Prefer the sentence the Host wrote for a human over the machine code.
            throw new Error(String(payload?.message ?? payload?.error ?? `HTTP ${response.status}`))
          }
          return payload
        }),
      )
    }

    function injectedSnapshot() {
      const value = typeof window !== 'undefined' ? window.__GY_MEMORY_SNAPSHOT__ : undefined
      return value && typeof value === 'object' ? value : null
    }

    function apiUrl(path) {
      const boot = typeof window !== 'undefined' ? window.__DSH_BOOT__ : undefined
      const published = typeof window !== 'undefined' ? window.__GY_MEMORY_API_ORIGIN__ : undefined
      const candidates = [
        published,
        boot && (boot.origin ?? boot.apiOrigin ?? boot.baseUrl),
        typeof location !== 'undefined' ? location.origin : undefined,
        socketOrigin(),
        boot && boot.url,
      ].filter(hasUsablePort)
      if (candidates.length === 0) {
        throw new Error('memory-plus: no HTTP origin with a port for the API channel')
      }
      return new URL(`/api/${path}`, candidates[0]).toString()
    }

    const LAYER_LABEL = {
      'user-rule': '用户规则',
      'project-rule': '项目规则',
      'project-note': '项目笔记',
      daily: '每日',
      weekly: '每周',
      skill: '技能',
    }
    const LAYER_ORDER = ['user-rule', 'project-rule', 'project-note', 'skill', 'daily', 'weekly']
    /** What each layer means and how it is treated, shown when hovering an entry row. */
    const LAYER_HINT = {
      'user-rule': '你明确说过的偏好与要求，跨项目通用，永不衰减，召回优先级最高。',
      'project-rule': '这个项目的约定与约束，只在当前工作区生效，永不衰减。',
      'project-note': '关于这个项目的持久知识，会随时间和新信息衰减。',
      daily: '当天从对话里沉淀的事实，衰减最快，主要服务最近几轮。',
      weekly: '一周内的归纳，比每日日志衰减慢，用于跨天的连续上下文。',
      skill: '可复用的操作步骤或方法，衰减慢，适合反复调用。',
    }
    /** One multi-line explanation for an entry row: layer, provenance, topic, recency. */
    function entryHint(entry) {
      const parts = []
      const layer = LAYER_LABEL[entry.layer] ?? entry.layer
      parts.push(`层级：${layer}`)
      const layerHint = LAYER_HINT[entry.layer]
      if (layerHint) parts.push(layerHint)
      if (entry.topic) parts.push(`主题：${entry.topic}`)
      if (entry.scope) parts.push(`范围：${entry.scope === 'project' ? '当前项目' : '全局（跨项目）'}`)
      if (typeof entry.support === 'number') parts.push(`佐证次数：${entry.support}`)
      if (typeof entry.confidence === 'number') parts.push(`置信度：${entry.confidence}`)
      if (entry.updatedAt) parts.push(`更新：${shortDate(entry.updatedAt)}`)
      return parts.join('\n')
    }
    const PART_LABEL = {
      layer: '层级', recency: '新鲜', lexical: '词面', confidence: '置信', pinned: '置顶', topic: '主题',
    }
    const PART_WEIGHT = { layer: 0.3, recency: 0.2, lexical: 0.25, confidence: 0.15, pinned: 0.05, topic: 0.05 }

    const PAGES = [
      { id: 'overview', label: '概览', title: '概览', sub: '当前工作区的记忆存量与最近一次行为' },
      { id: 'entries', label: '条目', title: '条目', sub: '按层过滤、按文本搜索，最近更新的排在前面' },
      { id: 'recall', label: '召回', title: '召回', sub: '上一次唤起的选择、打分构成与被丢弃的原因' },
      { id: 'distill', label: '沉淀', title: '沉淀', sub: '每轮对话结束后由子代理写入的结果' },
      { id: 'settings', label: '参数', title: '参数', sub: '主开关与存储位置；其余参数按分组进入子页面' },
    ]
    // The first level stays short: operational switches and where the store lives. Every
    // threshold group moves one level down so the page is scannable without a long scroll.
    const TOP_LEVEL_SETTING_GROUPS = ['root', 'store']
    const SETTING_GROUP_BLURBS = {
      rules: '稳定规则如何进入系统提示',
      recall: '召回门槛、权重与注入预算',
      distill: '沉淀的模型、轮次与触发条件',
      gate: '写入门禁、重复检测与自定义拒绝',
      reminders: '截止日期抽取与提醒投递',
      relations: '关系发现与工作区比较',
      astra: '交接笔记的触发、形态与检索',
      skills: '日志事实晋升为技能的门槛',
      import: '外部约定扫描与候选审阅',
      ui: '面板诊断与召回标记',
      hygiene: '保留期、凭证过滤与导出脱敏',
      archive: '单条事实的自动归档与休眠',
      consolidation: '同主题事实汇总成抽象结论',
    }

    /**
     * Styles for the sub-page controls travel with the settings component. The page-level
     * style row is built when the document loads; a reloaded entry can leave it stale, and
     * the new navigation would then render as unstyled buttons.
     */
    const SETTINGS_SUBPAGE_CSS = `
.gy-back { display: inline-flex; align-items: center; gap: 4px; height: 28px; margin-bottom: 6px;
  padding: 0 10px; border-radius: 8px; border: 0.5px solid transparent; background: transparent;
  color: var(--dsw-alias-label-secondary, #a2a5ad); font: inherit; cursor: pointer; }
.gy-back:hover { color: var(--dsw-alias-label-primary, #f2f3f5); background: var(--dsw-alias-bg-layer-2, #232428); }
.gy-subpage-head { margin: 4px 0 14px; }
.gy-subpage-title { font-size: 16px; line-height: 24px; font-weight: 600; }
.gy-subpage-sub { margin-top: 2px; color: var(--dsw-alias-label-secondary, #a2a5ad); }
.gy-subpages { display: flex; flex-direction: column; gap: 8px; }
.gy-subpage-link { display: flex; align-items: center; width: 100%; gap: 12px; padding: 11px 14px;
  border-radius: 10px; text-align: left; cursor: pointer; font: inherit;
  border: 0.5px solid var(--dsw-alias-border-l1, rgba(255, 255, 255, .10));
  background: var(--dsw-alias-bg-layer-2, #232428); color: var(--dsw-alias-label-primary, #f2f3f5); }
.gy-subpage-link:hover { border-color: var(--dsw-alias-border-l2, rgba(255, 255, 255, .18)); }
.gy-subpage-link-body { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
.gy-subpage-link-title { font-weight: 500; }
.gy-subpage-link-desc { color: var(--dsw-alias-label-secondary, #a2a5ad); font-size: 12px; }
.gy-subpage-link-count { flex: none; color: var(--dsw-alias-label-secondary, #a2a5ad); font-size: 12px; }
.gy-chevron { flex: none; color: var(--dsw-alias-label-secondary, #a2a5ad); font-size: 18px; line-height: 1; }
`
    const SETTINGS_ROUTE = 'memory-plus.settings'

    function shortDate(value) {
      if (!value) return ''
      const date = new Date(value)
      if (Number.isNaN(date.getTime())) return ''
      const pad = (n) => String(n).padStart(2, '0')
      return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
    }

    function shortTime(value) {
      if (!value) return ''
      const date = new Date(value)
      if (Number.isNaN(date.getTime())) return ''
      const pad = (n) => String(n).padStart(2, '0')
      return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
    }

    /** Refresh now and every 30 seconds, so a view left open does not go stale. */
    function useAutoRefresh(onRefresh, seconds = 30) {
      useEffect(() => {
        if (typeof window === 'undefined' || typeof onRefresh !== 'function') return undefined
        const timer = window.setInterval(() => {
          // A hidden window costs nothing to keep fresh, but asking a backgrounded one every
          // 30 seconds is waste; it refreshes on the next tick after being shown again.
          if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
          onRefresh()
        }, seconds * 1000)
        return () => window.clearInterval(timer)
      }, [onRefresh, seconds])
    }

    function useEnsureStyle() {
      useEffect(() => {
        if (typeof document === 'undefined') return undefined
        let cancelled = false
        fetch(apiUrl(STYLE_ROUTE), { credentials: 'include', headers: { accept: 'text/css' } })
          .then((response) => (response.ok ? response.text() : null))
          .then((css) => {
            if (cancelled || !css) return
            const existing = document.getElementById(STYLE_ID)
            if (existing) {
              // A reloaded entry can swap this bundle while the document keeps the style
              // element built from the previous CSS. Refresh it so new selectors arrive
              // without a full page reload.
              if (existing.textContent !== css) existing.textContent = css
              return
            }
            const el = document.createElement('style')
            el.id = STYLE_ID
            el.setAttribute('data-gy', 'memory-plus')
            el.textContent = css
            document.head.appendChild(el)
          })
          .catch(() => {})
        return () => {
          cancelled = true
        }
      }, [])
    }

    function portal() {
      try {
        const reactDom = require('react-dom')
        return reactDom && typeof reactDom.createPortal === 'function' ? reactDom.createPortal : null
      } catch {
        return null
      }
    }

    function Card(props) {
      return h('div', { className: 'gy-card' },
        h('div', { className: 'gy-card-label' }, props.label),
        h('div', { className: 'gy-card-value' }, props.value),
        props.hint ? h('div', { className: 'gy-card-hint', title: props.hint }, props.hint) : null,
      )
    }

    function Section(props) {
      return h('div', { className: 'gy-section' },
        h('span', { className: 'gy-section-title' }, props.title),
        props.count !== undefined ? h('span', { className: 'gy-section-count' }, props.count) : null,
      )
    }

    function Empty(props) {
      return h('div', { className: 'gy-empty' },
        h('strong', null, props.title),
        props.body ?? null)
    }

    function OverviewPage(props) {
      const { data } = props
      const counts = data.counts ?? {}
      const layerLine = LAYER_ORDER.filter((layer) => counts[layer])
        .map((layer) => `${LAYER_LABEL[layer] ?? layer} ${counts[layer]}`).join(' · ') || '暂无'
      const activation = data.lastActivation
      const distill = (data.recentDistill ?? [])[0]
      const chosen = activation?.chosen ?? []
      const entriesById = useMemo(
        () => new Map((data.entries ?? []).map((entry) => [entry.id, entry])),
        [data.entries],
      )
      return h('div', { className: 'gy-main-inner' },
        h('div', { className: 'gy-cards' },
          h(Card, { label: '记忆条目', value: `${data.total ?? 0} 条`, hint: layerLine }),
          h(Card, {
            label: '最近召回',
            value: activation ? `${chosen.length} 条` : '—',
            hint: activation
              ? `第 ${activation.turn} 轮 · ${activation.budgetUsed ?? 0}/${activation.budgetMax ?? 0} chars · ${activation.elapsedMs ?? 0} ms`
              : '尚未发生',
          }),
          h(Card, {
            label: '最近沉淀',
            value: distill && !distill.skipped ? `${distill.written ?? 0} 条` : '—',
            hint: distill
              ? (distill.skipped ? `跳过：${distill.skipped}` : `第 ${distill.turn} 轮 · ${distill.path === 'rules' ? '规则兜底' : '子代理'}`)
              : '尚未发生',
          }),
        ),
        h('dl', { className: 'gy-meta' },
          h('dt', null, '项目根'),
          h('dd', null, data.roots?.project ?? '（未识别，仅用全局根）'),
          h('dt', null, '全局根'),
          h('dd', null, data.roots?.global ?? ''),
          h('dt', null, '工作区'),
          h('dd', { className: 'gy-mono' }, data.roots?.wsKey ?? ''),
          h('dt', null, '召回预算'),
          h('dd', null, `${data.settings?.maxItemsPerTurn ?? 5} 条 / ${data.settings?.maxTokensPerTurn ?? 600} chars · 阈值 ${data.settings?.minScore ?? 0.35}`),
          h('dt', null, '沉淀模型'),
          h('dd', null, `${data.settings?.distillProvider ?? 'spawn'} · ${data.settings?.distillModel ?? ''}`),
        ),
        chosen.length > 0 ? h('div', null,
          h(Section, { title: '上次召回依据', count: `第 ${activation.turn} 轮` }),
          h('div', { className: 'gy-list' },
            chosen.map((item) => {
              const entry = entriesById.get(item.id)
              return h('div', { className: 'gy-item', key: item.id },
                h('span', { className: 'gy-chip', 'data-layer': entry?.layer ?? 'daily' },
                  LAYER_LABEL[entry?.layer] ?? '记忆'),
                h('span', { className: 'gy-item-text' },
                  entry?.text ?? item.id,
                  h('span', { className: 'gy-muted gy-mono' },
                    `　· ${Number(item.score).toFixed(3)} · ${item.tokens ?? '?'} tok`),
                ),
                h('span', { className: 'gy-item-date gy-mono' }, String(item.id).slice(4, 12)),
              )
            }),
          ),
        ) : null,
      )
    }

    function EntriesPage(props) {
      const { data } = props
      const [query, setQuery] = useState('')
      const [layer, setLayer] = useState('all')
      const entries = data.entries ?? []
      const layers = useMemo(() => {
        const seen = new Set(entries.map((entry) => entry.layer))
        return LAYER_ORDER.filter((id) => seen.has(id))
      }, [entries])
      const shown = useMemo(() => {
        const needle = query.trim().toLowerCase()
        return entries.filter((entry) => {
          if (layer !== 'all' && entry.layer !== layer) return false
          if (needle === '') return true
          return entry.text.toLowerCase().includes(needle) || String(entry.topic ?? '').toLowerCase().includes(needle)
        })
      }, [entries, query, layer])

      return h('div', { className: 'gy-main-inner' },
        h('div', { className: 'gy-search' },
          h('input', {
            className: 'gy-input',
            value: query,
            placeholder: '搜索条目内容或主题…',
            onChange: (event) => setQuery(event.target.value),
          }),
        ),
        h('div', { className: 'gy-filters' },
          h('button', {
            className: 'gy-filter', 'data-active': layer === 'all' ? 'true' : 'false',
            onClick: () => setLayer('all'),
          }, `全部 ${entries.length}`),
          layers.map((id) => h('button', {
            key: id,
            className: 'gy-filter',
            'data-active': layer === id ? 'true' : 'false',
            onClick: () => setLayer(id),
          }, `${LAYER_LABEL[id] ?? id} ${entries.filter((entry) => entry.layer === id).length}`)),
        ),
        shown.length === 0
          ? h(Empty, { title: '没有匹配的条目', body: query ? '换个关键词试试。' : '还没有记忆。' })
          : h('div', { className: 'gy-list' },
              shown.map((entry) => h('div', { className: 'gy-item', key: entry.id },
                h('span', { className: 'gy-chip', 'data-layer': entry.layer }, LAYER_LABEL[entry.layer] ?? entry.layer),
                h('span', { className: 'gy-item-text' },
                  entry.text,
                  entry.topic ? h('span', { className: 'gy-muted' }, `　· ${entry.topic}`) : null),
                h('span', { className: 'gy-item-date' },
                  shortDate(entry.updatedAt),
                  // Only the marker explains the row; a title on the row itself would pop up
                  // whenever the pointer crosses the text and fight with this tooltip.
                  h('span', {
                    className: 'gy-item-help',
                    title: entryHint(entry),
                    'aria-label': entryHint(entry),
                    tabIndex: 0,
                  }, '?')),
              ))),
      )
    }

    function RecallPage(props) {
      const { data } = props
      const activation = data.lastActivation
      const entriesById = useMemo(
        () => new Map((data.entries ?? []).map((entry) => [entry.id, entry])),
        [data.entries],
      )
      if (!activation) {
        return h('div', { className: 'gy-main-inner' },
          h(Empty, { title: '还没有召回记录', body: '发一条消息、结束这一轮之后就会出现。' }))
      }
      const chosen = activation.chosen ?? []
      const dropped = activation.dropped ?? []
      const reasonLabel = {
        'no-relevance': '无词面/主题命中',
        threshold: '低于阈值',
        'max-items': '超出条数上限',
        budget: '超出 token 预算',
      }
      return h('div', { className: 'gy-main-inner' },
        h('div', { className: 'gy-cards' },
          h(Card, { label: '命中', value: `${chosen.length} 条` }),
          h(Card, { label: '候选', value: `${activation.candidates ?? 0} 条` }),
          h(Card, {
            label: '预算',
            value: `${activation.budgetUsed ?? 0}/${activation.budgetMax ?? 0}`,
            hint: `${activation.elapsedMs ?? 0} ms · 第 ${activation.turn} 轮`,
          }),
        ),
        h(Section, { title: '注入的条目', count: chosen.length === 0 ? '本轮回空' : null }),
        chosen.length === 0
          ? h(Empty, { title: '这一轮没有注入任何记忆', body: '没有条目越过相关性门与分数阈值。' })
          : h('div', { className: 'gy-list' },
              chosen.map((item) => {
                const entry = entriesById.get(item.id)
                return h('div', { className: 'gy-item', key: item.id },
                  h('span', { className: 'gy-chip', 'data-layer': entry?.layer ?? 'daily' },
                    LAYER_LABEL[entry?.layer] ?? '记忆'),
                  h('span', { className: 'gy-item-text' },
                    entry?.text ?? item.id,
                    h('div', { className: 'gy-stat', style: { marginTop: '8px' } },
                      Object.entries(PART_WEIGHT).map(([key, weight]) => {
                        const value = Number(item.parts?.[key] ?? 0)
                        const contribution = value * weight
                        const width = Math.max(0, Math.min(100, (contribution / 0.3) * 100))
                        return h('div', { key, style: { display: 'contents' } },
                          h('span', { className: 'gy-score' }, `${PART_LABEL[key]} ${contribution.toFixed(2)}`),
                          h('span', { className: 'gy-bar' }, h('i', { style: { width: `${width}%` } })),
                        )
                      }),
                    )),
                  h('span', { className: 'gy-item-date gy-mono' }, Number(item.score).toFixed(3)),
                )
              })),
        h(Section, { title: '被丢弃的候选', count: dropped.length }),
        dropped.length === 0
          ? h('div', { className: 'gy-muted' }, '没有候选被丢弃。')
          : h('div', { className: 'gy-list' },
              dropped.slice(0, 40).map((item) => h('div', { className: 'gy-item', key: item.id },
                h('span', { className: 'gy-chip' }, reasonLabel[item.reason] ?? item.reason),
                h('span', { className: 'gy-item-text gy-mono gy-truncate' }, item.id),
                h('span', { className: 'gy-item-date gy-mono' },
                  item.score === undefined ? '' : Number(item.score).toFixed(3)),
              ))),
      )
    }

    function DistillPage(props) {
      const { data } = props
      const records = data.recentDistill ?? []
      const pathLabel = (record) => {
        if (record.skipped) return `跳过 · ${record.skipped}`
        return record.path === 'rules' ? '规则兜底' : '子代理'
      }
      if (records.length === 0) {
        return h('div', { className: 'gy-main-inner' },
          h(Empty, { title: '还没有沉淀记录', body: '每轮对话结束时会在后台判断去留。' }))
      }
      const written = records.reduce((sum, record) => sum + (record.written ?? 0), 0)
      return h('div', { className: 'gy-main-inner' },
        h('div', { className: 'gy-cards' },
          h(Card, { label: '最近批次', value: `${records.length} 轮` }),
          h(Card, { label: '累计写入', value: `${written} 条` }),
          h(Card, {
            label: '最近一次',
            value: records[0].skipped ? '跳过' : `${records[0].written ?? 0} 条`,
            hint: shortTime(records[0].ts),
          }),
        ),
        h(Section, { title: '记录', count: '最新在前' }),
        h('div', { className: 'gy-list' },
          records.map((record, index) => h('div', { className: 'gy-item', key: `${record.ts ?? index}` },
            h('span', {
              className: 'gy-chip',
              'data-layer': record.skipped ? 'daily' : 'user-rule',
            }, pathLabel(record)),
            h('span', { className: 'gy-item-text' },
              record.skipped
                ? h('span', { className: 'gy-muted' }, `第 ${record.turn ?? '?'} 轮 · ${record.skipped}`)
                : `第 ${record.turn ?? '?'} 轮 · ${record.groups ?? 0} 个主题 · 写入 ${record.written ?? 0} 条`,
              record.elapsedMs !== null && record.elapsedMs !== undefined
                ? h('span', { className: 'gy-muted' }, `　· ${record.elapsedMs} ms`)
                : null,
            ),
            h('span', { className: 'gy-item-date gy-mono' }, shortTime(record.ts)),
          ))),
      )
    }

    /**
     * Parameter editor. The host settings page is disabled in this profile, so the view
     * carries its own: every threshold is a row, a change is one PATCH-style write, and
     * the server validates the type and bounds before it is persisted.
     */
    function SettingsPage() {
      const [state, setState] = useState({ phase: 'loading', groups: [], error: null })
      const [draft, setDraft] = useState({})
      const [busy, setBusy] = useState({})
      const [flash, setFlash] = useState(null)
      const [section, setSection] = useState(null)

      const load = useCallback(() => {
        // The view transport first: it works in both the browser tab and the desktop window.
        callRpc('settings')
          .then((payload) => setState({ phase: 'ready', groups: payload.groups ?? [], error: null }))
          .catch(() =>
            fetch(apiUrl(SETTINGS_ROUTE), { credentials: 'include', headers: { accept: 'application/json' } })
              .then((response) => (response.ok ? response.json() : Promise.reject(new Error('HTTP ' + response.status))))
              .then((payload) => setState({ phase: 'ready', groups: payload.groups ?? [], error: null }))
              .catch((error) => {
                const snapshot = injectedSnapshot()
                if (snapshot && Array.isArray(snapshot.settings)) {
                  setState({ phase: 'ready', groups: snapshot.settings, error: null, fromSnapshot: true })
                  return
                }
                setState({ phase: 'error', groups: [], error: String(error.message ?? error) })
              }),
          )
      }, [])

      useEffect(() => { load() }, [load])

      // The stored values can move under the page: another surface saves a setting, or a
      // hand-edited overrides file is reloaded. Re-read on the same cadence as the memory
      // pages. Rows that hold an unsaved edit are not overwritten by the incoming values.
      const draftRef = useRef({})
      draftRef.current = draft
      const busyRef = useRef({})
      busyRef.current = busy
      const reloadQuietly = useCallback(() => {
        if (Object.keys(busyRef.current ?? {}).some((key) => busyRef.current[key])) return
        callRpc('settings')
          .then((payload) => {
            const groups = Array.isArray(payload.groups) ? payload.groups : null
            if (!groups) return
            const kept = {}
            const pending = draftRef.current ?? {}
            for (const [key, value] of Object.entries(pending)) {
              const row = groups.flatMap((group) => group.items ?? []).find((item) => item.key === key)
              if (row && String(row.value) !== String(value)) kept[key] = value
            }
            setState({ phase: 'ready', groups, error: null })
            setDraft(kept)
          })
          .catch(() => {
            // Keep what is on screen: a transient miss must not blank the settings page.
          })
      }, [])
      useAutoRefresh(reloadQuietly)

      const save = useCallback((item, raw) => {
        setBusy((prev) => ({ ...prev, [item.key]: true }))
        const write = (key, value) => callRpc('set', { body: { key, value } })
        write(item.key, raw)
          .catch(() =>
            fetch(apiUrl(SETTINGS_ROUTE), {
              method: 'POST',
              credentials: 'include',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ key: item.key, value: raw }),
            }).then((response) => response.json().then((body) => {
              if (!response.ok || body?.ok !== true) throw new Error(String(body?.message ?? body?.error ?? `HTTP ${response.status}`))
              return body
            })),
          )
          .then((body) => {
            // Reflect the stored value: the server coerced it, so "0.70" becomes 0.7.
            setFlash({ ok: true, text: item.label + ' 已保存为 ' + (Array.isArray(body.value) ? body.value.join(', ') : String(body.value)) + (item.restart ? '（重启插件后生效）' : '') })
            setDraft((prev) => { const next = { ...prev }; delete next[item.key]; return next })
            if (Array.isArray(body.groups)) {
              setState({ phase: 'ready', groups: body.groups, error: null })
            }
          })
          .catch((error) => {
            setFlash({ ok: false, text: item.label + '：' + String(error.message ?? error) })
            // Put the rejected value back so the field never shows an unsaved edit as if it
            // had been stored.
            setDraft((prev) => { const next = { ...prev }; delete next[item.key]; return next })
          })
          .finally(() => setBusy((prev) => ({ ...prev, [item.key]: false })))
      }, [])

      // Auto-save: a checkbox commits at once, typing commits after a short pause so a
      // multi-digit number is written once instead of once per keystroke.
      const timers = useRef({})
      const change = useCallback((item, raw, immediate) => {
        setDraft((prev) => ({ ...prev, [item.key]: raw }))
        const pending = timers.current[item.key]
        if (pending) clearTimeout(pending)
        if (immediate) {
          delete timers.current[item.key]
          save(item, raw)
          return
        }
        timers.current[item.key] = setTimeout(() => {
          delete timers.current[item.key]
          save(item, raw)
        }, 600)
      }, [save])

      useEffect(() => () => {
        for (const timer of Object.values(timers.current)) clearTimeout(timer)
      }, [])

      if (state.phase === 'loading') return h('div', { className: 'gy-loading' }, '正在读取参数…')
      if (state.phase === 'error') return h('div', { className: 'gy-error' }, '读取参数失败：' + state.error)

      const renderGroup = (group) => h('div', { key: group.id, className: 'gy-param-group' },
        h(Section, { title: group.label, count: String(group.items.length) }),
        h('div', { className: 'gy-param-list' },
          group.items.map((item) => {
            const value = Object.prototype.hasOwnProperty.call(draft, item.key) ? draft[item.key] : item.value
            const choices = Array.isArray(item.options) ? item.options.slice() : []
            if (item.type === 'enum' && value !== null && value !== undefined && !choices.includes(String(value))) {
              // Keep an unknown stored value visible instead of silently showing the first
              // option; the server refuses to write anything outside the declared list.
              choices.push(String(value))
            }
            const onChange = (event) => {
              const next = item.type === 'boolean' ? event.target.checked : event.target.value
              // Checkboxes and selects are discrete choices: commit at once. Typed values
              // wait for the pause so a multi-digit number is written once.
              change(item, next, item.type === 'boolean' || item.type === 'enum')
            }
            return h('div', {
              className: item.hint ? 'gy-param-row gy-param-row-hinted' : 'gy-param-row',
              key: item.key,
              'data-saving': busy[item.key] === true ? 'true' : 'false',
            },
              h('label', { className: 'gy-param-label' },
                h('span', { className: 'gy-param-text' }, item.label),
                // The store root is resolved when an agent is created, so a saved change
                // cannot move a session that is already open. Say so on the row.
                item.restart ? h('span', { className: 'gy-param-restart' }, '重启后生效') : null,
                // The hint belongs to the marker alone: it is anchored to the marker and
                // opens only from it, so the pointer crossing the row does nothing.
                item.hint
                  ? h('span', { className: 'gy-param-helpwrap' },
                      h('span', {
                        className: 'gy-param-help',
                        'aria-label': item.hint,
                        tabIndex: 0,
                      }, '?'),
                      h('div', { className: 'gy-param-tip', role: 'tooltip' }, item.hint),
                    )
                  : null,
              ),
              item.type === 'boolean'
                ? h('input', { type: 'checkbox', className: 'gy-param-check', checked: value === true, onChange })
                : item.type === 'enum'
                  ? h('select', {
                      className: 'gy-param-input gy-param-select',
                      value: value === null || value === undefined ? '' : String(value),
                      onChange,
                    }, choices.map((option) => h('option', { key: option, value: option }, option)))
                  : item.type === 'list'
                  ? h('textarea', {
                      className: 'gy-param-input gy-param-textarea',
                      rows: 4,
                      value: Array.isArray(value) ? value.join('\n') : '',
                      onChange,
                    })
                  : h('input', {
                      type: item.type === 'string' ? 'text' : 'number',
                      className: 'gy-param-input',
                      value: value === null || value === undefined ? '' : String(value),
                      min: item.min,
                      max: item.max,
                      step: item.step,
                      onChange,
                    }),
              // No save button: the row saves itself, and this slot shows that state.
              h('span', { className: 'gy-param-state', 'aria-live': 'polite' },
                busy[item.key] ? '保存中…' : ''),
            )
          }),
        ),
      )

      const topLevelGroups = state.groups.filter((group) => TOP_LEVEL_SETTING_GROUPS.includes(group.id))
      const subPageGroups = state.groups.filter((group) => !TOP_LEVEL_SETTING_GROUPS.includes(group.id))
      const activeGroup = section ? state.groups.find((group) => group.id === section) : null

      return h(React.Fragment, null,
        h('style', { 'data-gy': 'settings-subpages' }, SETTINGS_SUBPAGE_CSS),
        h('div', { className: 'gy-main-inner' },
        state.fromSnapshot
          ? h('div', { className: 'gy-flash' },
              '数据接口暂不可用，下面是打开本页时注入的参数快照；保存会尝试走本地通道。')
          : null,
        flash ? h('div', { className: flash.ok ? 'gy-flash' : 'gy-flash gy-flash-error' }, flash.text) : null,
        activeGroup
          ? h('div', null,
              h('button', {
                type: 'button',
                className: 'gy-back',
                onClick: () => setSection(null),
              }, '← 返回参数'),
              h('div', { className: 'gy-subpage-head' },
                h('div', { className: 'gy-subpage-title' }, activeGroup.label),
                h('div', { className: 'gy-subpage-sub' },
                  SETTING_GROUP_BLURBS[activeGroup.id] ?? `${activeGroup.items.length} 项参数`),
              ),
              renderGroup(activeGroup),
            )
          : h('div', null,
              topLevelGroups.map(renderGroup),
              subPageGroups.length > 0
                ? h('div', null,
                    h(Section, { title: '更多设置', count: `${subPageGroups.length} 组` }),
                    h('div', { className: 'gy-subpages' },
                      subPageGroups.map((group) => h('button', {
                        key: group.id,
                        type: 'button',
                        className: 'gy-subpage-link',
                        onClick: () => setSection(group.id),
                      },
                        h('span', { className: 'gy-subpage-link-body' },
                          h('span', { className: 'gy-subpage-link-title' }, group.label),
                          h('span', { className: 'gy-subpage-link-desc' },
                            SETTING_GROUP_BLURBS[group.id] ?? ''),
                        ),
                        h('span', { className: 'gy-subpage-link-count' }, `${group.items.length} 项`),
                        h('span', { className: 'gy-chevron', 'aria-hidden': 'true' }, '›'),
                      )),
                    ),
                  )
                : null,
            ),
        ),
      )
    }

    // The panel's manual entry and the frame-level overlay live in different trees, so a
    // tiny event target connects them instead of a React context.
    const wizardBus = {
      listeners: new Set(),
      open() {
        for (const listener of this.listeners) listener()
      },
      subscribe(listener) {
        this.listeners.add(listener)
        return () => this.listeners.delete(listener)
      },
    }

    /**
     * First-run card (docs/WIZARD.md).
     *
     * It asks the Host whether it is due; the Host owns the marker and the migration for
     * an existing store. The manual panel entry reopens it regardless of `due`, and both
     * buttons complete it so it never nags.
     */
    function WizardOverlay() {
      const [open, setOpen] = useState(false)
      const [values, setValues] = useState(null)
      const [busy, setBusy] = useState(false)
      const [error, setError] = useState(null)

      const fetchCurrent = useCallback(() => callRpc('wizard').then((payload) => {
        setValues(payload.current ?? { recall: true, distill: true, reminders: true })
        return payload
      }), [])

      useEffect(() => {
        fetchCurrent()
          .then((payload) => { if (payload?.due) setOpen(true) })
          .catch(() => {
            // No transport means no wizard: a half-rendered card is worse than none.
          })
      }, [fetchCurrent])

      useEffect(() => wizardBus.subscribe(() => {
        fetchCurrent()
          .then(() => setOpen(true))
          .catch(() => {})
      }), [fetchCurrent])

      const finish = async (apply) => {
        if (!values) return
        setBusy(true)
        setError(null)
        try {
          if (apply) {
            const entries = [
              ['recall.enabled', values.recall],
              ['distill.enabled', values.distill],
              ['reminders.enabled', values.reminders],
            ]
            for (const [key, value] of entries) {
              await callRpc('set', { body: { key, value } })
            }
          }
          await callRpc('wizard-complete', { body: { choices: values } })
          setOpen(false)
        } catch (failure) {
          setError(String(failure?.message ?? failure))
        } finally {
          setBusy(false)
        }
      }

      if (!open || !values) return null
      const rows = [
        ['recall', '主动召回', '每轮把相关记忆带回上下文'],
        ['distill', '自动沉淀', '每轮结束后判断是否值得记住'],
        ['reminders', '提醒', '从对话中抽取截止日期与承诺'],
      ]
      return h(React.Fragment, null,
        h('style', { 'data-gy': 'wizard' }, WIZARD_CSS),
        h('div', { className: 'gy-wizard-backdrop' },
          h('div', { className: 'gy-wizard-card', role: 'dialog', 'aria-modal': 'true', 'aria-label': '光忆首启向导' },
            h('div', { className: 'gy-wizard-kicker' }, '光忆'),
            h('div', { className: 'gy-wizard-title' }, '光忆已就绪'),
            h('div', { className: 'gy-wizard-text' },
              '它会在每轮对话前主动联想，结束后静默沉淀。先确认要开启哪些能力，之后都可以在「参数」页调整。'),
            h('div', { className: 'gy-wizard-rows' },
              rows.map(([key, title, description]) => h('label', { key, className: 'gy-wizard-row' },
                h('div', { className: 'gy-wizard-row-text' },
                  h('div', { className: 'gy-wizard-row-title' }, title),
                  h('div', { className: 'gy-wizard-row-desc' }, description),
                ),
                h('input', {
                  type: 'checkbox',
                  className: 'gy-wizard-check',
                  checked: values[key] === true,
                  disabled: busy,
                  onChange: (event) => setValues((prev) => ({ ...prev, [key]: event.target.checked })),
                }),
              )),
            ),
            error ? h('div', { className: 'gy-wizard-error' }, error) : null,
            h('div', { className: 'gy-wizard-actions' },
              h('button', {
                type: 'button',
                className: 'gy-wizard-button',
                disabled: busy,
                onClick: () => finish(false),
              }, '保持默认'),
              h('button', {
                type: 'button',
                className: 'gy-wizard-button gy-wizard-button-primary',
                disabled: busy,
                onClick: () => finish(true),
              }, busy ? '保存中…' : '开始使用'),
            ),
          ),
        ),
      )
    }

    function MemoryView(props) {
      const sessionId = props?.sessionId ?? props?.session?.id ?? null
      const anchorRef = useRef(null)
      const [box, setBox] = useState(null)
      const [page, setPage] = useState('overview')
      const [tick, setTick] = useState(0)
      const [state, setState] = useState({ phase: 'loading', data: null, error: null })

      useEnsureStyle()

      useLayoutEffect(() => {
        const measure = () => {
          const anchor = anchorRef.current
          const tabRow = typeof document !== 'undefined' ? document.querySelector(TAB_ROW_SELECTOR) : null
          const anchorBox = anchor ? anchor.getBoundingClientRect() : null
          if (!anchorBox && !tabRow) return
          const top = tabRow ? tabRow.getBoundingClientRect().bottom : anchorBox.top
          const left = anchorBox && anchorBox.width > 0 ? anchorBox.left : 0
          const width = anchorBox && anchorBox.width > 0 ? anchorBox.width : window.innerWidth
          setBox({ top: Math.max(0, Math.round(top)), left: Math.round(left), width: Math.round(width) })
        }
        measure()
        window.addEventListener('resize', measure)
        const timer = window.setTimeout(measure, 120)
        return () => {
          window.removeEventListener('resize', measure)
          window.clearTimeout(timer)
        }
      }, [])

      useEffect(() => {
        const controller = new AbortController()
        const query = sessionId ? `?session=${encodeURIComponent(sessionId)}` : ''
        // The view transport first: it carries its own token and CORS headers, so it works
        // in the desktop window where a cross-site request cannot present the session cookie.
        // `refresh=1` only on an explicit refresh: it asks the Host to also rebuild the
        // document snapshot, which costs a full overview scan, so opening the panel does not do it.
        callRpc('overview', {
          ...(sessionId ? { session: sessionId } : {}),
          refresh: tick > 0,
        })
          .then((payload) => {
            if (controller.signal.aborted) return
            setState({ phase: 'ready', data: payload.overview, error: null })
          })
          .catch(() =>
            fetch(apiUrl(ROUTE) + query, { signal: controller.signal, headers: { accept: 'application/json' }, credentials: 'include' })
              .then((response) => (response.ok ? response.json() : Promise.reject(new Error(`HTTP ${response.status}`))))
              .then((data) => setState({ phase: 'ready', data, error: null }))
              .catch((error) => {
                if (controller.signal.aborted) return
                const snapshot = injectedSnapshot()
                if (snapshot && snapshot.overview) {
                  setState({ phase: 'ready', data: snapshot.overview, error: null, fromSnapshot: true })
                  return
                }
                setState({ phase: 'error', data: null, error: String(error?.message ?? error) })
              }),
          )
        return () => controller.abort()
      }, [sessionId, tick])

      const refresh = useCallback(() => {
        setState((prev) => ({ phase: prev.data ? 'ready' : 'loading', data: prev.data, error: null }))
        setTick((value) => value + 1)
      }, [])

      // The panel stays open beside the conversation, where memory is being written the whole
      // time. Pull again on a timer instead of showing what the page loaded with.
      useAutoRefresh(refresh)

      const data = state.data
      const active = PAGES.find((item) => item.id === page) ?? PAGES[0]
      const projectLabel = data?.roots?.project
        ? String(data.roots.project).split(/[\\/]/).filter(Boolean).pop()
        : '仅全局根'

      const body = state.phase === 'loading'
        ? h('div', { className: 'gy-loading' }, '正在读取记忆…')
        : page === 'settings'
          // The editor loads its own data and must render even when the memory snapshot
          // failed, so it is decided before the memory error branch.
          ? h(SettingsPage, null)
          : state.phase === 'error'
            ? h('div', { className: 'gy-error' }, `读取失败：${state.error}`)
            : h('div', null,
              // The desktop window cannot reach /api, so the view renders the snapshot the
              // Host injected and says so rather than pretending it is live.
              // Reached only when the live route is unreachable in both the transport and the
              // API path. The injected snapshot is a render-time copy up to 30 seconds old,
              // so say it is a copy of this page load rather than calling it live data.
              state.fromSnapshot
                ? h('div', { className: 'gy-flash' },
                    '数据接口暂不可用，下面是打开本页时注入的快照；点「刷新」会重新请求。')
                : null,
              page === 'entries'
                ? h(EntriesPage, { data })
                : page === 'recall'
                  ? h(RecallPage, { data })
                  : page === 'distill'
                    ? h(DistillPage, { data })
                    : h(OverviewPage, { data }),
            )

      const content = h('div', { className: 'gy-shell' },
        h('nav', { className: 'gy-nav' },
          h('div', { className: 'gy-brand' },
            h('div', { className: 'gy-brand-name' },
              h('span', { className: 'gy-brand-mark' }), '光忆'),
            h('div', { className: 'gy-brand-sub', title: data?.roots?.project ?? '' }, projectLabel),
          ),
          h('div', { className: 'gy-nav-list' },
            PAGES.map((item) => h('button', {
              key: item.id,
              type: 'button',
              className: 'gy-nav-item',
              'data-active': page === item.id ? 'true' : 'false',
              onClick: () => setPage(item.id),
            },
              h('span', { className: 'gy-nav-dot' }),
              item.label,
              item.id === 'entries' && data ? h('span', { className: 'gy-nav-count' }, String(data.total ?? 0)) : null,
            )),
          ),
          h('div', { className: 'gy-nav-foot' },
            data ? `${data.total ?? 0} 条记忆 · ${data.roots?.wsKey ?? ''}` : ''),
        ),
        h('main', { className: 'gy-main' },
          h('header', { className: 'gy-main-head' },
            h('div', { className: 'gy-main-head-text' },
              h('div', { className: 'gy-main-title' }, active.title),
              h('div', { className: 'gy-main-sub' }, active.sub),
            ),
            h('div', { className: 'gy-main-head-actions' },
              h('button', { className: 'gy-action', type: 'button', onClick: () => wizardBus.open() }, '首启向导'),
              h('button', { className: 'gy-action', type: 'button', onClick: refresh }, '刷新'),
            ),
          ),
          h('div', { className: 'gy-main-scroll' }, body),
        ),
      )

      // No z-index here on purpose: an inline value would permanently beat the stylesheet.
      // Stacking lives in .gy-page (z-index 20) so it can be tuned without a bundle reload.
      const base = {
        background: 'var(--dsw-alias-bg-layer-1)',
        color: 'var(--dsw-alias-label-primary)',
        overflow: 'hidden',
      }
      const pageStyle = box
        ? { ...base, position: 'fixed', top: `${box.top}px`, left: `${box.left}px`, width: `${box.width}px`, bottom: '0px' }
        : { ...base, position: 'fixed', inset: '0px' }

      const shell = h('div', {
        className: 'gy-page',
        style: pageStyle,
        role: 'region',
        'aria-label': '光忆',
      }, content)

      const createPortal = portal()
      // Mount inside the application root, not <body>. The frame overlays (the desktop pet,
      // toasts, dialogs) live inside #root; a body-level sibling would paint above the whole
      // app regardless of their z-index, because #root itself has no stacking order.
      const host = typeof document !== 'undefined'
        ? (document.getElementById('root') ?? document.body)
        : null
      return h('div', { ref: anchorRef },
        createPortal && host ? createPortal(shell, host) : shell)
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        ctx.slots.inject('conversation.view', () => ctx.slots.register({
          name: 'conversation.view',
          id: 'memory-plus',
          order: 50,
          label: '光忆',
        }, MemoryView))
        // Frame-level so the first-run card does not depend on which conversation tab is
        // open. The Host's wizard action decides whether it is due.
        ctx.slots.inject('shell.overlay', () => ctx.slots.register({
          name: 'shell.overlay',
          id: 'memory-plus-wizard',
        }, WizardOverlay))
      },
    }
  },
})
