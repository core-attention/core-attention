# @core-attention/retriever-hybrid

Zero-dependency hybrid retriever for Core Attention: fuses the built-in Okapi **BM25** index with any OpenAI-compatible **`/v1/embeddings`** server (Ollama, llama.cpp, vLLM, Lemonade, hosted APIs) via Reciprocal Rank Fusion.

- **Lazy batching** — documents added with `add()` are embedded on the next `search()` in batches (default 16), never one request per event.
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
	onWarn: (message) => console.warn(message),
})

const retriever = factory()
retriever.add('e1', 'latency limit 850ms')
const matches = await retriever.search('timeout policy', 8)
```

## API

- `normalizeEmbeddingsUrl(baseURL)` — trims, strips trailing slashes, appends `/embeddings`.
- `OpenAIEmbeddingClient` — `/v1/embeddings` client with timeout, input clipping, and L2 normalization.
- `dotProduct(a, b)` — cosine similarity for unit vectors (`0` on length mismatch).
- `fuseReciprocalRank({ bm25Ranks, vectorRanks, vectorWeight?, rrfK? })` — RRF fusion.
- `HybridRetriever` — implements the `Retriever` SPI from `@core-attention/core`.
- `createHybridRetrieverFactory(options)` — returns a `RetrieverFactory`.

## License

SEE LICENSE IN LICENSE.
