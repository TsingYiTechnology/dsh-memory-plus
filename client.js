/**
 * Web half of 光忆.
 *
 * Registered into the conversation's `conversation.view` list slot, so 光忆 is a real tab
 * beside 对话 / 统计 (`chat` 0, `trajectory` 10, `stats` 40 → this is 50).
 *
 * Layout: the view slot renders inside the conversation column, and the composer lives
 * below it. A tab that only fills the column would therefore keep the message box visible
 * under the page. The panel is portalled to `document.body` and anchored below the host's
 * tab row, so it covers the composer and reads as a page switch — and no ancestor with a
 * transform or `overflow: hidden` can clip it.
 *
 * Styling lives in the Host half (`lib/panel-css.js`), injected into the served document
 * via `webserver/index-inject`; this file only uses those class names.
 */
window.__ModuleLoader__.load({
  id: '@local/dsh-memory-plus',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useCallback, useEffect, useLayoutEffect, useRef, useState } = React

    const ROUTE = 'api/memory-plus.overview'
    const TAB_ROW_SELECTOR = '[data-conversation-tabs]'

    const LAYER_LABEL = {
      'user-rule': '用户规则',
      'project-rule': '项目规则',
      'project-note': '项目笔记',
      daily: '每日',
      weekly: '每周',
      skill: '技能',
    }
    const LAYER_ORDER = ['user-rule', 'project-rule', 'project-note', 'skill', 'daily', 'weekly']

    function shortDate(value) {
      if (!value) return ''
      const date = new Date(value)
      if (Number.isNaN(date.getTime())) return ''
      const pad = (n) => String(n).padStart(2, '0')
      return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
    }

    const STYLE_ID = 'gy-memory-plus-style'

    /**
     * Pull the stylesheet from the Host half and attach it once.
     *
     * The document-level injection is attempted from the Host too, but this path is the
     * deterministic one: same-origin fetch through the authenticated `/api` channel, with
     * no assumption about how the host renders the served document.
     */
    function useEnsureStyle() {
      useEffect(() => {
        if (typeof document === 'undefined' || document.getElementById(STYLE_ID)) return undefined
        let cancelled = false
        fetch('api/memory-plus.style', { credentials: 'same-origin', headers: { accept: 'text/css' } })
          .then((response) => (response.ok ? response.text() : null))
          .then((css) => {
            if (cancelled || !css || document.getElementById(STYLE_ID)) return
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

    /** Portal target helper: returns createPortal when react-dom is on the module table. */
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

    function MemoryView(props) {
      const sessionId = props?.sessionId ?? props?.session?.id ?? null
      const anchorRef = useRef(null)
      const [box, setBox] = useState(null)
      const [tick, setTick] = useState(0)
      const [state, setState] = useState({ phase: 'loading', data: null, error: null })

      useEnsureStyle()

      // Anchor below the host's tab row and stretch to the viewport bottom.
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
        const url = sessionId ? `${ROUTE}?session=${encodeURIComponent(sessionId)}` : ROUTE
        fetch(url, { signal: controller.signal, headers: { accept: 'application/json' }, credentials: 'same-origin' })
          .then((response) => (response.ok ? response.json() : Promise.reject(new Error(`HTTP ${response.status}`))))
          .then((data) => setState({ phase: 'ready', data, error: null }))
          .catch((error) => {
            if (controller.signal.aborted) return
            setState({ phase: 'error', data: null, error: String(error?.message ?? error) })
          })
        return () => controller.abort()
      }, [sessionId, tick])

      const refresh = useCallback(() => {
        setState({ phase: 'loading', data: null, error: null })
        setTick((value) => value + 1)
      }, [])

      const data = state.data
      const counts = data?.counts ?? {}
      const layerLine = LAYER_ORDER
        .filter((layer) => counts[layer])
        .map((layer) => `${LAYER_LABEL[layer] ?? layer} ${counts[layer]}`)
        .join(' · ') || '暂无'
      const activation = data?.lastActivation
      const distill = data?.lastDistill
      const entries = Array.isArray(data?.entries) ? data.entries : []
      const chosen = activation?.chosen ?? []

      const content = state.phase === 'loading'
        ? h('div', { className: 'gy-sheet' }, h('div', { className: 'gy-loading' }, '正在读取记忆…'))
        : state.phase === 'error'
          ? h('div', { className: 'gy-sheet' }, h('div', { className: 'gy-error' }, `读取失败：${state.error}`))
          : h('div', { className: 'gy-sheet' },
              h('div', { className: 'gy-inner' },
                h('div', { className: 'gy-head' },
                  h('div', { className: 'gy-head-text' },
                    h('div', { className: 'gy-title' }, '光忆'),
                    h('div', { className: 'gy-subtitle' },
                      '本工作区的长期记忆 · 打开这个页签不会产生任何模型调用'),
                  ),
                  h('button', { className: 'gy-refresh', type: 'button', onClick: refresh }, '刷新'),
                ),
                h('div', { className: 'gy-cards' },
                  h(Card, { label: '记忆条目', value: `${data.total ?? 0} 条`, hint: layerLine }),
                  h(Card, {
                    label: '最近召回',
                    value: activation ? `${chosen.length} 条` : '—',
                    hint: activation
                      ? `第 ${activation.turn} 轮 · ${activation.budgetUsed ?? 0}/${activation.budgetMax ?? 0} tokens · ${activation.elapsedMs ?? 0} ms`
                      : '本工作区还没有召回记录',
                  }),
                  h(Card, {
                    label: '最近沉淀',
                    value: distill ? `${distill.written ?? 0} 条` : '—',
                    hint: distill
                      ? `第 ${distill.turn ?? '?'} 轮 · ${distill.path === 'rules' ? '规则兜底' : '子代理'}`
                      : '还没有沉淀记录',
                  }),
                ),
                h('dl', { className: 'gy-meta' },
                  h('dt', null, '项目根'),
                  h('dd', null, data.roots?.project ?? '（未识别，仅用全局根）'),
                  h('dt', null, '全局根'),
                  h('dd', null, data.roots?.global ?? ''),
                  h('dt', null, '工作区'),
                  h('dd', null, data.roots?.wsKey ?? ''),
                ),
                chosen.length > 0
                  ? h('div', { className: 'gy-why' },
                      '上次召回依据：',
                      chosen.map((item, index) => h('code', { key: item.id },
                        index > 0 ? ' · ' : '',
                        `${String(item.id).slice(0, 11)} ${Number(item.score).toFixed(2)}`)))
                  : null,
                h('div', { className: 'gy-section' },
                  h('span', { className: 'gy-section-title' }, '条目'),
                  h('span', { className: 'gy-section-count' },
                    `按更新时间排序 · 最近 ${entries.length} 条`),
                ),
                entries.length === 0
                  ? h('div', { className: 'gy-empty' },
                      h('strong', null, '还没有记忆'),
                      '让助手记住一些事情，或输入 /memory 查看状态。')
                  : h('div', { className: 'gy-list' },
                      entries.map((entry) => h('div', { className: 'gy-item', key: entry.id },
                        h('span', { className: 'gy-chip', 'data-layer': entry.layer },
                          LAYER_LABEL[entry.layer] ?? entry.layer),
                        h('span', { className: 'gy-item-text' }, entry.text),
                        h('span', { className: 'gy-item-date' }, shortDate(entry.updatedAt)),
                      ))),
              ),
            )

      // z-index, surface and text colour are repeated inline so the page still works
      // before the stylesheet arrives; the stylesheet supplies spacing and typography.
      const base = {
        zIndex: 2147483000,
        background: 'var(--dsw-alias-bg-layer-1)',
        color: 'var(--dsw-alias-label-primary)',
        overflow: 'auto',
      }
      const pageStyle = box
        ? { ...base, position: 'fixed', top: `${box.top}px`, left: `${box.left}px`, width: `${box.width}px`, bottom: '0px' }
        : { ...base, position: 'fixed', inset: '0px' }
      const page = h('div', {
        className: 'gy-page',
        style: pageStyle,
        role: 'region',
        'aria-label': '光忆',
      }, content)

      const createPortal = portal()
      return h('div', { ref: anchorRef, className: 'gy-anchor' },
        createPortal ? createPortal(page, document.body) : page)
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
      },
    }
  },
})
