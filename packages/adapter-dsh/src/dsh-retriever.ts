/**
 * Harness-free retriever assembly: turns resolved settings into either the
 * zero-config BM25 default or a hybrid BM25 + OpenAI-compatible embedding
 * retriever factory.
 *
 * Intentionally free of `@deepseek-ai/*` imports so it can be unit-tested
 * with plain `node --test` and reused by future harness adapters.
 *
 * @module @core-attention/dsh/dsh-retriever
 */

import type { ResolvedSettings, RetrieverFactory } from '@core-attention/core'
import { createHybridRetrieverFactory } from '@core-attention/retriever-hybrid'

export interface ResolvedRetrieverFactory {
	retrieverFactory?: RetrieverFactory
	mode: string
}

/**
 * Build the per-session retriever factory from resolved settings.
 *
 * - `recall.embedding.enabled === false` → pure BM25 (zero-config default).
 * - enabled with empty `baseURL` or `model` → warns and falls back to BM25.
 * - enabled with both set → hybrid BM25 + `/v1/embeddings` via RRF.
 *
 * Never echoes `apiKey` or resolved secrets; `mode` only includes the model name.
 */
export function buildRetrieverFactory(
	settings: ResolvedSettings,
	env: Record<string, string | undefined>,
	onWarn?: (message: string) => void,
): ResolvedRetrieverFactory {
	const embedding = settings.recall.embedding
	if (!embedding.enabled) return { retrieverFactory: undefined, mode: 'bm25' }

	const baseURL = typeof embedding.baseURL === 'string' ? embedding.baseURL.trim() : ''
	const model = typeof embedding.model === 'string' ? embedding.model.trim() : ''
	if (baseURL === '' || model === '') {
		onWarn?.('recall.embedding.enabled is true but baseURL or model is empty; falling back to BM25')
		return { retrieverFactory: undefined, mode: 'bm25' }
	}

	return {
		retrieverFactory: createHybridRetrieverFactory({
			embedding,
			env,
			onWarn,
		}),
		mode: `hybrid(${model})`,
	}
}
