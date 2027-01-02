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

## Recall Hygiene & Plan-Aware Orchestration (Core Attention)

- Injected host checkpoints (`compact-checkpoint`) and recall blocks are not user input: `CanonicalEvent.injected` must be set by the adapter; `_latestUserQuery` must skip `injected` events and recall-block text; `LogIndex` must not index injected/recall events.
- `_injectRecallBlock`: fetch with over-fetch (`injectTopK * 4`), drop hits whose `seq` is still on the current surface, slice to `injectTopK`, compute signature from the filtered hits, and skip injection when no eligible hits remain. Never inject from the previous recall block itself.
- `PlanStore` reconstructs state only from append-only `tool/call` events named `update_task_plan`: no external storage; malformed/invalid updates are ignored fail-open; latest valid plan wins; a completion observed at seq `N` yields `endSeq = N - 1`; reverting a done subtask removes its boundary; chapter boundaries appear only when every subtask is done; `activeStartSeq` marks the earliest active subtask start.
- `handlePressure` order after `shouldCompact` allows: semantic transition first (`planSemanticTransition`) -> legacy `planNextTransition` (restricted by `maxEndSeq = activeStartSeq - 1` when a plan exists and neither emergency nor over cap) -> `planOverBudgetDemote` when `accounted > cap` -> decline. Plan/semantic failures and guard rejections fail open to the legacy path; completion events never trigger compaction by themselves (Plan A: boundary-aligned on-demand).
- Semantic anchors (`{kind, chapterIndex, subtaskIndex?, title, outcome?}`) must flow through `Transition` -> `SpanCommitRequest` -> ledger/summarizer; `tryLocalFold` may prepend a semantic label but must keep `tagTier` output parseable by `tierOfText`.
- Add regression tests for both the DSH-shaped injected-message loop and the full semantic/legacy/over-budget fallback matrix; no external runtime dependencies.
