/**
 * Harness-free Host Fetch API handlers for `/api/core-attention/*`.
 *
 * Every route is POST JSON and returns `{ ok: true, value }` or
 * `{ ok: false, error: { code, message } }`. All failures are fail-open and
 * never include secrets. Registration uses `ctx.connection.fetch.register`
 * when available and safely skips (with a warning) when it is not.
 *
 * @module @core-attention/dsh/routes
 */

import {
	closeSync,
	existsSync,
	openSync,
	readFileSync,
	readSync,
	statSync,
	truncateSync,
} from 'node:fs'
import { PRESETS } from '@core-attention/core'
import type { PresetName, ResolvedSettings, WindowSnapshot } from '@core-attention/core'
import { redactSecrets, resolveDebugLogPath } from '@core-attention/runtime'
import type { AttentionOrchestrator } from '@core-attention/runtime'
import { DshSessionLogPort } from './dsh-log-port.js'
import type { DshSession } from './dsh-log-port.js'
import { probeEmbedding } from './embedding-probe.js'
import { summarizeSettings } from './settings-summary.js'
import { UpdateChecker } from './update-checker.js'
import { readPackageVersion } from './update-checker.js'

export const ROUTE_PREFIX = '/api/core-attention'

export const ROUTE_PATHS = Object.freeze({
	status: `${ROUTE_PREFIX}/status`,
	sessionStatus: `${ROUTE_PREFIX}/session-status`,
	sessionControl: `${ROUTE_PREFIX}/session-control`,
	embeddingTest: `${ROUTE_PREFIX}/embedding/test`,
	updateCheck: `${ROUTE_PREFIX}/update/check`,
	storageStats: `${ROUTE_PREFIX}/storage/stats`,
	debugTail: `${ROUTE_PREFIX}/debug/tail`,
	debugClear: `${ROUTE_PREFIX}/debug/clear`,
})

const CORE_MEMORY_PREVIEW_CHARS = 600
const TAIL_MAX_BYTES = 512 * 1024
const MAX_STATS_LINES_BYTES = 5 * 1024 * 1024

export interface HostRouteDeps {
	version?: string
	orchestrator: AttentionOrchestrator
	getSettings?: () => ResolvedSettings
	getEnv?: () => Record<string, string | undefined>
	getWarnings?: () => string[]
	getRequiresReload?: () => string[]
	getSession: (sessionId: string) => DshSession | undefined
	snapshotSession: (session: DshSession) => WindowSnapshot
	refreshConfig?: () => { changed: boolean; requiresReload: string[] } | void
	updateChecker?: UpdateChecker
	fetchImpl?: typeof fetch
	now?: () => number
	warn?: (message: string, error?: unknown) => void
}

export type RouteHandler = (request?: unknown) => Promise<Response>

function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error)
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === 'object' && !Array.isArray(value)
}

export function jsonResponse(payload: unknown, status = 200): Response {
	const headers: Record<string, string> = { 'cache-control': 'no-store' }
	if (typeof Response.json === 'function') return Response.json(payload, { status, headers })
	return new Response(JSON.stringify(payload), {
		status,
		headers: { ...headers, 'content-type': 'application/json' },
	})
}

export function okResponse(value: unknown, status = 200): Response {
	return jsonResponse({ ok: true, value }, status)
}

export function errorResponse(code: string, message: string, status = 400): Response {
	return jsonResponse({ ok: false, error: { code, message } }, status)
}

async function parseBody(
	request: unknown,
): Promise<{ ok: true; body: Record<string, unknown> } | { ok: false; response: Response }> {
	if (request === null || request === undefined) return { ok: true, body: {} }
	const obj = request as {
		text?: unknown
		json?: unknown
		body?: unknown
		headers?: unknown
		method?: unknown
		url?: unknown
	}
	try {
		if (typeof obj.text === 'function') {
			const text = await (obj.text as () => Promise<string>).call(request)
			if (typeof text !== 'string' || text.trim() === '') return { ok: true, body: {} }
			let parsed: unknown
			try {
				parsed = JSON.parse(text)
			} catch {
				return { ok: false, response: errorResponse('bad-request', 'body is not valid JSON', 400) }
			}
			if (!isPlainRecord(parsed)) {
				return { ok: false, response: errorResponse('bad-request', 'body must be a JSON object', 400) }
			}
			return { ok: true, body: parsed }
		}
		if (typeof obj.json === 'function') {
			let parsed: unknown
			try {
				parsed = await (obj.json as () => Promise<unknown>).call(request)
			} catch {
				return { ok: false, response: errorResponse('bad-request', 'body is not valid JSON', 400) }
			}
			if (parsed === null || parsed === undefined) return { ok: true, body: {} }
			if (!isPlainRecord(parsed)) {
				return { ok: false, response: errorResponse('bad-request', 'body must be a JSON object', 400) }
			}
			return { ok: true, body: parsed }
		}
		if (isPlainRecord(obj.body)) return { ok: true, body: obj.body }
		if (typeof obj.body === 'string') {
			if (obj.body.trim() === '') return { ok: true, body: {} }
			let parsed: unknown
			try {
				parsed = JSON.parse(obj.body)
			} catch {
				return { ok: false, response: errorResponse('bad-request', 'body is not valid JSON', 400) }
			}
			if (!isPlainRecord(parsed)) {
				return { ok: false, response: errorResponse('bad-request', 'body must be a JSON object', 400) }
			}
			return { ok: true, body: parsed }
		}
		// Direct plain-object invocation (tests/helpers): treat as the body.
		if (!('headers' in obj) && !('method' in obj) && !('url' in obj)) {
			return { ok: true, body: obj as Record<string, unknown> }
		}
		return { ok: true, body: {} }
	} catch (error) {
		return {
			ok: false,
			response: errorResponse('bad-request', `could not read request body: ${errorMessage(error)}`, 400),
		}
	}
}

function safeFileStats(path: string): { exists: boolean; bytes: number } {
	if (typeof path !== 'string' || path === '') return { exists: false, bytes: 0 }
	try {
		if (!existsSync(path)) return { exists: false, bytes: 0 }
		const stat = statSync(path)
		return { exists: stat.isFile(), bytes: stat.isFile() ? stat.size : 0 }
	} catch {
		return { exists: false, bytes: 0 }
	}
}

function countLinesSafe(path: string, bytes: number): number | undefined {
	if (!path || bytes <= 0 || bytes > MAX_STATS_LINES_BYTES) return undefined
	try {
		const content = readFileSync(path, 'utf8')
		if (content === '') return 0
		const lines = content.split('\n')
		let count = 0
		for (const line of lines) {
			if (line.trim() !== '') count += 1
		}
		return count
	} catch {
		return undefined
	}
}

/** Read the last `maxLines` raw lines from a file, tail-limited to ~512 KiB. */
export function tailLines(path: string, maxLines: number): { path: string; bytes: number; lines: string[] } {
	const result = { path, bytes: 0, lines: [] as string[] }
	const limit = Math.min(200, Math.max(1, Math.floor(maxLines)))
	if (typeof path !== 'string' || path === '') return result
	let fd: number | null = null
	try {
		if (!existsSync(path)) return result
		const stat = statSync(path)
		if (!stat.isFile()) return result
		result.bytes = stat.size
		if (stat.size === 0) return result
		const start = Math.max(0, stat.size - TAIL_MAX_BYTES)
		const length = stat.size - start
		const buffer = Buffer.allocUnsafe(length)
		fd = openSync(path, 'r')
		let offset = 0
		while (offset < length) {
			const read = readSync(fd, buffer, offset, length - offset, start + offset)
			if (read <= 0) break
			offset += read
		}
		let text = buffer.subarray(0, offset).toString('utf8')
		if (start > 0) {
			const newline = text.indexOf('\n')
			if (newline !== -1) text = text.slice(newline + 1)
		}
		const lines = text.split('\n')
		if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop()
		result.lines = lines.slice(-limit)
	} catch {
		result.lines = []
	} finally {
		if (fd !== null) {
			try {
				closeSync(fd)
			} catch {
				// ignore
			}
		}
	}
	return result
}

function clearFile(path: string): boolean {
	try {
		if (!existsSync(path)) return true
		truncateSync(path, 0)
		return true
	} catch {
		return false
	}
}

function settingsOf(deps: HostRouteDeps): ResolvedSettings {
	return typeof deps.getSettings === 'function' ? deps.getSettings() : deps.orchestrator.settings
}

function envOf(deps: HostRouteDeps): Record<string, string | undefined> {
	return typeof deps.getEnv === 'function' ? deps.getEnv() : process.env
}

function debugPathOf(deps: HostRouteDeps, settings: ResolvedSettings): string {
	return resolveDebugLogPath(settings.debug.path, envOf(deps))
}

function secretsOf(settings: ResolvedSettings, env: Record<string, string | undefined>): string[] {
	return [settings.recall.embedding.apiKey, settings.recall.embedding.apiKeyEnv ? env[settings.recall.embedding.apiKeyEnv] ?? '' : '']
}

function trimCoreMemoryPreview(text: string): string {
	if (typeof text !== 'string') return ''
	return text.length > CORE_MEMORY_PREVIEW_CHARS ? text.slice(0, CORE_MEMORY_PREVIEW_CHARS) : text
}

function readCoreMemoryPreview(orchestrator: AttentionOrchestrator, session: DshSession): string {
	try {
		const text = orchestrator.coreMemory.get(new DshSessionLogPort(session))
		return trimCoreMemoryPreview(text)
	} catch {
		return ''
	}
}

/** Build the route handler table keyed by full route path. */
export function createRouteHandlers(deps: HostRouteDeps): Record<string, RouteHandler> {
	const version = deps.version ?? readPackageVersion()
	const now = deps.now ?? (() => Date.now())
	let fallbackChecker: UpdateChecker | null = null
	const checkerOf = () => {
		if (deps.updateChecker !== undefined) return deps.updateChecker
		if (fallbackChecker === null) {
			fallbackChecker = new UpdateChecker({
				currentVersion: version,
				getConfig: () => settingsOf(deps).update,
				...(deps.fetchImpl !== undefined ? { fetchImpl: deps.fetchImpl } : {}),
				now,
				...(deps.warn !== undefined ? { warn: deps.warn } : {}),
			})
		}
		return fallbackChecker
	}

	const status: RouteHandler = async (request) => {
		const parsed = await parseBody(request)
		if (!parsed.ok) return parsed.response
		if (typeof deps.refreshConfig === 'function') {
			try {
				deps.refreshConfig()
			} catch {
				// fail-open: still return the last good settings
			}
		}
		const settings = settingsOf(deps)
		const env = envOf(deps)
		return okResponse({
			version,
			effectiveSettings: summarizeSettings(settings, env),
			warnings: typeof deps.getWarnings === 'function' ? deps.getWarnings() : settings.warnings,
			resolvedPaths: {
				ledger: settings.ledger.path,
				debug: debugPathOf(deps, settings),
			},
			requiresReload: typeof deps.getRequiresReload === 'function' ? deps.getRequiresReload() : [],
			ui: settings.ui,
		})
	}

	const sessionStatus: RouteHandler = async (request) => {
		const parsed = await parseBody(request)
		if (!parsed.ok) return parsed.response
		const sessionId = typeof parsed.body.sessionId === 'string' ? parsed.body.sessionId.trim() : ''
		if (sessionId === '') return errorResponse('invalid-request', 'sessionId is required', 400)
		const session = deps.getSession(sessionId)
		if (!session) return okResponse({ sessionId, available: false })
		const orchestrator = deps.orchestrator
		const snapshot = deps.snapshotSession(session)
		const overridePreset = orchestrator.getSessionPreset(sessionId)
		const effectivePreset =
			typeof snapshot.effectivePreset === 'string' && snapshot.effectivePreset.trim() !== ''
				? snapshot.effectivePreset
				: orchestrator.effectivePresetFor(sessionId)
		const clampedFrom = snapshot.clampedFrom ?? null
		const modelContextWindow = snapshot.modelContextWindow ?? null
		return okResponse({
			sessionId,
			available: true,
			asOf: now(),
			total: snapshot.total,
			cap: snapshot.cap,
			overBudget: snapshot.overBudget,
			tiers: snapshot.tiers,
			transitions: snapshot.transitions,
			declined: snapshot.declined,
			saturated: snapshot.saturated,
			...(snapshot.cache !== undefined ? { cache: snapshot.cache } : {}),
			frozen: orchestrator.isSessionFrozen(sessionId),
			overridePreset,
			effectivePreset,
			clampedFrom,
			modelContextWindow,
			coreMemory: readCoreMemoryPreview(orchestrator, session),
		})
	}

	const sessionControl: RouteHandler = async (request) => {
		const parsed = await parseBody(request)
		if (!parsed.ok) return parsed.response
		const sessionId = typeof parsed.body.sessionId === 'string' ? parsed.body.sessionId.trim() : ''
		const action = typeof parsed.body.action === 'string' ? parsed.body.action.trim() : ''
		if (sessionId === '') return errorResponse('invalid-request', 'sessionId is required', 400)
		const allowedActions = new Set(['freeze', 'unfreeze', 'set-preset', 'clear-preset'])
		if (!allowedActions.has(action)) {
			return errorResponse('invalid-action', 'action must be freeze, unfreeze, set-preset or clear-preset', 400)
		}
		const session = deps.getSession(sessionId)
		if (!session) return errorResponse('session-not-found', `session ${sessionId} is not active`, 404)
		const orchestrator = deps.orchestrator
		if (action === 'freeze') orchestrator.setSessionFrozen(sessionId, true)
		else if (action === 'unfreeze') orchestrator.setSessionFrozen(sessionId, false)
		else {
			let preset: PresetName | null = null
			if (action === 'set-preset') {
				const requested = typeof parsed.body.preset === 'string' ? parsed.body.preset.trim() : ''
				if (!Object.hasOwn(PRESETS, requested)) {
					return errorResponse('invalid-preset', `unknown preset ${JSON.stringify(requested)}`, 400)
				}
				preset = requested as PresetName
			}
			orchestrator.setSessionPreset(sessionId, preset)
		}
		return okResponse({
			sessionId,
			available: true,
			frozen: orchestrator.isSessionFrozen(sessionId),
			overridePreset: orchestrator.getSessionPreset(sessionId),
			effectivePreset: orchestrator.effectivePresetFor(sessionId),
		})
	}

	const embeddingTest: RouteHandler = async (request) => {
		const parsed = await parseBody(request)
		if (!parsed.ok) return parsed.response
		const settings = settingsOf(deps)
		const result = await probeEmbedding(
			parsed.body,
			settings.recall.embedding,
			envOf(deps),
			{ ...(deps.fetchImpl !== undefined ? { fetchImpl: deps.fetchImpl } : {}) },
		)
		return okResponse(result)
	}

	const updateCheck: RouteHandler = async (request) => {
		const parsed = await parseBody(request)
		if (!parsed.ok) return parsed.response
		const checker = checkerOf()
		const params: { channel?: string; registry?: string; force?: boolean } = {}
		if (parsed.body.channel !== undefined) {
			if (typeof parsed.body.channel !== 'string') {
				return errorResponse('invalid-request', 'channel must be a string', 400)
			}
			params.channel = parsed.body.channel
		}
		if (parsed.body.registry !== undefined) {
			if (typeof parsed.body.registry !== 'string') {
				return errorResponse('invalid-request', 'registry must be a string', 400)
			}
			params.registry = parsed.body.registry
		}
		if (parsed.body.force === true) params.force = true
		const result = await checker.check(params)
		return okResponse(result)
	}

	const storageStats: RouteHandler = async (request) => {
		const parsed = await parseBody(request)
		if (!parsed.ok) return parsed.response
		const settings = settingsOf(deps)
		const debugPath = debugPathOf(deps, settings)
		const ledgerPath = settings.ledger.path
		const ledgerStats = safeFileStats(ledgerPath)
		const debugStats = safeFileStats(debugPath)
		const debugLines = debugStats.exists ? countLinesSafe(debugPath, debugStats.bytes) : undefined
		return okResponse({
			ledger: {
				path: ledgerPath,
				resolvedPath: ledgerPath,
				exists: ledgerStats.exists,
				bytes: ledgerStats.bytes,
				maxBytes: settings.ledger.maxBytes,
				rotateKeep: settings.ledger.rotateKeep,
			},
			debug: {
				path: settings.debug.path,
				resolvedPath: debugPath,
				exists: debugStats.exists,
				bytes: debugStats.bytes,
				...(debugLines !== undefined ? { lines: debugLines } : {}),
				maxBytes: settings.debug.maxBytes,
				rotateKeep: settings.debug.rotateKeep,
			},
			storage: {
				maxBytes: settings.ledger.maxBytes,
				rotateKeep: settings.ledger.rotateKeep,
			},
		})
	}

	const debugTail: RouteHandler = async (request) => {
		const parsed = await parseBody(request)
		if (!parsed.ok) return parsed.response
		let lines = 50
		const rawLines = parsed.body.lines
		if (typeof rawLines === 'number' && Number.isFinite(rawLines)) {
			lines = Math.min(200, Math.max(1, Math.floor(rawLines)))
		}
		const settings = settingsOf(deps)
		return okResponse(tailLines(debugPathOf(deps, settings), lines))
	}

	const debugClear: RouteHandler = async (request) => {
		const parsed = await parseBody(request)
		if (!parsed.ok) return parsed.response
		const settings = settingsOf(deps)
		const path = debugPathOf(deps, settings)
		const cleared = clearFile(path)
		if (!cleared) return errorResponse('clear-failed', `could not clear debug log at ${path}`, 500)
		return okResponse({ cleared: true, path })
	}

	const rawHandlers: Record<string, RouteHandler> = {
		[ROUTE_PATHS.status]: status,
		[ROUTE_PATHS.sessionStatus]: sessionStatus,
		[ROUTE_PATHS.sessionControl]: sessionControl,
		[ROUTE_PATHS.embeddingTest]: embeddingTest,
		[ROUTE_PATHS.updateCheck]: updateCheck,
		[ROUTE_PATHS.storageStats]: storageStats,
		[ROUTE_PATHS.debugTail]: debugTail,
		[ROUTE_PATHS.debugClear]: debugClear,
	}

	const wrapped: Record<string, RouteHandler> = {}
	for (const [path, handler] of Object.entries(rawHandlers)) {
		wrapped[path] = async (request) => {
			try {
				return await handler(request)
			} catch (error) {
				const settings = (() => {
					try {
						return settingsOf(deps)
					} catch {
						return undefined
					}
				})()
				const secrets = settings ? secretsOf(settings, envOf(deps)) : []
				const message = redactSecrets(errorMessage(error), secrets).slice(0, 300)
				return errorResponse('internal', message, 500)
			}
		}
	}
	return wrapped
}

export interface RouteHostContext {
	get?(name: string): unknown
	effect?(callback: () => unknown, label?: string): unknown
	logger?: { warn?(message: string): void }
}

interface ConnectionFace {
	fetch?: {
		register?(route: {
			path: string
			methods: readonly string[]
			requestBody: 'buffered'
			fetch: (request: Request) => Response | Promise<Response>
		}): unknown
	}
}

/**
 * Register all `/api/core-attention/*` POST routes with the DSH connection
 * fetch service. Safe no-op with a warning when `connection` is unavailable or
 * registration fails; one route failing never blocks the others.
 */
export function registerHostRoutes(
	ctx: RouteHostContext | null | undefined,
	deps: HostRouteDeps,
): string[] {
	const warn = (message: string, error?: unknown) => {
		const text = error === undefined ? message : `${message}: ${errorMessage(error)}`
		try {
			if (typeof deps.warn === 'function') deps.warn(text, error)
			else ctx?.logger?.warn?.(`core-attention: ${text}`)
		} catch {
			// warnings must not break route registration
		}
	}

	let connection: ConnectionFace | undefined
	try {
		const get = typeof ctx?.get === 'function' ? ctx.get.bind(ctx) : undefined
		connection = get?.('connection') as ConnectionFace | undefined
	} catch {
		connection = undefined
	}
	const register =
		typeof connection?.fetch?.register === 'function'
			? connection.fetch.register.bind(connection.fetch)
			: undefined
	if (register === undefined) {
		warn('connection fetch service unavailable; host routes not registered')
		return []
	}

	const handlers = createRouteHandlers(deps)
	const registered: string[] = []
	for (const [path, handler] of Object.entries(handlers)) {
		const fetchHandler = async (request: Request): Promise<Response> => {
			try {
				return await handler(request)
			} catch (error) {
				return errorResponse('internal', redactSecrets(errorMessage(error), []).slice(0, 300), 500)
			}
		}
		try {
			const route = {
				path,
				methods: ['POST'] as const,
				requestBody: 'buffered' as const,
				fetch: fetchHandler,
			}
			if (typeof ctx?.effect === 'function') {
				ctx.effect(() => register(route), `core-attention: route ${path}`)
			} else {
				register(route)
			}
			registered.push(path)
		} catch (error) {
			warn(`could not register host route ${path}`, error)
		}
	}
	return registered
}
