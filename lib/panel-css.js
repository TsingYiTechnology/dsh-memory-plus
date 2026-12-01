/**
 * Stylesheet for the 光忆 view, injected through the Host's index-injection API
 * (`webserver/index-inject`, kind `style`) instead of a runtime <style> element.
 *
 * Why: it lands in the served document before any client module runs, so a stale client
 * bundle can never leave the panel unstyled again, and it does not depend on the page
 * allowing runtime style insertion.
 *
 * Only live theme tokens are referenced (verified against the Theme provider):
 * bg-base / bg-layer-1 / bg-layer-2 / bg-overlay / border-l1 / border-l2 / brand-primary /
 * label-primary / label-secondary / state-error-primary / state-idle-primary /
 * state-success-primary / state-warn-primary.
 */
export const PANEL_CSS = `
.gy-page {
  position: fixed; z-index: 40; box-sizing: border-box;
  display: flex; flex-direction: column; overflow: hidden;
  background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-primary);
  font-family: inherit; font-size: 12px; line-height: 18px;
  border-top: 0.5px solid var(--dsw-alias-border-l1);
}
.gy-sheet { flex: 1; min-height: 0; overflow-y: auto; padding: 28px 32px 40px; }
.gy-inner { max-width: 760px; margin: 0 auto; }

.gy-head { display: flex; align-items: flex-start; gap: 16px; }
.gy-head-text { flex: 1; min-width: 0; }
.gy-title { font-size: 20px; line-height: 28px; font-weight: 600; letter-spacing: .2px; }
.gy-subtitle { margin-top: 4px; color: var(--dsw-alias-label-secondary); }
.gy-refresh { flex: none; height: 30px; padding: 0 14px; border-radius: 8px; cursor: pointer;
  border: 0.5px solid var(--dsw-alias-border-l1); background: var(--dsw-alias-bg-layer-2);
  color: var(--dsw-alias-label-secondary); font: inherit; }
.gy-refresh:hover { color: var(--dsw-alias-label-primary); border-color: var(--dsw-alias-border-l2); }

.gy-cards { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 12px; margin-top: 20px; }
.gy-card { padding: 14px 16px; border-radius: 12px; background: var(--dsw-alias-bg-layer-2);
  border: 0.5px solid var(--dsw-alias-border-l1); }
.gy-card-label { color: var(--dsw-alias-label-secondary); }
.gy-card-value { margin-top: 6px; font-size: 15px; line-height: 22px; font-weight: 500; }
.gy-card-hint { margin-top: 4px; color: var(--dsw-alias-label-secondary);
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

.gy-meta { margin: 16px 0 0; display: grid; grid-template-columns: 76px 1fr; gap: 6px 16px;
  color: var(--dsw-alias-label-secondary); }
.gy-meta dt { color: var(--dsw-alias-label-secondary); opacity: .75; }
.gy-meta dd { margin: 0; overflow-wrap: anywhere; }

.gy-why { margin-top: 14px; padding: 10px 12px; border-radius: 10px;
  background: var(--dsw-alias-bg-layer-2); border: 0.5px solid var(--dsw-alias-border-l1);
  color: var(--dsw-alias-label-secondary); }
.gy-why code { color: var(--dsw-alias-label-primary); font-variant-numeric: tabular-nums; }

.gy-section { display: flex; align-items: baseline; gap: 10px; margin: 28px 0 10px; }
.gy-section-title { font-size: 13px; font-weight: 600; }
.gy-section-count { color: var(--dsw-alias-label-secondary); opacity: .75; }

.gy-list { display: flex; flex-direction: column; gap: 8px; }
.gy-item { display: grid; grid-template-columns: auto 1fr auto; gap: 10px; align-items: baseline;
  padding: 10px 14px; border-radius: 10px; background: var(--dsw-alias-bg-layer-2);
  border: 0.5px solid var(--dsw-alias-border-l1); }
.gy-item:hover { border-color: var(--dsw-alias-border-l2); }
.gy-chip { padding: 1px 8px; border-radius: 999px; white-space: nowrap;
  border: 0.5px solid var(--dsw-alias-border-l1); color: var(--dsw-alias-label-secondary);
  font-size: 11px; line-height: 18px; }
.gy-chip[data-layer="user-rule"], .gy-chip[data-layer="project-rule"] {
  color: var(--dsw-alias-brand-primary); border-color: var(--dsw-alias-brand-primary); }
.gy-item-text { min-width: 0; overflow-wrap: anywhere; line-height: 20px; }
.gy-item-date { color: var(--dsw-alias-label-secondary); opacity: .75; white-space: nowrap;
  font-variant-numeric: tabular-nums; }

.gy-empty { padding: 48px 24px; text-align: center; border-radius: 12px;
  border: 0.5px dashed var(--dsw-alias-border-l1); color: var(--dsw-alias-label-secondary); }
.gy-empty strong { display: block; margin-bottom: 6px; color: var(--dsw-alias-label-primary); font-weight: 500; }
.gy-error { margin-top: 24px; padding: 14px 16px; border-radius: 10px;
  color: var(--dsw-alias-state-error-primary); border: 0.5px solid var(--dsw-alias-state-error-primary); }
.gy-loading { padding: 48px 0; color: var(--dsw-alias-label-secondary); text-align: center; }
.gy-fallback { padding: 32px; }

@media (max-width: 720px) {
  .gy-sheet { padding: 20px 16px 32px; }
  .gy-cards { grid-template-columns: 1fr; }
}
`
