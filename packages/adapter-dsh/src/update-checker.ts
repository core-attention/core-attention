/**
 * Harness-free npm registry update checker with 24h cache, short failure
 * backoff, and an optional daily low-frequency background schedule. It only
 * queries version metadata — it never downloads or replaces the plugin.
 *
 * @module @core-attention/dsh/update-checker
 */

import { readFileSync } from 'node:fs'

export const PACKAGE_NAME = '@core-attention/dsh'
export const DEFAULT_REGISTRY = 'https://registry.npmjs.org'
export const UPDATE_SUCCESS_TTL_MS = 24 * 60 * 60 * 1000
export const UPDATE_FAILURE_BACKOFF_MS = 30 * 1000
export const UPDATE_FETCH_TIMEOUT_MS = 8000
export const UPDATE_INTERVAL_MS = 24 * 60 * 60 * 1000
export const UPDATE_INITIAL_DELAY_MIN_MS = 30 * 1000
export const UPDATE_INITIAL_DELAY_MAX_MS = 5 * 60 * 1000
export const UPDATE_DAILY_JITTER_MS = 60 * 60 * 1000

export interface UpdateConfig {
	channel: string
	autoCheck: boolean
	registry: string
}

export interface UpdateCheckError {
	code: string
	message: string
}

export interface UpdateCheckResult {
	currentVersion: string
	channel: 'latest' | 'beta'
	latestVersion: string | null
	updateAvailable: boolean | null
	checkedAt: number
	releaseUrl?: string
	error?: UpdateCheckError
}

export interface UpdateCheckParams {
	channel?: string
	registry?: string
	force?: boolean
}

export interface UpdateCheckerOptions {
	currentVersion: string
	getConfig: () => UpdateConfig
	fetchImpl?: typeof fetch
	now?: () => number
	warn?: (message: string, error?: unknown) => void
	random?: () => number
	setTimeoutImpl?: (fn: () => void, ms: number) => unknown
	clearTimeoutImpl?: (handle: unknown) => void
	initialDelayMinMs?: number
	initialDelayMaxMs?: number
	intervalMs?: number
	dailyJitterMs?: number
	cacheTtlMs?: number
	failureBackoffMs?: number
	fetchTimeoutMs?: number
}

interface ParsedVersion {
	major: number
	minor: number
	patch: number
	prerelease: string[]
}

interface CacheEntry {
	result: UpdateCheckResult
	expiresAt: number
}

const VERSION_RE = /^v?(\d+)(?:\.(\d+))?(?:\.(\d+))?(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/

export function parseVersion(input: unknown): ParsedVersion | null {
	if (typeof input !== 'string') return null
	const match = VERSION_RE.exec(input.trim())
	if (!match) return null
	return {
		major: Number(match[1]),
		minor: Number(match[2] ?? 0),
		patch: Number(match[3] ?? 0),
		prerelease: match[4] ? match[4].split('.') : [],
	}
}

function comparePrerelease(a: readonly string[], b: readonly string[]): number {
	if (a.length === 0 && b.length === 0) return 0
	if (a.length === 0) return 1
	if (b.length === 0) return -1
	const length = Math.max(a.length, b.length)
	for (let i = 0; i < length; i += 1) {
		const left = a[i]
		const right = b[i]
		if (left === undefined) return -1
		if (right === undefined) return 1
		const leftNumeric = /^\d+$/.test(left)
		const rightNumeric = /^\d+$/.test(right)
		if (leftNumeric && rightNumeric) {
			const diff = Number(left) - Number(right)
			if (diff !== 0) return diff > 0 ? 1 : -1
			continue
		}
		if (leftNumeric !== rightNumeric) return leftNumeric ? -1 : 1
		if (left !== right) return left > right ? 1 : -1
	}
	return 0
}

/** Semver-like comparison supporting `x.y.z` (optional v prefix) and prerelease tags. */
export function compareVersions(a: string, b: string): number {
	const left = parseVersion(a)
	const right = parseVersion(b)
	if (left === null || right === null) return left === null && right === null && a === b ? 0 : 0
	if (left.major !== right.major) return left.major > right.major ? 1 : -1
	if (left.minor !== right.minor) return left.minor > right.minor ? 1 : -1
	if (left.patch !== right.patch) return left.patch > right.patch ? 1 : -1
	return comparePrerelease(left.prerelease, right.prerelease)
}

/** Normalize update channel values (`stable` maps to `latest`). */
export function normalizeUpdateChannel(value: unknown): 'latest' | 'beta' | null {
	if (typeof value !== 'string') return null
	const raw = value.trim().toLowerCase()
	if (raw === 'latest' || raw === 'stable') return 'latest'
	if (raw === 'beta') return 'beta'
	return null
}

export function releaseUrlFor(version: string): string {
	const normalized = String(version ?? '').trim().replace(/^v/i, '')
	return `https://github.com/core-attention/core-attention/releases/tag/v${normalized}`
}

/** Read the adapter package version relative to the built module. */
export function readPackageVersion(packageUrl: URL = new URL('../package.json', import.meta.url)): string {
	try {
		const parsed = JSON.parse(readFileSync(packageUrl, 'utf8')) as { version?: unknown }
		return typeof parsed?.version === 'string' && parsed.version.trim() !== '' ? parsed.version.trim() : '0.0.0'
	} catch {
		return '0.0.0'
	}
}

function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error)
}

function isTimeout(error: unknown, signal?: AbortSignal): boolean {
	if (signal?.aborted) return true
	const name = error instanceof Error ? error.name : (error as { name?: unknown } | null)?.name
	if (name === 'TimeoutError' || name === 'AbortError') return true
	return /timed?\s*out|timeout|aborted/i.test(errorMessage(error))
}

export class UpdateChecker {
	private readonly _currentVersion: string
	private readonly _getConfig: () => UpdateConfig
	private readonly _fetch: typeof fetch
	private readonly _now: () => number
	private readonly _warn: ((message: string, error?: unknown) => void) | undefined
	private readonly _random: () => number
	private readonly _setTimeout: (fn: () => void, ms: number) => unknown
	private readonly _clearTimeout: (handle: unknown) => void
	private readonly _initialDelayMinMs: number
	private readonly _initialDelayMaxMs: number
	private readonly _intervalMs: number
	private readonly _dailyJitterMs: number
	private readonly _cacheTtlMs: number
	private readonly _failureBackoffMs: number
	private readonly _fetchTimeoutMs: number
	private readonly _cache = new Map<string, CacheEntry>()
	private readonly _inflight = new Map<string, Promise<UpdateCheckResult>>()
	private _timer: unknown = null
	private _started = false
	private _disposed = false

	constructor(options: UpdateCheckerOptions) {
		this._currentVersion = options.currentVersion
		this._getConfig = options.getConfig
		this._fetch = options.fetchImpl ?? ((url, init) => fetch(url, init))
		this._now = options.now ?? (() => Date.now())
		this._warn = options.warn
		this._random = options.random ?? Math.random
		this._setTimeout =
			options.setTimeoutImpl ?? ((fn, ms) => setTimeout(fn, ms) as unknown as ReturnType<typeof setTimeout>)
		this._clearTimeout =
			options.clearTimeoutImpl ??
			((handle) => {
				clearTimeout(handle as ReturnType<typeof setTimeout>)
			})
		this._initialDelayMinMs = options.initialDelayMinMs ?? UPDATE_INITIAL_DELAY_MIN_MS
		this._initialDelayMaxMs = options.initialDelayMaxMs ?? UPDATE_INITIAL_DELAY_MAX_MS
		this._intervalMs = options.intervalMs ?? UPDATE_INTERVAL_MS
		this._dailyJitterMs = options.dailyJitterMs ?? UPDATE_DAILY_JITTER_MS
		this._cacheTtlMs = options.cacheTtlMs ?? UPDATE_SUCCESS_TTL_MS
		this._failureBackoffMs = options.failureBackoffMs ?? UPDATE_FAILURE_BACKOFF_MS
		this._fetchTimeoutMs = options.fetchTimeoutMs ?? UPDATE_FETCH_TIMEOUT_MS
	}

	private _config(): UpdateConfig {
		try {
			const config = this._getConfig() as Partial<UpdateConfig> | undefined
			return {
				channel: typeof config?.channel === 'string' ? config.channel : 'latest',
				autoCheck: config?.autoCheck !== false,
				registry: typeof config?.registry === 'string' ? config.registry : '',
			}
		} catch {
			return { channel: 'latest', autoCheck: true, registry: '' }
		}
	}

	private _warnSafe(message: string, error?: unknown): void {
		try {
			this._warn?.(message, error)
		} catch {
			// Warnings must never propagate to the caller.
		}
	}

	/** Whether background auto-check is enabled in the current config (default true). */
	autoCheckEnabled(): boolean {
		return this._config().autoCheck !== false
	}

	/** Start the daily low-frequency checks when `update.autoCheck` is enabled. */
	syncAutoCheck(): void {
		if (this._disposed) return
		if (this.autoCheckEnabled()) {
			if (!this._started) this.start()
		} else {
			this.stop()
		}
	}

	/** Start background scheduling: one randomized initial check, then every 24h with jitter. */
	start(): void {
		if (this._started || this._disposed) return
		this._started = true
		this._schedule(this._initialDelay(), () => this._fireAutoCheck())
	}

	/** Stop background scheduling and clear the pending timer. */
	stop(): void {
		this._started = false
		if (this._timer !== null) {
			try {
				this._clearTimeout(this._timer)
			} catch {
				// ignore
			}
			this._timer = null
		}
	}

	/** Stop scheduling and release cached/inflight state. */
	dispose(): void {
		this.stop()
		this._disposed = true
		this._cache.clear()
		this._inflight.clear()
	}

	private _initialDelay(): number {
		const min = Math.min(this._initialDelayMinMs, this._initialDelayMaxMs)
		const max = Math.max(this._initialDelayMinMs, this._initialDelayMaxMs)
		const r = Math.min(1, Math.max(0, this._random()))
		return Math.round(min + r * (max - min))
	}

	private _nextDelay(): number {
		const r = Math.min(1, Math.max(0, this._random()))
		return Math.round(this._intervalMs + r * this._dailyJitterMs)
	}

	private _schedule(delay: number, fn: () => void): void {
		const handle = this._setTimeout(() => {
			this._timer = null
			fn()
		}, Math.max(0, Math.floor(delay)))
		this._timer = handle
		try {
			;(handle as { unref?: () => void } | null)?.unref?.()
		} catch {
			// Timer unref is best-effort on non-Node timers.
		}
	}

	private _fireAutoCheck(): void {
		if (!this._started || this._disposed) return
		if (!this.autoCheckEnabled()) {
			this.stop()
			return
		}
		const finish = () => {
			if (!this._started || this._disposed) return
			if (!this.autoCheckEnabled()) {
				this.stop()
				return
			}
			this._schedule(this._nextDelay(), () => this._fireAutoCheck())
		}
		void this.check({})
			.then((result) => {
				if (result.error) this._warnSafe(`background update check failed: ${result.error.message}`)
			})
			.catch((error) => {
				this._warnSafe('background update check failed', error)
			})
			.finally(finish)
	}

	/** Query the npm registry (or cached result) for the target channel. */
	async check(params: UpdateCheckParams = {}): Promise<UpdateCheckResult> {
		const config = this._config()
		const checkedAt = this._now()
		let channel: 'latest' | 'beta'
		if (params.channel !== undefined) {
			const normalized = normalizeUpdateChannel(params.channel)
			if (normalized === null) {
				return {
					currentVersion: this._currentVersion,
					channel: normalizeUpdateChannel(config.channel) ?? 'latest',
					latestVersion: null,
					updateAvailable: null,
					checkedAt,
					error: {
						code: 'invalid-channel',
						message: `channel must be latest or beta (got ${JSON.stringify(params.channel)})`,
					},
				}
			}
			channel = normalized
		} else {
			channel = normalizeUpdateChannel(config.channel) ?? 'latest'
		}

		const registryInput =
			typeof params.registry === 'string' && params.registry.trim() !== ''
				? params.registry.trim()
				: config.registry.trim() !== ''
					? config.registry.trim()
					: DEFAULT_REGISTRY
		const registry = registryInput.replace(/\/+$/, '')
		try {
			const parsed = new URL(registry)
			if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') throw new Error('bad protocol')
		} catch {
			return {
				currentVersion: this._currentVersion,
				channel,
				latestVersion: null,
				updateAvailable: null,
				checkedAt,
				error: { code: 'invalid-registry', message: `invalid registry URL ${JSON.stringify(registryInput)}` },
			}
		}

		const key = `${registry}\u0000${channel}`
		if (params.force !== true) {
			const cached = this._cache.get(key)
			if (cached !== undefined && cached.expiresAt > checkedAt) return { ...cached.result }
			const inflight = this._inflight.get(key)
			if (inflight !== undefined) return { ...(await inflight) }
		}

		const run = this._performCheck(channel, registry, key)
		this._inflight.set(key, run)
		try {
			return { ...(await run) }
		} finally {
			this._inflight.delete(key)
		}
	}

	private _failure(
		channel: 'latest' | 'beta',
		checkedAt: number,
		code: string,
		message: string,
	): UpdateCheckResult {
		return {
			currentVersion: this._currentVersion,
			channel,
			latestVersion: null,
			updateAvailable: null,
			checkedAt,
			error: { code, message: message.slice(0, 200) },
		}
	}

	private async _performCheck(
		channel: 'latest' | 'beta',
		registry: string,
		key: string,
	): Promise<UpdateCheckResult> {
		const checkedAt = this._now()
		const remember = (result: UpdateCheckResult): UpdateCheckResult => {
			const ok = result.error === undefined
			const ttl = ok ? this._cacheTtlMs : this._failureBackoffMs
			this._cache.set(key, { result, expiresAt: checkedAt + ttl })
			return result
		}

		const url = `${registry}/${PACKAGE_NAME.replace('/', '%2F')}`
		const signal = AbortSignal.timeout(this._fetchTimeoutMs)
		let response: Response
		try {
			response = await this._fetch(url, {
				method: 'GET',
				headers: { accept: 'application/json' },
				signal,
			})
		} catch (error) {
			if (isTimeout(error, signal)) {
				return remember(this._failure(channel, checkedAt, 'timeout', `registry request timed out after ${this._fetchTimeoutMs}ms`))
			}
			return remember(
				this._failure(channel, checkedAt, 'connection-failed', `registry request failed: ${errorMessage(error)}`),
			)
		}

		if (!response.ok) {
			return remember(
				this._failure(channel, checkedAt, 'http-error', `registry returned HTTP ${response.status}`),
			)
		}

		let rawText: string
		try {
			rawText = await response.text()
		} catch (error) {
			if (isTimeout(error, signal)) {
				return remember(this._failure(channel, checkedAt, 'timeout', `registry request timed out after ${this._fetchTimeoutMs}ms`))
			}
			return remember(
				this._failure(channel, checkedAt, 'connection-failed', `registry response read failed: ${errorMessage(error)}`),
			)
		}

		let payload: unknown
		try {
			payload = JSON.parse(rawText)
		} catch {
			return remember(this._failure(channel, checkedAt, 'malformed-response', 'registry response was not valid JSON'))
		}
		const distTags = (payload as { 'dist-tags'?: unknown } | null)?.['dist-tags']
		const tagValue =
			distTags !== null && typeof distTags === 'object'
				? (distTags as Record<string, unknown>)[channel]
				: undefined
		if (typeof tagValue !== 'string' || tagValue.trim() === '') {
			return remember(
				this._failure(channel, checkedAt, 'missing-tag', `registry response is missing dist-tags.${channel}`),
			)
		}

		const latestVersion = tagValue.trim()
		if (parseVersion(latestVersion) === null) {
			return remember(
				this._failure(
					channel,
					checkedAt,
					'malformed-response',
					`registry dist-tags.${channel} is not a valid version: ${JSON.stringify(latestVersion)}`,
				),
			)
		}
		const updateAvailable = compareVersions(latestVersion, this._currentVersion) > 0
		const result: UpdateCheckResult = {
			currentVersion: this._currentVersion,
			channel,
			latestVersion,
			updateAvailable,
			checkedAt,
			releaseUrl: releaseUrlFor(latestVersion),
		}
		return remember(result)
	}
}
