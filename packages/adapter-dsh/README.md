# `@core-attention/dsh`

Thin DeepSeek Harness (`dsh`) adapter bundle for [Core Attention](https://github.com/core-attention/core-attention).

## Features

- Replaces `compaction-basic` as the single-owner `ctx.compaction` backend via [`cordis.patch.yml`](./cordis.patch.yml).
- Preserves DSH tool-call/result pairing during single-`tool/result` ingress offload (`compaction/prune` + in-place `tool/result` surface replacement).
- Grounds `MID → HEAVY` merges with verbatim fact anchors read from the raw session log.
- Automatically protects signed/encrypted reasoning prefixes (`guards.protectReasoningPrefix: true`).
- Registers `search_history`, `read_history`, `update_core_memory`, and `window_status` (with live `cacheHitRate` reporting) plus the always-on `CONTEXT PROTOCOL` system prompt section.
- Optional hybrid semantic recall via [`@core-attention/retriever-hybrid`](../retriever-hybrid): BM25 + any OpenAI-compatible `/v1/embeddings` endpoint, zero-config BM25 by default.

## Installation

```bash
dsh plugin --profile <your-profile> add @core-attention/dsh
```

For local monorepo development:

```bash
pnpm build
dsh plugin --profile core-attention-dev add ./packages/adapter-dsh
```

## Hybrid Recall Configuration (`recall.embedding`)

Pure BM25 is the zero-config default (`recall.embedding.enabled: false` in `cordis.patch.yml`). Enable semantic hybrid recall from the DSH settings UI, in your profile's `cordis.patch.yml`, or via `CORE_ATTENTION_EMBEDDING_*` env vars (`ENABLED`, `BASE_URL`, `MODEL`, `API_KEY_ENV`, `API_KEY`, `DIMENSIONS`, `TIMEOUT_MS`, `VECTOR_WEIGHT`, `RRF_K`).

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

When `enabled: true` but `baseURL` or `model` is empty, the adapter logs a warning and falls back to BM25.

## License

Apache 2.0-NC (`LicenseRef-Apache-2.0-NC`). See [`LICENSE`](./LICENSE).
