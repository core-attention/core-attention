# `@core-attention/dsh`

Thin DeepSeek Harness (`dsh`) adapter bundle for [Core Attention](https://github.com/core-attention/core-attention).

## Features

- Replaces `compaction-basic` as the single-owner `ctx.compaction` backend via [`cordis.patch.yml`](./cordis.patch.yml).
- Preserves DSH tool-call/result pairing during single-`tool/result` ingress offload (`compaction/prune` + in-place `tool/result` surface replacement).
- Grounds `MID → HEAVY` merges with verbatim fact anchors read from the raw session log.
- Automatically protects signed/encrypted reasoning prefixes (`guards.protectReasoningPrefix: true`).
- Registers `search_history`, `read_history`, `update_core_memory`, and `window_status` (with live `cacheHitRate` reporting) plus the always-on `CONTEXT PROTOCOL` system prompt section.
- Optional hybrid semantic recall via [`@core-attention/retriever-hybrid`](../retriever-hybrid): BM25 + any OpenAI-compatible `/v1/embeddings` endpoint, zero-config BM25 by default.
- Four window budget profiles (`tight` / `fusion` / `long` / `ultra`) with a separate observe-only mode, opt-in debug JSONL logging, session freeze/temporary presets, embedding connectivity probe, and low-frequency update checks — surfaced through `/api/core-attention/*` host routes for the DSH settings UI and runtime status pill.

## Installation

```bash
dsh plugin --profile <your-profile> add @core-attention/dsh
```

For local monorepo development:

```bash
pnpm build
dsh plugin --profile core-attention-dev add ./packages/adapter-dsh
```

## Window Budget Profiles (`preset`)

Presets are complete window budget profiles. `cordis.patch.yml` sets only
`preset: ultra` — do not pin `window.*` or `observeOnly` there, or explicit
values will override the selected profile (the UI then shows "custom window").
Model-window clamping automatically downgrades on smaller local models
(`ultra → fusion` on 128K, `ultra → tight` on 64K) while leaving 1M models unclamped.

| Profile | Total cap | Core Memory | HEAVY | MID | LIGHT | Work | Typical use |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `tight` | 45,056 | 2,048 | 4,096 | 6,144 | 0 | 32,768 | local 64K small windows, earlier compaction |
| `fusion` | 90,112 | 4,096 | 8,192 | 12,288 | 0 | 65,536 | 128K balanced tier |
| `long` | 163,840 | 8,192 | 16,384 | 16,384 | 16,384 | 106,496 | 200K–256K three-tier progressive forgetting |
| `ultra` (default) | 245,760 | 8,192 | 24,576 | 24,576 | 24,576 | 163,840 | 512K–1M+ sustained evolution |

- `observeOnly` is an independent switch: record window/decisions but do not
  compact, offload, or inject recall. Legacy `preset: observe` is still accepted
  and normalized to `ultra` + `observeOnly: true`.
- Precedence stays **explicit config > env > preset > default**. Any explicit
  `window.*` value or `CORE_ATTENTION_{CORE_MEMORY,HEAVY,MID,LIGHT,WORK}` env
  override wins and is reported as `windowOverridden: true`.
- `auto` (model-adaptive window sizing) is intentionally not implemented in v1.

## Hybrid Recall Configuration (`recall.embedding`)

Pure BM25 is the zero-config default (`recall.embedding.enabled: false`). Enable semantic hybrid recall from the DSH settings UI, in your profile's `cordis.patch.yml`, or via `CORE_ATTENTION_EMBEDDING_*` env vars (`ENABLED`, `BASE_URL`, `MODEL`, `API_KEY_ENV`, `API_KEY`, `DIMENSIONS`, `TIMEOUT_MS`, `VECTOR_WEIGHT`, `RRF_K`).

Local keyless embeddings (Ollama / llama.cpp / Lemonade):

```yaml
- id: core-attention-compaction
  config:
    recall:
      embedding:
        enabled: true
        baseURL: http://127.0.0.1:11434/v1
        model: bge-m3
```

Cloud OpenAI-compatible embeddings (prefer `apiKeyEnv`; inline `apiKey` is optional and never logged):

```yaml
- id: core-attention-compaction
  config:
    recall:
      embedding:
        enabled: true
        baseURL: https://api.example.com/v1
        model: text-embedding-3-small
        apiKeyEnv: OPENAI_API_KEY
        # apiKey: ''        # optional inline key; prefer apiKeyEnv
        dimensions: 1024     # 0 = model default
        timeoutMs: 5000
        vectorWeight: 0.6    # relative RRF weight of the vector leg
        rrfK: 60
```

When `enabled: true` but `baseURL` or `model` is empty, the adapter logs a warning and falls back to BM25. Oversized documents are distilled before embedding by default (`CORE_ATTENTION_EMBEDDING_DISTILL`, default `true`; `CORE_ATTENTION_EMBEDDING_MAX_EMBEDDING_CHARS` tunes the per-document character budget); background warm-up is async fire-and-forget and strictly fail-open.

## Debug JSONL Logging (`debug`)

Debug logging is **disabled by default** with zero file I/O. Enable it in
settings or in config:

```yaml
- id: core-attention-compaction
  config:
    debug:
      enabled: true
      level: summary          # summary | verbose
      # events: [window, decision, transition, offload, recall, embedding, tools, errors, config]
      includeContent: false   # opt-in redacted, truncated previews
      maxPreviewChars: 200
      path: ''                # '' = $DSH_HOME/storages/core-attention/debug.jsonl
      maxBytes: 8388608
      rotateKeep: 2
```

- Default path: `$DSH_HOME/storages/core-attention/debug.jsonl`; when
  `DSH_HOME` is unset, `~/.dsh/storages/core-attention/debug.jsonl`. Directory
  permissions are `0700`, file `0600`, with bounded rotation via `JsonlStore`.
- Records are one JSON object per line: `{ v: 1, ts, kind, sessionId?, ... }`
  with kinds `config`, `session`, `window`, `decision`, `transition`, `offload`,
  `recall`, `embedding`, `tool`, `error`.
- `summary` records metadata only (window accounting, decisions, transitions,
  offloads, recall/embedding summaries, errors). `verbose` adds candidate spans,
  guard evaluations, node classifications (no text), hit seq/score, and timing.
- `includeContent: false` never records message text, tool arguments, or tool
  output. When `true`, only a redacted `contentPreview` clipped to
  `maxPreviewChars` is written; API keys, `Authorization`/`Bearer`/`sk-*`/token
  patterns, and configured secret values are scrubbed from every recorded
  string.
- Write failures (permissions, disk, invalid path) silently disable the sink and
  warn once; compaction and model turns are never interrupted.
- Debug logs are independent from the decision `ledger`; setting `ledger.path`
  does not affect the debug path and vice versa.

## Update Channel & Checks (`update`)

```yaml
- id: core-attention-compaction
  config:
    update:
      channel: latest      # latest (stable) | beta
      autoCheck: true      # one low-frequency background check per day (default true)
      registry: ''         # '' = https://registry.npmjs.org
```

- `autoCheck` defaults to `true`: after startup a randomized delay (30s–5min)
  triggers one check, then every ~24h with jitter. Results are cached 24h
  (failures back off briefly) and background checks are silent/fail-open.
- Manual `POST /api/core-attention/update/check` queries the npm registry
  dist-tag for the selected channel, compares versions with a semver-like
  comparator (including prereleases), and returns `releaseUrl` for the GitHub
  release.
- This plugin **never downloads or replaces itself**. When an update is found,
  the UI links to the DSH plugin manager version section where the user
  confirms the native update.
- Set `update.autoCheck: false` to disable background checks completely.

## UI Preferences (`ui`)

```yaml
    ui:
      showStatusPill: true    # show the runtime status pill below the composer
      settingsMode: simple    # simple (default) | advanced
```

## Settings UI (client bundle)

The package ships a browser client half (`./client` -> `dist/client.js`) that registers the row configuration page for `core-attention-compaction` in the DSH Plugins page:

- **Registration**: `plugins.row.config` key `@core-attention/dsh#core-attention-compaction`. `view: 'summary'` returns a one-line description; `view: 'page'` renders the settings page. In DSH 0.4 open the plugin's package page in **Plugins** and click the component row (`core-attention-compaction`) to open this page. The page uses the host-provided `props.form` (`state` + `mutate`) and falls back to the injection-free `ctx.get('configForms')` accessor (`core-attention-compaction` then `@core-attention/dsh`) when `props.form` is absent. If neither is available it degrades to a read-only view built from `/status` effective settings.
- **Layout**: three tabs (`基础设置` / `召回增强` / `审计与调试`) with a top `简单` / `高级` mode toggle persisted via `ui.settingsMode`. Simple mode shows the common fields; advanced mode reveals window numbers, convergence/guards/offload tuning, scope/workspaces, embedding tuning, debug events/content/path/rotation, full ledger/storage rotation, and custom update registry. Switching mode or tab never drops the draft.
- **Editing model**: controls edit a local draft; `保存更改` submits one atomic `form.mutate([...ops], revision)` diff (nested paths like `window.work`), and `还原` discards the draft. Field validation runs client-side; failed saves keep the draft and show field/global errors; successful saves show in-place feedback and any `requiresReload` fields from `/status`.
- **Presets**: four budget cards (`tight` 45K / `fusion` 90K / `long` 160K / `ultra` 245K default) with a live stacked window preview. Switching presets writes `preset` and clears explicit `window.*` overrides; manual window edits show a "custom window" marker and "restore preset values" (`unset`). Legacy `preset: observe` is normalized to `ultra` + `observeOnly` on the next save.
- **Embedding**: oMLX / Ollama / OpenAI-compatible templates fill draft fields; `测试连接` calls `/api/core-attention/embedding/test` with draft values (no save required) and maps classified errors; `apiKey` is a write-only password field with configured/not-configured state (never echoed).
- **Update channel**: current version, channel (`latest` / `beta`), daily auto-check switch (default on), optional custom registry, manual `检查更新` calling `/api/core-attention/update/check`, release link, and `查看更新` delegating to `pluginNavigation.openBundle('@core-attention/dsh')` when available. The plugin never downloads or replaces itself.
- **Audit & debug**: ledger/storage rotation fields; Debug toggle expands the debug panel (`summary`/`verbose`, event chips, `includeContent` + privacy hint, path, rotation), storage stats (`/storage/stats`), recent records (`/debug/tail`), two-step clear (`/debug/clear`), and copy path.
- **i18n**: dictionaries registered under the host locale namespace `core-attention` (zh/en complete).
- **Build**: `scripts/build-client.mjs` bundles `src/client/index.tsx` with esbuild into a lazy-CJS registration (`window.__ModuleLoader__.load({ id: '@core-attention/dsh', factory })`), keeping `react`/`react-dom`/jsx-runtime external. Client-only code lives under `src/client/`; pure modules are also emitted to `dist/client/` for `node:test` coverage. `react`/`react-dom` are optional peer dependencies.

```bash
pnpm --filter @core-attention/dsh typecheck:client
pnpm --filter @core-attention/dsh build
pnpm --filter @core-attention/dsh test
```

## Runtime status pill (client bundle)

The same client bundle registers a runtime status pill in the session composer dock:

- **Registration**: `conversation.composer.dock` list entry id `core-attention-status`, order `10`, locale `core-attention`. It never replaces other dock entries, is guarded against duplicate/HMR registration, and renders nothing without a session id.
- **Compact pill**: mini stacked usage bar plus `54K / 90K · 97.4%` (compact tokens and one-decimal cache hit rate); over-budget shows a warning icon + `超预算`, frozen shows a pause icon + `已暂停`, unavailable shows `— · 不可用`, and loading/failure keep the height stable with a retry control. Full values are available in the tooltip and accessible name. `ui.showStatusPill=false` hides the pill reactively (configForms snapshot, falling back to `/status` ui; default visible).
- **Data lifecycle**: `POST /api/core-attention/session-status` is refreshed on mount/session change, on standard session running/status transitions, on visibility regain, and every 3s only while the popover is open. Requests are aborted on close/unmount/session change, only the latest sequence is accepted, and the last successful data is retained on errors with an inline retry.
- **Popover**: portaled to `document.body` (`role="dialog"`, `aria-labelledby`, focus trap, Esc/close returns focus to the pill, outside click closes), anchored above the pill with viewport flip/shift, 8px margins, resize/scroll repositioning, and narrow (390px) fit. It shows full usage, stacked bar + tier legend (`Core Memory` from `system`, `HEAVY`, `MID`, `LIGHT`, `Work`, and unknown kinds under `其他`), cache read/input/request details, a compact clamped-preset hint when `clampedFrom` is set, session transition and declined statistics (aggregate + main reason), a read-only height-limited Core Memory preview, and footer version.
- **Controls**: `暂停压缩 / 恢复压缩` calls `/session-control` `freeze` / `unfreeze` with optimistic UI + rollback and inline error; the temporary preset select (`跟随全局` / `tight` / `fusion` / `long` / `ultra`) calls `set-preset` / `clear-preset` for the current session only; `打开 Core Attention 设置` delegates to `pluginNavigation.openBundle('@core-attention/dsh')` and is hidden when unavailable. Validation errors and session-not-found are mapped to localized inline messages.
- **Styling**: all colors come from host `--dsw-*` tokens (including light/dark tier grays and the single business accent), with reduced-motion support. `src/client/pill/pill-model.ts` stays pure and is emitted to `dist/client/pill/` for `node:test` coverage alongside the host API wrappers.

## Hot Reload, Session Control & Host API

The plugin registers exact POST Fetch routes under `/api/core-attention/*`
through `ctx.connection.fetch.register` (skipped with a warning when the host
connection service is unavailable):

- `/status` — version, secret-free effective settings summary, warnings,
  resolved ledger/debug paths, UI preferences, and `requiresReload`.
- `/session-status` — live window snapshot (`total/cap/overBudget/tiers/
  transitions/declined/saturated/cache`), freeze/temporary-preset state,
  `effectivePreset` / `clampedFrom` / `modelContextWindow`, and truncated Core
  Memory preview.
- `/session-control` — session-level `freeze` / `unfreeze` / `set-preset` /
  `clear-preset`. Freeze pauses regular pressure compaction (no compaction,
  offload, or recall injection) while `context-overflow` keeps the base
  overflow fallback so a session cannot crash; state lives in host memory and
  clears on restart/session disposal. A temporary preset overrides only that
  session's window plan and never touches persisted config.
- `/embedding/test` — proxies a draft `{baseURL, model, apiKey?, apiKeyEnv?,
  dimensions?, timeoutMs?}` probe to `{baseURL}/embeddings` with
  `input: ['ping']` (≤10s timeout) and returns `{ latencyMs, dimension, model }`
  or a classified error (`invalid-url`, `invalid-request`, `timeout`,
  `connection-failed`, `unauthorized`, `model-not-found`, `http-error`,
  `malformed-response`). Secrets never appear in responses or errors.
- `/update/check` — channel/registry update check (see above).
- `/storage/stats` — ledger/debug file existence, byte size, line count
  (small files), and rotation configuration without creating files.
- `/debug/tail` — last 1–200 lines (default 50) read from the tail of the file.
- `/debug/clear` — idempotently truncates the current debug log.

All routes use the envelope `{ ok: true, value }` /
`{ ok: false, error: { code, message } }`, apply timeouts, and fail open.

### Hot reload

The engine listens for `loader/volatile-update` (and
`settings/document-updated`) and also re-checks the live volatile config on
`/status`. Changed settings are re-resolved and applied via
`AttentionOrchestrator.reconfigure` without rebuilding the plugin:

- Hot-applied immediately: preset/window plan, guards, offload, recall/embedding
  (retriever factory is rebuilt and old retrievers are disposed), ledger
  (store rebuilt, memory stats preserved), `debug.*`, `update.*`, `ui.*`,
  `sessionScope`, `disabledWorkspaces`, `observeOnly`, `auto`, `localFold`, and
  per-session plans. Existing session statistics are retained.
- Fields captured by the parent `BasicCompactionEngine` at construction
  (`maxTokens`, `headroomTokens`, `thresholdRatio`, `retainRatio`,
  `retainTokens`, `summarizationProvider`, `summarizationModel`,
  `compactionRetries`, `maxOverflowRetries`, `modelPolicies`, legacy
  `searchTopK`) and `recall.enabled` (tool registration) are reported in
  `requiresReload` from `/status` after a change — the UI must show that a full
  plugin reload is required instead of implying the change took effect.
- A failed reload keeps the previous settings active (fail-open) and records a
  warning.

### Environment variables

All existing `CORE_ATTENTION_*` variables keep working. New optional variables:

- `CORE_ATTENTION_DEBUG`, `CORE_ATTENTION_DEBUG_LEVEL`,
  `CORE_ATTENTION_DEBUG_PATH`, `CORE_ATTENTION_DEBUG_INCLUDE_CONTENT`,
  `CORE_ATTENTION_DEBUG_MAX_BYTES`, `CORE_ATTENTION_DEBUG_ROTATE_KEEP`
- `CORE_ATTENTION_UPDATE_CHANNEL`, `CORE_ATTENTION_UPDATE_AUTO_CHECK`
- `CORE_ATTENTION_UI_SHOW_STATUS_PILL`, `CORE_ATTENTION_UI_SETTINGS_MODE`

### Security boundaries

- No React/DOM or browser dependency in `@core-attention/core` /
  `@core-attention/runtime`; all network probes/version queries run on the Host
  with bounded timeouts.
- API keys are write-only from the UI, never returned by `/status`,
  `/embedding/test`, debug records, logs, or warnings.
- Debug content previews are opt-in, truncated, and redacted.

## License

Apache 2.0-NC (`LicenseRef-Apache-2.0-NC`). See [`LICENSE`](./LICENSE).
