# `@core-attention/core`

Pure, zero-dependency progressive-forgetting policy engine and canonical SPI contracts for [Core Attention](https://github.com/core-attention/core-attention).

## What's Inside

- **Canonical SPI (`protocol.ts`)**: `CanonicalEvent`, `SessionLogPort`, `HarnessHostPort`, `Retriever`, `WindowSnapshot`.
- **LOD Pyramid Policy (`pyramid.ts`)**: window budgeting, oldest-first demotion, LSM sibling merging (`allowHeavySelfMerge: false` by default).
- **Convergence State Machine (`session-window.ts`)**: growth-floor hysteresis, saturation/fruitless gates, cooldown, per-turn budgets.
- **Safety Guards (`guards.ts`)**: prefix protection, verbatim tail retention, emergency stop line, and encrypted/signed reasoning prefix protection (`reasoning-protected`).
- **Ingress Offload & Folding (`offload.ts`, `extractive.ts`)**: deterministic tool-output previews, log-shape extractive folding, and verbatim fact-anchor extraction (`extractFactAnchors`).
- **Recall, Trust & Metrics (`text.ts`, `recall-block.ts`, `trust.ts`, `metrics.ts`, `settings.ts`)**: CJK-aware token estimation & Okapi BM25, Channel-1 signature-gated recall rendering, untrusted-data framing + SHA-256 provenance digests, cross-provider usage/cache normalization, and `CORE_ATTENTION_*` settings resolution.

## License

Apache 2.0-NC (`LicenseRef-Apache-2.0-NC`). See [`LICENSE`](./LICENSE).
