# Changelog

All notable changes to Core Attention will be documented in this file.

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
