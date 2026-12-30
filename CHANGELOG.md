# Changelog

All notable changes to Core Attention will be documented in this file.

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
