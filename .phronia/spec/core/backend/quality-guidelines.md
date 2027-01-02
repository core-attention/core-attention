# Quality Guidelines

> Code quality standards for backend development.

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

(To be filled by the team)

---

## Required Patterns

<!-- Patterns that must always be used -->

(To be filled by the team)

---

## Testing Requirements

<!-- What level of testing is expected -->

(To be filled by the team)

---

## Code Review Checklist

<!-- What reviewers should check -->

(To be filled by the team)

---

## Task-Plan & Compaction Invariants (Core Attention)

- `TaskPlan` is untrusted input: validate in `packages/core/src/plan.ts` (`validateTaskPlan`) before use. Limits: goal <= 200 chars, 1-6 chapters, 1-8 subtasks per chapter, title <= 80 chars, outcome <= 200 chars, at most one `active` subtask, serialized estimate <= 1024 tokens. `renderPlanBlock` must stay bounded (~512 tokens) and drop outcome detail before clipping lines.
- `planSemanticTransition(nodes, plan, units, balancedBefore, balancedAfter, activeStartSeq)` is pure and must enforce:
  - select only completed semantic units, **oldest-first** (`endSeq` then `startSeq`);
  - unit granularity is the maximal completed semantic unit: a fully done chapter supersedes its section units (do not emit both);
  - skip spans containing any non-`work` node (`tier`/`system`) to prevent summary-of-summary;
  - skip units with `endSeq >= activeStartSeq` (protect the active section);
  - require `balancedBefore(firstSeq)` / `balancedAfter(lastSeq)` and token sum >= `minViableShadowTokens`;
  - destination tier follows `planDemote`: `LIGHT` when `plan.light > 0`, otherwise `MID`.
- `planOverBudgetDemote` is the convergence fallback when `accounted > cap` and normal transition planning returns null; it demotes the oldest balanced work span >= `minViableShadowTokens`.
- `renderRecallBlock` must bound every hit including the top hit to `maxBlockTokens` (truncate with marker, never unbounded nesting); `isRecallBlockText` identifies the opening marker for adapters/runtime.
- Core stays pure: no I/O, no harness imports, no new runtime dependencies.
