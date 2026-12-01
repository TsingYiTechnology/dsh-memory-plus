/**
 * Web half of 光忆.
 *
 * Registers a real view tab in the conversation's `conversation.view` list slot, so it
 * sits beside 对话 / 统计 and gets the same tab bar, selection and persistence.
 *
 * Two deliberate choices:
 *  1. The view covers the composer area. A view slot is rendered inside the conversation
 *     column, so reserving composer height would leave the message box visible under a
 *     full-page tab. The panel is measured from the view area's own rect and expanded to
 *     the viewport bottom, which makes switching tabs behave like switching pages.
 *  2. Only theme tokens for colour and type, `gy-` prefixed classes (this is injected
 *     global CSS, not a CSS module).
 */
window.__ModuleLoader__.load({
  id: '@local/dsh-memory-plus',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useCallback, useEffect, useLayoutEffect, useRef, useState } = React

    const STYLE_ID = 'gy-memory-plus-style'
    const ROUTE = 'api/memory-plus.overview'

    const CSS = `
.gy-anchor { height: 100%; min-height: 0; }

.gy-page {
  position: fixed; bottom: 0; overflow: hidden;
  display: flex; flex-direction: column;
  background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-primary);
  font-size: 12px; line-height: 18px;
  border-top: 0.5px solid var(--dsw-alias-border-l1);
  animation: gy-fade 140ms ease-out;
}
@keyframes gy-fade { from { opacity: 0; transform: translateY(4px); } to { opacity: 1; transform: none; } }

.gy-sheet { flex: 1; min-height: 0; overflow-y: auto; padding: 28px 32px 40px; }
.gy-inner { max-width: 760px; margin: 0 auto; }

.gy-head { display: flex; align-items: flex-start; gap: 16px; }
.gy-head-text { flex: 1; min-width: 0; }
.gy-title { font-size: 20px; line-height: 28px; font-weight: 600; letter-spacing: .2px; }
.gy-subtitle { margin-top: 4px; color: var(--dsw-alias-label-secondary); }
.gy-refresh {
  flex: none; height: 30px; padding: 0 12px; border-radius: 8px; cursor: pointer;
  border: 0.5px solid var(--dsw-alias-border-l1);
  background: var(--dsw-alias-bg-layer-2);
  color: var(--dsw-alias-label-secondary); font: inherit;
}
.gy-refresh:hover { color: var(--dsw-alias-label-primary); border-color: var(--dsw-alias-border-l2); }

.gy-cards { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 12px; margin-top: 20px; }
.gy-card {
  padding: 14px 16px; border-radius: 12px;
  background: var(--dsw-alias-bg-layer-2);
  border: 0.5px solid var(--dsw-alias-border-l1);
}
.gy-card-label { color: var(--dsw-alias-label-secondary); }
.gy-card-value { margin-top: 6px; font-size: 15px; line-height: 22px; font-weight: 500; }
.gy-card-hint { margin-top: 4px; color: var(--dsw-alias-label-secondary); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

.gy-meta { margin-top: 16px; display: grid; grid-template-columns: 76px 1fr; gap: 6px 16px; color: var(--dsw-alias-label-secondary); }
.gy-meta dt { color: var(--dsw-alias-label-secondary); }
.gy-meta dd { margin: 0; overflow-wrap: anywhere; }

.gy-why {
  margin-top: 14px; padding: 10px 12px; border-radius: 10px;
  background: var(--dsw-alias-bg-layer-2);
  border: 0.5px solid var(--dsw-alias-border-l1);
  color: var(--dsw-alias-label-secondary);
}
.gy-why code { color: var(--dsw-alias-label-primary); font-variant-numeric: tabular-nums; }

.gy-section { display: flex; align-items: baseline; gap: 10px; margin: 28px 0 10px; }
.gy-section-title { font-size: 13px; font-weight: 600; }
.gy-section-count { color: var(--dsw-alias-label-secondary); }

.gy-list { display: flex; flex-direction: column; gap: 8px; }
.gy-item {
  display: grid; grid-template-columns: auto 1fr auto; gap: 10px; align-items: baseline;
  padding: 10px 14px; border-radius: 10px;
  background: var(--dsw-alias-bg-layer-2);
  border: 0.5px solid var(--dsw-alias-border-l1);
  transition: border-color 120ms ease, transform 120ms ease;
}
.gy-item:hover { border-color: var(--dsw-alias-border-l2); }
.gy-chip {
  padding: 1px 8px; border-radius: 999px; white-space: nowrap;
  border: 0.5px solid var(--dsw-alias-border-l1);
  color: var(--dsw-alias-label-secondary); font-size: 11px; line-height: 18px;
}
.gy-chip[data-layer="user-rule"], .gy-chip[data-layer="project-rule"] {
  color: var(--dsw-alias-brand-primary);
  border-color: var(--dsw-alias-brand-primary);
}
.gy-item-text { min-width: 0; overflow-wrap: anywhere; line-height: 20px; }
.gy-item-date { color: var(--dsw-alias-label-secondary); white-space: nowrap; font-variant-numeric: tabular-nums; }

.gy-empty {
  padding: 48px 24px; text-align: center; border-radius: 12px;
  border: 0.5px dashed var(--dsw-alias-border-l1);
  color: var(--dsw-alias-label-secondary);
}
.gy-empty strong { display: block; margin-bottom: 6px; color: var(--dsw-alias-label-primary); font-weight: 500; }
.gy-error { margin-top: 24px; padding: 14px 16px; border-radius: 10px; color: var(--dsw-alias-state-error-primary); border: 0.5px solid var(--dsw-alias-state-error-primary); }
.gy-loading { padding: 48px 0; color: var(--dsw-alias-label-secondary); text-align: center; }
@media (max-width: 720px) {
  .gy-sheet { padding: 20px 16px 32px; }
  .gy-cards { grid-template-columns: 1fr; }
}
`

    const LAYER_LABEL = {
      'user-rule': '用户规则',
      'project-rule': '项目规则',
      'project-note': '项目笔记',
      daily: '每日',
      weekly: '每周',
      skill: '技能',
    }
    const LAYER_ORDER = ['user-rule', 'project-rule', 'project-note', 'skill', 'daily', 'weekly']

    function ensureStyle() {
      if (typeof document === 'undefined' || document.getElementById(STYLE_ID)) return
      const el = document.createElement('style')
      el.id = STYLE_ID
      el.textContent = CSS
      document.head.appendChild(el)
    }

    function shortDate(value) {
      if (!value) return ''
      const date = new Date(value)
      if (Number.isNaN(date.getTime())) return ''
      const pad = (n) => String(n).padStart(2, '0')
      return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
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
      const [rect, setRect] = useState(null)
      const [tick, setTick] = useState(0)
      const [state, setState] = useState({ phase: 'loading', data: null, error: null })

      useEffect(() => ensureStyle(), [])

      // Measure the conversation area this view occupies, then expand the panel down to
      // the viewport bottom so a tab switch reads as a page switch (the composer sits
      // below the view slot and would otherwise stay visible).
      useLayoutEffect(() => {
        const node = anchorRef.current
        if (!node) return undefined
        const measure = () => {
          const box = node.getBoundingClientRect()
          if (box.width > 0) setRect({ top: box.top, left: box.left, width: box.width })
        }
        measure()
        window.addEventListener('resize', measure)
        return () => window.removeEventListener('resize', measure)
      }, [])

      useEffect(() => {
        const controller = new AbortController()
        const url = sessionId ? `${ROUTE}?session=${encodeURIComponent(sessionId)}` : ROUTE
        setState((prev) => (prev.phase === 'ready' ? prev : { phase: 'loading', data: null, error: null }))
        fetch(url, { signal: controller.signal, headers: { accept: 'application/json' }, credentials: 'same-origin' })
          .then((response) => (response.ok ? response.json() : Promise.reject(new Error(`HTTP ${response.status}`))))
          .then((data) => setState({ phase: 'ready', data, error: null }))
          .catch((error) => {
            if (controller.signal.aborted) return
            setState({ phase: 'error', data: null, error: String(error?.message ?? error) })
          })
        return () => controller.abort()
      }, [sessionId, tick])

      const refresh = useCallback(() => setTick((value) => value + 1), [])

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

      const body = state.phase === 'loading'
        ? h('div', { className: 'gy-loading' }, '正在读取记忆…')
        : state.phase === 'error'
          ? h('div', { className: 'gy-error' }, `读取失败：${state.error}`)
          : h('div', { className: 'gy-inner' },
              h('div', { className: 'gy-head' },
                h('div', { className: 'gy-head-text' },
                  h('div', { className: 'gy-title' }, '光忆'),
                  h('div', { className: 'gy-subtitle' }, '本工作区的长期记忆 · 打开这个页签不会产生任何模型调用'),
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
                h('span', { className: 'gy-section-count' }, `按更新时间排序 · 最近 ${entries.length} 条`),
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
            )

      return h('div', { className: 'gy-anchor', ref: anchorRef },
        rect
          ? h('div', {
              className: 'gy-page',
              style: { top: `${Math.max(0, rect.top)}px`, left: `${rect.left}px`, width: `${rect.width}px` },
              role: 'region',
              'aria-label': '光忆',
            }, h('div', { className: 'gy-sheet' }, body))
          : null,
      )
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
