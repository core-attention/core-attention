/**
 * Harness-free embedding connectivity probe used by the `/embedding/test` host
 * route. Sends one lightweight `/embeddings` request (`input: ['ping']`) and
 * classifies errors while never echoing the API key.
 *
 * @module @core-attention/dsh/embedding-probe
 */

import { resolveEmbeddingApiKey } from '@core-attention/core'
import type { ResolvedEmbeddingSettings } from '@core-attention/core'
import { normalizeEmbeddingsUrl } from '@core-attention/retriever-hybrid'
import { redactSecrets } from '@core-attention/runtime'

export interface EmbeddingProbeDraft {
	baseURL?: unknown
	model?: unknown
	apiKey?: unknown
	apiKeyEnv?: unknown
	dimensions?: unknown
	timeoutMs?: unknown
}

export interface EmbeddingProbeFailure {
	ok: false
	error: { code: string; message: string }
}

export interface EmbeddingProbeSuccess {
	ok: true
	latencyMs: number
	dimension: number
	model: string
}

export type EmbeddingProbeResult = EmbeddingProbeSuccess | EmbeddingProbeFailure

export interface EmbeddingProbeOptions {
	fetchImpl?: typeof fetch
	now?: () => number
}

const MAX_TIMEOUT_MS = 10000
const DEFAULT_TIMEOUT_MS = 5000
const MAX_DETAIL_CHARS = 300

function trimString(value: unknown): string {
	return typeof value === 'string' ? value.trim() : ''
}

function shortDetail(text: string, secrets: readonly string[]): string {
	const collapsed = redactSecrets(text, secrets).replace(/\s+/g, ' ').trim()
	return collapsed.length > MAX_DETAIL_CHARS ? `${collapsed.slice(0, MAX_DETAIL_CHARS)}...` : collapsed
}

function failure(code: string, message: string, secrets: readonly string[]): EmbeddingProbeFailure {
	return { ok: false, error: { code, message: shortDetail(message, secrets) } }
}

function isTimeoutError(error: unknown, signal?: AbortSignal): boolean {
	if (signal?.aborted) return true
	const name = error instanceof Error ? error.name : (error as { name?: unknown } | null)?.name
	if (name === 'TimeoutError' || name === 'AbortError') return true
	const message = error instanceof Error ? error.message : String(error)
	return /timed?\s*out|timeout|aborted/i.test(message)
}

function resolveTestApiKey(
	draft: EmbeddingProbeDraft,
	saved: Pick<ResolvedEmbeddingSettings, 'apiKey' | 'apiKeyEnv'>,
	env: Record<string, string | undefined>,
): string {
	const inline = trimString(draft.apiKey)
	if (inline !== '') return inline
	const envName = trimString(draft.apiKeyEnv)
	if (envName !== '') {
		const value = env[envName]
		if (typeof value === 'string' && value.trim() !== '') return value.trim()
	}
	return resolveEmbeddingApiKey(saved, env)
}

function isFiniteNumberArray(value: unknown): value is number[] {
	if (!Array.isArray(value) || value.length === 0) return false
	for (const entry of value) {
		if (typeof entry !== 'number' || !Number.isFinite(entry)) return false
	}
	return true
}

/** Probe an OpenAI-compatible embeddings endpoint using draft values over saved config. */
export async function probeEmbedding(
	draft: EmbeddingProbeDraft = {},
	saved: ResolvedEmbeddingSettings,
	env: Record<string, string | undefined> = process.env,
	options: EmbeddingProbeOptions = {},
): Promise<EmbeddingProbeResult> {
	const baseURL = trimString(draft.baseURL) || trimString(saved.baseURL)
	const model = trimString(draft.model) || trimString(saved.model)
	const apiKey = resolveTestApiKey(draft, saved, env)
	const secrets = apiKey === '' ? [] : [apiKey]

	if (baseURL === '') return failure('invalid-url', 'baseURL is required', secrets)

	let url: string
	try {
		const normalized = normalizeEmbeddingsUrl(baseURL)
		const parsed = new URL(normalized)
		if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
			return failure('invalid-url', 'baseURL must use http or https', secrets)
		}
		url = normalized
	} catch {
		return failure('invalid-url', 'baseURL must be a valid http(s) URL', secrets)
	}

	if (model === '') return failure('invalid-request', 'model is required', secrets)

	let dimensions = 0
	const rawDimensions = draft.dimensions !== undefined ? draft.dimensions : saved.dimensions
	if (
		typeof rawDimensions === 'number' &&
		Number.isFinite(rawDimensions) &&
		Number.isInteger(rawDimensions) &&
		rawDimensions > 0
	) {
		dimensions = rawDimensions
	}

	let timeoutMs = DEFAULT_TIMEOUT_MS
	const rawTimeout = draft.timeoutMs !== undefined ? draft.timeoutMs : saved.timeoutMs
	if (typeof rawTimeout === 'number' && Number.isFinite(rawTimeout) && rawTimeout > 0) {
		timeoutMs = Math.min(MAX_TIMEOUT_MS, Math.floor(rawTimeout))
	}

	const doFetch = options.fetchImpl ?? fetch
	const now = options.now ?? (() => (typeof performance !== 'undefined' ? performance.now() : Date.now()))
	const headers: Record<string, string> = { 'content-type': 'application/json' }
	if (apiKey !== '') headers.authorization = `Bearer ${apiKey}`
	const body: Record<string, unknown> = { model, input: ['ping'] }
	if (dimensions > 0) body.dimensions = dimensions

	const signal = AbortSignal.timeout(timeoutMs)
	const startedAt = now()
	let response: Response
	try {
		response = await doFetch(url, {
			method: 'POST',
			headers,
			body: JSON.stringify(body),
			signal,
		})
	} catch (error) {
		if (isTimeoutError(error, signal)) return failure('timeout', `embedding probe timed out after ${timeoutMs}ms`, secrets)
		const reason = error instanceof Error ? error.message : String(error)
		return failure('connection-failed', `embedding probe failed: ${reason}`, secrets)
	}
	const latencyMs = Math.max(0, Math.round(now() - startedAt))

	let rawText: string
	try {
		rawText = await response.text()
	} catch (error) {
		if (isTimeoutError(error, signal)) return failure('timeout', `embedding probe timed out after ${timeoutMs}ms`, secrets)
		const reason = error instanceof Error ? error.message : String(error)
		return failure('connection-failed', `embedding response read failed: ${reason}`, secrets)
	}

	if (!response.ok) {
		const detail = shortDetail(rawText, secrets)
		const lower = rawText.toLowerCase()
		let code = 'http-error'
		if (response.status === 401 || response.status === 403) code = 'unauthorized'
		else if (response.status === 404 || lower.includes('model') || lower.includes('not found')) {
			code = 'model-not-found'
		}
		const message = `HTTP ${response.status}${detail ? `: ${detail}` : ''}`
		return failure(code, message, secrets)
	}

	let payload: unknown
	try {
		payload = JSON.parse(rawText)
	} catch {
		return failure('malformed-response', 'embedding response was not valid JSON', secrets)
	}
	const data = (payload as { data?: unknown } | null)?.data
	if (!Array.isArray(data) || data.length === 0) {
		return failure('malformed-response', 'embedding response missing data array', secrets)
	}
	const embedding = (data[0] as { embedding?: unknown } | null)?.embedding
	if (!isFiniteNumberArray(embedding)) {
		return failure('malformed-response', 'embedding response contained an invalid or empty vector', secrets)
	}
	const responseModel = redactSecrets(trimString((payload as { model?: unknown } | null)?.model) || model, secrets)
	return {
		ok: true,
		latencyMs,
		dimension: embedding.length,
		model: responseModel,
	}
}
