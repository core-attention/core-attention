# `@core-attention/cli`

Zero-dependency diagnostic and offline-tuning CLI for [Core Attention](https://github.com/core-attention/core-attention) JSONL session ledgers.

## Install & Run

After building the monorepo (`pnpm build`), run directly from `dist/bin.js` or link the `core-attention` binary:

```bash
pnpm build
node packages/cli/dist/bin.js --help

# or from the package (exposed as `core-attention` bin)
pnpm --filter @core-attention/cli exec core-attention --help
```

## Commands

### `inspect` — summarize a ledger

Reads one or more JSONL ledgers (records are `window`, `transition`, `decision`, and `usage`), groups them by `sessionId` (records without one fall under `unknown`), and prints per-session plus aggregate summaries:

- `window`: sample count, cap, peak/final `total` & `work`, over-budget steps, final `tierTokens`
- `transitions`: `demote`, `merge`, `offload`, total `shadowedTokens`
- `decisions`: `commit` / `decline` / `observe` / `failed` counts and `reason` breakdown
- `cache`: normalized `requests`, `inputTokens`, `outputTokens`, `cacheReadTokens`, `cacheWriteTokens`, `uncachedInputTokens`, and weighted `cacheHitRate` (from `usage` records via `@core-attention/core`'s `summarizeMetrics`, which detects exclusive DSH `totalTokens` shapes)

```bash
core-attention inspect /tmp/core-attention-ledger.jsonl
core-attention inspect ./ledger-*.jsonl --session sess-42
core-attention inspect ./ledger.jsonl --json | jq '.sessions[0].cache.cacheHitRate'
```

Blank lines are ignored and malformed lines are counted and skipped (reported as a warning) instead of crashing the parse.

### `replay` — offline convergence-policy tuning

Extracts each session's ordered `kind === 'window'` `total` trajectory and feeds it through the real `SessionWindow` state machine from `@core-attention/core` (`noteStep()` + `shouldCompact(simulatedTotal, plan)` + `recordTransition(...)`). Whenever the gate opens, it simulates a transition that frees `assumedShrinkRatio` (default `0.4`) of the over-cap excess, so hysteresis (`growthFloorTokens`), cooldown (`minStepsBetweenTransitions`), saturation (`minShrinkRatio`), fruitless attempts, and the per-turn budget are all exercised authentically.

```bash
# default plan
core-attention replay ./ledger.jsonl

# candidate plan: smaller verbatim work budget and tighter growth floor
core-attention replay ./ledger.jsonl --work 8192 --mid 4096 --growth-floor 1000

# tune the hypothetical shrink assumption and filter one session
core-attention replay ./ledger.jsonl --shrink-ratio 0.25 --session sess-42 --json
```

Candidate plan overrides accepted by `replay`:

| Flag | Plan field |
|---|---|
| `--work <n>` | `window.work` |
| `--mid <n>` | `window.mid` |
| `--heavy <n>` | `window.heavy` |
| `--light <n>` | `window.light` |
| `--core <n>` | `window.coreMemory` |
| `--growth-floor <n>` | `growthFloorTokens` |
| `--shrink-ratio <n>` | `assumedShrinkRatio` (replay-only, not a plan field) |

## Library API

```ts
import {
	parseLedgerFile,
	summarizeLedger,
	formatInspectionReport,
	replayLedger,
	formatReplayReport,
	runCli,
} from '@core-attention/cli'

const { records, malformedLines } = parseLedgerFile('/tmp/core-attention-ledger.jsonl')
const inspection = summarizeLedger(records, { sessionId: 'sess-42' })
console.log(formatInspectionReport(inspection))

const replay = replayLedger(records, {
	planOverrides: { window: { work: 8192, mid: 4096 }, growthFloorTokens: 1000 },
	assumedShrinkRatio: 0.4,
})
console.log(formatReplayReport(replay))
```

## Exit Codes

- `0` — success (including `--help`, `-h`, `help`, `--version`, `-v`)
- `1` — missing/unreadable file, invalid flag value, or unknown command

## License

Apache 2.0-NC (`LicenseRef-Apache-2.0-NC`). See [`LICENSE`](./LICENSE).
