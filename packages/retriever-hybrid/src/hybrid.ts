/**
 * Hybrid BM25 + embedding retriever with Reciprocal Rank Fusion, lazy batch
 * embedding, circuit-breaker cooldown, and strict fail-open degradation.
 *
 * @module @core-attention/retriever-hybrid/hybrid
 */

import { BM25Index, resolveEmbeddingApiKey } from '@core-attention/core'
import type { ResolvedEmbeddingSettings, Retriever, RetrieverFactory, RetrieverMatch } from '@core-attention/core'

import { DEFAULT_MAX_INPUT_CHARS, DEFAULT_TIMEOUT_MS, OpenAIEmbeddingClient } from './client.js'

/** Default relative weight of the vector leg. */
export const DEFAULT_VECTOR_WEIGHT = 0.6
/** Default RRF smoothing constant. */
export const DEFAULT_RRF_K = 60
const DEFAULT_BATCH_SIZE = 8
const DEFAULT_MAX_BATCH_CHARS = 24000
const DEFAULT_MAX_CONSECUTIVE_FAILURES = 2
const DEFAULT_COOLDOWN_MS = 30000

/** Cosine similarity of two L2-normalized vectors; 0 on length mismatch. */
export function dotProduct(a: Float32Array, b: Float32Array): number {
	if (a.length !== b.length || a.length === 0) return 0
	let sum = 0
	for (let i = 0; i < a.length; i += 1) sum += a[i] * b[i]
	return sum
}

export interface ReciprocalRankFusionOptions {
	bm25Ranks: readonly string[]
	vectorRanks: readonly string[]
	vectorWeight?: number
	rrfK?: number
}

function clampUnit(value: number, fallback: number): number {
	if (typeof value !== 'number' || !Number.isFinite(value)) return fallback
	return Math.min(1, Math.max(0, value))
}

/**
 * Reciprocal Rank Fusion over 1-indexed BM25 and vector rank lists.
 * `score = bm25Weight / (rrfK + bm25Rank) + vectorWeight / (rrfK + vecRank)`.
 */
export function fuseReciprocalRank(options: ReciprocalRankFusionOptions): RetrieverMatch[] {
	const vectorWeight = clampUnit(options.vectorWeight ?? DEFAULT_VECTOR_WEIGHT, DEFAULT_VECTOR_WEIGHT)
	const bm25Weight = 1 - vectorWeight
	const rrfK =
		typeof options.rrfK === 'number' && Number.isFinite(options.rrfK) && options.rrfK >= 0
			? options.rrfK
			: DEFAULT_RRF_K

	const bm25Rank = new Map<string, number>()
	for (let i = 0; i < options.bm25Ranks.length; i += 1) {
		const id = options.bm25Ranks[i]
		if (!bm25Rank.has(id)) bm25Rank.set(id, i + 1)
	}
	const vectorRank = new Map<string, number>()
	for (let i = 0; i < options.vectorRanks.length; i += 1) {
		const id = options.vectorRanks[i]
		if (!vectorRank.has(id)) vectorRank.set(id, i + 1)
	}

	const ids = new Set<string>([...bm25Rank.keys(), ...vectorRank.keys()])
	const matches: RetrieverMatch[] = []
	for (const id of ids) {
		const b = bm25Rank.get(id)
		const v = vectorRank.get(id)
		const score =
			(b !== undefined ? bm25Weight / (rrfK + b) : 0) + (v !== undefined ? vectorWeight / (rrfK + v) : 0)
		if (score > 0) matches.push({ id, score })
	}
	// Deterministic tie-break on id for stable rankings.
	matches.sort((a, b) => b.score - a.score || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
	return matches
}

export type HybridEmbeddingSettings = Pick<
	ResolvedEmbeddingSettings,
	'baseURL' | 'model' | 'apiKey' | 'apiKeyEnv' | 'dimensions' | 'timeoutMs' | 'vectorWeight' | 'rrfK'
> &
	Partial<ResolvedEmbeddingSettings>

export interface HybridEmbeddingClient {
	embed(inputs: readonly string[], signal?: AbortSignal): Promise<Float32Array[]>
}

/** Secret-free embedding request summary emitted to an optional debug observer. */
export interface HybridDebugEvent {
	kind: 'embedding'
	phase: 'batch' | 'query'
	inputs: number
	dimensions: number
	latencyMs: number
	ok: boolean
	errorCode?: string
	error?: string
}

export interface HybridRetrieverOptions {
	/** Resolved embedding settings from `@core-attention/core`. */
	embedding: HybridEmbeddingSettings
	/** Environment map used to resolve `apiKeyEnv`. Defaults to an empty map. */
	env?: Record<string, string | undefined>
	/** Documents per embedding batch. Defaults to 8. */
	batchSize?: number
	/** Soft character budget per embedding HTTP batch (always sends at least 1 doc). Defaults to 24000. */
	maxBatchChars?: number
	/** Consecutive failures before the circuit breaker opens. Defaults to 2. */
	maxConsecutiveFailures?: number
	/** Circuit-breaker cooldown window in milliseconds. Defaults to 30000. */
	cooldownMs?: number
	/** Per-input character clip sent to the embedding server. Defaults to 16000. */
	maxInputChars?: number
	/** Injectable embedding client (bypasses HTTP construction). */
	client?: HybridEmbeddingClient
	/** Injectable clock for deterministic cooldown behavior. Defaults to `Date.now`. */
	now?: () => number
	/** Sanitized warning sink (never receives the API key). */
	onWarn?: (message: string) => void
	/** Optional secret-free debug observer for embedding batch/query events. */
	onDebug?: (event: HybridDebugEvent) => void
}

function positiveInt(value: number | undefined, fallback: number): number {
	return typeof value === 'number' && Number.isFinite(value) && value >= 1 ? Math.floor(value) : fallback
}

function embeddingErrorCode(error: unknown): string {
	const message = error instanceof Error ? error.message : String(error)
	const lower = message.toLowerCase()
	if (lower.includes('timed out') || lower.includes('timeout') || lower.includes('aborted')) return 'timeout'
	if (lower.includes('401') || lower.includes('403') || lower.includes('unauthorized') || lower.includes('forbidden')) {
		return 'unauthorized'
	}
	if (lower.includes('404') || lower.includes('not found') || lower.includes('model')) return 'model-not-found'
	if (
		lower.includes('not valid json') ||
		lower.includes('missing data') ||
		lower.includes('count mismatch') ||
		lower.includes('invalid or empty vector') ||
		lower.includes('inconsistent dimensions')
	) {
		return 'malformed-response'
	}
	if (lower.includes('http ')) return 'http-error'
	if (lower.includes('failed') || lower.includes('fetch') || lower.includes('econn')) return 'connection-failed'
	return 'error'
}

const MAX_DEBUG_ERROR_CHARS = 160

/**
 * Hybrid retriever fusing Okapi BM25 with an OpenAI-compatible embedding
 * client through RRF. Always fails open to pure BM25 results.
 */
export class HybridRetriever implements Retriever {
	private readonly bm25 = new BM25Index()
	private readonly pending = new Map<string, string>()
	private readonly vectors = new Map<string, Float32Array>()
	private readonly abortController = new AbortController()
	private readonly client: HybridEmbeddingClient | undefined
	private readonly batchSize: number
	private readonly maxBatchChars: number
	private readonly maxInputChars: number
	private readonly maxConsecutiveFailures: number
	private readonly cooldownMs: number
	private readonly vectorWeight: number
	private readonly rrfK: number
	private readonly now: () => number
	private readonly onWarn: ((message: string) => void) | undefined
	private readonly onDebug: ((event: HybridDebugEvent) => void) | undefined
	private readonly apiKey: string
	private consecutiveFailures = 0
	private cooldownUntil = 0
	private activeFlush: Promise<void> | null = null

	constructor(options: HybridRetrieverOptions) {
		const embedding = options.embedding ?? { baseURL: '', model: '' }
		this.batchSize = positiveInt(options.batchSize, DEFAULT_BATCH_SIZE)
		this.maxInputChars = positiveInt(options.maxInputChars, DEFAULT_MAX_INPUT_CHARS)
		this.maxBatchChars = positiveInt(options.maxBatchChars, DEFAULT_MAX_BATCH_CHARS)
		this.maxConsecutiveFailures = positiveInt(options.maxConsecutiveFailures, DEFAULT_MAX_CONSECUTIVE_FAILURES)
		this.cooldownMs =
			typeof options.cooldownMs === 'number' && Number.isFinite(options.cooldownMs) && options.cooldownMs >= 0
				? options.cooldownMs
				: DEFAULT_COOLDOWN_MS
		this.vectorWeight = clampUnit(embedding.vectorWeight ?? DEFAULT_VECTOR_WEIGHT, DEFAULT_VECTOR_WEIGHT)
		this.rrfK =
			typeof embedding.rrfK === 'number' && Number.isFinite(embedding.rrfK) && embedding.rrfK > 0
				? embedding.rrfK
				: DEFAULT_RRF_K
		this.now = options.now ?? Date.now
		this.onWarn = options.onWarn
		this.onDebug = options.onDebug

		const apiKey = resolveEmbeddingApiKey(
			{ apiKey: embedding.apiKey ?? '', apiKeyEnv: embedding.apiKeyEnv ?? '' },
			options.env ?? {},
		)
		this.apiKey = apiKey

		if (options.client !== undefined) {
			this.client = options.client
		} else {
			const baseURL = typeof embedding.baseURL === 'string' ? embedding.baseURL.trim() : ''
			const model = typeof embedding.model === 'string' ? embedding.model.trim() : ''
			const timeoutMs =
				typeof embedding.timeoutMs === 'number' && Number.isFinite(embedding.timeoutMs) && embedding.timeoutMs > 0
					? embedding.timeoutMs
					: DEFAULT_TIMEOUT_MS
			try {
				this.client =
					baseURL !== '' && model !== ''
						? new OpenAIEmbeddingClient({
								baseURL,
								model,
								apiKey,
								dimensions: embedding.dimensions,
								timeoutMs,
								maxInputChars: this.maxInputChars,
							})
						: undefined
			} catch {
				this.client = undefined
			}
		}
	}

	/** Index a document. BM25 is updated immediately; embedding is queued lazily. */
	add(id: string, text: string): void {
		this.bm25.add(id, text)
		this.pending.set(id, text)
		this.vectors.delete(id)
	}

	/** Current number of documents awaiting embedding. */
	get pendingCount(): number {
		return this.pending.size
	}

	/** Current number of cached document vectors. */
	get vectorCount(): number {
		return this.vectors.size
	}

	private bm25Fallback(query: string, topK: number): RetrieverMatch[] {
		const limit = Number.isFinite(topK) ? Math.max(0, Math.floor(topK)) : 0
		return [...this.bm25.search(query).entries()]
			.sort((a, b) => b[1] - a[1])
			.slice(0, limit)
			.map(([id, score]) => ({ id, score }))
	}

	private safeWarn(message: string): void {
		if (this.onWarn === undefined) return
		const sanitized =
			this.apiKey !== '' ? message.split(this.apiKey).join('[redacted]').replace(/Bearer\s+\S+/gi, 'Bearer [redacted]') : message
		try {
			this.onWarn(sanitized)
		} catch {
			// Warning sinks must never affect retrieval.
		}
	}

	private sanitizeDebugText(text: string): string {
		let out = this.apiKey !== '' ? text.split(this.apiKey).join('[REDACTED]') : text
		out = out.replace(/Bearer\s+\S+/gi, 'Bearer [REDACTED]')
		out = out.replace(/\bsk-[A-Za-z0-9_-]{8,}\b/g, '[REDACTED]')
		out = out.replace(
			/((?:api[_-]?key|authorization|token|secret|password)"?\s*[:=]\s*)("[^"]*"|'[^']*'|[^\s,;}]+)/gi,
			(_match, prefix: string) => `${prefix}[REDACTED]`,
		)
		return out.length > MAX_DEBUG_ERROR_CHARS ? `${out.slice(0, MAX_DEBUG_ERROR_CHARS)}…` : out
	}

	private emitDebug(event: HybridDebugEvent): void {
		if (typeof this.onDebug !== 'function') return
		try {
			this.onDebug(event)
		} catch {
			// Debug observers must never affect retrieval.
		}
	}

	private recordFailure(error: unknown): void {
		this.consecutiveFailures += 1
		if (this.consecutiveFailures >= this.maxConsecutiveFailures) {
			this.cooldownUntil = this.now() + this.cooldownMs
		}
		const reason = error instanceof Error ? error.message : String(error)
		this.safeWarn(`hybrid retriever embedding failed; falling back to BM25: ${reason}`)
	}

	private async drainPendingOnce(signal: AbortSignal): Promise<void> {
		if (this.pending.size === 0 || this.client === undefined) return
		// Sort by clipped length so short chat turns pack tightly together while
		// long tool outputs never incur sequence-padding blowup from mixed batches.
		const entries = [...this.pending.entries()].sort(
			(a, b) => Math.min(a[1].length, this.maxInputChars) - Math.min(b[1].length, this.maxInputChars),
		)
		let offset = 0
		while (offset < entries.length) {
			const chunk: Array<[string, string]> = []
			let maxDocChars = 0
			while (offset < entries.length && chunk.length < this.batchSize) {
				const entry = entries[offset]
				const docChars = Math.min(entry[1].length, this.maxInputChars)
				const nextMax = Math.max(maxDocChars, docChars)
				const paddedChars = (chunk.length + 1) * nextMax
				if (chunk.length > 0 && paddedChars > this.maxBatchChars) break
				chunk.push(entry)
				maxDocChars = nextMax
				offset += 1
			}
			const texts = chunk.map(([, text]) => text)
			const startedAt = Date.now()
			let vectors: Float32Array[]
			try {
				vectors = await this.client.embed(texts, signal)
			} catch (error) {
				const reason = error instanceof Error ? error.message : String(error)
				this.emitDebug({
					kind: 'embedding',
					phase: 'batch',
					inputs: texts.length,
					dimensions: 0,
					latencyMs: Math.max(0, Date.now() - startedAt),
					ok: false,
					errorCode: embeddingErrorCode(error),
					error: this.sanitizeDebugText(reason),
				})
				throw error
			}
			if (vectors.length !== chunk.length) {
				const message = `embedding batch size mismatch: expected ${chunk.length}, got ${vectors.length}`
				this.emitDebug({
					kind: 'embedding',
					phase: 'batch',
					inputs: texts.length,
					dimensions: 0,
					latencyMs: Math.max(0, Date.now() - startedAt),
					ok: false,
					errorCode: 'malformed-response',
					error: this.sanitizeDebugText(message),
				})
				throw new Error(message)
			}
			this.emitDebug({
				kind: 'embedding',
				phase: 'batch',
				inputs: texts.length,
				dimensions: vectors[0]?.length ?? 0,
				latencyMs: Math.max(0, Date.now() - startedAt),
				ok: true,
			})
			for (let i = 0; i < chunk.length; i += 1) {
				const [id, originalText] = chunk[i]
				// Skip overwrites: only clear and store when the text is unchanged.
				if (this.pending.get(id) !== originalText) continue
				this.pending.delete(id)
				this.vectors.set(id, vectors[i])
			}
		}
	}

	/**
	 * Single-flight flush: concurrent `search()` calls (e.g. parallel tool calls
	 * in one assistant turn) share the active flush instead of stampeding the
	 * embedding server with duplicate batches of the same pending documents.
	 */
	private async flushPending(signal: AbortSignal): Promise<void> {
		while (this.pending.size > 0 && this.client !== undefined) {
			if (this.activeFlush !== null) {
				await this.activeFlush
				continue
			}
			const run = this.drainPendingOnce(signal)
			this.activeFlush = run
			try {
				await run
			} finally {
				if (this.activeFlush === run) this.activeFlush = null
			}
		}
	}

	async search(query: string, topK = 8): Promise<RetrieverMatch[]> {
		const limit = Number.isFinite(topK) ? Math.max(0, Math.floor(topK)) : 0
		const bm25Map = this.bm25.search(query)
		const bm25Ranks = [...bm25Map.entries()].sort((a, b) => b[1] - a[1]).map(([id]) => id)

		if (this.abortController.signal.aborted) return this.bm25Fallback(query, limit)
		if (this.client === undefined || this.now() < this.cooldownUntil) {
			return this.bm25Fallback(query, limit)
		}

		try {
			await this.flushPending(this.abortController.signal)
			const queryStartedAt = Date.now()
			let queryVector: Float32Array | undefined
			try {
				;[queryVector] = await this.client.embed([query], this.abortController.signal)
			} catch (error) {
				const reason = error instanceof Error ? error.message : String(error)
				this.emitDebug({
					kind: 'embedding',
					phase: 'query',
					inputs: 1,
					dimensions: 0,
					latencyMs: Math.max(0, Date.now() - queryStartedAt),
					ok: false,
					errorCode: embeddingErrorCode(error),
					error: this.sanitizeDebugText(reason),
				})
				throw error
			}
			this.emitDebug({
				kind: 'embedding',
				phase: 'query',
				inputs: 1,
				dimensions: queryVector?.length ?? 0,
				latencyMs: Math.max(0, Date.now() - queryStartedAt),
				ok: true,
			})
			if (queryVector === undefined) throw new Error('embedding client returned no query vector')

			const scored: RetrieverMatch[] = []
			for (const [id, docVector] of this.vectors) {
				const similarity = dotProduct(queryVector, docVector)
				if (similarity > 0) scored.push({ id, score: similarity })
			}
			scored.sort((a, b) => b.score - a.score)
			const vectorRanks = scored.map((entry) => entry.id)

			this.consecutiveFailures = 0
			return fuseReciprocalRank({
				bm25Ranks,
				vectorRanks,
				vectorWeight: this.vectorWeight,
				rrfK: this.rrfK,
			}).slice(0, limit)
		} catch (error) {
			this.recordFailure(error)
			return this.bm25Fallback(query, limit)
		}
	}

	/** Abort in-flight work and release cached state. */
	dispose(): void {
		this.abortController.abort()
		this.pending.clear()
		this.vectors.clear()
	}
}

/** Return a factory producing one isolated {@link HybridRetriever} per session. */
export function createHybridRetrieverFactory(options: HybridRetrieverOptions): RetrieverFactory {
	return () => new HybridRetriever(options)
}
