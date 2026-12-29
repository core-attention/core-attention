/**
 * Zero-dependency OpenAI-compatible `/v1/embeddings` client.
 *
 * Uses only Node.js 20+ built-ins (`fetch`, `AbortSignal`). Secrets are never
 * echoed into thrown errors or diagnostics.
 *
 * @module @core-attention/retriever-hybrid/client
 */

/** Default request timeout in milliseconds. */
export const DEFAULT_TIMEOUT_MS = 5000
/** Default per-input character clip. */
export const DEFAULT_MAX_INPUT_CHARS = 16000

export interface EmbeddingClientOptions {
	/** Base URL of the OpenAI-compatible server, e.g. `http://127.0.0.1:11434/v1`. */
	baseURL: string
	/** Embedding model name. */
	model: string
	/** Bearer token. Omitted from headers when empty/missing (keyless local servers). */
	apiKey?: string
	/** Optional output dimensions; only sent when a finite integer > 0. */
	dimensions?: number
	/** Per-request timeout in milliseconds. Defaults to 5000. */
	timeoutMs?: number
	/** Clip individual inputs to at most this many characters. Defaults to 16000. */
	maxInputChars?: number
	/** Injectable fetch implementation for tests. */
	fetchImpl?: typeof fetch
}

interface EmbeddedItem {
	index?: number
	embedding: number[]
}

const MAX_DETAIL_CHARS = 160

/**
 * Normalize an embedding base URL: trims, strips trailing slashes, and appends
 * `/embeddings` unless the URL already ends with it.
 */
export function normalizeEmbeddingsUrl(baseURL: string): string {
	if (typeof baseURL !== 'string') throw new Error('embedding baseURL is required')
	const trimmed = baseURL.trim()
	if (trimmed === '') throw new Error('embedding baseURL is required')
	const stripped = trimmed.replace(/\/+$/, '')
	if (stripped.endsWith('/embeddings')) return stripped
	return `${stripped}/embeddings`
}

/** L2-normalize a vector into a Float32Array. */
function normalizeVector(values: number[]): Float32Array {
	const out = new Float32Array(values.length)
	let sum = 0
	for (let i = 0; i < values.length; i += 1) {
		const v = values[i]
		out[i] = v
		sum += v * v
	}
	const norm = Math.sqrt(sum)
	if (norm > 0) {
		for (let i = 0; i < out.length; i += 1) out[i] = out[i] / norm
	}
	return out
}

function isFiniteNumberArray(value: unknown): value is number[] {
	if (!Array.isArray(value) || value.length === 0) return false
	for (const entry of value) {
		if (typeof entry !== 'number' || !Number.isFinite(entry)) return false
	}
	return true
}

/** Build a short, single-line detail string from an arbitrary error body. */
function shortDetail(text: string): string {
	const collapsed = text.replace(/\s+/g, ' ').trim()
	return collapsed.length > MAX_DETAIL_CHARS ? `${collapsed.slice(0, MAX_DETAIL_CHARS)}...` : collapsed
}

/** Remove any secret from a message before it can surface anywhere. */
function redact(message: string, secret: string): string {
	let out = message
	if (secret !== '') out = out.split(secret).join('[redacted]')
	out = out.replace(/Bearer\s+\S+/gi, 'Bearer [redacted]')
	return out
}

export class OpenAIEmbeddingClient {
	private readonly url: string
	private readonly model: string
	private readonly apiKey: string
	private readonly dimensions: number | undefined
	private readonly timeoutMs: number
	private readonly maxInputChars: number
	private readonly fetchImpl: typeof fetch | undefined

	constructor(options: EmbeddingClientOptions) {
		this.url = normalizeEmbeddingsUrl(options.baseURL)
		this.model = typeof options.model === 'string' ? options.model.trim() : ''
		this.apiKey = typeof options.apiKey === 'string' ? options.apiKey.trim() : ''
		this.dimensions =
			typeof options.dimensions === 'number' &&
			Number.isFinite(options.dimensions) &&
			Number.isInteger(options.dimensions) &&
			options.dimensions > 0
				? options.dimensions
				: undefined
		this.timeoutMs =
			typeof options.timeoutMs === 'number' && Number.isFinite(options.timeoutMs) && options.timeoutMs > 0
				? options.timeoutMs
				: DEFAULT_TIMEOUT_MS
		this.maxInputChars =
			typeof options.maxInputChars === 'number' &&
			Number.isFinite(options.maxInputChars) &&
			options.maxInputChars > 0
				? Math.floor(options.maxInputChars)
				: DEFAULT_MAX_INPUT_CHARS
		this.fetchImpl = options.fetchImpl
	}

	/** Error factory guaranteeing the API key never leaks into the message. */
	private fail(message: string): Error {
		return new Error(redact(message, this.apiKey))
	}

	/** Embed a batch of inputs, returning L2-normalized Float32 vectors in input order. */
	async embed(inputs: readonly string[], signal?: AbortSignal): Promise<Float32Array[]> {
		const count = inputs.length
		if (count === 0) return []

		const clipped = inputs.map((text) => {
			const str = typeof text === 'string' ? text : String(text ?? '')
			return str.length > this.maxInputChars ? str.slice(0, this.maxInputChars) : str
		})

		const headers: Record<string, string> = { 'content-type': 'application/json' }
		if (this.apiKey !== '') headers.authorization = `Bearer ${this.apiKey}`

		const body: Record<string, unknown> = { model: this.model, input: clipped }
		if (this.dimensions !== undefined) body.dimensions = this.dimensions

		const timeoutSignal = AbortSignal.timeout(this.timeoutMs)
		const combined = signal !== undefined ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal

		const doFetch = this.fetchImpl ?? fetch
		let response: Response
		try {
			response = await doFetch(this.url, {
				method: 'POST',
				headers,
				body: JSON.stringify(body),
				signal: combined,
			})
		} catch (error) {
			if (timeoutSignal.aborted) {
				throw this.fail(`embedding request timed out after ${this.timeoutMs}ms`)
			}
			const reason = error instanceof Error ? error.message : String(error)
			throw this.fail(`embedding request failed: ${reason}`)
		}

		let rawText: string
		try {
			rawText = await response.text()
		} catch (error) {
			if (timeoutSignal.aborted) {
				throw this.fail(`embedding request timed out after ${this.timeoutMs}ms`)
			}
			const reason = error instanceof Error ? error.message : String(error)
			throw this.fail(`embedding response read failed: ${reason}`)
		}

		if (!response.ok) {
			throw this.fail(`embedding request failed with HTTP ${response.status}: ${shortDetail(rawText)}`)
		}

		let payload: unknown
		try {
			payload = JSON.parse(rawText)
		} catch {
			throw this.fail(`embedding response was not valid JSON (HTTP ${response.status})`)
		}

		const data = (payload as { data?: unknown } | null)?.data
		if (!Array.isArray(data)) {
			throw this.fail('embedding response missing data array')
		}
		if (data.length !== count) {
			throw this.fail(`embedding response count mismatch: expected ${count}, got ${data.length}`)
		}

		const ordered = data
			.map((entry, position) => ({ entry: entry as EmbeddedItem, position }))
			.sort((a, b) => {
				const ai = typeof a.entry?.index === 'number' ? a.entry.index : a.position
				const bi = typeof b.entry?.index === 'number' ? b.entry.index : b.position
				return ai - bi
			})

		const vectors: Float32Array[] = []
		for (const { entry } of ordered) {
			const embedding = entry?.embedding
			if (!isFiniteNumberArray(embedding)) {
				throw this.fail('embedding response contained an invalid or empty vector')
			}
			vectors.push(normalizeVector(embedding))
		}

		const firstLen = vectors[0].length
		for (const vec of vectors) {
			if (vec.length !== firstLen) {
				throw this.fail('embedding response vectors had inconsistent dimensions')
			}
		}

		return vectors
	}
}
