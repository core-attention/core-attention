/**
 * Opt-in, bounded debug JSONL recorder reusing {@link JsonlStore}.
 *
 * Disabled by default with zero file I/O. Records are single-line JSON with
 * `{ v: 1, ts, kind, sessionId? }`; secrets and message content are never
 * written unless `includeContent` is enabled, and even then only as a
 * redacted, truncated `contentPreview`. Write failures disable the sink and
 * warn once — they never throw into the model turn.
 *
 * @module @core-attention/runtime/debug-log
 */

import { homedir } from 'node:os'
import { join } from 'node:path'
import { JsonlStore } from './storage.js'

export type DebugLevel = 'summary' | 'verbose'

export interface DebugSettings {
	enabled: boolean
	level: DebugLevel
	events: readonly string[]
	includeContent: boolean
	maxPreviewChars: number
	path: string
	maxBytes: number
	rotateKeep: number
}

export interface DebugRecord {
	v: 1
	ts: number
	kind: string
	sessionId?: string
	[key: string]: unknown
}

export interface DebugLogOptions {
	/** Live settings reader; re-read on every operation so config hot-reloads apply immediately. */
	getSettings: () => DebugSettings
	/** Sanitized warning sink (called at most once for a broken sink). */
	warn?: (message: string, error?: unknown) => void
	/** Known secret values (e.g. resolved embedding apiKey) to scrub from any recorded string. */
	getSecrets?: () => readonly (string | null | undefined)[]
	/** Environment used to resolve the default DSH storage path. Defaults to `process.env`. */
	env?: Record<string, string | undefined>
}

const FALLBACK_EVENTS = [
	'window',
	'decision',
	'transition',
	'offload',
	'recall',
	'embedding',
	'tools',
	'errors',
	'config',
	'session',
]

const DEFAULT_MAX_PREVIEW_CHARS = 200
const DEFAULT_MAX_BYTES = 8388608
const DEFAULT_ROTATE_KEEP = 2
const MAX_STRING_CHARS = 4000
const MAX_DEPTH = 8
const MAX_ARRAY_ITEMS = 500

const REDACTED = '[REDACTED]'

/** Resolve `debug.path`; empty means `$DSH_HOME/storages/core-attention/debug.jsonl` (or `~/.dsh/...`). */
export function resolveDebugLogPath(
	configuredPath: string | undefined | null,
	env: Record<string, string | undefined> = process.env,
): string {
	const configured = typeof configuredPath === 'string' ? configuredPath.trim() : ''
	if (configured !== '') return configured
	const rawHome = env?.DSH_HOME
	const dshHome =
		typeof rawHome === 'string' && rawHome.trim() !== '' ? rawHome.trim() : join(homedir(), '.dsh')
	return join(dshHome, 'storages', 'core-attention', 'debug.jsonl')
}

/** Scrub known secret values and common credential patterns from a string. */
export function redactSecrets(
	text: string,
	secrets: readonly (string | null | undefined)[] = [],
): string {
	if (typeof text !== 'string' || text === '') return typeof text === 'string' ? text : ''
	let out = text
	for (const secret of secrets ?? []) {
		if (typeof secret !== 'string') continue
		const value = secret.trim()
		if (value.length < 3) continue
		if (out.includes(value)) out = out.split(value).join(REDACTED)
	}
	out = out.replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, `Bearer ${REDACTED}`)
	out = out.replace(/\bsk-[A-Za-z0-9_-]{8,}\b/g, REDACTED)
	out = out.replace(
		/((?:api[_-]?key|authorization|token|secret|password)"?\s*[:=]\s*)("[^"]*"|'[^']*'|[^\s,;}]+)/gi,
		(_match, prefix: string) => `${prefix}${REDACTED}`,
	)
	return out
}

const SECRET_KEY_RE = /^(?:api[_-]?key|authorization|token|secret|password)$/i

function isPlainObject(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function finiteNonNegativeInteger(value: unknown, fallback: number): number {
	return typeof value === 'number' && Number.isFinite(value) && Number.isInteger(value) && value >= 0
		? value
		: fallback
}

function eventCategoryOf(kind: string): string | null {
	switch (kind) {
		case 'window':
		case 'decision':
		case 'transition':
		case 'offload':
		case 'recall':
		case 'embedding':
		case 'config':
		case 'session':
			return kind
		case 'tool':
			return 'tools'
		case 'error':
			return 'errors'
		default:
			return null
	}
}

function sanitizeValue(
	value: unknown,
	secrets: readonly (string | null | undefined)[],
	seen: WeakSet<object>,
	depth: number,
): unknown {
	if (value === null || value === undefined) return value === undefined ? undefined : null
	const type = typeof value
	if (type === 'string') {
		const redacted = redactSecrets(value as string, secrets)
		return redacted.length > MAX_STRING_CHARS ? `${redacted.slice(0, MAX_STRING_CHARS)}…` : redacted
	}
	if (type === 'number') return Number.isFinite(value as number) ? value : null
	if (type === 'boolean') return value
	if (type === 'bigint') return String(value)
	if (type === 'function' || type === 'symbol') return undefined
	if (depth >= MAX_DEPTH) return '[MaxDepth]'
	if (Array.isArray(value)) {
		if (seen.has(value)) return '[Circular]'
		seen.add(value)
		const out: unknown[] = []
		for (const item of value.slice(0, MAX_ARRAY_ITEMS)) {
			out.push(sanitizeValue(item, secrets, seen, depth + 1))
		}
		seen.delete(value)
		return out
	}
	if (value instanceof Error) {
		return {
			name: value.name,
			message: redactSecrets(value.message, secrets).slice(0, MAX_STRING_CHARS),
			...(typeof value.stack === 'string'
				? { stack: redactSecrets(value.stack, secrets).slice(0, MAX_STRING_CHARS) }
				: {}),
		}
	}
	if (typeof value === 'object') {
		const obj = value as Record<string, unknown>
		if (seen.has(obj)) return '[Circular]'
		seen.add(obj)
		const out: Record<string, unknown> = {}
		for (const [key, entry] of Object.entries(obj)) {
			if (SECRET_KEY_RE.test(key)) {
				if (entry !== undefined && entry !== null && entry !== '') out[key] = REDACTED
				continue
			}
			const clean = sanitizeValue(entry, secrets, seen, depth + 1)
			if (clean !== undefined) out[key] = clean
		}
		seen.delete(obj)
		return out
	}
	return undefined
}

export class DebugLog {
	private readonly _getSettings: () => DebugSettings
	private readonly _warn: ((message: string, error?: unknown) => void) | undefined
	private readonly _getSecrets: (() => readonly (string | null | undefined)[]) | undefined
	private readonly _env: Record<string, string | undefined>
	private _store: JsonlStore | null = null
	private _storeKey = ''
	private _failed = false
	private _failedKey = ''
	private _warnedFailure = false

	constructor(options: DebugLogOptions) {
		if (!options || typeof options.getSettings !== 'function') {
			throw new TypeError('DebugLog requires a getSettings() function')
		}
		this._getSettings = options.getSettings
		this._warn = options.warn
		this._getSecrets = options.getSecrets
		this._env = options.env ?? process.env
	}

	private _readSettings(): {
		enabled: boolean
		level: DebugLevel
		events: string[]
		includeContent: boolean
		maxPreviewChars: number
		path: string
		maxBytes: number
		rotateKeep: number
	} {
		let raw: Partial<DebugSettings> | undefined
		try {
			raw = this._getSettings() ?? {}
		} catch {
			raw = {}
		}
		return {
			enabled: raw.enabled === true,
			level: raw.level === 'verbose' ? 'verbose' : 'summary',
			events: Array.isArray(raw.events) ? raw.events.filter((e): e is string => typeof e === 'string') : FALLBACK_EVENTS,
			includeContent: raw.includeContent === true,
			maxPreviewChars: finiteNonNegativeInteger(raw.maxPreviewChars, DEFAULT_MAX_PREVIEW_CHARS),
			path: typeof raw.path === 'string' ? raw.path : '',
			maxBytes: finiteNonNegativeInteger(raw.maxBytes, DEFAULT_MAX_BYTES),
			rotateKeep: finiteNonNegativeInteger(raw.rotateKeep, DEFAULT_ROTATE_KEEP),
		}
	}

	private _secrets(): (string | null | undefined)[] {
		let values: readonly (string | null | undefined)[] = []
		try {
			values = this._getSecrets?.() ?? []
		} catch {
			values = []
		}
		return Array.isArray(values) ? [...values] : []
	}

	/** Whether the debug sink is currently enabled (zero I/O). */
	enabled(): boolean {
		return this._readSettings().enabled
	}

	/** Whether verbose detail records should be emitted. */
	verbose(): boolean {
		const settings = this._readSettings()
		return settings.enabled && settings.level === 'verbose'
	}

	/** Resolved output path for the current settings (even while disabled). */
	path(): string {
		return resolveDebugLogPath(this._readSettings().path, this._env)
	}

	private _storeConfigKey(
		settings: ReturnType<DebugLog['_readSettings']>,
		path: string,
	): string {
		return `${path}\u0000${settings.maxBytes}\u0000${settings.rotateKeep}`
	}

	private _ensureStore(settings: ReturnType<DebugLog['_readSettings']>, path: string): JsonlStore {
		const key = this._storeConfigKey(settings, path)
		if (this._store !== null && this._storeKey === key) return this._store
		try {
			this._store?.close()
		} catch {
			// best-effort lifecycle cleanup
		}
		let store: JsonlStore
		try {
			store = new JsonlStore({ path, maxBytes: settings.maxBytes, rotateKeep: settings.rotateKeep })
		} catch (error) {
			this._failed = true
			this._failedKey = key
			this._warnFailure('debug log sink disabled (invalid configuration)', error)
			// Keep a disabled store to satisfy the return type without touching disk.
			store = new JsonlStore()
		}
		this._store = store
		this._storeKey = key
		return store
	}

	private _warnFailure(message: string, error?: unknown): void {
		if (this._warnedFailure) return
		this._warnedFailure = true
		try {
			this._warn?.(message, error)
		} catch {
			// Warning sinks must never break the caller.
		}
	}

	/** Emit one debug record. Never throws and performs zero I/O while disabled. */
	record(
		kind: string,
		payload: Record<string, unknown> = {},
		opts: { level?: DebugLevel; sessionId?: string } = {},
	): void {
		if (typeof kind !== 'string' || kind === '') return
		const settings = this._readSettings()
		if (!settings.enabled) return
		const level: DebugLevel = opts?.level === 'verbose' ? 'verbose' : 'summary'
		if (level === 'verbose' && settings.level !== 'verbose') return

		const category = eventCategoryOf(kind)
		const events = settings.events
		if (category === null) {
			if (!events.includes(kind)) return
		} else if (category === 'session') {
			if (!events.includes('session') && !events.includes('config')) return
		} else if (!events.includes(category)) {
			return
		}

		const path = resolveDebugLogPath(settings.path, this._env)
		const key = this._storeConfigKey(settings, path)
		if (this._failed) {
			if (this._failedKey === key) return
			// A path/rotation config change resets the disabled sink.
			this._failed = false
			this._failedKey = ''
			this._warnedFailure = false
		}

		try {
			const store = this._ensureStore(settings, path)
			if (!store.enabled) return
			const secrets = this._secrets()
			const source = isPlainObject(payload) ? payload : {}
			const sanitized = sanitizeValue(source, secrets, new WeakSet<object>(), 0)
			const cleanPayload = isPlainObject(sanitized) ? sanitized : {}
			const sessionId =
				typeof opts?.sessionId === 'string' && opts.sessionId !== ''
					? opts.sessionId
					: typeof cleanPayload.sessionId === 'string' && cleanPayload.sessionId !== ''
						? cleanPayload.sessionId
						: undefined
			const record: DebugRecord = {
				...cleanPayload,
				v: 1,
				ts: Date.now(),
				kind,
				...(sessionId !== undefined ? { sessionId } : {}),
			}
			store.append(record)
		} catch (error) {
			this._failed = true
			this._failedKey = key
			try {
				this._store?.close()
			} catch {
				// ignore
			}
			this._store = null
			this._storeKey = ''
			this._warnFailure('debug log write failed; disabling debug sink', error)
		}
	}

	/** Redact a string with configured secrets and credential patterns. */
	redact(text: string): string {
		return redactSecrets(String(text ?? ''), this._secrets())
	}

	/**
	 * Build a redacted, truncated content preview. Returns `undefined` when
	 * `includeContent` is false or `maxPreviewChars` is 0.
	 */
	preview(text: string): string | undefined {
		const settings = this._readSettings()
		if (!settings.includeContent) return undefined
		if (typeof text !== 'string' || text === '') return undefined
		if (settings.maxPreviewChars <= 0) return undefined
		const redacted = redactSecrets(text, this._secrets())
		return redacted.length > settings.maxPreviewChars
			? redacted.slice(0, settings.maxPreviewChars)
			: redacted
	}

	/** Release any cached store state. */
	close(): void {
		try {
			this._store?.close()
		} catch {
			// best effort
		}
		this._store = null
		this._storeKey = ''
	}
}
