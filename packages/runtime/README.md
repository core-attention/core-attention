# `@core-attention/runtime`

Harness-agnostic orchestration and state adapters for [Core Attention](https://github.com/core-attention/core-attention).

## What's Inside

- **`AttentionOrchestrator`**: full 14-step pressure compaction, ingress offload (exempting recall tools), Channel-1 recall injection, guard enforcement, incremental provider `usage` / `cacheReadTokens` harvesting, and raw-log merge fact-anchor extraction.
- **`LogIndex`**: incremental per-session BM25 × salience index over `SessionLogPort` (with pluggable `RetrieverFactory` and automatic filtering of offload previews and recall-tool echo traffic).
- **`CoreMemoryStore`**: append-only log-derived sticky core memory.
- **`Ledger` & `JsonlStore`**: bounded rotating JSONL audit store (`0700` dirs / `0600` files) recording `window`, `transition`, `decision`, and `usage` events.
- **`protocolText`**: always-on `CONTEXT PROTOCOL` system prompt composer.

## License

Apache 2.0-NC (`LicenseRef-Apache-2.0-NC`). See [`LICENSE`](./LICENSE).
