# Spec Delta
## Target files
- .phronia/spec/dsh/frontend/component-guidelines.md
- .phronia/spec/dsh/frontend/quality-guidelines.md
## Intended changes
- component-guidelines.md: document that injected client CSS resets for form elements must use zero-specificity `:where(...)` selectors; document the unified `--ca-tier-*` tier palette (graphite memory tiers + blue Work, light values plus `body[data-ds-dark-theme]` overrides) shared by settings preview, legend, pill minibar and popover.
- quality-guidelines.md: note to add a regression assertion when changing CLIENT_CSS structure (form reset specificity, tier tokens) in `packages/adapter-dsh/tests/styles.test.mjs`.
## Rationale
- A plain `.ca-root button { font: inherit; color: inherit; }` reset (0,1,1) silently overrode `.ca-btn-primary` / `.ca-link-btn` / `.ca-pop-link` colors (0,1,0), making the primary save button black-on-black in DSH 0.4.
- DSH 0.4 hosts expose `--dsw-alias-button-primary-fill` and `--dsw-alias-label-primary-foreground` and dark theme via `body[data-ds-dark-theme]`; tier colors are now centralized instead of duplicated in four component selectors.
- Pill/popover typography follows the host composer dock scale (pill 24px tall / 11.5px; popover base 12px with 11/11.5/12/13/14px steps) and the cache metric keeps request count on the label row to avoid awkward wrapping.
## Verification
- `pnpm --filter @core-attention/dsh build`, `pnpm --filter @core-attention/dsh run typecheck:client`, `pnpm --filter @core-attention/dsh test` (61 tests incl. styles regression).
- Task-local harness `prototype/verify.html` injecting the built `CLIENT_CSS` screenshotted light/dark at 1280x900 and 390x844 (no overflow, save button visible, palette consistent).
