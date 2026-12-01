/**
 * Web half of 光忆.
 *
 * Registers a real view tab in the conversation's `conversation.view` list slot, so it
 * sits beside 对话 / 统计 (`chat` order 0, `trajectory` 10, `stats` 40 → this is 50) and
 * gets the same tab bar, selection and persistence as the shipped views.
 *
 * Data comes from the Host half's read-only `/api/memory-plus.overview` route, which
 * rides the shared connection channel and is therefore owner-only. Opening the tab never
 * starts a turn and never talks to the model.
 *
 * Styling rule: only `--dsw-alias-*` / `--dsw-font-*` theme tokens, never literal colours,
 * so both themes and the host's font-size preference apply. Class names stay `gy-`-prefixed
 * because this is injected global CSS, not a CSS module.
 */
window.__ModuleLoader__.load({
  id: '@local/dsh-memory-plus',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useEffect, useState } = React

    const STYLE_ID = 'gy-memory-plus-style'
    const ROUTE = 'api/memory-plus.overview'

    const CSS = `
.gy-view {
  display: flex; flex-direction: column; height: 100%; min-height: 0;
  padding-bottom: calc(var(--dsh-composer-height, 152px) + 8px);
  overflow: hidden; color: var(--dsw-alias-label-primary); font: var(--dsw-font-xxs-12);
}
.gy-view-scroll { flex: 1; height: 100%; min-height: 0; overflow-y: auto; padding: 0 20px 16px; }
.gy-view-summary {
  display: grid; grid-template-columns: auto 1fr; gap: 2px 12px;
  margin-top: 12px; padding-bottom: 10px;
  color: var(--dsw-alias-label-secondary);
}
.gy-view-summary b { font-weight: 500; color: var(--dsw-alias-label-tertiary); }
.gy-view-summary span { word-break: break-all; }
.gy-view-section {
  margin-top: 14px; padding: 4px 8px; position: sticky; top: 0;
  background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-label-tertiary);
  border-bottom: 0.5px solid var(--dsw-alias-border-l2);
}
.gy-view-row {
  display: flex; gap: 8px; align-items: baseline;
  padding: 6px 8px; white-space: nowrap;
  border-top: 0.5px solid var(--dsw-alias-border-l2);
  border-bottom: 0.5px solid var(--dsw-alias-border-l1);
}
.gy-view-row + .gy-view-row { border-top: 0; }
.gy-view-text { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.gy-view-tag {
  flex: none; padding: 0 6px; border-radius: 4px;
  background: var(--dsw-alias-bg-layer-2); color: var(--dsw-alias-label-secondary);
}
.gy-view-time { flex: none; color: var(--dsw-alias-label-tertiary); }
.gy-view-empty { padding: 24px 0; color: var(--dsw-alias-label-secondary); }
.gy-view-error { padding: 24px 0; color: var(--dsw-alias-state-error-primary); }
.gy-view-why { padding: 8px; color: var(--dsw-alias-label-secondary); }
`

    const LAYER_LABEL = {
      'user-rule': '用户规则',
      'project-rule': '项目规则',
      'project-note': '项目笔记',
      daily: '每日',
      weekly: '每周',
      skill: '技能',
    }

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

    /** Title row shared by every state, so the tab never renders blank. */
    function Header(props) {
      return h('div', { className: 'gy-view-section' },
        `光忆 · ${props.total ?? 0} 条记忆`)
    }

    function MemoryView(props) {
      const sessionId = props?.sessionId ?? props?.session?.id ?? null
      const [state, setState] = useState({ phase: 'loading', data: null, error: null })

      useEffect(() => {
        ensureStyle()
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
      }, [sessionId])

      if (state.phase === 'loading') {
        return h('div', { className: 'gy-view' }, h('div', { className: 'gy-view-scroll' },
          h(Header, { total: null }),
          h('div', { className: 'gy-view-empty' }, '正在读取…')))
      }
      if (state.phase === 'error') {
        return h('div', { className: 'gy-view' }, h('div', { className: 'gy-view-scroll' },
          h(Header, { total: null }),
          h('div', { className: 'gy-view-error' }, `读取失败：${state.error}`)))
      }

      const data = state.data
      const counts = Object.entries(data.counts ?? {})
        .map(([layer, count]) => `${LAYER_LABEL[layer] ?? layer} ${count}`)
        .join(' · ') || '空'
      const activation = data.lastActivation
      const activationLine = activation
        ? `第 ${activation.turn} 轮 · ${(activation.chosen ?? []).length} 条 · ${activation.budgetUsed ?? 0}/${activation.budgetMax ?? 0} tokens · ${activation.elapsedMs ?? 0} ms`
        : '本工作区还没有召回记录'
      const distill = data.lastDistill
      const distillLine = distill
        ? `第 ${distill.turn ?? '?'} 轮 · 写入 ${distill.written ?? 0} 条${distill.path === 'rules' ? '（规则兜底）' : ''}`
        : '还没有沉淀记录'
      const entries = Array.isArray(data.entries) ? data.entries : []
      const why = activation && (activation.chosen ?? []).length > 0
        ? `召回依据：${activation.chosen.map((item) => `${String(item.id).slice(0, 11)} ${Number(item.score).toFixed(2)}`).join(' · ')}`
        : null

      return h('div', { className: 'gy-view' },
        h('div', { className: 'gy-view-scroll' },
          h(Header, { total: data.total }),
          h('div', { className: 'gy-view-summary' },
            h('b', null, '分层'),
            h('span', null, counts),
            h('b', null, '最近召回'),
            h('span', null, activationLine),
            h('b', null, '最近沉淀'),
            h('span', null, distillLine),
            h('b', null, '项目根'),
            h('span', null, data.roots?.project ?? '（未识别，仅用全局根）'),
            h('b', null, '全局根'),
            h('span', null, data.roots?.global ?? ''),
          ),
          why ? h('div', { className: 'gy-view-why' }, why) : null,
          entries.length === 0
            ? h('div', { className: 'gy-view-empty' },
                '还没有记忆。让助手记住一些事情，或输入 /memory 查看状态。')
            : entries.map((entry) => h('div', { className: 'gy-view-row', key: entry.id },
                h('span', { className: 'gy-view-tag' }, LAYER_LABEL[entry.layer] ?? entry.layer),
                h('span', { className: 'gy-view-text', title: entry.text }, entry.text),
                h('span', { className: 'gy-view-time' }, shortDate(entry.updatedAt)),
              )),
        ),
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
