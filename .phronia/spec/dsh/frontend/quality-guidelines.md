# Quality Guidelines

> Code quality standards for frontend development.

---

## Overview

<!--
Document your project's quality standards here.

Questions to answer:
- What patterns are forbidden?
- What linting rules do you enforce?
- What are your testing requirements?
- What code review standards apply?
-->

(To be filled by the team)

---

## Forbidden Patterns

<!-- Patterns that should never be used and why -->

- High-specificity element + class CSS resets (e.g. `.ca-root button { color: inherit }`) that override later component class colors; use `:where(...)` for zero specificity.
- Hardcoded all-purpose theme colors for UI chrome; use host `--dsw-*` tokens. Only the tier data palette (`--ca-tier-*`) is a fixed, approved color set with explicit dark overrides.

---

## Required Patterns

<!-- Patterns that must always be used -->

- Add a regression assertion in `packages/adapter-dsh/tests/styles.test.mjs` whenever `CLIENT_CSS` structure changes (form reset specificity, tier tokens/consumers, mount attributes).
- Keep DSH 0.4 compatibility assumptions visible: dark theme selector is `body[data-ds-dark-theme]`; button foreground token is `--dsw-alias-label-primary-foreground`; host CSS tokens are resolved in `app.asar`.

---

## Testing Requirements

<!-- What level of testing is expected -->

- Pure client CSS/structure assertions live in `packages/adapter-dsh/tests/styles.test.mjs` and run under `pnpm --filter @core-attention/dsh test` (requires prior build because tests import `dist/client/*`).
- Visual changes require a light + dark check (desktop and narrow width) using the built `CLIENT_CSS`; screenshots and harness live under the task's `prototype/` directory.

---

## Code Review Checklist

<!-- What reviewers should check -->

(To be filled by the team)
