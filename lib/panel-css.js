/**
 * Stylesheet for the 光忆 page.
 *
 * Delivered two ways, whichever lands first: as an IndexInjection row of kind `style`
 * through `webserver/index-inject`, and through the authenticated `/api/memory-plus.style`
 * route the view fetches on mount.
 *
 * Layout: full-bleed page under the conversation tab row, split into a left sub-page menu
 * (plugin name on top) and a right content pane.
 *
 * Only live theme tokens are referenced (verified against the Theme provider):
 * bg-base / bg-layer-1 / bg-layer-2 / bg-overlay / border-l1 / border-l2 / brand-primary /
 * label-primary / label-secondary / state-error-primary / state-idle-primary /
 * state-success-primary / state-warn-primary.
 */
export const PANEL_CSS = `
/* Stacking, measured from the live page rather than assumed:
     div.dsh-pet-root        fixed z=40  -- effective only inside its parent context
       div.mP3x-q_overlayLayer  absolute z=20  -- THIS is the value that competes
   The desktop pet therefore stacks at 20, not 40. Our page must sit strictly below it,
   while staying above the conversation column (normal flow, z auto) and the composer.
   10 does that: above content, below the column handle (11), the overlay layer and the
   pet (20), the frame toggles (30), and dialogs (80). */
.gy-page {
  position: fixed; z-index: 10; box-sizing: border-box; display: flex; flex-direction: column;
  overflow: hidden; background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-primary);
  font-family: inherit; font-size: 12px; line-height: 18px;
  border-top: 0.5px solid var(--dsw-alias-border-l1);
}
.gy-shell { flex: 1; min-height: 0; display: flex; }

/* ---- left: sub-page menu ------------------------------------------------ */
.gy-nav {
  flex: none; width: 216px; box-sizing: border-box;
  display: flex; flex-direction: column; min-height: 0;
  padding: 20px 12px 16px;
  background: var(--dsw-alias-bg-base);
  border-right: 0.5px solid var(--dsw-alias-border-l1);
}
.gy-brand { padding: 0 8px 18px; }
.gy-brand-name { display: flex; align-items: center; gap: 8px;
  font-size: 15px; line-height: 22px; font-weight: 600; letter-spacing: .2px; }
.gy-brand-mark { width: 8px; height: 8px; border-radius: 2px; background: var(--dsw-alias-brand-primary); }
.gy-brand-sub { margin-top: 4px; color: var(--dsw-alias-label-secondary); font-size: 11px; line-height: 16px;
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

.gy-nav-list { display: flex; flex-direction: column; gap: 2px; }
.gy-nav-item {
  display: flex; align-items: center; gap: 9px; width: 100%;
  padding: 8px 10px; border: 0; border-radius: 8px; cursor: pointer;
  background: transparent; color: var(--dsw-alias-label-secondary);
  font: inherit; text-align: left;
}
.gy-nav-item:hover { background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-label-primary); }
.gy-nav-item[data-active="true"] {
  background: var(--dsw-alias-bg-layer-1); color: var(--dsw-alias-label-primary); font-weight: 500;
}
.gy-nav-dot { width: 5px; height: 5px; border-radius: 50%; background: transparent; }
.gy-nav-item[data-active="true"] .gy-nav-dot { background: var(--dsw-alias-brand-primary); }
.gy-nav-count { margin-left: auto; color: var(--dsw-alias-label-secondary); font-variant-numeric: tabular-nums; }

.gy-nav-foot { margin-top: auto; padding: 12px 8px 0; color: var(--dsw-alias-label-secondary);
  border-top: 0.5px solid var(--dsw-alias-border-l1); font-size: 11px; line-height: 16px;
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

/* ---- right: sub-page ---------------------------------------------------- */
.gy-main { flex: 1; min-width: 0; min-height: 0; display: flex; flex-direction: column; }
.gy-main-head { flex: none; display: flex; align-items: flex-start; gap: 14px;
  padding: 22px 28px 14px; border-bottom: 0.5px solid var(--dsw-alias-border-l1); }
.gy-main-head-text { flex: 1; min-width: 0; }
.gy-main-head-actions { flex: none; display: flex; gap: 8px; }
.gy-main-title { font-size: 16px; line-height: 24px; font-weight: 600; }
.gy-main-sub { margin-top: 2px; color: var(--dsw-alias-label-secondary); }
.gy-main-scroll { flex: 1; min-height: 0; overflow-y: auto; padding: 18px 28px 36px; }
.gy-main-inner { max-width: 820px; }

.gy-action {
  flex: none; height: 28px; padding: 0 12px; border-radius: 8px; cursor: pointer;
  border: 0.5px solid var(--dsw-alias-border-l1); background: var(--dsw-alias-bg-layer-2);
  color: var(--dsw-alias-label-secondary); font: inherit;
}
.gy-action:hover { color: var(--dsw-alias-label-primary); border-color: var(--dsw-alias-border-l2); }
.gy-action-primary { color: var(--dsw-alias-bg-base); background: var(--dsw-alias-brand-primary); border-color: transparent; }
.gy-action-primary:hover { color: var(--dsw-alias-bg-base); opacity: .9; }

/* ---- building blocks ---------------------------------------------------- */
.gy-cards { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 12px; }
.gy-card { padding: 14px 16px; border-radius: 12px; background: var(--dsw-alias-bg-layer-2);
  border: 0.5px solid var(--dsw-alias-border-l1); min-width: 0; }
.gy-card-label { color: var(--dsw-alias-label-secondary); }
.gy-card-value { margin-top: 6px; font-size: 15px; line-height: 22px; font-weight: 500;
  font-variant-numeric: tabular-nums; }
.gy-card-hint { margin-top: 4px; color: var(--dsw-alias-label-secondary);
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

.gy-meta { margin: 18px 0 0; display: grid; grid-template-columns: 84px 1fr; gap: 6px 16px;
  color: var(--dsw-alias-label-secondary); }
.gy-meta dt { opacity: .75; }
.gy-meta dd { margin: 0; overflow-wrap: anywhere; }

.gy-section { display: flex; align-items: baseline; gap: 10px; margin: 26px 0 10px; }
.gy-section:first-child { margin-top: 0; }
.gy-section-title { font-size: 13px; font-weight: 600; }
.gy-section-count { color: var(--dsw-alias-label-secondary); opacity: .8; }

.gy-list { display: flex; flex-direction: column; gap: 8px; }
.gy-item { display: grid; grid-template-columns: auto 1fr auto; gap: 10px; align-items: baseline;
  padding: 10px 14px; border-radius: 10px; background: var(--dsw-alias-bg-layer-2);
  border: 0.5px solid var(--dsw-alias-border-l1); }
.gy-item:hover { border-color: var(--dsw-alias-border-l2); }
.gy-item-text { min-width: 0; overflow-wrap: anywhere; line-height: 20px; }
.gy-item-date { color: var(--dsw-alias-label-secondary); opacity: .8; white-space: nowrap;
  display: inline-flex; align-items: center; gap: 6px; font-variant-numeric: tabular-nums; }

.gy-chip { padding: 1px 8px; border-radius: 999px; white-space: nowrap;
  border: 0.5px solid var(--dsw-alias-border-l1); color: var(--dsw-alias-label-secondary);
  font-size: 11px; line-height: 18px; }
.gy-chip[data-layer="user-rule"], .gy-chip[data-layer="project-rule"] {
  color: var(--dsw-alias-brand-primary); border-color: var(--dsw-alias-brand-primary); }

.gy-search { display: flex; gap: 8px; margin-bottom: 10px; }
.gy-input { flex: 1; height: 30px; box-sizing: border-box; padding: 0 10px; border-radius: 8px;
  border: 0.5px solid var(--dsw-alias-border-l1); background: var(--dsw-alias-bg-layer-2);
  color: var(--dsw-alias-label-primary); font: inherit; outline: none; }
.gy-input:focus { border-color: var(--dsw-alias-brand-primary); }
.gy-filters { display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: 14px; }
.gy-filter { padding: 3px 10px; border-radius: 999px; cursor: pointer;
  border: 0.5px solid var(--dsw-alias-border-l1); background: transparent;
  color: var(--dsw-alias-label-secondary); font: inherit; font-size: 11px; line-height: 16px; }
.gy-filter:hover { color: var(--dsw-alias-label-primary); }
.gy-filter[data-active="true"] { color: var(--dsw-alias-brand-primary);
  border-color: var(--dsw-alias-brand-primary); background: var(--dsw-alias-bg-layer-2); }

.gy-stat { display: grid; grid-template-columns: 140px 1fr; gap: 4px 14px; align-items: center; }
.gy-bar { height: 4px; border-radius: 2px; background: var(--dsw-alias-bg-base); overflow: hidden; }
.gy-bar > i { display: block; height: 100%; border-radius: 2px; background: var(--dsw-alias-brand-primary); }
.gy-score { font-variant-numeric: tabular-nums; color: var(--dsw-alias-label-secondary); }
.gy-warn { color: var(--dsw-alias-state-warn-primary); }
.gy-muted { color: var(--dsw-alias-label-secondary); opacity: .85; }

.gy-empty { padding: 40px 24px; text-align: center; border-radius: 12px;
  border: 0.5px dashed var(--dsw-alias-border-l1); color: var(--dsw-alias-label-secondary); }
.gy-empty strong { display: block; margin-bottom: 6px; color: var(--dsw-alias-label-primary); font-weight: 500; }
.gy-error { padding: 14px 16px; border-radius: 10px; color: var(--dsw-alias-state-error-primary);
  border: 0.5px solid var(--dsw-alias-state-error-primary); }

/* ---- parameter editor ---------------------------------------------------- */
.gy-flash { margin-bottom: 12px; padding: 8px 12px; border-radius: 8px;
  background: var(--dsw-alias-bg-layer-2); border: 0.5px solid var(--dsw-alias-border-l1);
  color: var(--dsw-alias-label-primary); }
.gy-flash-error { color: var(--dsw-alias-state-error-primary);
  border-color: var(--dsw-alias-state-error-primary); }
.gy-param-group { margin-bottom: 22px; }
.gy-param-list { display: flex; flex-direction: column; gap: 6px; }
.gy-param-row { display: grid; grid-template-columns: 1fr 150px 64px; gap: 10px; align-items: center;
  padding: 7px 12px; border-radius: 9px; background: var(--dsw-alias-bg-layer-2);
  border: 0.5px solid var(--dsw-alias-border-l1); }
/* The hint is anchored to the marker alone: it is a sibling inside this wrapper, so the
   pointer crossing the row never opens it. The wrapper is the containing block. */
.gy-param-row-hinted { position: relative; }
.gy-param-label { min-width: 0; display: flex; align-items: center; gap: 6px; }
.gy-param-text { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.gy-param-helpwrap { position: relative; flex: none; display: inline-flex; align-items: center; }
.gy-param-help { flex: none; width: 14px; height: 14px; box-sizing: border-box; border-radius: 50%;
  border: 0.5px solid var(--dsw-alias-border-l2); color: var(--dsw-alias-label-secondary);
  font-size: 10px; line-height: 13px; text-align: center; cursor: help; user-select: none; }
/* Only the marker reacts: a row-wide hover rule fires while the pointer is still moving
   toward the input, which reads as the tooltip flickering. */
.gy-param-help:hover, .gy-param-help:focus-visible { color: var(--dsw-alias-brand-primary);
  border-color: var(--dsw-alias-brand-primary); outline: none; }
/* Anchored under the marker, not across the row, so it reads as that marker's note.
   pointer-events stays off so the tooltip never traps the cursor. */
.gy-param-tip { position: absolute; z-index: 5; left: -6px; top: calc(100% + 6px);
  width: max-content; max-width: 320px; padding: 8px 10px; border-radius: 8px;
  pointer-events: none; text-align: left; white-space: normal; line-height: 18px;
  background: var(--dsw-alias-bg-base); color: var(--dsw-alias-label-primary);
  border: 0.5px solid var(--dsw-alias-border-l2); box-shadow: 0 6px 18px rgba(0, 0, 0, 0.22);
  opacity: 0; visibility: hidden; transition: opacity 0.12s ease; }
.gy-param-help:hover ~ .gy-param-tip, .gy-param-help:focus-visible ~ .gy-param-tip {
  opacity: 1; visibility: visible; }

/* Entry rows: a help marker beside the date, so the three-column grid keeps its shape. */
.gy-item-help { flex: none; width: 14px; height: 14px; box-sizing: border-box; border-radius: 50%;
  border: 0.5px solid var(--dsw-alias-border-l2); color: var(--dsw-alias-label-secondary);
  font-size: 10px; line-height: 13px; text-align: center; cursor: help; user-select: none; }
.gy-item-help:hover, .gy-item-help:focus-visible { color: var(--dsw-alias-brand-primary);
  border-color: var(--dsw-alias-brand-primary); outline: none; }
.gy-param-input { height: 26px; box-sizing: border-box; padding: 0 8px; border-radius: 6px;
  border: 0.5px solid var(--dsw-alias-border-l1); background: var(--dsw-alias-bg-base);
  color: var(--dsw-alias-label-primary); font: inherit; outline: none;
  font-variant-numeric: tabular-nums; }
.gy-param-input:focus { border-color: var(--dsw-alias-brand-primary); }
.gy-param-select { padding: 0 6px; }
.gy-param-restart { flex: none; padding: 0 6px; border-radius: 999px; line-height: 16px;
  font-size: 10px; color: var(--dsw-alias-label-secondary);
  border: 0.5px solid var(--dsw-alias-border-l1); }
.gy-param-textarea { height: auto; min-height: 64px; padding: 6px 8px; resize: vertical;
  font-family: inherit; line-height: 1.5; }
.gy-param-check { width: 15px; height: 15px; accent-color: var(--dsw-alias-brand-primary); }
/* Rows save themselves now; this slot reports the write instead of offering a button. */
.gy-param-state { color: var(--dsw-alias-label-secondary); font-size: 11px; white-space: nowrap; }
.gy-param-row[data-saving="true"] .gy-param-input { opacity: .7; }
/* ---- settings sub-pages ------------------------------------------------- */
.gy-back { display: inline-flex; align-items: center; gap: 4px; height: 28px; margin-bottom: 6px;
  padding: 0 10px; border-radius: 8px; border: 0.5px solid transparent; background: transparent;
  color: var(--dsw-alias-label-secondary); font: inherit; cursor: pointer; }
.gy-back:hover { color: var(--dsw-alias-label-primary); background: var(--dsw-alias-bg-layer-2); }
.gy-subpage-head { margin: 4px 0 14px; }
.gy-subpage-title { font-size: 16px; line-height: 24px; font-weight: 600; }
.gy-subpage-sub { margin-top: 2px; color: var(--dsw-alias-label-secondary); }
.gy-subpages { display: flex; flex-direction: column; gap: 8px; }
.gy-subpage-link { display: flex; align-items: center; width: 100%; gap: 12px; padding: 11px 14px;
  border-radius: 10px; text-align: left; cursor: pointer; font: inherit;
  border: 0.5px solid var(--dsw-alias-border-l1); background: var(--dsw-alias-bg-layer-2);
  color: var(--dsw-alias-label-primary); }
.gy-subpage-link:hover { border-color: var(--dsw-alias-border-l2); }
.gy-subpage-link-body { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
.gy-subpage-link-title { font-weight: 500; }
.gy-subpage-link-desc { color: var(--dsw-alias-label-secondary); font-size: 12px; }
.gy-subpage-link-count { flex: none; color: var(--dsw-alias-label-secondary); font-size: 12px; }
.gy-chevron { flex: none; color: var(--dsw-alias-label-secondary); font-size: 18px; line-height: 1; }

.gy-loading { padding: 40px 0; color: var(--dsw-alias-label-secondary); text-align: center; }

.gy-mono { font-variant-numeric: tabular-nums; }
.gy-truncate { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

@media (max-width: 780px) {
  .gy-nav { width: 168px; }
  .gy-main-head { padding: 18px 16px 12px; }
  .gy-main-scroll { padding: 14px 16px 28px; }
  .gy-cards { grid-template-columns: 1fr; }
}
`
