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

## DSH Adapter Conventions (Core Attention)

- `DshSessionLogPort.eventAt` must mark `injected: true` for compact-checkpoint sources (`source.kind === 'compact-checkpoint'`, structural check kept harness-free) and recall-block text, while preserving `kind`/`text` compatibility.
- `classifyDshSurface` classifies recall blocks as `kind: 'work', tier: null, type: 'recall'` so they participate in work budgeting/demotion; genuine compacted summaries keep the `tierOfText(text) ?? 'LIGHT'` path. Keep the classifier in the host-free `dsh-log-port` module (re-exported by `dsh-port`) so offline tests avoid `@deepseek-ai/*` peers.
- `update_task_plan` is registered unconditionally in the plugin composition root (independent of the recall toggle); tool input is validated through `validateTaskPlan`, persisted as the session `tool/call` event, and state is reconstructed by runtime `PlanStore` (never held as adapter-only memory). Failed validation must not mutate the previous plan.
- Summarization: when a transition carries `semantic`, append a grounding message with chapter/section title, outcome, and fact-preservation instruction; prefix summary bodies (localFold and LLM paths) with `[CHAPTER <title>]` or `[SECTION <title>]` without breaking the tier tag contract.
- Do not import host peers into `dsh-log-port.ts`; keep `tsc -b` strict and preserve DSH 0.3/0.4 compatibility.
