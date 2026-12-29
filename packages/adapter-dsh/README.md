# `@core-attention/dsh`

Thin DeepSeek Harness (`dsh`) adapter bundle for [Core Attention](https://github.com/core-attention/core-attention).

## Features

- Replaces `compaction-basic` as the single-owner `ctx.compaction` backend via [`cordis.patch.yml`](./cordis.patch.yml).
- Preserves DSH tool-call/result pairing during single-`tool/result` ingress offload (`compaction/prune` + in-place `tool/result` surface replacement).
- Grounds `MID → HEAVY` merges with verbatim fact anchors read from the raw session log.
- Automatically protects signed/encrypted reasoning prefixes (`guards.protectReasoningPrefix: true`).
- Registers `search_history`, `read_history`, `update_core_memory`, and `window_status` (with live `cacheHitRate` reporting) plus the always-on `CONTEXT PROTOCOL` system prompt section.

## Installation

```bash
dsh plugin --profile <your-profile> add @core-attention/dsh
```

For local monorepo development:

```bash
pnpm build
dsh plugin --profile core-attention-dev add ./packages/adapter-dsh
```

## License

Apache 2.0-NC (`LicenseRef-Apache-2.0-NC`). See [`LICENSE`](./LICENSE).
