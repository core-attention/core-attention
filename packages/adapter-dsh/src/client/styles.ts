/**
 * Styles for the Core Attention DSH settings page, injected once into the
 * host document (`<style data-core-attention>`).
 *
 * Surfaces, borders, text, and state colors come from host `--dsw-*` tokens
 * (plus token-based color-mix), so light/dark follow the host automatically.
 * Tier data colors use a fixed graphite + blue palette with an explicit dark
 * override on the host's `body[data-ds-dark-theme]` selector.
 *
 * @module @core-attention/dsh/client/styles
 */

export const STYLE_ELEMENT_ATTRIBUTE = 'data-core-attention'
export const STYLE_ELEMENT_ID = 'core-attention-styles'

export const CLIENT_CSS = `
.ca-root {
  --ca-surface-subtle: color-mix(in srgb, var(--dsw-alias-bg-module-platform) 72%, var(--dsw-alias-bg-base));
  --ca-divider: var(--dsw-alias-border-l2);
  --ca-warn-text: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 55%, var(--dsw-alias-label-primary));
  --ca-success-text: color-mix(in srgb, var(--dsw-alias-state-success-primary) 58%, var(--dsw-alias-label-primary));
  --ca-danger-text: color-mix(in srgb, var(--dsw-alias-state-error-primary) 78%, var(--dsw-alias-label-primary));
  --ca-link-text: color-mix(in srgb, var(--dsw-alias-state-business-primary) 78%, var(--dsw-alias-label-primary));
  --ca-ease: var(--ds-ease-in-out, cubic-bezier(0.4, 0, 0.2, 1));
  --ca-duration: var(--ds-transition-duration, 0.2s);
  display: flex;
  flex-direction: column;
  gap: 16px;
  min-width: 0;
  color: var(--dsw-alias-label-primary);
  font-family: inherit;
  font-size: 14px;
  line-height: 1.5;
  container-type: inline-size;
  container-name: ca-settings;
}

/* Tier data palette: graphite memory tiers + single blue Work layer. */

.ca-root,
.ca-pill-root {
  --ca-tier-core: var(--dsw-alias-label-primary);
  --ca-tier-heavy: #374151;
  --ca-tier-mid: #6b7280;
  --ca-tier-light: #d1d5db;
  --ca-tier-work: #3b82f6;
  --ca-tier-other: color-mix(in srgb, var(--dsw-alias-label-tertiary) 68%, var(--dsw-alias-bg-base));
}

body[data-ds-dark-theme] .ca-root,
body[data-ds-dark-theme] .ca-pill-root {
  --ca-tier-heavy: #cbd5e1;
  --ca-tier-mid: #94a3b8;
  --ca-tier-light: #64748b;
  --ca-tier-work: #60a5fa;
}

/* Unified tier palette for preview bars, legends, pill minibar and popover. */

.ca-window-seg.core,
.ca-legend-dot.core,
.ca-pill-seg.is-core,
.ca-pop-seg.is-core,
.ca-legend-dot.is-core {
  background: var(--ca-tier-core);
}

.ca-window-seg.heavy,
.ca-legend-dot.heavy,
.ca-pill-seg.is-heavy,
.ca-pop-seg.is-heavy,
.ca-legend-dot.is-heavy {
  background: var(--ca-tier-heavy);
}

.ca-window-seg.mid,
.ca-legend-dot.mid,
.ca-pill-seg.is-mid,
.ca-pop-seg.is-mid,
.ca-legend-dot.is-mid {
  background: var(--ca-tier-mid);
}

.ca-window-seg.light,
.ca-legend-dot.light,
.ca-pill-seg.is-light,
.ca-pop-seg.is-light,
.ca-legend-dot.is-light {
  background: var(--ca-tier-light);
}

.ca-window-seg.work,
.ca-legend-dot.work,
.ca-pill-seg.is-work,
.ca-pop-seg.is-work,
.ca-legend-dot.is-work {
  background: var(--ca-tier-work);
}

.ca-pill-seg.is-other,
.ca-pop-seg.is-other,
.ca-legend-dot.is-other {
  background: var(--ca-tier-other);
}

.ca-root *,
.ca-root *::before,
.ca-root *::after {
  box-sizing: border-box;
}

.ca-root [hidden] {
  display: none !important;
}

.ca-root :where(button, input, select, textarea) {
  font: inherit;
  color: inherit;
}

.ca-root button {
  cursor: pointer;
}

.ca-root button:disabled {
  cursor: default;
}

.ca-root :where(button, input, select, textarea, summary, a):focus-visible {
  outline: 2px solid var(--dsw-alias-state-business-primary);
  outline-offset: 2px;
}

.ca-root code,
.ca-root pre {
  font-family: var(--dsh-font-family-code-default, ui-monospace, SFMono-Regular, Menlo, Consolas, monospace);
}

.ca-tabular {
  font-variant-numeric: tabular-nums;
}

.ca-summary {
  display: block;
  color: var(--dsw-alias-label-secondary);
  font-size: 13px;
  line-height: 20px;
}

.ca-code-chip {
  display: inline-block;
  padding: 2px 7px;
  border-radius: 6px;
  background: var(--ca-surface-subtle);
  color: var(--dsw-alias-label-secondary);
  font-family: var(--dsh-font-family-code-default, ui-monospace, SFMono-Regular, Menlo, Consolas, monospace);
  font-size: 12px;
  line-height: 18px;
  overflow-wrap: anywhere;
}

/* ---------- status strip ---------- */

.ca-status-strip {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px 16px;
  padding: 10px 14px;
  border-radius: 10px;
  background: var(--ca-surface-subtle);
  font-size: 13px;
  line-height: 20px;
  color: var(--dsw-alias-label-secondary);
}

.ca-status-main {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px 8px;
  min-width: 0;
}

.ca-status-main strong {
  color: var(--dsw-alias-label-primary);
  font-weight: 500;
}

.ca-status-dot {
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--dsw-alias-state-success-primary);
  flex: none;
}

.ca-status-dot.is-muted {
  background: var(--dsw-alias-label-tertiary);
}

.ca-status-sep {
  color: var(--dsw-alias-label-secondary);
}

.ca-status-tag {
  display: inline-flex;
  align-items: center;
  padding: 1px 8px;
  border-radius: 999px;
  background: var(--dsw-alias-bg-base);
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  line-height: 20px;
  white-space: nowrap;
}

.ca-status-tag.is-readonly {
  background: var(--dsw-alias-state-warn-tertiary);
  color: var(--ca-warn-text);
}

.ca-status-skeleton {
  display: inline-block;
  width: 96px;
  height: 12px;
  border-radius: 6px;
  background: var(--dsw-alias-bg-skeleton, var(--ca-surface-subtle));
  vertical-align: middle;
}

.ca-status-warning {
  flex-basis: 100%;
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding-top: 6px;
  border-top: 0.5px solid var(--ca-divider);
  color: var(--ca-warn-text);
  font-size: 12.5px;
  line-height: 1.5;
  overflow-wrap: anywhere;
}

.ca-readonly-banner {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 9px 12px;
  border-radius: 8px;
  background: var(--dsw-alias-state-warn-tertiary);
  color: var(--ca-warn-text);
  font-size: 13px;
  line-height: 20px;
}

/* ---------- view bar / tabs / mode ---------- */

.ca-view-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  border-bottom: 0.5px solid var(--ca-divider);
}

.ca-tabs {
  display: flex;
  gap: 2px;
  min-width: 0;
  overflow-x: auto;
}

.ca-tab-btn {
  position: relative;
  flex: none;
  margin-bottom: -0.5px;
  padding: 10px 10px 9px;
  border: 0;
  border-bottom: 2px solid transparent;
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  font-size: 14px;
  line-height: 22px;
  white-space: nowrap;
}

.ca-tab-btn:hover {
  color: var(--dsw-alias-label-primary);
}

.ca-tab-btn[aria-selected='true'] {
  border-bottom-color: var(--dsw-alias-label-primary);
  color: var(--dsw-alias-label-primary);
  font-weight: 500;
}

.ca-mode-control {
  display: flex;
  align-items: center;
  gap: 8px;
  flex: none;
  padding-bottom: 7px;
}

.ca-mode-label {
  color: var(--dsw-alias-label-secondary);
  font-size: 12.5px;
  line-height: 20px;
  white-space: nowrap;
}

.ca-simple-hint {
  margin: -4px 0 0;
  color: var(--dsw-alias-label-secondary);
  font-size: 12.5px;
  line-height: 1.55;
}

.ca-mode-error {
  margin: -2px 0 0;
  color: var(--ca-danger-text);
  font-size: 12px;
  line-height: 18px;
}

/* ---------- sections ---------- */

.ca-tab-panel > .ca-section:first-child {
  margin-top: 6px;
  padding-top: 12px;
  border-top: 0;
}

.ca-tab-panel[hidden] {
  display: none;
}

.ca-section {
  padding: 22px 0 4px;
  border-top: 0.5px solid var(--ca-divider);
  margin-top: 18px;
}

.ca-section-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 12px;
  margin-bottom: 14px;
}

.ca-section-title {
  margin: 0;
  font-size: 15px;
  line-height: 24px;
  font-weight: 600;
  letter-spacing: 0.005em;
  color: var(--dsw-alias-label-primary);
}

.ca-section-sub {
  margin: 2px 0 0;
  color: var(--dsw-alias-label-secondary);
  font-size: 13px;
  line-height: 1.55;
  max-width: 72ch;
}

.ca-section-extra {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  flex: none;
  max-width: 100%;
  padding-top: 2px;
}

/* ---------- rows & fields ---------- */

.ca-rows {
  display: flex;
  flex-direction: column;
}

.ca-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  padding: 9px 0;
}

.ca-row-text {
  min-width: 0;
}

.ca-row-label {
  display: block;
  font-size: 14px;
  line-height: 22px;
  color: var(--dsw-alias-label-primary);
}

.ca-row-desc {
  display: block;
  margin-top: 1px;
  font-size: 12.5px;
  line-height: 1.5;
  color: var(--dsw-alias-label-secondary);
}

.ca-row-control {
  flex: none;
  display: flex;
  align-items: center;
  gap: 8px;
}

.ca-field-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 14px 18px;
  margin-top: 12px;
}

.ca-field-grid.cols-3 {
  grid-template-columns: repeat(3, minmax(0, 1fr));
}

.ca-field {
  display: flex;
  flex-direction: column;
  gap: 5px;
  min-width: 0;
}

.ca-field.span-2 {
  grid-column: span 2;
}

.ca-field-label {
  font-size: 13px;
  line-height: 18px;
  color: var(--dsw-alias-label-secondary);
}

.ca-field-hint {
  font-size: 12px;
  line-height: 1.5;
  color: var(--dsw-alias-label-secondary);
  overflow-wrap: anywhere;
}

.ca-field-error {
  font-size: 12px;
  line-height: 1.5;
  color: var(--ca-danger-text);
}

.ca-input-wrap {
  position: relative;
  display: flex;
  align-items: center;
  min-width: 0;
}

.ca-input-suffix {
  position: absolute;
  right: 10px;
  font-size: 12px;
  color: var(--dsw-alias-label-secondary);
  pointer-events: none;
}

.ca-input-wrap .ca-input {
  padding-right: 44px;
}

.ca-input,
.ca-textarea {
  width: 100%;
  min-width: 0;
  height: 36px;
  padding: 0 10px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: 8px;
  background: var(--dsw-alias-bg-base);
  color: var(--dsw-alias-label-primary);
  font-size: 13px;
  line-height: 20px;
  transition: border-color var(--ca-duration) var(--ca-ease), box-shadow var(--ca-duration) var(--ca-ease);
}

.ca-input.mono {
  font-family: var(--dsh-font-family-code-default, ui-monospace, SFMono-Regular, Menlo, Consolas, monospace);
  font-size: 12px;
}

.ca-input::placeholder,
.ca-textarea::placeholder {
  color: var(--dsw-alias-label-secondary);
}

.ca-input:hover:not(:disabled),
.ca-textarea:hover:not(:disabled) {
  border-color: var(--dsw-alias-border-l4);
}

.ca-input:focus,
.ca-textarea:focus {
  outline: none;
  border-color: var(--dsw-alias-state-business-primary);
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--dsw-alias-state-business-primary) 16%, transparent);
}

.ca-input[aria-invalid='true'] {
  border-color: var(--dsw-alias-state-error-primary);
}

.ca-input:disabled,
.ca-textarea:disabled {
  opacity: 0.62;
  background: var(--ca-surface-subtle);
}

/* ---------- switch ---------- */

.ca-switch {
  position: relative;
  display: inline-flex;
  align-items: center;
  flex: none;
  width: 38px;
  height: 24px;
}

.ca-switch input {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  margin: 0;
  opacity: 0;
  cursor: pointer;
  z-index: 1;
}

.ca-switch input:disabled {
  cursor: default;
}

.ca-switch .ca-track {
  display: block;
  width: 38px;
  height: 22px;
  border-radius: 999px;
  background: var(--dsw-alias-border-l3);
  transition: background-color 0.16s var(--ca-ease);
}

.ca-switch .ca-track::after {
  content: '';
  position: absolute;
  top: 3px;
  left: 3px;
  width: 16px;
  height: 16px;
  border-radius: 50%;
  background: var(--dsw-alias-bg-base);
  box-shadow: var(--dsw-shadow-lv1);
  transition: transform 0.16s var(--ca-ease);
}

.ca-switch input:checked + .ca-track {
  background: var(--dsw-alias-state-business-primary);
}

.ca-switch input:checked + .ca-track::after {
  transform: translateX(16px);
}

.ca-switch input:focus-visible + .ca-track {
  outline: 2px solid var(--dsw-alias-state-business-primary);
  outline-offset: 2px;
}

.ca-switch input:disabled + .ca-track {
  opacity: 0.45;
}

/* ---------- segmented ---------- */

.ca-segmented {
  display: inline-flex;
  flex-wrap: wrap;
  gap: 2px;
  padding: 2px;
  border-radius: 9px;
  background: var(--ca-surface-subtle);
}

.ca-segmented button {
  min-height: 28px;
  padding: 0 11px;
  border: 0;
  border-radius: 7px;
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  font-size: 13px;
  line-height: 20px;
  white-space: nowrap;
  transition: background-color 0.14s var(--ca-ease), color 0.14s var(--ca-ease);
}

.ca-segmented button:hover:not(:disabled) {
  color: var(--dsw-alias-label-primary);
}

.ca-segmented button[aria-pressed='true'] {
  background: var(--dsw-alias-bg-base);
  color: var(--dsw-alias-label-primary);
  box-shadow: var(--dsw-shadow-lv1);
  font-weight: 500;
}

.ca-segmented button:disabled {
  opacity: 0.6;
}

/* ---------- buttons ---------- */

.ca-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  min-height: 34px;
  padding: 0 14px;
  border: 0.5px solid transparent;
  border-radius: 999px;
  background: transparent;
  color: var(--dsw-alias-label-primary);
  font-size: 14px;
  line-height: 22px;
  white-space: nowrap;
  transition: background-color var(--ca-duration) var(--ca-ease), border-color var(--ca-duration) var(--ca-ease);
}

.ca-btn:hover:not(:disabled) {
  background: var(--dsw-alias-interactive-bg-hover);
}

.ca-btn:active:not(:disabled) {
  background: var(--dsw-alias-interactive-bg-active);
}

.ca-btn:disabled {
  opacity: 0.5;
}

.ca-btn-primary {
  background: var(--dsw-alias-button-primary-fill);
  color: var(--dsw-alias-label-primary-foreground);
}

.ca-btn-primary:hover:not(:disabled) {
  background: var(--dsw-alias-button-primary-hover);
}

.ca-btn-secondary {
  background: var(--dsw-alias-bg-module-platform);
  color: var(--dsw-alias-label-primary);
}

.ca-btn-secondary:hover:not(:disabled) {
  background: var(--dsw-alias-interactive-bg-hover);
}

.ca-btn-ghost {
  padding: 0 10px;
}

.ca-btn-sm {
  min-height: 28px;
  padding: 0 10px;
  font-size: 13px;
  line-height: 20px;
}

.ca-btn-danger {
  color: var(--ca-danger-text);
}

.ca-btn-danger:hover:not(:disabled) {
  background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 10%, transparent);
}

.ca-link-btn {
  border: 0;
  padding: 0;
  background: transparent;
  color: var(--ca-link-text);
  font-size: inherit;
  text-decoration: none;
}

.ca-link-btn:hover:not(:disabled) {
  text-decoration: underline;
}

.ca-link-btn:disabled {
  opacity: 0.5;
}

/* ---------- folded section (update channel) ---------- */

details.ca-folded-section {
  border-top: 0.5px solid var(--ca-divider);
  margin-top: 18px;
  padding: 18px 0 4px;
}

details.ca-folded-section > summary {
  list-style: none;
  cursor: pointer;
  display: flex;
  align-items: center;
  gap: 10px;
  min-height: 32px;
  border-radius: 8px;
}

details.ca-folded-section > summary::-webkit-details-marker {
  display: none;
}

details.ca-folded-section > summary .ca-section-title {
  flex: 1;
}

details.ca-folded-section > summary .ca-summary-note {
  color: var(--dsw-alias-label-secondary);
  font-size: 12.5px;
  line-height: 20px;
  text-align: right;
}

details.ca-folded-section > .ca-section-body {
  padding-top: 10px;
}

.ca-chevron {
  flex: none;
  color: var(--dsw-alias-label-tertiary);
  transition: transform 0.16s var(--ca-ease);
}

details.ca-folded-section[open] > summary .ca-chevron {
  transform: rotate(90deg);
}

/* ---------- tags / chips ---------- */

.ca-tag {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 1px 8px;
  border-radius: 999px;
  background: var(--ca-surface-subtle);
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  line-height: 20px;
  white-space: nowrap;
}

.ca-tag-accent {
  background: var(--dsw-alias-state-business-tertiary);
  color: var(--dsw-alias-label-primary);
}

.ca-tag-warn {
  background: var(--dsw-alias-state-warn-tertiary);
  color: var(--ca-warn-text);
}

.ca-tag-success {
  background: var(--dsw-alias-state-success-tertiary);
  color: var(--ca-success-text);
}

.ca-template-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  max-width: 100%;
}

.ca-template-row .ca-label {
  margin-right: 2px;
  font-size: 13px;
  color: var(--dsw-alias-label-secondary);
}

.ca-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.ca-chip {
  min-height: 28px;
  padding: 0 10px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: 999px;
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  font-size: 12.5px;
  line-height: 20px;
  transition: background-color 0.14s var(--ca-ease), border-color 0.14s var(--ca-ease);
}

.ca-chip:hover:not(:disabled) {
  border-color: var(--dsw-alias-border-l4);
  color: var(--dsw-alias-label-primary);
}

.ca-chip[aria-pressed='true'] {
  border-color: var(--dsw-alias-state-business-primary);
  background: var(--dsw-alias-state-business-tertiary);
  color: var(--dsw-alias-label-primary);
}

.ca-chip:disabled {
  opacity: 0.6;
}

/* ---------- preset grid ---------- */

.ca-preset-grid {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 10px;
}

.ca-preset-card {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
  min-height: 124px;
  padding: 12px 12px 11px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: 12px;
  background: transparent;
  color: var(--dsw-alias-label-primary);
  text-align: left;
  transition: border-color 0.14s var(--ca-ease), background-color 0.14s var(--ca-ease);
}

.ca-preset-card:hover:not(:disabled) {
  border-color: var(--dsw-alias-border-l4);
  background: var(--dsw-alias-interactive-bg-hover);
}

.ca-preset-card[aria-checked='true'] {
  border-color: var(--dsw-alias-state-business-primary);
  background: color-mix(in srgb, var(--dsw-alias-state-business-tertiary) 55%, var(--dsw-alias-bg-base));
}

.ca-preset-card:disabled {
  opacity: 0.7;
}

.ca-preset-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}

.ca-preset-name {
  font-size: 14px;
  line-height: 22px;
  font-weight: 500;
}

.ca-preset-code {
  font-size: 12px;
  line-height: 18px;
  color: var(--dsw-alias-label-secondary);
}

.ca-preset-check {
  flex: none;
  color: var(--dsw-alias-state-business-primary);
  opacity: 0;
  transition: opacity 0.14s var(--ca-ease);
}

.ca-preset-card[aria-checked='true'] .ca-preset-check {
  opacity: 1;
}

.ca-preset-cap {
  font-size: 18px;
  line-height: 24px;
  font-weight: 500;
  letter-spacing: -0.01em;
  font-variant-numeric: tabular-nums;
}

.ca-preset-breakdown {
  font-size: 12px;
  line-height: 1.5;
  color: var(--dsw-alias-label-secondary);
  overflow-wrap: anywhere;
}

.ca-preset-for {
  margin-top: auto;
  padding-top: 2px;
  font-size: 12px;
  line-height: 1.5;
  color: var(--dsw-alias-label-secondary);
}

/* ---------- window preview ---------- */

.ca-window-preview {
  margin-top: 14px;
  padding: 12px 14px;
  border-radius: 10px;
  background: var(--ca-surface-subtle);
}

.ca-window-preview-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 4px 10px;
  margin-bottom: 8px;
}

.ca-window-preview-title {
  font-size: 13px;
  line-height: 20px;
  color: var(--dsw-alias-label-secondary);
}

.ca-window-preview-cap {
  font-size: 13px;
  line-height: 20px;
  color: var(--dsw-alias-label-primary);
  font-weight: 500;
}

.ca-window-bar {
  display: flex;
  width: 100%;
  height: 12px;
  gap: 2px;
  overflow: hidden;
  border-radius: 6px;
  background: var(--dsw-alias-bg-base);
}

.ca-window-seg {
  min-width: 0;
  height: 100%;
  transition: width 0.18s var(--ca-ease);
}

.ca-window-legend {
  display: flex;
  flex-wrap: wrap;
  gap: 6px 14px;
  margin-top: 8px;
  font-size: 12.5px;
  line-height: 20px;
  color: var(--dsw-alias-label-secondary);
}

.ca-legend-item {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.ca-legend-dot {
  width: 8px;
  height: 8px;
  border-radius: 2px;
  flex: none;
}

.ca-window-fields {
  display: grid;
  grid-template-columns: repeat(5, minmax(0, 1fr));
  gap: 12px;
  margin-top: 12px;
}

/* ---------- workspaces tags ---------- */

.ca-workspaces {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-top: 8px;
}

.ca-workspace-chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  max-width: 100%;
  padding: 2px 6px 2px 9px;
  border-radius: 999px;
  background: var(--ca-surface-subtle);
  color: var(--dsw-alias-label-secondary);
  font-family: var(--dsh-font-family-code-default, ui-monospace, SFMono-Regular, Menlo, Consolas, monospace);
  font-size: 12px;
  line-height: 20px;
  overflow-wrap: anywhere;
}

.ca-workspace-chip button {
  flex: none;
  border: 0;
  padding: 0 2px;
  background: transparent;
  color: var(--dsw-alias-label-tertiary);
  line-height: 1;
}

.ca-workspace-chip button:hover:not(:disabled) {
  color: var(--dsw-alias-label-primary);
}

.ca-inline-add {
  display: flex;
  gap: 8px;
}

.ca-inline-add .ca-input {
  flex: 1;
}

/* ---------- inline feedback ---------- */

.ca-inline-result {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px 10px;
  font-size: 13px;
  line-height: 20px;
  color: var(--dsw-alias-label-secondary);
  overflow-wrap: anywhere;
}

.ca-inline-result.is-success {
  color: var(--ca-success-text);
}

.ca-inline-result.is-error {
  color: var(--ca-danger-text);
}

.ca-privacy-hint {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 8px 10px;
  border-radius: 8px;
  background: var(--dsw-alias-state-warn-tertiary);
  color: var(--ca-warn-text);
  font-size: 12.5px;
  line-height: 1.55;
}

.ca-privacy-hint svg {
  flex: none;
  margin-top: 2px;
}

.ca-hint {
  font-size: 12.5px;
  line-height: 1.55;
  color: var(--dsw-alias-label-secondary);
  margin: 0;
}

.ca-mt-8 {
  margin-top: 8px;
}

.ca-mt-10 {
  margin-top: 10px;
}

.ca-mt-12 {
  margin-top: 12px;
}

.ca-mt-16 {
  margin-top: 16px;
}

.ca-subhead {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px 12px;
  margin: 20px 0 6px;
}

.ca-subhead h3 {
  margin: 0;
  font-size: 14px;
  line-height: 22px;
  font-weight: 600;
}

/* ---------- debug panel ---------- */

.ca-debug-panel {
  display: flex;
  flex-direction: column;
  gap: 14px;
  margin-top: 10px;
  padding: 14px 16px;
  border-radius: 10px;
  background: var(--ca-surface-subtle);
  animation: ca-debug-reveal 0.16s var(--ca-ease);
}

@keyframes ca-debug-reveal {
  from {
    opacity: 0;
    transform: translateY(-2px);
  }
  to {
    opacity: 1;
    transform: translateY(0);
  }
}

.ca-debug-panel-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 4px 12px;
}

.ca-debug-panel-title {
  font-size: 13px;
  line-height: 20px;
  font-weight: 600;
}

.ca-debug-panel-note {
  font-size: 12.5px;
  line-height: 1.5;
  color: var(--dsw-alias-label-secondary);
}

.ca-debug-status {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px 12px;
  padding-top: 12px;
  border-top: 0.5px solid var(--ca-divider);
  font-size: 13px;
  line-height: 20px;
  color: var(--dsw-alias-label-secondary);
}

.ca-debug-status-main {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.ca-debug-status-line {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  min-width: 0;
}

.ca-debug-status-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--dsw-alias-state-success-primary);
  flex: none;
}

.ca-debug-status-dot.is-muted {
  background: var(--dsw-alias-label-tertiary);
}

.ca-debug-actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px;
}

.ca-path-code {
  font-family: var(--dsh-font-family-code-default, ui-monospace, SFMono-Regular, Menlo, Consolas, monospace);
  font-size: 12px;
  line-height: 18px;
  color: var(--dsw-alias-label-secondary);
  overflow-wrap: anywhere;
  word-break: break-word;
}

.ca-log-tail {
  margin: 10px 0 0;
  padding: 10px 12px;
  max-height: 190px;
  overflow: auto;
  border: 0.5px solid var(--dsw-alias-border-l2);
  border-radius: 8px;
  background: var(--dsw-alias-bg-base);
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  line-height: 1.65;
  white-space: pre;
}

.ca-clear-confirm {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px 8px;
  margin-top: 8px;
  padding: 8px 10px;
  border-radius: 8px;
  background: var(--dsw-alias-state-warn-tertiary);
  color: var(--ca-warn-text);
  font-size: 13px;
  line-height: 20px;
}

.ca-clear-confirm .ca-btn {
  min-height: 26px;
}

/* ---------- save bar ---------- */

.ca-save-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-top: 18px;
  padding: 12px 0 0;
  border-top: 0.5px solid var(--ca-divider);
}

.ca-save-status {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  font-size: 13px;
  line-height: 20px;
  color: var(--dsw-alias-label-secondary);
}

.ca-save-status.is-success {
  color: var(--ca-success-text);
}

.ca-save-status.is-error {
  color: var(--ca-danger-text);
}

.ca-save-status svg {
  flex: none;
}

.ca-save-status span {
  min-width: 0;
  overflow-wrap: anywhere;
}

.ca-save-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex: none;
}

.ca-reload-banner,
.ca-external-banner {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  margin-top: 12px;
  padding: 9px 12px;
  border-radius: 8px;
  font-size: 13px;
  line-height: 20px;
  overflow-wrap: anywhere;
}

.ca-reload-banner {
  background: var(--dsw-alias-state-warn-tertiary);
  color: var(--ca-warn-text);
}

.ca-external-banner {
  background: var(--dsw-alias-state-business-tertiary);
  color: var(--dsw-alias-label-primary);
}

.ca-reload-banner svg,
.ca-external-banner svg {
  flex: none;
  margin-top: 3px;
}

.ca-reload-fields {
  display: inline-flex;
  flex-wrap: wrap;
  gap: 4px;
  margin-top: 4px;
}

/* ---------- skeleton ---------- */

.ca-skeleton-block {
  padding: 18px 0;
  border-top: 0.5px solid var(--ca-divider);
}

.ca-skeleton-line {
  display: block;
  height: 12px;
  border-radius: 6px;
  background: var(--dsw-alias-bg-skeleton, var(--ca-surface-subtle));
}

.ca-skeleton-line + .ca-skeleton-line {
  margin-top: 10px;
}

.ca-skeleton-line.w-40 {
  width: 40%;
}

.ca-skeleton-line.w-60 {
  width: 60%;
}

.ca-skeleton-line.w-80 {
  width: 80%;
}

.ca-skeleton-card-row {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 10px;
  margin-top: 14px;
}

.ca-skeleton-card {
  display: block;
  height: 84px;
  border-radius: 12px;
  background: var(--dsw-alias-bg-skeleton, var(--ca-surface-subtle));
}

.ca-sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  margin: -1px;
  overflow: hidden;
  clip: rect(0, 0, 0, 0);
  white-space: nowrap;
  border: 0;
}

/* ---------- responsive (container queries) ---------- */

@container ca-settings (max-width: 760px) {
  .ca-preset-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }

  .ca-window-fields {
    grid-template-columns: repeat(3, minmax(0, 1fr));
  }

  .ca-skeleton-card-row {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}

@container ca-settings (max-width: 680px) {
  .ca-input,
  .ca-textarea {
    font-size: 16px;
  }

  .ca-field-grid,
  .ca-field-grid.cols-3 {
    grid-template-columns: 1fr;
  }

  .ca-field.span-2 {
    grid-column: auto;
  }

  .ca-row {
    align-items: flex-start;
  }

  .ca-row-control {
    padding-top: 1px;
  }

  .ca-view-bar {
    flex-wrap: wrap;
    gap: 4px 12px;
  }

  .ca-tabs {
    flex: 1 1 100%;
  }

  .ca-mode-control {
    flex: 1 1 100%;
    justify-content: flex-end;
    padding-bottom: 8px;
  }

  .ca-status-strip {
    padding: 10px 12px;
  }
}

@container ca-settings (max-width: 560px) {
  .ca-row {
    flex-direction: column;
    align-items: stretch;
    gap: 6px;
  }

  .ca-row-control {
    width: 100%;
    padding-top: 0;
  }

  .ca-preset-grid {
    grid-template-columns: 1fr;
  }

  .ca-preset-card {
    min-height: 0;
  }

  .ca-window-fields {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }

  .ca-save-bar {
    flex-wrap: wrap;
  }

  .ca-save-actions {
    width: 100%;
    justify-content: flex-end;
  }

  .ca-btn,
  .ca-segmented button,
  .ca-chip {
    min-height: 44px;
  }

  .ca-btn-sm {
    min-height: 36px;
  }

  .ca-tab-btn {
    padding: 12px 10px 11px;
  }
}

@media (prefers-reduced-motion: reduce) {
  .ca-root *,
  .ca-root *::before,
  .ca-root *::after {
    transition-duration: 0.001ms !important;
    animation-duration: 0.001ms !important;
  }
}

/* ---------- runtime status pill & popover ---------- */

.ca-pill-root {
  --ca-surface-subtle: color-mix(in srgb, var(--dsw-alias-bg-module-platform) 72%, var(--dsw-alias-bg-base));
  --ca-divider: var(--dsw-alias-border-l2);
  --ca-warn-text: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 55%, var(--dsw-alias-label-primary));
  --ca-success-text: color-mix(in srgb, var(--dsw-alias-state-success-primary) 58%, var(--dsw-alias-label-primary));
  --ca-danger-text: color-mix(in srgb, var(--dsw-alias-state-error-primary) 78%, var(--dsw-alias-label-primary));
  --ca-link-text: color-mix(in srgb, var(--dsw-alias-state-business-primary) 78%, var(--dsw-alias-label-primary));
  --ca-ease: var(--ds-ease-in-out, cubic-bezier(0.4, 0, 0.2, 1));
  --ca-duration: var(--ds-transition-duration, 0.2s);
  box-sizing: border-box;
  color: var(--dsw-alias-label-primary);
  font-family: inherit;
}

.ca-pill-root *,
.ca-pill-root *::before,
.ca-pill-root *::after {
  box-sizing: border-box;
}

.ca-pill-root :where(button, select) {
  font: inherit;
  color: inherit;
}

.ca-pill-root button {
  cursor: pointer;
}

.ca-pill-root button:disabled {
  cursor: default;
}

.ca-pill-root :where(button, select, a, [tabindex]):focus-visible {
  outline: 2px solid var(--dsw-alias-state-business-primary);
  outline-offset: 2px;
}

.ca-pill-anchor {
  position: relative;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  max-width: 100%;
  min-width: 0;
}

.ca-status-pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  height: 24px;
  max-width: 100%;
  padding: 0 8px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: 999px;
  background: var(--dsw-alias-bg-base);
  color: var(--dsw-alias-label-secondary);
  font-size: 11.5px;
  line-height: 16px;
  white-space: nowrap;
  transition: background-color 0.1s var(--ca-ease), border-color 0.1s var(--ca-ease);
}

.ca-status-pill:hover {
  border-color: var(--dsw-alias-border-l4);
  background: var(--dsw-alias-interactive-bg-hover);
}

.ca-status-pill:active {
  background: var(--dsw-alias-interactive-bg-active);
}

.ca-status-pill.is-unavailable {
  color: var(--dsw-alias-label-tertiary);
}

.ca-status-pill.is-error {
  border-color: color-mix(in srgb, var(--dsw-alias-state-error-primary) 38%, var(--dsw-alias-border-l2));
}

.ca-pill-minibar {
  display: flex;
  flex: none;
  width: 24px;
  height: 5px;
  gap: 1px;
  overflow: hidden;
  border-radius: 3px;
  background: var(--ca-surface-subtle);
}

.ca-pill-minibar.is-empty {
  opacity: 0.72;
}

.ca-pill-seg,
.ca-pop-seg {
  height: 100%;
  min-width: 0;
}

.ca-pill-values {
  display: inline-flex;
  align-items: baseline;
  gap: 4px;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
}

.ca-pill-number {
  color: var(--dsw-alias-label-primary);
  font-weight: 500;
}

.ca-status-pill.is-over-budget .ca-pill-number {
  color: var(--ca-warn-text);
}

.ca-pill-sep {
  color: var(--dsw-alias-label-secondary);
}

.ca-pill-rate {
  color: var(--dsw-alias-label-secondary);
}

.ca-pill-badge {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  font-weight: 500;
}

.ca-pill-frozen,
.ca-pill-warn {
  color: var(--ca-warn-text);
}

.ca-pill-retry {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  width: 22px;
  height: 22px;
  padding: 0;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: 50%;
  background: var(--dsw-alias-bg-base);
  color: var(--dsw-alias-label-secondary);
  transition: background-color 0.1s var(--ca-ease), border-color 0.1s var(--ca-ease), color 0.1s var(--ca-ease);
}

.ca-pill-retry:hover:not(:disabled) {
  border-color: var(--dsw-alias-border-l4);
  background: var(--dsw-alias-interactive-bg-hover);
  color: var(--dsw-alias-label-primary);
}

.ca-pill-retry:active:not(:disabled) {
  background: var(--dsw-alias-interactive-bg-active);
}

.ca-pill-retry:disabled {
  opacity: 0.55;
}

/* portal popover */

.ca-status-popover {
  position: fixed;
  z-index: 1000;
  display: flex;
  flex-direction: column;
  width: min(340px, calc(100vw - 16px));
  max-height: min(60vh, 440px);
  overflow: hidden;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: 12px;
  background: var(--dsw-alias-bg-layer-1);
  box-shadow: var(--dsw-shadow-lv2);
  color: var(--dsw-alias-label-primary);
  font-size: 12px;
  line-height: 18px;
  animation: ca-pill-pop-in 0.16s ease-out;
}

.ca-status-popover:focus {
  outline: none;
}

@keyframes ca-pill-pop-in {
  from {
    opacity: 0;
    transform: translateY(4px);
  }
  to {
    opacity: 1;
    transform: translateY(0);
  }
}

@keyframes ca-pill-spin {
  to {
    transform: rotate(360deg);
  }
}

.ca-pop-head {
  display: flex;
  flex: none;
  align-items: flex-start;
  justify-content: space-between;
  gap: 10px;
  padding: 12px 14px 8px;
}

.ca-pop-heading {
  min-width: 0;
}

.ca-pop-eyebrow {
  color: var(--dsw-alias-label-secondary);
  font-size: 11px;
  line-height: 16px;
}

.ca-pop-title-row {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.ca-pop-title {
  margin: 0;
  font-size: 14px;
  line-height: 20px;
  font-weight: 600;
}

.ca-pop-refreshing {
  display: inline-flex;
  align-items: center;
}

.ca-pop-spinner {
  display: inline-block;
  flex: none;
  width: 10px;
  height: 10px;
  border: 1.5px solid color-mix(in srgb, var(--dsw-alias-label-secondary) 38%, transparent);
  border-top-color: var(--dsw-alias-label-secondary);
  border-radius: 50%;
  animation: ca-pill-spin 0.8s linear infinite;
}

.ca-pop-icon-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  width: 26px;
  height: 26px;
  padding: 0;
  border: 0;
  border-radius: 7px;
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  transition: background-color 0.1s var(--ca-ease), color 0.1s var(--ca-ease);
}

.ca-pop-icon-btn:hover {
  background: var(--dsw-alias-interactive-bg-hover);
  color: var(--dsw-alias-label-primary);
}

.ca-pop-icon-btn:active {
  background: var(--dsw-alias-interactive-bg-active);
}

.ca-pop-body {
  flex: 1 1 auto;
  min-height: 0;
  padding: 0 14px 2px;
  overflow-y: auto;
}

.ca-pop-error {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px;
  margin-bottom: 8px;
  padding: 7px 9px;
  border-radius: 8px;
  background: color-mix(in srgb, var(--dsw-alias-state-error-primary) 12%, transparent);
  color: var(--ca-danger-text);
  font-size: 11.5px;
  line-height: 1.5;
}

.ca-pop-error-text {
  display: flex;
  flex-direction: column;
  gap: 1px;
  min-width: 0;
  flex: 1 1 160px;
  overflow-wrap: anywhere;
}

.ca-pop-error-note {
  color: var(--dsw-alias-label-secondary);
  font-size: 11px;
}

.ca-pop-retry-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex: none;
  min-height: 24px;
  padding: 0 8px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: 999px;
  background: var(--dsw-alias-bg-base);
  color: var(--dsw-alias-label-primary);
  font-size: 11px;
  line-height: 16px;
}

.ca-pop-retry-btn:hover:not(:disabled) {
  background: var(--dsw-alias-interactive-bg-hover);
}

.ca-pop-retry-btn:disabled {
  opacity: 0.55;
}

.ca-pop-loading {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 10px 0 14px;
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  line-height: 18px;
}

.ca-pop-empty {
  padding: 6px 0 14px;
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  line-height: 1.5;
}

.ca-pop-empty strong {
  display: block;
  margin-bottom: 3px;
  color: var(--dsw-alias-label-primary);
  font-size: 13px;
  font-weight: 500;
}

.ca-pop-empty p {
  margin: 0;
  overflow-wrap: anywhere;
}

.ca-pop-usage-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 10px;
  margin-bottom: 6px;
}

.ca-pop-usage-label {
  color: var(--dsw-alias-label-secondary);
  font-size: 11.5px;
  line-height: 16px;
}

.ca-pop-usage-value {
  font-size: 13px;
  line-height: 18px;
  font-weight: 600;
  overflow-wrap: anywhere;
}

.ca-pop-usage-value.is-over-budget {
  color: var(--ca-warn-text);
}

.ca-pop-usage-unit {
  color: var(--dsw-alias-label-secondary);
  font-size: 11px;
  font-weight: 400;
}

.ca-pop-bar {
  display: flex;
  width: 100%;
  height: 8px;
  gap: 2px;
  overflow: hidden;
  border-radius: 4px;
  background: var(--ca-surface-subtle);
}

.ca-pop-overbudget {
  display: flex;
  align-items: center;
  gap: 5px;
  margin-top: 5px;
  color: var(--ca-warn-text);
  font-size: 11px;
  line-height: 16px;
  font-weight: 500;
}

.ca-pop-clamped {
  margin-top: 5px;
  color: var(--dsw-alias-label-secondary);
  font-size: 11px;
  line-height: 16px;
}

.ca-pop-legend {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 10px;
  margin: 6px 0 0;
  padding: 0;
  list-style: none;
  color: var(--dsw-alias-label-secondary);
  font-size: 11.5px;
  line-height: 16px;
}

.ca-pop-legend-item {
  display: inline-flex;
  align-items: center;
  gap: 5px;
}

.ca-legend-dot {
  width: 7px;
  height: 7px;
  border-radius: 2px;
  flex: none;
}

.ca-pop-legend-empty {
  margin-top: 6px;
  color: var(--dsw-alias-label-secondary);
  font-size: 11.5px;
  line-height: 16px;
}

.ca-pop-metrics {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
  margin-top: 12px;
  padding-top: 10px;
  border-top: 0.5px solid var(--ca-divider);
}

.ca-pop-metric {
  display: flex;
  flex-direction: column;
  gap: 1px;
  min-width: 0;
}

.ca-pop-metric-label-row {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 6px;
}

.ca-pop-metric-label {
  color: var(--dsw-alias-label-secondary);
  font-size: 11.5px;
  line-height: 16px;
}

.ca-pop-metric-count {
  flex: none;
  color: var(--dsw-alias-label-secondary);
  font-size: 11px;
  line-height: 16px;
  white-space: nowrap;
}

.ca-pop-metric-value {
  font-size: 13px;
  line-height: 18px;
  font-weight: 500;
  font-variant-numeric: tabular-nums;
  overflow-wrap: anywhere;
}

.ca-pop-metric-sub {
  color: var(--dsw-alias-label-secondary);
  font-size: 11.5px;
  line-height: 16px;
  overflow-wrap: anywhere;
}

.ca-pop-core {
  margin-top: 12px;
  padding-top: 10px;
  border-top: 0.5px solid var(--ca-divider);
}

.ca-pop-core-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 4px;
  color: var(--dsw-alias-label-secondary);
  font-size: 11.5px;
  line-height: 16px;
}

.ca-pop-core-count {
  flex: none;
  font-size: 11px;
}

.ca-pop-core-body {
  margin: 0;
  padding: 7px 9px;
  max-height: 96px;
  overflow-y: auto;
  border-radius: 8px;
  background: var(--ca-surface-subtle);
  color: var(--dsw-alias-label-primary);
  font-family: inherit;
  font-size: 12px;
  line-height: 1.55;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.ca-pop-core-empty {
  margin: 0;
  padding: 7px 9px;
  border-radius: 8px;
  background: var(--ca-surface-subtle);
  color: var(--dsw-alias-label-secondary);
  font-size: 11.5px;
  line-height: 1.5;
}

.ca-pop-footer-wrap {
  flex: none;
  padding: 0 14px 12px;
}

.ca-pop-controls {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  padding-top: 8px;
  border-top: 0.5px solid var(--ca-divider);
}

.ca-pop-freeze {
  min-width: 84px;
  min-height: 28px;
  padding: 0 10px;
  font-size: 12px;
  line-height: 16px;
}

.ca-pop-freeze.is-frozen {
  border: 1px solid color-mix(in srgb, var(--dsw-alias-state-warn-primary) 35%, var(--dsw-alias-border-l2));
}

.ca-pop-freeze.is-busy {
  opacity: 0.78;
}

.ca-pop-preset {
  display: flex;
  align-items: center;
  gap: 6px;
  flex: 1;
  min-width: 180px;
}

.ca-pop-preset .ca-field-label {
  flex: none;
  color: var(--dsw-alias-label-secondary);
  font-size: 11.5px;
  line-height: 16px;
}

.ca-pop-select-wrap {
  position: relative;
  display: flex;
  flex: 1;
  min-width: 0;
}

.ca-pop-select {
  flex: 1;
  width: auto;
  min-width: 0;
  height: 28px;
  padding: 0 6px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: 7px;
  background: var(--dsw-alias-bg-base);
  color: var(--dsw-alias-label-primary);
  font-size: 12px;
  line-height: 16px;
  transition: border-color 0.1s var(--ca-ease);
}

.ca-pop-select-spinner {
  position: absolute;
  top: 50%;
  right: 24px;
  margin-top: -5px;
  pointer-events: none;
}

.ca-pop-select:hover:not(:disabled) {
  border-color: var(--dsw-alias-border-l4);
}

.ca-pop-select:disabled {
  opacity: 0.58;
}

.ca-pop-control-error {
  margin-top: 7px;
  color: var(--ca-danger-text);
  font-size: 11.5px;
  line-height: 1.5;
  overflow-wrap: anywhere;
}

.ca-pop-note {
  margin-top: 6px;
  color: var(--dsw-alias-label-secondary);
  font-size: 11px;
  line-height: 1.5;
}

.ca-pop-frozen-banner {
  display: flex;
  align-items: flex-start;
  gap: 7px;
  margin-top: 10px;
  padding: 7px 9px;
  border-radius: 8px;
  background: var(--dsw-alias-state-warn-tertiary);
  color: var(--ca-warn-text);
  font-size: 11.5px;
  line-height: 1.5;
}

.ca-pop-frozen-banner svg {
  flex: none;
  margin-top: 2px;
}

.ca-pop-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  margin-top: 10px;
  padding-top: 8px;
  border-top: 0.5px solid var(--ca-divider);
}

.ca-pop-link {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--ca-link-text);
  font-size: 12px;
  line-height: 18px;
  text-align: left;
}

.ca-pop-link:hover {
  text-decoration: underline;
}

.ca-pop-version {
  flex: none;
  color: var(--dsw-alias-label-secondary);
  font-size: 11px;
}

@media (max-width: 560px) {
  .ca-pop-metrics {
    grid-template-columns: 1fr;
    gap: 10px;
  }

  .ca-pop-preset {
    flex-basis: 100%;
    min-width: 0;
  }

  .ca-pop-select {
    height: 32px;
    font-size: 16px;
  }
}

@media (prefers-reduced-motion: reduce) {
  .ca-pill-root,
  .ca-pill-root *,
  .ca-pill-root *::before,
  .ca-pill-root *::after {
    transition-duration: 0.001ms !important;
    animation-duration: 0.001ms !important;
    animation-iteration-count: 1 !important;
  }
}
`
