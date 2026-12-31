# Core Attention Architecture

Core Attention separates **attention-budget policy**, **harness-free orchestration/storage**, and **thin harness adapters** into strictly layered packages inside the `core-attention` monorepo.

## Package Layering & Dependency Rule

Dependency direction is **inward only**:

```text
@core-attention/dsh ──┐
@core-attention/pi  ──┼──▶ @core-attention/runtime ──▶ @core-attention/core
conformance (tests) ──┘
@core-attention/dsh ──▶ @core-attention/retriever-hybrid ──▶ @core-attention/core
```

| Layer | Package | Responsibility | Allowed Dependencies |
|---|---|---|---|
| **Layer 1: Pure Policy & SPI** | `@core-attention/core` | Pyramid budgeting & LSM transitions, `SessionWindow` convergence state machine, hard guards, ingress offload policy, Channel-1 recall block rendering/signature, deterministic `extractiveFold`, trust boundary framing & SHA-256 digests, usage metrics normalization, settings resolution (`explicit > env > preset > default`), CJK-aware token estimation & Okapi BM25, plus canonical SPI types (`CanonicalEvent`, `SessionLogPort`, `HarnessHostPort`, `Retriever`). | Zero runtime deps (`node:crypto` only). No I/O, no harness SDKs. |
| **Layer 2: Runtime & Orchestration** | `@core-attention/runtime` | Harness-agnostic `AttentionOrchestrator` (the full 14-step pressure compaction, offload, recall injection, guard, and audit loop, per-session freeze/temporary preset, hot `reconfigure`), `LogIndex` (incremental BM25 × salience over `SessionLogPort` with pluggable `Retriever`), `CoreMemoryStore`, bounded rotating `Ledger` & `JsonlStore`, opt-in `DebugLog` (redacted JSONL debug sink), canonical tool executors (`search_history`, `read_history`, `update_core_memory`, `window_status`), and the `CONTEXT PROTOCOL` system prompt composer. | `@core-attention/core`, Node built-ins (`node:fs`, `node:path`, `node:os`, `node:crypto`). Zero harness SDKs. |
| **Layer 2.5: Optional Retrievers** | `@core-attention/retriever-hybrid` | Zero-dependency hybrid `Retriever`: fuses the built-in Okapi BM25 index with any OpenAI-compatible `/v1/embeddings` server (Ollama, llama.cpp, vLLM, Lemonade, hosted APIs) via Reciprocal Rank Fusion, with lazy batching, circuit-breaker cooldown, secret-safe diagnostics, optional debug observer, and strict fail-open degradation to pure BM25. | `@core-attention/core`, Node built-ins (`fetch`). Zero harness SDKs. |
| **Layer 3: Thin Harness Adapters** | `@core-attention/dsh` (and future `@core-attention/pi`, `@core-attention/sdk`) | Translates host lifecycle hooks, session log/surface views, compaction commits, tool registration, and prompt sections into `SessionLogPort` / `HarnessHostPort`; optionally wires `@core-attention/retriever-hybrid` from `recall.embedding` settings; exposes `/api/core-attention/*` host routes (status, session status/control, embedding probe, update check, storage stats, debug tail/clear), volatile config unwrapping/hot reload, and session registry. | `@core-attention/core`, `@core-attention/runtime`, `@core-attention/retriever-hybrid`, and host harness APIs via `peerDependencies`. |
| **Verification** | `packages/conformance` (private) | Harness-agnostic conformance suite that validates invariants (idempotent convergence, layout ordering, fail-closed guards, offload idempotency, recall signature gating, trust framing, decision audit) against any `HarnessHostPort` implementation. | Workspace packages. |

## Core SPI Contracts (`@core-attention/core`)

To onboard a new harness (DeepSeek Harness, Pi, or a custom agent loop), an adapter only needs to implement two small ports:

1. **`SessionLogPort`** (read-only view of the append-only verbatim session log):
   - `id`: stable session identifier
   - `length`: current monotonic event count (`seq` frontier)
   - `eventAt(seq)`: returns a `CanonicalEvent | null` (`seq`, `kind`, `text`, `name?`, `arguments?`, `isError?`, `callId?`)
2. **`HarnessHostPort`** (lifecycle and surface operations for one session):
   - `sessionId`, `origin`, `cwd`, `log: SessionLogPort`
   - `classifySurface()`: returns ordered `ClassifiedNode[]` priced by the host's token meter
   - `isBalancedBefore(seq)` / `isBalancedAfter(seq)`: tool-call pairing boundaries
   - `injectRecallBlock(text)`: persistent-but-replaceable Channel-1 recall write
   - `pruneToolResults()`: optional cheap pre-compaction pruner
   - `commitSpan(request)`: replaces `[start, end]` on the surface with a summary or offload preview
   - `warn(message, error?)`: non-fatal host diagnostic logging

## Invariants

1. **Forgetting is a downgrade, never destruction.** All verbatim events remain in the host's append-only session log; recall tools and core memory derive directly from the log with no drifting second write path.
2. **Oldest-first rewrites preserve prefix caches.** Layout stays `[system + core memory] [HEAVY...] [MID...] [LIGHT...] [work verbatim...]`.
3. **Convergence idempotency.** Repeated pressure triggers on an unchanged window always decline (`no-growth`) instead of spinning.
4. **Fail-closed safety.** Classification, guard, or commit errors decline without mutating the surface and anchor the growth floor (`fruitless`) so failing spans are never retried in a tight loop.
5. **Explicit trust boundary.** Recalled/archived excerpts are framed as untrusted data (`TRUST_RULE`, `frameUntrusted`, SHA-256 `contentHashLine`).
6. **Optional hybrid recall, pure BM25 by default.** `@core-attention/retriever-hybrid` is wired in only when `recall.embedding.enabled` is true with a `baseURL` + `model`; any embedding failure degrades cleanly to BM25, and API keys are never logged or echoed into diagnostics. See [`packages/retriever-hybrid`](../packages/retriever-hybrid/README.md).
7. **Opt-in debug logging, fail-open and redacted.** `DebugLog` performs zero file I/O while disabled, writes bounded rotating JSONL under the DSH storage home when enabled, records metadata by default (`includeContent` opt-in gives only redacted/truncated previews), and disables itself after a write error without affecting model turns. Presets (`tight`/`fusion`/`long`/`ultra`) are complete window profiles with `observeOnly` as a separate switch; legacy `preset: observe` normalizes to `fusion` + `observeOnly`.
