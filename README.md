# Core Attention

Progressive-forgetting attention budget management for AI agent harnesses.

Core Attention treats an agent's context window as a **workbench, not an archive**:

- **Bounded LOD pyramid in the window** (`HEAVY` → `MID` → `LIGHT` → verbatim `work`) with oldest-first LSM merges to preserve provider prefix caches.
- **Lossless verbatim archive in the session log** — forgetting is a downgrade, never destruction, backed by BM25 × salience recall (`search_history` / `read_history`) and signature-gated Channel-1 auto-injection.
- **Deterministic convergence & safety guards** — hysteresis growth floor, saturation/fruitless gates, per-turn budgets, hard prefix/tail guards, ingress tool-output offloading, and trust-boundary framing.

## Monorepo Architecture

Dependency direction is strictly inward:

```text
packages/adapter-dsh (@core-attention/dsh)  ──┐
packages/adapter-pi  (@core-attention/pi)   ──┼──▶ packages/runtime (@core-attention/runtime) ──▶ packages/core (@core-attention/core)
packages/conformance (private test suite)   ──┘
```

| Package | Role | External Runtime Deps |
|---|---|---|
| [`packages/core`](./packages/core) | Pure policy engine, convergence state machine, guards, offload, trust boundary, metrics, settings, and canonical SPI types (`SessionLogPort`, `HarnessHostPort`, `Retriever`) | None (`node:crypto` only) |
| [`packages/runtime`](./packages/runtime) | Harness-agnostic `AttentionOrchestrator`, incremental `LogIndex` (BM25 × salience), `CoreMemoryStore`, rotating `Ledger`/`JsonlStore`, canonical tool executors, and context protocol prompt | `@core-attention/core` |
| [`packages/adapter-dsh`](./packages/adapter-dsh) | Thin DeepSeek Harness (`dsh`) compaction bundle (`@core-attention/dsh`), `cordis.patch.yml`, `schemastery` config schema, tools/prompt bindings | `@core-attention/core`, `@core-attention/runtime` (`@deepseek-ai/*` via `peerDependencies`) |
| [`packages/conformance`](./packages/conformance) | Shared harness-independent conformance test suite verifying convergence, layout, offload, recall, guards, and audit invariants | Workspace packages (private) |

## Quick Start

```bash
pnpm install
pnpm build
pnpm test
```

## Testing with DeepSeek Harness (`dsh`)

Install the local `@core-attention/dsh` bundle into an isolated test profile:

```bash
dsh core-attention-dev --from-default-profile headless --dump-config >/dev/null
dsh plugin --profile core-attention-dev add ./packages/adapter-dsh
dsh --profile core-attention-dev --dump-config
```

To run a tight-window verification session against your own model provider, copy [`scripts/dsh-stress.example.patch.yml`](./scripts/dsh-stress.example.patch.yml) to a gitignored `*.local.patch.yml` file, fill in your provider/model, and run:

```bash
CORE_ATTENTION_LEDGER_PATH=/tmp/core-attention-ledger.jsonl \
dsh --profile core-attention-dev \
  --patch ./scripts/dsh-stress.local.patch.yml \
  --approval-policy never \
  "Inspect window_status, update_core_memory, and search_history."
```

See [`docs/architecture.md`](./docs/architecture.md) for layering rules, SPI contracts, and extension guidelines.

## License

Licensed under the **Apache 2.0-NC License** (`LicenseRef-Apache-2.0-NC`, based on [try-works/apachenc](https://github.com/try-works/apachenc)). See [`LICENSE`](./LICENSE) for full terms.
