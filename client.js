/**
 * Web half of 光忆: a header control beside the conversation views that opens a panel
 * with what the store currently holds and why the last recall picked what it picked.
 *
 * All data comes from the Host half's read-only JSON endpoint, so nothing here talks
 * to the model, and opening the panel never starts a turn.
 */
window.__ModuleLoader__.load({
  id: '@local/dsh-memory-plus',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useEffect, useRef, useState } = React

    const STYLE_ID = 'gy-memory-plus-style'
    const CSS = `
.gy-root { display: inline-flex; }
.gy-trigger {
  display: inline-flex; align-items: center; gap: 6px;
  height: 28px; padding: 0 10px; border-radius: 8px;
  border: 1px solid var(--dsw-alias-border-default, rgba(127,127,127,.28));
  background: transparent; color: var(--dsw-alias-text-secondary, inherit);
  font: inherit; font-size: 12px; cursor: pointer; white-space: nowrap;
}
.gy-trigger:hover { background: var(--dsw-alias-bg-hover, rgba(127,127,127,.12)); color: var(--dsw-alias-text-primary, inherit); }
.gy-trigger[aria-expanded="true"] { background: var(--dsw-alias-bg-active, rgba(127,127,127,.18)); color: var(--dsw-alias-text-primary, inherit); }
.gy-dot { width: 6px; height: 6px; border-radius: 50%; background: var(--dsw-alias-accent-default, #3b82f6); }
.gy-panel {
  position: fixed; z-index: 2147483000; top: 56px; right: 16px;
  width: 420px; max-height: min(70vh, 620px); display: flex; flex-direction: column;
  background: var(--dsw-alias-bg-elevated, #fff); color: var(--dsw-alias-text-primary, #111);
  border: 1px solid var(--dsw-alias-border-default, rgba(127,127,127,.28));
  border-radius: 12px; box-shadow: 0 12px 32px rgba(0,0,0,.18); overflow: hidden;
  font-size: 13px; line-height: 1.5;
}
.gy-head { display: flex; align-items: baseline; gap: 8px; padding: 12px 14px 8px; border-bottom: 1px solid var(--dsw-alias-border-subtle, rgba(127,127,127,.18)); }
.gy-title { font-weight: 600; font-size: 14px; }
.gy-sub { color: var(--dsw-alias-text-secondary, #666); font-size: 12px; }
.gy-close { margin-left: auto; border: 0; background: transparent; color: inherit; cursor: pointer; font-size: 16px; line-height: 1; padding: 2px 6px; border-radius: 6px; }
.gy-close:hover { background: var(--dsw-alias-bg-hover, rgba(127,127,127,.12)); }
.gy-body { overflow: auto; padding: 8px 14px 12px; }
.gy-row { display: flex; gap: 8px; padding: 6px 0; border-bottom: 1px solid var(--dsw-alias-border-subtle, rgba(127,127,127,.1)); }
.gy-row:last-child { border-bottom: 0; }
.gy-tag { flex: none; font-size: 11px; padding: 0 6px; border-radius: 999px; height: 18px; line-height: 18px; background: var(--dsw-alias-bg-subtle, rgba(127,127,127,.14)); color: var(--dsw-alias-text-secondary, #666); }
.gy-text { flex: 1; min-width: 0; word-break: break-word; }
.gy-meta { padding: 8px 0; color: var(--dsw-alias-text-secondary, #666); font-size: 12px; }
.gy-muted { color: var(--dsw-alias-text-secondary, #666); }
.gy-kv { display: grid; grid-template-columns: auto 1fr; gap: 2px 10px; font-size: 12px; }
.gy-kv b { font-weight: 500; color: var(--dsw-alias-text-secondary, #666); }
.gy-err { color: var(--dsw-alias-text-danger, #c0392b); }
`

    function ensureStyle() {
      if (typeof document === 'undefined' || document.getElementById(STYLE_ID)) return
      const el = document.createElement('style')
      el.id = STYLE_ID
      el.textContent = CSS
      document.head.appendChild(el)
    }

    const LAYER_LABEL = {
      'user-rule': '用户规则',
      'project-rule': '项目规则',
      'project-note': '项目笔记',
      daily: '每日',
      weekly: '每周',
      skill: '技能',
    }

    function shortTime(value) {
      if (!value) return ''
      const date = new Date(value)
      if (Number.isNaN(date.getTime())) return ''
      const pad = (n) => String(n).padStart(2, '0')
      return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
    }

    function SessionIdOf(props) {
      return props?.sessionId ?? props?.session?.id ?? props?.id ?? null
    }

    function Overview(props) {
      const [state, setState] = useState({ loading: true, data: null, error: null })
      const sessionId = SessionIdOf(props)

      useEffect(() => {
        let cancelled = false
        const url = sessionId ? `/memory-plus/overview?session=${encodeURIComponent(sessionId)}` : '/memory-plus/overview'
        fetch(url, { headers: { accept: 'application/json' }, credentials: 'same-origin' })
          .then((response) => (response.ok ? response.json() : Promise.reject(new Error(`HTTP ${response.status}`))))
          .then((data) => { if (!cancelled) setState({ loading: false, data, error: null }) })
          .catch((error) => { if (!cancelled) setState({ loading: false, data: null, error: String(error.message ?? error) }) })
        return () => { cancelled = true }
      }, [sessionId])

      if (state.loading) return h('div', { className: 'gy-meta' }, '正在读取…')
      if (state.error) return h('div', { className: 'gy-meta gy-err' }, `读取失败：${state.error}`)
      const data = state.data
      const counts = Object.entries(data.counts ?? {}).map(([layer, count]) => `${LAYER_LABEL[layer] ?? layer} ${count}`).join(' · ') || '空'

      const activation = data.lastActivation
      const activationLine = activation
        ? `第 ${activation.turn} 轮 · ${activation.chosen?.length ?? 0} 条 · ${activation.budgetUsed ?? 0}/${activation.budgetMax ?? 0} tokens · ${activation.elapsedMs ?? 0} ms`
        : '本工作区还没有召回记录'

      const distill = data.lastDistill
      const distillLine = distill
        ? `第 ${distill.turn ?? '?'} 轮 · 写入 ${distill.written ?? 0} 条${distill.path === 'rules' ? '（规则兜底）' : ''}`
        : '还没有沉淀记录'

      const entries = Array.isArray(data.entries) ? data.entries : []

      return h(
        'div',
        { className: 'gy-body' },
        h('div', { className: 'gy-kv' },
          h('b', null, '存储'),
          h('span', null, `${data.total ?? 0} 条 · ${counts}`),
          h('b', null, '最近召回'),
          h('span', null, activationLine),
          h('b', null, '最近沉淀'),
          h('span', null, distillLine),
          h('b', null, '项目根'),
          h('span', null, data.roots?.project ?? '（未识别，仅用全局根）'),
          h('b', null, '全局根'),
          h('span', null, data.roots?.global ?? ''),
        ),
        activation && activation.chosen?.length > 0
          ? h('div', { className: 'gy-meta' },
              '召回依据：',
              activation.chosen
                .map((item) => `${item.id.slice(0, 11)} ${Number(item.score).toFixed(2)}`)
                .join(' · '))
          : null,
        h('div', { style: { height: 8 } }),
        entries.length === 0
          ? h('div', { className: 'gy-meta' }, '还没有记忆。用 /memory 查看状态，或让助手记住一些事情。')
          : entries.map((entry) =>
              h('div', { className: 'gy-row', key: entry.id },
                h('span', { className: 'gy-tag' }, LAYER_LABEL[entry.layer] ?? entry.layer),
                h('span', { className: 'gy-text' }, entry.text),
                h('span', { className: 'gy-tag', title: shortTime(entry.updatedAt) }, shortTime(entry.updatedAt)),
              )),
      )
    }

    function MemoryPanel(props) {
      return h('div', { className: 'gy-panel', role: 'dialog', 'aria-label': '光忆' },
        h('div', { className: 'gy-head' },
          h('span', { className: 'gy-title' }, '光忆'),
          h('span', { className: 'gy-sub' }, '本工作区的长期记忆'),
          h('button', { className: 'gy-close', onClick: props.onClose, 'aria-label': '关闭' }, '×'),
        ),
        h(Overview, { sessionId: props.sessionId }),
      )
    }

    function MemoryControl(props) {
      const [open, setOpen] = useState(false)
      const sessionId = SessionIdOf(props)

      useEffect(() => {
        ensureStyle()
      }, [])

      useEffect(() => {
        if (!open) return undefined
        const onKey = (event) => { if (event.key === 'Escape') setOpen(false) }
        document.addEventListener('keydown', onKey)
        return () => document.removeEventListener('keydown', onKey)
      }, [open])

      if (!open) {
        return h('span', { className: 'gy-root' },
          h('button', {
            type: 'button',
            className: 'gy-trigger',
            'aria-expanded': 'false',
            title: '光忆：记忆与召回',
            onClick: () => setOpen(true),
          }, h('span', { className: 'gy-dot' }), '光忆'),
        )
      }

      const panel = h(MemoryPanel, { sessionId, onClose: () => setOpen(false) })
      let portal = null
      try {
        const reactDom = require('react-dom')
        portal = reactDom && reactDom.createPortal ? reactDom.createPortal(panel, document.body) : null
      } catch {
        portal = null
      }
      return h('span', { className: 'gy-root' },
        h('button', {
          type: 'button',
          className: 'gy-trigger',
          'aria-expanded': 'true',
          title: '光忆：记忆与召回',
          onClick: () => setOpen(false),
        }, h('span', { className: 'gy-dot' }), '光忆'),
        // `position: fixed` already escapes the header's overflow; the portal is only
        // needed when the host page renders an ancestor with a transform.
        portal ?? panel,
      )
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        ctx.slots.inject('conversation.session.header.utilities', () => ctx.slots.register({
          name: 'conversation.session.header.utilities',
          id: 'memory-plus',
          order: 50,
        }, MemoryControl))
      },
    }
  },
})
