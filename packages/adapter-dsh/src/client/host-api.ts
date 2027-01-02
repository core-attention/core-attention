/**
 * Client wrappers for the `/api/core-attention/*` Host POST routes.
 *
 * Every request is bounded by a timeout and aborts with the caller's signal.
 * Responses use the `{ ok: true, value }` / `{ ok: false, error }` envelope.
 * Transport failures are normalized into a small error code vocabulary so the
 * UI can classify route-unavailable / timeout failures.
 *
 * @module @core-attention/dsh/client/host-api
 */

export const API_PATHS = Object.freeze({
	status: '/api/core-attention/status',
	sessionStatus: '/api/core-attention/session-status',
	sessionControl: '/api/core-attention/session-control',
	embeddingTest: '/api/core-attention/embedding/test',
	updateCheck: '/api/core-attention/update/check',
	storageStats: '/api/core-attention/storage/stats',
	debugTail: '/api/core-attention/debug/tail',
	debugClear: '/api/core-attention/debug/clear',
})

export const DEFAULT_REQUEST_TIMEOUT_MS = 8000

export class HostApiError extends Error {
	readonly code: string
	readonly status: number | undefined

	constructor(code: string, message = '', status?: number) {
		super(message === '' ? code : message)
		this.name = 'HostApiError'
		this.code = code
		this.status = status
	}
}

export function isHostApiError(error: unknown): error is HostApiError {
	return error instanceof HostApiError
}

export function isAbortedError(error: unknown): boolean {
	return error instanceof HostApiError && error.code === 'aborted'
}

export interface EmbeddingTestDraft {
	baseURL?: string
	model?: string
	apiKey?: string
	apiKeyEnv?: string
	dimensions?: number
	timeoutMs?: number
}

export type EmbeddingTestResult =
	| { ok: true; latencyMs: number; dimension: number; model: string }
	| { ok: false; error: { code: string; message: string } }

export interface UpdateCheckParams {
	channel?: string
	registry?: string
	force?: boolean
}

export interface UpdateCheckResult {
	currentVersion: string
	channel: 'latest' | 'beta'
	latestVersion: string | null
	updateAvailable: boolean | null
	checkedAt: number
	releaseUrl?: string
	error?: { code: string; message: string }
}

export interface StorageStats {
	ledger: {
		path: string
		resolvedPath: string
		exists: boolean
		bytes: number
		maxBytes: number
		rotateKeep: number
	}
	debug: {
		path: string
		resolvedPath: string
		exists: boolean
		bytes: number
		lines?: number
		maxBytes: number
		rotateKeep: number
	}
	storage?: { maxBytes: number; rotateKeep: number }
}

export interface DebugTailResult {
	path: string
	bytes: number
	lines: string[]
}

export interface DebugClearResult {
	cleared: boolean
	path: string
}

export interface StatusResponse {
	version: string
	effectiveSettings: Record<string, unknown>
	warnings: string[]
	resolvedPaths: { ledger: string; debug: string }
	requiresReload?: string[]
	ui?: { showStatusPill?: boolean; settingsMode?: string }
}

export interface SessionTierSummary {
	tokens: number
	count: number
}

export interface SessionTransitions {
	demotions: number
	merges: number
	localFolds: number
	llmFolds: number
	offloads: number
}

export interface SessionCacheMetrics {
	requests: number
	inputTokens: number
	outputTokens?: number
	cacheReadTokens: number
	cacheWriteTokens?: number
	uncachedInputTokens?: number
	cacheHitRate: number
}

/** `POST /session-status` value; only `sessionId`/`available` are guaranteed. */
export interface SessionStatusValue {
	sessionId: string
	available?: boolean
	asOf?: number
	total?: number
	cap?: number
	overBudget?: boolean
	tiers?: Record<string, SessionTierSummary>
	transitions?: Partial<SessionTransitions>
	declined?: Record<string, number>
	saturated?: boolean
	cache?: SessionCacheMetrics
	frozen?: boolean
	overridePreset?: string | null
	effectivePreset?: string
	clampedFrom?: string | null
	modelContextWindow?: number | null
	coreMemory?: string
}

export type SessionControlAction = 'freeze' | 'unfreeze' | 'set-preset' | 'clear-preset'

export interface SessionControlRequest {
	sessionId: string
	action: SessionControlAction
	preset?: string
}

export interface SessionControlResult {
	sessionId: string
	available?: boolean
	frozen: boolean
	overridePreset: string | null
	effectivePreset: string
}

export interface RequestOptions {
	signal?: AbortSignal
	timeoutMs?: number
}

/** Minimal fetch response surface used by the client (DOM Response compatible). */
export interface FetchResponseLike {
	readonly status: number
	readonly ok: boolean
	text(): Promise<string>
}

export type FetchLike = (
	input: string,
	init: {
		method: string
		headers: Record<string, string>
		body: string
		signal: AbortSignal
		credentials: 'same-origin'
	},
) => Promise<FetchResponseLike>

export interface HostApiOptions {
	fetchImpl?: FetchLike
	timeoutMs?: number
}

export interface HostApi {
	status(options?: RequestOptions): Promise<StatusResponse>
	sessionStatus(sessionId: string, options?: RequestOptions): Promise<SessionStatusValue>
	sessionControl(request: SessionControlRequest, options?: RequestOptions): Promise<SessionControlResult>
	embeddingTest(draft: EmbeddingTestDraft, options?: RequestOptions): Promise<EmbeddingTestResult>
	updateCheck(params?: UpdateCheckParams, options?: RequestOptions): Promise<UpdateCheckResult>
	storageStats(options?: RequestOptions): Promise<StorageStats>
	debugTail(lines?: number, options?: RequestOptions): Promise<DebugTailResult>
	debugClear(options?: RequestOptions): Promise<DebugClearResult>
}

function requiredSessionId(sessionId: unknown): string {
	const id = typeof sessionId === 'string' ? sessionId.trim() : ''
	if (id === '') throw new HostApiError('invalid-request', 'sessionId is required')
	return id
}

function sessionControlBody(request: SessionControlRequest): Record<string, unknown> {
	const sessionId = requiredSessionId(request.sessionId)
	const body: Record<string, unknown> = { sessionId, action: request.action }
	if (request.action === 'set-preset' && typeof request.preset === 'string') {
		const preset = request.preset.trim()
		if (preset !== '') body.preset = preset
	}
	return body
}

function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error)
}

function sanitizeEmbeddingDraft(draft: EmbeddingTestDraft): Record<string, unknown> {
	const body: Record<string, unknown> = {}
	if (draft.baseURL !== undefined) body.baseURL = draft.baseURL
	if (draft.model !== undefined) body.model = draft.model
	if (draft.apiKeyEnv !== undefined) body.apiKeyEnv = draft.apiKeyEnv
	if (draft.dimensions !== undefined) body.dimensions = draft.dimensions
	if (draft.timeoutMs !== undefined) body.timeoutMs = draft.timeoutMs
	const key = typeof draft.apiKey === 'string' ? draft.apiKey.trim() : ''
	if (key !== '') body.apiKey = key
	return body
}

/**
 * Create a host API client bound to the page origin. `fetchImpl` is injectable
 * for tests; production uses the global fetch.
 */
export function createHostApi(options: HostApiOptions = {}): HostApi {
	const defaultTimeoutMs = options.timeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS
	const fetchImpl: FetchLike =
		options.fetchImpl ??
		((input, init) => {
			const fetchFn = (globalThis as { fetch?: (input: string, init: unknown) => Promise<FetchResponseLike> }).fetch
			if (typeof fetchFn !== 'function') {
				return Promise.reject(new Error('fetch is not available'))
			}
			return fetchFn.call(globalThis, input, init)
		})

	async function postJson<T>(path: string, body: unknown, requestOptions?: RequestOptions): Promise<T> {
		const timeoutMs = Math.max(1, requestOptions?.timeoutMs ?? defaultTimeoutMs)
		const external = requestOptions?.signal
		if (external?.aborted) throw new HostApiError('aborted', 'request aborted')
		const controller = new AbortController()
		let timedOut = false
		const timer = setTimeout(() => {
			timedOut = true
			try {
				controller.abort()
			} catch {
				// ignore abort failures
			}
		}, timeoutMs)
		const onExternalAbort = (): void => {
			try {
				controller.abort()
			} catch {
				// ignore abort failures
			}
		}
		external?.addEventListener('abort', onExternalAbort, { once: true })
		try {
			let response: FetchResponseLike
			try {
				response = await fetchImpl(path, {
					method: 'POST',
					headers: { 'content-type': 'application/json' },
					body: JSON.stringify(body ?? {}),
					signal: controller.signal,
					credentials: 'same-origin',
				})
			} catch (error) {
				if (external?.aborted) throw new HostApiError('aborted', 'request aborted')
				if (timedOut) throw new HostApiError('timeout', `request timed out after ${timeoutMs}ms`)
				throw new HostApiError('unavailable', errorMessage(error))
			}

			let text: string
			try {
				text = await response.text()
			} catch (error) {
				if (external?.aborted) throw new HostApiError('aborted', 'request aborted')
				if (timedOut) throw new HostApiError('timeout', `request timed out after ${timeoutMs}ms`)
				throw new HostApiError('unavailable', errorMessage(error))
			}

			let parsed: unknown
			try {
				parsed = text.trim() === '' ? null : JSON.parse(text)
			} catch {
				if (response.status === 404) throw new HostApiError('unavailable', 'HTTP 404', 404)
				if (!response.ok) throw new HostApiError('http-error', `HTTP ${response.status}`, response.status)
				throw new HostApiError('bad-response', 'response is not valid JSON', response.status)
			}

			if (parsed !== null && typeof parsed === 'object' && 'ok' in parsed) {
				const envelope = parsed as { ok?: unknown; value?: unknown; error?: unknown }
				if (envelope.ok === true) return envelope.value as T
				if (envelope.ok === false) {
					const rawError = envelope.error
					const err =
						rawError !== null && typeof rawError === 'object'
							? (rawError as { code?: unknown; message?: unknown })
							: {}
					const code = typeof err.code === 'string' && err.code !== '' ? err.code : 'internal'
					const message = typeof err.message === 'string' ? err.message : ''
					throw new HostApiError(code, message, response.status)
				}
			}

			if (response.status === 404) {
				throw new HostApiError('unavailable', 'HTTP 404', 404)
			}
			if (!response.ok) {
				throw new HostApiError('http-error', `HTTP ${response.status}`, response.status)
			}
			throw new HostApiError('bad-response', 'unexpected response envelope', response.status)
		} finally {
			clearTimeout(timer)
			external?.removeEventListener('abort', onExternalAbort)
		}
	}

	return {
		status(requestOptions) {
			return postJson<StatusResponse>(API_PATHS.status, {}, requestOptions)
		},
		sessionStatus(sessionId, requestOptions) {
			let id: string
			try {
				id = requiredSessionId(sessionId)
			} catch (error) {
				return Promise.reject(error)
			}
			return postJson<SessionStatusValue>(API_PATHS.sessionStatus, { sessionId: id }, requestOptions)
		},
		sessionControl(request, requestOptions) {
			let body: Record<string, unknown>
			try {
				body = sessionControlBody(request)
			} catch (error) {
				return Promise.reject(error)
			}
			return postJson<SessionControlResult>(API_PATHS.sessionControl, body, requestOptions)
		},
		embeddingTest(draft, requestOptions) {
			return postJson<EmbeddingTestResult>(API_PATHS.embeddingTest, sanitizeEmbeddingDraft(draft), requestOptions)
		},
		updateCheck(params = {}, requestOptions) {
			const body: Record<string, unknown> = {}
			if (params.channel !== undefined) body.channel = params.channel
			if (params.registry !== undefined) body.registry = params.registry
			if (params.force === true) body.force = true
			return postJson<UpdateCheckResult>(API_PATHS.updateCheck, body, requestOptions)
		},
		storageStats(requestOptions) {
			return postJson<StorageStats>(API_PATHS.storageStats, {}, requestOptions)
		},
		debugTail(lines = 50, requestOptions) {
			return postJson<DebugTailResult>(API_PATHS.debugTail, { lines }, requestOptions)
		},
		debugClear(requestOptions) {
			return postJson<DebugClearResult>(API_PATHS.debugClear, {}, requestOptions)
		},
	}
}
