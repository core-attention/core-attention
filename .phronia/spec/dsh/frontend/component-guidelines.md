# Component Guidelines

> How components are built in this project.

---

## Overview

<!--
Document your project's component conventions here.

Questions to answer:
- What component patterns do you use?
- How are props defined?
- How do you handle composition?
- What accessibility standards apply?
-->

(To be filled by the team)

---

## Component Structure

<!-- Standard structure of a component file -->

(To be filled by the team)

---

## Props Conventions

<!-- How props should be defined and typed -->

(To be filled by the team)

---

## Styling Patterns

<!-- How styles are applied (CSS modules, styled-components, Tailwind, etc.) -->

- The DSH client injects one static CSS string (`CLIENT_CSS` in `packages/adapter-dsh/src/client/styles.ts`) scoped to `.ca-root` (settings page) and `.ca-pill-root` (dock pill + portaled popover).
- Use host `--dsw-*` tokens for surfaces, borders, text, and state colors; do not hardcode theme colors for UI chrome.
- Form-element resets MUST use zero-specificity `:where(...)` selectors, e.g. `.ca-root :where(button, input, select, textarea) { font: inherit; color: inherit; }`. A plain `.ca-root button { color: inherit }` has specificity (0,1,1) and silently overrides later class rules such as `.ca-btn-primary` / `.ca-link-btn` (this caused the black-on-black save button).
- Tier data colors are centralized as `--ca-tier-core|heavy|mid|light|work|other` on `.ca-root, .ca-pill-root`, with dark overrides on the host selector `body[data-ds-dark-theme] .ca-root, body[data-ds-dark-theme] .ca-pill-root`. Every consumer (settings preview bar, legend dots, pill minibar, popover bar/legend) must use `var(--ca-tier-*)`; never duplicate tier color formulas per component. Current palette: graphite memory tiers (`#374151` / `#6b7280` / `#d1d5db`; dark `#cbd5e1` / `#94a3b8` / `#64748b`) with a single vivid blue Work layer (`#3b82f6`; dark `#60a5fa`).
- Composer pill typography follows the host dock scale: 24px tall, 11.5px/16px text, 24×5px minibar. The popover uses a 340px width and an 11 / 11.5 / 12 / 13 / 14px type scale.

---

## Accessibility

<!-- A11y requirements and patterns -->

(To be filled by the team)

---

## Common Mistakes

<!-- Component-related mistakes your team has made -->

- Writing a form reset like `.ca-pill-root button, .ca-pill-root select { color: inherit }`; it overrides pill/link/icon-button colors. Wrap element selectors in `:where(...)`.
- Duplicating tier colors in four selectors instead of reading the shared `--ca-tier-*` tokens, or inventing extra hues (teal/green/orange) that fight the host palette; graphite memory tiers + one blue Work layer is the approved direction.
- Putting metric metadata (e.g. cache request count) at the end of a long sub-line in a narrow 2-column popover; keep the sub-line short (`read / input tokens`) and place the count on the metric label row.
