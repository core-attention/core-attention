# Changelog

All notable changes to Core Attention will be documented in this file.

## [0.5.2] - 2027-01-02

### Checkpoint Compactness, Surface Classification & Long-Turn Resilience
- **Eliminated redundant 32K `<recent-messages>` bloat in DSH checkpoints (`@core-attention/dsh`)**: passes `quoteTokens: 0` by default to `BasicCompactionEngine` (unless explicitly configured by the user via `quoteTokens` or `quoteRatio`), since Core Attention's LOD pyramid already retains the full active working set verbatim outside the compacted span.
- **Fixed P0 checkpoint misclassification (`@core-attention/core`, `@core-attention/runtime`, `@core-attention/dsh`)**: anchored `isOffloadText()` to prefix-match (`text.trimStart().startsWith(OFFLOAD_TAG)`), checked `isCompactCheckpointSourceLike(message.source)` first in `classifyDshSurface()` so compaction checkpoints quoting an offloaded tool preview are always classified as `tier` (never hijacked into `work`), and anchored `LogIndex` offload/recall checks against raw `event.text`.
- **Monotonic-seq guard in pyramid demotion (`@core-attention/core`)**: `planDemote` and `planOverBudgetDemote` now walk contiguous strictly-increasing-seq work runs, structurally preventing invalid backwards spans (`start > end`) even if a host surfaces an out-of-order node.
- **Single-turn cooldown recovery for `turn-rejection-paused` (`@core-attention/runtime`)**: after 2 consecutive non-emergency rejections, pauses for 5 steps (`TURN_REJECTION_COOLDOWN_STEPS`) or ≥16,384 tokens of context growth (`TURN_REJECTION_COOLDOWN_GROWTH_TOKENS`) before resuming evaluation within the same long turn.
- **Ergonomic `op: "replace"` goal inheritance (`@core-attention/core`, `@core-attention/runtime`, `@core-attention/dsh`)**: `update_task_plan` with `op: "replace"` omitting `goal` now inherits the active plan's existing `goal` when a plan already exists.

## [0.5.1] - 2027-01-02

### Hotfix: DSH Tool Schema Activation
- **Fixed `@core-attention/dsh` activation failure (`JsonSchemaError`) on `update_task_plan`**: replaced invalid `{ type: 'union', items: [...] }` nodes in `parameters.chapters.items.properties.subtasks.items` and `parameters.subtasks.items` with `@deepseek-ai/dsh-tools`-compliant `{ oneOf: [...] }`.
- **Added DSH JSON Schema conformance test**: `packages/adapter-dsh/tests/task-plan.test.mjs` now recursively verifies that every `update_task_plan` parameter and output schema node conforms to `@deepseek-ai/dsh-tools`'s `runSchemaCompiler` rules.

## [0.5.0] - 2027-01-02

### LOD-Scoped Incremental Task Plan (Zero Prefix-Cache Cost)
- **Incremental, low-token `update_task_plan` ops (`@core-attention/core`, `@core-attention/runtime`, `@core-attention/dsh`)**: added `op: "init"` (Step-1 parallel goal + initial chapters, auto-activating Ch.1 subtask 1), `op: "advance"` (1-line outcome, ~30 tokens), `op: "add_chapter"` (open-ended phases, optional `activate`), `op: "revise"` (1-based active/upcoming chapter adjustment), and `op: "history"` (on-demand one-line chapter directory). Legacy full replace (`{ goal, chapters }` / `op: "replace"`) remains supported.
- **Unbounded continuous-task support**: the plan now holds up to 128 chapters × 12 subtasks, with string or `{ title, status?, outcome? }` subtask inputs.
- **O(1) tail `[TASK PLAN FOCUS]` view**: every plan call returns a compact LOD block at the conversation tail (archived-chapter counter, recent 1–2 completed chapters with seq ranges, expanded active chapter, next chapter preview) bounded to ≤384 tokens, while the System Prompt protocol section stays byte-for-byte identical (0% KV prefix cache invalidation).
- **Lossless recall of archived chapters**: earlier chapter outcomes remain indexed in the append-only session log and stay recallable via `search_history`; `op: "history"` yields the full `[TASK PLAN HISTORY]` directory on demand without mutating plan state.
- **Anti-double-advance live execution**: `DshSessionLogPort` now preserves `callId` on `tool/call` events and the tool passes `excludeCallId` to `PlanStore`, so an in-flight `update_task_plan` call already appended by the host is applied exactly once.

## [0.4.2] - 2027-01-02

### Recall Gate & Settings Upgrade Polish
- **Fixed Channel-1 recall re-injection on routine ingress offloads (`@core-attention/runtime`)**: `_injectRecallBlock` now keys its per-turn refresh gate on `demotions + merges` only (excluding `offloads`), eliminating duplicate Channel-1 recall blocks during high-volume tool-output streams while still refreshing on new user messages or pyramid transitions.
- **Auto-clear stale `stopLineTokens` on preset upgrade (`@core-attention/dsh`)**: selecting a preset whose cap exceeds a persisted `guards.stopLineTokens` (e.g. legacy `v0.3.0` default `131072` when moving to `long` or `ultra`) automatically resets `guards.stopLineTokens` to `0` (auto-derived from model window) in the Settings UI.

## [0.4.1] - 2027-01-02

### Offload-Before-Prune, Tighter Ingress Offload Defaults & Low-Ceremony Context Protocol
- **Offload-before-prune ordering**: `AttentionOrchestrator.handlePressure` now runs ingress offload (`_scanOffloads`) BEFORE the host's backup `pruneToolResults()`, so oversized tool results (e.g. 18KB–44KB shards) get compact Core Attention previews instead of host-pruned ~2.2K-token blobs. Added an `isOffloadText` idempotency guard and raised the per-step cap to 8 offloads so parallel tool batches all offload in one step.
- **Tighter ingress offload defaults**: `thresholdTokens` 4096 (was 12000), `errorThresholdTokens` 3072 (was 8000), `previewHeadChars` 600 (was 1200), `previewTailChars` 400 (was 600) across `DEFAULT_OFFLOAD_POLICY`, settings, DSH `cordis.patch.yml`, and DSH settings UI defaults — normal source file reads stay verbatim while large tool outputs offload.
- **Low-ceremony context protocol**: `CONTEXT PROTOCOL` now tells the agent to update `update_task_plan` only for long multi-phase tasks and batch at chapter milestones, and to call `update_core_memory` sparingly (immutable constraints/decisions only), reducing wasted output tokens and prompt prefix-cache invalidations.

## [0.4.0] - 2027-01-02

### Sustainable Progressive-Forgetting LOD Pyramid & New KV Presets
- **Default preset switched to `ultra` (245,760 tokens)** with revised 4-tier KV ratios designed for continuous long-running sessions: `tight` 45K (local 32K–64K, 2-tier), `fusion` 90K (128K, 2-tier), `long` 164K (256K, full 3-tier LOD with 16K `LIGHT`), and `ultra` 245K (512K–1M+, full 3-tier LOD with 24K `LIGHT`).
- **Model-window-aware auto-clamping (`resolveEffectiveWindow`)**: automatically clamps `ultra` down to `long` (256K), `fusion` (128K), `tight` (64K), or proportional scaling (`<= 32K`) when running smaller/local models, and dynamically derives `stopLineTokens` when set to `0` (auto).
- **Budget-driven progressive LOD & bounded steady-state `HEAVY`**: `planNextTransition` now merges each tier only when that tier exceeds its own budget (or total window is over cap), with `allowHeavySelfMerge: true` by default so unbounded sessions converge to a bounded steady state while keeping `LIGHT`/`MID` warm.

### Runtime Hardening & P0 Local-Fold Fix
- **Fixed P0 `tryLocalFold` cap/budget mismatch**: computes the shrink budget over `max(shadowedTokens, estimateTokens(text))` first and caps `extractiveFold` to `min(lightLocalCapTokens, budget)`, eliminating unnecessary LLM summary fallbacks near budget boundaries.
- **Per-turn consecutive rejection pause**: pauses non-emergency compaction for the remainder of the turn after 2 consecutive guard/commit rejections (`turn-rejection-paused`), resetting at turn idle while keeping emergency stop-line braking unblocked.
- **DSH 0.4 adapter safety & UI sync**: detects active model `contextWindow`/`maxTokens` via `session.requestContext()` / `ctx.llm.resolveModelInfo()`, safely caps derived `BasicCompactionEngine` headroom/maxTokens on smaller models, exposes `effectivePreset`/`clampedFrom`/`modelContextWindow` in `window_status` and the runtime status pill, and updates settings/i18n.

### Async Background Pre-Embedding & Distilled Hybrid Recall
- **Non-blocking `warm()` background pre-embedding**: `LogIndex.warm(log)` triggered on `observeStep` pre-embeds pending documents in the background sharing the single-flight `activeFlush` lock and circuit breaker.
- **Dual-representation indexing (`distillForEmbedding`)**: BM25 keeps full raw text for 100% exact identifier/hex/path lookup, while the vector leg distills oversized repetitive logs (default `3072` chars) using inverse-template-frequency + prose/diagnostic salience — accelerating local `0.6B` MLX pre-embedding by ~100× while preserving buried semantic notes.
- **BM25 tail-noise floor for RRF**: filters low-SNR partial-prefix BM25 tail noise (`< 25%` of top BM25 score) before RRF fusion so exact ID hits reliably rank #1 alongside cross-lingual semantic queries.

## [0.3.0] - 2027-01-02

### Recall Hygiene & Budget Convergence Fixes
- Fixed Channel-1 recall self-feedback on DSH: injected `compact-checkpoint` / recall messages are marked `injected`, skipped by `_latestUserQuery` and `LogIndex`, and recall hits still present on the active surface are filtered out (no more per-step injection loops or recursive block growth).
- `renderRecallBlock` now truncates an oversized top hit within `maxBlockTokens`; recall blocks are classified as `work/recall` (not permanently unmergeable `LIGHT` tier) so they participate in work budgeting and demotion.
- Added `planOverBudgetDemote` fallback when the window is over cap and normal pyramid planning returns no transition; added a settings warning when `guards.stopLineTokens` sits below the window cap.

### Task-Plan-Aware Semantic Compaction
- Added `update_task_plan` tool and protocol prompt guidance: the agent names the main goal and decomposes it into 1–6 chapters with 1–8 subtasks, marking `active`/`done` and recording a 1–2 line outcome when a subtask completes.
- `PlanStore` reconstructs the latest plan and completed boundaries from the append-only log; under token pressure (Plan A: boundary-aligned on-demand compaction) the orchestrator keeps compaction oldest-first and compacts a completed whole chapter as one labeled unit (or a completed subtask when the chapter is still in progress), preserves the active subtask verbatim unless urgent/over budget, and falls back to legacy compaction when no plan exists.
- Semantic summaries carry `[CHAPTER <title>]` / `[SECTION <title>]` labels plus the recorded outcome; `Transition`/ledger entries record the semantic anchor.

## [0.2.4] - 2027-01-01

### DSH Settings & Status Pill UI Fixes
- Fixed the settings page primary save button rendering as a solid black pill with invisible text: the form reset now uses zero-specificity `:where(...)` selectors so `.ca-btn-primary` foreground resolves to the host `--dsw-alias-label-primary-foreground`; this also restores danger buttons, links, and the popover close/retry/settings-link colors.
- Tightened the runtime status pill to the host composer dock scale (24px tall, 11.5px type, 24×5px minibar) and the popover to a compact 340px layout with an 11 / 11.5 / 12 / 13 / 14px type scale; moved the cache request count to the metric label row so the cache sub-line no longer wraps mid-phrase.
- Updated the tier palette to graphite memory tiers (`HEAVY`/`MID`/`LIGHT`) plus a single vivid blue `Work` layer via shared `--ca-tier-*` tokens (light and `body[data-ds-dark-theme]` dark values), applied consistently to the settings preview bar, legend dots, pill minibar and popover bars.
- Fixed the switch thumb's 1px vertical offset, added `--ca-success-text` to the pill scope, added `CLIENT_CSS` regression tests, and refreshed DSH frontend spec notes.

## [0.2.3] - 2026-12-31

### DSH 0.4 Runtime Compatibility Fixes
- Fixed recall injection on DSH 0.4: plugin-appended `user/message` surface events now pass the required `{ surfaceOp: 'append' }` marker, which DSH 0.4 validates on every surface-eligible append.
- Merge grounding messages are now built with the host `createUserMessage` helper (stable id, `role: 'user'`, `source: { kind: 'user' }`) so DSH 0.4 `compactRegion`/`recentMessages` accept them as proper dialogue messages.
- Added unit coverage for the injected user-message surface intent.

## [0.2.2] - 2026-12-31

### DSH 0.4 Compatibility Fixes
- Fixed the settings page and runtime status pill failing to register in DSH 0.4 (`0.4.0-rc.2`): the client entry read `ctx.configForms` as a property before the service was injected, which Cordis 4 rejects for undeclared services and aborted `apply()`. It now uses the injection-free `ctx.get('configForms')` accessor first with a guarded property fallback.
- Fixed `Cannot read properties of undefined (reading 'kind')` on DSH 0.4 sessions: `classifyDshSurface` now guards `message.source` before calling `isCompactCheckpointSource`, and the synthetic grounding user message now carries `source: { kind: 'user' }` for DSH 0.4 `recentMessages()`.
- Added client bundle apply regression tests covering DSH 0.4's throwing Cordis service proxy and the safe `get('configForms')` path.

## [0.2.1] - 2026-12-31

### Packaging Fix
- Fixed the published `@core-attention/dsh@0.2.0` package missing `dist/client.js` (the workspace root `pnpm build` only ran `tsc -b` and did not invoke the client bundler), which caused the settings page and runtime status pill not to appear after installation.
- Root `pnpm build` now runs the adapter-dsh `build:client` step; `scripts/pack-verify.mjs` now requires a valid `dist/client.js`, the `./client` export, and `dsh.client.platform: "web"` in the packed tarball.

## [0.2.0] - 2026-12-31

### DSH Settings Page & Runtime Status Pill
- **Settings page (`@core-attention/dsh`)**: added optional `dsh.client` web/desktop bundle registering a `plugins.row.config` page (`@core-attention/dsh#core-attention-compaction`) with three tabs — 基础设置 / 召回增强 / 审计与调试 — and simple (default) / advanced modes persisted via `ui.settingsMode`.
- **Settings contents**: four budget preset cards, live window allocation bar, custom-window detection/restore, Embedding templates (oMLX / Ollama / OpenAI-compatible) with draft-based connection testing, daily update channel check (manual confirmation via the DSH plugin page), audit ledger/storage fields, and a debug panel (level/events/privacy-gated content previews/path/rotation/status/tail/clear).
- **Runtime status pill (`@core-attention/dsh`)**: `conversation.composer.dock` pill showing window usage/cap and cache hit rate; portaled popover with tier breakdown, transitions/declined stats, Core Memory preview, session freeze/unfreeze, temporary preset switch, and settings entry.
- **Host APIs**: `/api/core-attention/{status,session-status,session-control,embedding/test,update/check,storage/stats,debug/tail,debug/clear}` with fail-open timeouts and secret redaction; daily low-frequency update checker (24h cache, no automatic install).

### Presets, Settings & Hot Reload
- **Budget profiles (`@core-attention/core`)**: replaced presets with complete profiles — `tight` 45,056 / `fusion` 90,112 (default) / `long` 172,032 / `ultra` 245,760 tokens. Core Memory scales 4/8/16/32K, HEAVY/MID stay bounded, and more budget goes to verbatim Work (32/64/104/160K).
- **Observe mode & overrides**: `observeOnly` is an independent mode (legacy `preset: observe` maps to `fusion` + `observeOnly: true`); explicit window overrides set `windowOverridden`; `cordis.patch.yml` no longer shadows presets with explicit window/observeOnly values.
- **New settings**: `debug.*`, `update.{channel,autoCheck,registry}`, `ui.{showStatusPill,settingsMode}`, environment overrides, volatile config metadata, and config description coverage.
- **Hot reload (`@core-attention/runtime`)**: `AttentionOrchestrator.reconfigure(settings)` applies plan/guards/offload/recall/retriever/ledger/debug changes without rebuilding sessions; impossible changes are returned as `requiresReload` and surfaced in the UI. Added per-session freeze and temporary preset overrides.

### Debug Logging & Retrieval Observability
- **`DebugLog` (`@core-attention/runtime`)**: opt-in, bounded-rotation JSONL sink with `summary`/`verbose` levels, event-category filtering, secret redaction, privacy-gated truncated content previews, and fail-open behavior (zero I/O when disabled).
- **Retriever observer (`@core-attention/retriever-hybrid`)**: optional secret-free `onDebug` callback for embedding batch/query latency, dimensions, and classified errors.

## [0.1.2] - 2026-12-30

### Hybrid Embedding & Recall Pipeline
- **Length-bucketed, padding-aware batching (`@core-attention/retriever-hybrid`)**: sorts pending docs by clipped length and bounds `(chunk.length + 1) × maxDocChars <= maxBatchChars` (defaults: `batchSize = 8`, `maxBatchChars = 24000`, keeping `maxInputChars = 16000` unclipped). Eliminates mixed-length sequence padding blowups on local MLX/PyTorch servers while packing short turns tightly.
- **Single-flight `activeFlush` lock (`@core-attention/retriever-hybrid`)**: concurrent `search()` calls (e.g. parallel `search_history` tool calls in one assistant step) share one in-flight flush instead of stampeding the embedding endpoint.
- **Turn/compaction-gated Channel-1 recall (`@core-attention/runtime`)**: `_injectRecallBlock` refreshes only on a new `user/message` or after a compaction/offload transition, removing per-step synchronous embedding stalls during long tool loops.
- **Cross-lingual salient-outlier `excerpt()` (`@core-attention/runtime`)**: when literal substring matching has zero overlap (e.g. Chinese query hitting an English shard), keeps a 160-char header and surfaces the highest-salience outlier prose/diagnostic passage directly inside `search_history` output.
- **Skip DSH pruned-copy double indexing (`@core-attention/dsh`)**: maps `compaction/prune` replacement `tool/result` copies to `tool/result/pruned` so `LogIndex` embeds each raw tool output once.
- **Env overrides (`@core-attention/dsh`)**: added `CORE_ATTENTION_EMBEDDING_BATCH_SIZE`, `CORE_ATTENTION_EMBEDDING_MAX_BATCH_CHARS`, and `CORE_ATTENTION_EMBEDDING_MAX_INPUT_CHARS`.

### Documentation
- Added standalone Simplified Chinese documentation ([`README.zh-CN.md`](./README.zh-CN.md)) with top-of-page language switchers.

## [0.1.1] - 2026-12-29

- Switched CI publishing to tokenless **npm OIDC Trusted Publishing** (GitHub Actions + Provenance).
- Synced `@core-attention/cli` `--version` output with workspace release versions.

## [0.1.0] - 2026-12-29

Initial public release of the `@core-attention/*` monorepo packages:

### Packages
- **`@core-attention/core`**: Pure progressive-forgetting policy engine (`HEAVY` → `MID` → `LIGHT` → verbatim `work` LOD pyramid), deterministic convergence state machine (`SessionWindow`), hard prefix/tail/reasoning guards, ingress offloading, trust-boundary framing, provider usage/cache normalization, and canonical harness SPI (`SessionLogPort`, `HarnessHostPort`, `Retriever`).
- **`@core-attention/runtime`**: Harness-agnostic `AttentionOrchestrator`, incremental BM25 × salience `LogIndex` (sync & async), `CoreMemoryStore`, rotating `Ledger`/`JsonlStore`, canonical recall/status tools, and `CONTEXT PROTOCOL` prompt builder.
- **`@core-attention/retriever-hybrid`**: Zero-dependency hybrid BM25 + OpenAI-compatible `/v1/embeddings` retriever with Reciprocal Rank Fusion (RRF), lazy batching, circuit breaker, and fail-open degradation to pure BM25.
- **`@core-attention/dsh`**: DeepSeek Harness (`dsh >= 0.3.0-rc.2`) compaction bundle with `cordis.patch.yml` (`sessionScope: all` out-of-the-box), `schemastery` settings schema, DSH-safe single `tool/result` ingress offloading, grounded `MID → HEAVY` merges with raw-log fact anchors, zero-LLM `localFold` extractive folding, reasoning prefix protection, and live `cacheHitRate` reporting.
- **`@core-attention/cli`**: Zero-dependency `core-attention` CLI for inspecting JSONL session ledgers (`inspect`) and replaying window convergence policies offline (`replay`).

### Highlights
- Verified end-to-end on DeepSeek V4.1 Flash (1214) across 128K multi-stage coding (`pilot24`), 318K smoke, and 1.8M ultra-long forensics benchmarks (`core-attention/benchmarks`).
- Licensed under **Apache 2.0-NC** (`LicenseRef-Apache-2.0-NC`).
