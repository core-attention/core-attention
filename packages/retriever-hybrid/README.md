# @core-attention/retriever-hybrid

Zero-dependency hybrid retriever for Core Attention: fuses the built-in Okapi **BM25** index with any OpenAI-compatible **`/v1/embeddings`** server (Ollama, llama.cpp, vLLM, Lemonade, hosted APIs) via Reciprocal Rank Fusion.

- **Dual-representation indexing** — BM25 indexes the full raw document text (exact identifiers, hex codes, and paths stay searchable anywhere); the vector leg embeds a distilled view (`distillForEmbedding(text, maxEmbeddingChars)`, default 3072 chars) that keeps headers, tail, and rare diagnostic/prose lines so oversized outputs embed fast and with higher signal-to-noise. Short docs (`<= maxEmbeddingChars`) are embedded verbatim.
- **Background pre-embedding (`warm()`)** — implements `Retriever.warm?()`. The runtime calls `warm()` fire-and-forget after each observed step; it shares the same single-flight flush as `search()` (no duplicate batch requests), respects the circuit-breaker cooldown and `dispose()`, records failures, and never rejects.
- **Lazy batching** — documents added with `add()` are embedded on the next `warm()` or `search()` in batches (default 8), never one request per event.
- **Fail-open** — any embedding failure (network, timeout, 401/500, invalid JSON) degrades cleanly to pure BM25 results.
- **Circuit breaker** — after `maxConsecutiveFailures` (default 2) consecutive failures, embedding requests are skipped for `cooldownMs` (default 30000) and then probed again automatically.
- **Secret hygiene** — API keys are never included in errors or `onWarn` messages; keyless local servers receive no `authorization` header.

## Usage

```ts
import { createHybridRetrieverFactory, HybridRetriever } from '@core-attention/retriever-hybrid'

const factory = createHybridRetrieverFactory({
	embedding: {
		baseURL: 'http://127.0.0.1:11434/v1',
		model: 'nomic-embed-text',
	},
	batchSize: 16,
	maxEmbeddingChars: 3072, // default; clamped to <= maxInputChars
	distill: true, // default; set false to embed raw text
	onWarn: (message) => console.warn(message),
})

const retriever = factory()
retriever.add('e1', 'latency limit 850ms')
void retriever.warm() // optional background pre-embedding (fire-and-forget safe)
const matches = await retriever.search('timeout policy', 8)
```

## Options

- `maxEmbeddingChars?: number` — distilled per-document character budget for the embedding leg. Defaults to `3072`; clamped to `<= maxInputChars`.
- `distill?: boolean` — when `true` (default), oversized documents are distilled with `distillForEmbedding()` before embedding. BM25 always indexes full raw text.
- `maxInputChars?: number` — per-input clip sent to the embedding server. Defaults to `16000`; kept for backward compatibility and to allow larger `maxEmbeddingChars`.

## API

- `normalizeEmbeddingsUrl(baseURL)` — trims, strips trailing slashes, appends `/embeddings`.
- `OpenAIEmbeddingClient` — `/v1/embeddings` client with timeout, input clipping, and L2 normalization.
- `dotProduct(a, b)` — cosine similarity for unit vectors (`0` on length mismatch).
- `fuseReciprocalRank({ bm25Ranks, vectorRanks, vectorWeight?, rrfK? })` — RRF fusion.
- `HybridRetriever` — implements the `Retriever` SPI from `@core-attention/core`, including `warm(): Promise<void>`.
  - `warm()` — drains the pending queue in the background (returns immediately if disposed, no client, nothing pending, or during circuit-breaker cooldown). Never rejects.
- `createHybridRetrieverFactory(options)` — returns a `RetrieverFactory`.

## License

SEE LICENSE IN LICENSE.
