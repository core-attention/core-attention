# Spec Delta — 12-31-dsh-settings-backend

No edits were made under `.phronia/spec/**`; this file records the project-doc updates
and stable conventions introduced by this task for later spec consolidation.

## Updated project documentation (already applied outside `.phronia/spec/`)

- `docs/architecture.md`
  - Runtime layer now also owns `DebugLog` (opt-in redacted JSONL sink, bounded rotation),
    per-session freeze/temporary preset state, and hot `AttentionOrchestrator.reconfigure`.
  - Layer 2.5 retriever documents optional secret-free `onDebug` embedding observer.
  - Layer 3 adapter documents `/api/core-attention/*` host routes, volatile config unwrapping,
    session registry, and reload-required reporting.
  - Added invariant 7 for opt-in/fail-open/redacted debug logging and the four budget presets.
- `packages/adapter-dsh/README.md` — documented presets/caps, `observeOnly` legacy mapping,
  `windowOverridden`, debug config/path/rotation/redaction, update channel/autoCheck/cache,
  hot reload + `requiresReload`, `/api/core-attention/*` route contract, session freeze
  semantics (`context-overflow` fallback preserved), env vars, and security boundaries.
- `packages/adapter-dsh/locale/{en,zh}.json` — refreshed plugin description.

## Conventions future tasks should follow

- Settings precedence remains `explicit config > env > preset > default`. Legacy
  `preset: observe` resolves to profile `fusion` with `observeOnly: true`; any explicit
  window override marks `windowOverridden: true`.
- `DebugLog` records `{ v: 1, ts, kind, sessionId? }`; event categories are
  `window/decision/transition/offload/recall/embedding/tools/errors/config` (plus optional
  `session`; session lifecycle is also enabled under `config` for backward compatibility).
- Host routes use the envelope `{ ok: true, value }` / `{ ok: false, error: { code, message } }`,
  fail open, use bounded timeouts, and never echo API keys.
- `orchestrator.reconfigure(settings, { retrieverFactory?, retrieverMode? })` returns
  `{ requiresReload }`; adapter-level `requiresReloadFields()` reports parent-engine
  constructor keys and `recall.enabled` changes. All other resolved settings are hot-applied.

## Verification

- `pnpm --filter @core-attention/core build && pnpm --filter @core-attention/core test`
- `pnpm --filter @core-attention/runtime build && pnpm --filter @core-attention/runtime test`
- `pnpm --filter @core-attention/retriever-hybrid build && pnpm --filter @core-attention/retriever-hybrid test`
- `pnpm --filter @core-attention/dsh build && pnpm --filter @core-attention/dsh test`
- `pnpm check`
