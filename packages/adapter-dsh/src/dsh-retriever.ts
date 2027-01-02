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
import type { HybridDebugEvent } from '@core-attention/retriever-hybrid'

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
function parsePositiveIntEnv(env: Record<string, string | undefined>, key: string): number | undefined {
	const raw = env?.[key]
	if (raw === undefined || raw.trim() === '') return undefined
	const parsed = Number(raw)
	return Number.isFinite(parsed) && parsed >= 1 ? Math.floor(parsed) : undefined
}

function parseBooleanEnv(env: Record<string, string | undefined>, key: string): boolean | undefined {
	const raw = env?.[key]
	if (raw === undefined || raw.trim() === '') return undefined
	const normalized = raw.trim().toLowerCase()
	if (normalized === '1' || normalized === 'true' || normalized === 'yes' || normalized === 'on') return true
	if (normalized === '0' || normalized === 'false' || normalized === 'no' || normalized === 'off') return false
	return undefined
}

export function buildRetrieverFactory(
	settings: ResolvedSettings,
	env: Record<string, string | undefined>,
	onWarn?: (message: string) => void,
	onDebug?: (event: HybridDebugEvent) => void,
): ResolvedRetrieverFactory {
	const embedding = settings.recall.embedding
	if (!embedding.enabled) return { retrieverFactory: undefined, mode: 'bm25' }

	const baseURL = typeof embedding.baseURL === 'string' ? embedding.baseURL.trim() : ''
	const model = typeof embedding.model === 'string' ? embedding.model.trim() : ''
	if (baseURL === '' || model === '') {
		onWarn?.('recall.embedding.enabled is true but baseURL or model is empty; falling back to BM25')
		return { retrieverFactory: undefined, mode: 'bm25' }
	}

	const batchSize = parsePositiveIntEnv(env, 'CORE_ATTENTION_EMBEDDING_BATCH_SIZE')
	const maxBatchChars = parsePositiveIntEnv(env, 'CORE_ATTENTION_EMBEDDING_MAX_BATCH_CHARS')
	const maxInputChars = parsePositiveIntEnv(env, 'CORE_ATTENTION_EMBEDDING_MAX_INPUT_CHARS')
	const maxEmbeddingChars = parsePositiveIntEnv(env, 'CORE_ATTENTION_EMBEDDING_MAX_EMBEDDING_CHARS')
	const distill = parseBooleanEnv(env, 'CORE_ATTENTION_EMBEDDING_DISTILL')

	return {
		retrieverFactory: createHybridRetrieverFactory({
			embedding,
			env,
			...(batchSize !== undefined ? { batchSize } : {}),
			...(maxBatchChars !== undefined ? { maxBatchChars } : {}),
			...(maxInputChars !== undefined ? { maxInputChars } : {}),
			...(maxEmbeddingChars !== undefined ? { maxEmbeddingChars } : {}),
			...(distill !== undefined ? { distill } : {}),
			onWarn,
			...(onDebug !== undefined ? { onDebug } : {}),
		}),
		mode: `hybrid(${model})`,
	}
}
