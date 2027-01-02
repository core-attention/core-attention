/**
 * Centralized settings resolution with precedence:
 *   explicit config > environment > preset > built-in default
 *
 * Reads `CORE_ATTENTION_*` environment variables.
 *
 * @module @core-attention/core/settings
 */

import type { GuardPolicy } from './guards.js'
import { resolvePlan, windowCap } from './pyramid.js'
import type { WindowPlan } from './pyramid.js'
import type { ModelWindowInfo } from './protocol.js'
import { resolveEffectiveWindow } from './window-fit.js'
import type { EffectiveWindowResolution } from './window-fit.js'

export type BudgetPresetName = 'fusion' | 'tight' | 'long' | 'ultra'
export type PresetName = BudgetPresetName | 'observe'
export type SessionScope = 'subagent' | 'all'
export type DebugLevel = 'summary' | 'verbose'
export type UpdateChannel = 'latest' | 'beta'
export type SettingsMode = 'simple' | 'advanced'

export const DEFAULT_PRESET: PresetName = 'ultra'

/** Ordered budget profiles surfaced in settings UI. */
export const BUDGET_PRESETS: readonly BudgetPresetName[] = Object.freeze([
	'tight',
	'fusion',
	'long',
	'ultra',
])

/** Debug event categories exposed in settings (tools/errors cover `tool`/`error` kinds). */
export const DEFAULT_DEBUG_EVENTS: readonly string[] = Object.freeze([
	'window',
	'decision',
	'transition',
	'offload',
	'recall',
	'embedding',
	'tools',
	'errors',
	'config',
])

/** All debug categories accepted in `debug.events` (including session lifecycle). */
export const DEBUG_EVENT_CATEGORIES: readonly string[] = Object.freeze([
	...DEFAULT_DEBUG_EVENTS,
	'session',
])

export const PRESETS: Readonly<Record<PresetName, Record<string, unknown>>> = Object.freeze({
	tight: Object.freeze({
		window: Object.freeze({ coreMemory: 2048, heavy: 4096, mid: 6144, light: 0, work: 32768 }),
		growthFloorTokens: 4096,
		guards: Object.freeze({ retainTailTokens: 6144 }),
	}),
	fusion: Object.freeze({
		window: Object.freeze({ coreMemory: 4096, heavy: 8192, mid: 12288, light: 0, work: 65536 }),
		growthFloorTokens: 8192,
		guards: Object.freeze({ retainTailTokens: 8192 }),
	}),
	long: Object.freeze({
		window: Object.freeze({ coreMemory: 8192, heavy: 16384, mid: 16384, light: 16384, work: 106496 }),
		growthFloorTokens: 12288,
		guards: Object.freeze({ retainTailTokens: 12288 }),
	}),
	ultra: Object.freeze({
		window: Object.freeze({ coreMemory: 8192, heavy: 24576, mid: 24576, light: 24576, work: 163840 }),
		growthFloorTokens: 16384,
		guards: Object.freeze({ retainTailTokens: 16384 }),
	}),
	// Legacy compatibility alias: `preset: observe` resolves to DEFAULT_PRESET + observeOnly: true.
	observe: Object.freeze({ observeOnly: true }),
})

/** Core Attention environment variables. */
export const ENV = Object.freeze({
	preset: 'CORE_ATTENTION_PRESET',
	observeOnly: 'CORE_ATTENTION_OBSERVE_ONLY',
	auto: 'CORE_ATTENTION_AUTO',
	localFold: 'CORE_ATTENTION_LOCAL_FOLD',
	sessionScope: 'CORE_ATTENTION_SESSION_SCOPE',
	work: 'CORE_ATTENTION_WORK',
	heavy: 'CORE_ATTENTION_HEAVY',
	mid: 'CORE_ATTENTION_MID',
	light: 'CORE_ATTENTION_LIGHT',
	coreMemory: 'CORE_ATTENTION_CORE_MEMORY',
	recallEnabled: 'CORE_ATTENTION_RECALL_ENABLED',
	recallTopK: 'CORE_ATTENTION_RECALL_TOP_K',
	ledgerEnabled: 'CORE_ATTENTION_LEDGER_ENABLED',
	ledgerPath: 'CORE_ATTENTION_LEDGER_PATH',
	storageMaxBytes: 'CORE_ATTENTION_STORAGE_MAX_BYTES',
	guardsMinPrefix: 'CORE_ATTENTION_GUARDS_MIN_PREFIX',
	guardsRetainTail: 'CORE_ATTENTION_GUARDS_RETAIN_TAIL',
	guardsStopLine: 'CORE_ATTENTION_GUARDS_STOP_LINE',
	guardsProtectReasoning: 'CORE_ATTENTION_GUARDS_PROTECT_REASONING',
	allowHeavySelfMerge: 'CORE_ATTENTION_ALLOW_HEAVY_SELF_MERGE',
	offloadEnabled: 'CORE_ATTENTION_OFFLOAD_ENABLED',
	offloadThreshold: 'CORE_ATTENTION_OFFLOAD_THRESHOLD',
	embeddingEnabled: 'CORE_ATTENTION_EMBEDDING_ENABLED',
	embeddingBaseURL: 'CORE_ATTENTION_EMBEDDING_BASE_URL',
	embeddingModel: 'CORE_ATTENTION_EMBEDDING_MODEL',
	embeddingApiKeyEnv: 'CORE_ATTENTION_EMBEDDING_API_KEY_ENV',
	embeddingApiKey: 'CORE_ATTENTION_EMBEDDING_API_KEY',
	embeddingDimensions: 'CORE_ATTENTION_EMBEDDING_DIMENSIONS',
	embeddingTimeoutMs: 'CORE_ATTENTION_EMBEDDING_TIMEOUT_MS',
	embeddingVectorWeight: 'CORE_ATTENTION_EMBEDDING_VECTOR_WEIGHT',
	embeddingRrfK: 'CORE_ATTENTION_EMBEDDING_RRF_K',
	debugEnabled: 'CORE_ATTENTION_DEBUG',
	debugLevel: 'CORE_ATTENTION_DEBUG_LEVEL',
	debugPath: 'CORE_ATTENTION_DEBUG_PATH',
	debugIncludeContent: 'CORE_ATTENTION_DEBUG_INCLUDE_CONTENT',
	debugMaxBytes: 'CORE_ATTENTION_DEBUG_MAX_BYTES',
	debugRotateKeep: 'CORE_ATTENTION_DEBUG_ROTATE_KEEP',
	updateChannel: 'CORE_ATTENTION_UPDATE_CHANNEL',
	updateAutoCheck: 'CORE_ATTENTION_UPDATE_AUTO_CHECK',
	uiShowStatusPill: 'CORE_ATTENTION_UI_SHOW_STATUS_PILL',
	uiSettingsMode: 'CORE_ATTENTION_UI_SETTINGS_MODE',
})

export interface ResolvedOffloadSettings {
	enabled: boolean
	thresholdTokens: number
	errorThresholdTokens: number
	hardCharLimit: number
}

export interface ResolvedEmbeddingSettings {
	enabled: boolean
	baseURL: string
	model: string
	apiKeyEnv: string
	apiKey: string
	/** Embedding vector dimensions; `0` means the model's default. */
	dimensions: number
	timeoutMs: number
	/** Relative weight of the vector leg in hybrid fusion, clamped to `[0, 1]`. */
	vectorWeight: number
	/** Reciprocal-rank-fusion smoothing constant. */
	rrfK: number
}

export interface ResolvedRecallSettings {
	enabled: boolean
	topK: number
	injectTopK: number
	maxBlockTokens: number
	salienceWeight: number | undefined
	halfLifeSeqs: number | undefined
	embedding: ResolvedEmbeddingSettings
}

export interface ResolvedLedgerSettings {
	enabled: boolean
	path: string
	maxBytes: number
	rotateKeep: number
}

export interface ResolvedStorageSettings {
	maxBytes: number
	rotateKeep: number
}

export interface ResolvedDebugSettings {
	enabled: boolean
	level: DebugLevel
	events: string[]
	includeContent: boolean
	maxPreviewChars: number
	path: string
	maxBytes: number
	rotateKeep: number
}

export interface ResolvedUpdateSettings {
	channel: UpdateChannel
	autoCheck: boolean
	registry: string
}

export interface ResolvedUiSettings {
	showStatusPill: boolean
	settingsMode: SettingsMode
}

export interface ResolvedBudget {
	maxTokens: number
	headroomTokens: number
	thresholdRatio: number | undefined
	explicit: {
		maxTokens: boolean
		headroomTokens: boolean
		thresholdRatio: boolean
	}
}

export interface ResolvedSettings {
	preset: PresetName
	observeOnly: boolean
	plan: WindowPlan & {
		guards: GuardPolicy
		offload: { enabled: boolean; thresholdTokens: number }
	}
	guards: GuardPolicy
	offload: ResolvedOffloadSettings
	recall: ResolvedRecallSettings
	ledger: ResolvedLedgerSettings
	storage: ResolvedStorageSettings
	debug: ResolvedDebugSettings
	update: ResolvedUpdateSettings
	ui: ResolvedUiSettings
	sessionScope: SessionScope
	disabledWorkspaces: string[]
	budget: ResolvedBudget
	budgetReconciled: boolean
	/** True when explicit config or environment supplied any `window.*` value over the preset profile. */
	windowOverridden: boolean
	/** Model-window-aware clamping metadata (always populated by `resolveSettings`). */
	effectiveWindow: EffectiveWindowResolution
	warnings: string[]
}

/** Optional second-argument side-channel accepted by {@link resolveSettings}. */
export interface ResolveSettingsOptions {
	/** Active model context window metadata supplied by the host. */
	modelWindow?: ModelWindowInfo | null
}

const OFFLOAD_DEFAULTS: Readonly<ResolvedOffloadSettings> = Object.freeze({
	enabled: false,
	thresholdTokens: 12000,
	errorThresholdTokens: 8000,
	hardCharLimit: 200000,
})

const RECALL_DEFAULTS = Object.freeze({
	enabled: true,
	topK: 8,
	injectTopK: 3,
	maxBlockTokens: 1024,
})

const EMBEDDING_DEFAULTS: Readonly<ResolvedEmbeddingSettings> = Object.freeze({
	enabled: false,
	baseURL: '',
	model: '',
	apiKeyEnv: '',
	apiKey: '',
	dimensions: 0,
	timeoutMs: 5000,
	vectorWeight: 0.6,
	rrfK: 60,
})

const LEDGER_DEFAULTS: Readonly<ResolvedLedgerSettings> = Object.freeze({
	enabled: true,
	path: '',
	maxBytes: 0,
	rotateKeep: 3,
})

const DEBUG_DEFAULTS: Readonly<Omit<ResolvedDebugSettings, 'events'>> = Object.freeze({
	enabled: false,
	level: 'summary',
	includeContent: false,
	maxPreviewChars: 200,
	path: '',
	maxBytes: 8388608,
	rotateKeep: 2,
})

const UPDATE_DEFAULTS: Readonly<ResolvedUpdateSettings> = Object.freeze({
	channel: 'latest',
	autoCheck: true,
	registry: '',
})

const UI_DEFAULTS: Readonly<ResolvedUiSettings> = Object.freeze({
	showStatusPill: true,
	settingsMode: 'simple',
})

const GUARD_DEFAULTS: Readonly<GuardPolicy> = Object.freeze({
	minPrefixTokens: 0,
	retainTailTokens: 0,
	stopLineTokens: 0,
	protectReasoningPrefix: true,
})

const BOOLEAN_TRUE = new Set(['1', 'true', 'yes', 'on'])
const BOOLEAN_FALSE = new Set(['0', 'false', 'no', 'off'])

function isPlainObject(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function finiteUnitInterval(value: unknown): number | undefined {
	return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1 ? value : undefined
}

function nonNegativeInteger(value: unknown): number | undefined {
	return typeof value === 'number' && Number.isFinite(value) && Number.isInteger(value) && value >= 0
		? value
		: undefined
}

function finiteNonNegative(value: unknown): number | undefined {
	return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined
}

function finitePositive(value: unknown): number | undefined {
	return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined
}

function cloneValue(value: unknown): unknown {
	if (Array.isArray(value)) return value.map(cloneValue)
	if (isPlainObject(value)) {
		const out: Record<string, unknown> = {}
		for (const [key, entry] of Object.entries(value)) {
			if (entry !== undefined) out[key] = cloneValue(entry)
		}
		return out
	}
	return value
}

function deepMerge(base: Record<string, unknown>, over: Record<string, unknown>): Record<string, unknown> {
	const out = (isPlainObject(base) ? cloneValue(base) : {}) as Record<string, unknown>
	if (!isPlainObject(over)) return out
	for (const [key, value] of Object.entries(over)) {
		if (value === undefined) continue
		if (isPlainObject(value) && isPlainObject(out[key])) out[key] = deepMerge(out[key], value)
		else out[key] = cloneValue(value)
	}
	return out
}

/** Parse environment variables into a nested partial config plus warnings. */
export function parseEnv(env: Record<string, string | undefined> = {}): {
	config: Record<string, unknown>
	warnings: string[]
} {
	const source = env ?? {}
	const config: Record<string, unknown> = {}
	const warnings: string[] = []

	const read = (key: keyof typeof ENV): { name: string; raw: string } | undefined => {
		const name = ENV[key]
		const raw = source[name]
		if (raw !== undefined && raw !== null) return { name, raw: String(raw) }
		return undefined
	}

	const set = (path: string[], value: unknown): void => {
		let target = config
		for (let i = 0; i < path.length - 1; i += 1) {
			const k = path[i]
			if (!isPlainObject(target[k])) target[k] = {}
			target = target[k] as Record<string, unknown>
		}
		target[path[path.length - 1]] = value
	}

	const boolean = (key: keyof typeof ENV, path: string[]): void => {
		const found = read(key)
		if (!found) return
		const value = found.raw.trim().toLowerCase()
		if (BOOLEAN_TRUE.has(value)) set(path, true)
		else if (BOOLEAN_FALSE.has(value)) set(path, false)
		else warnings.push(`${found.name}: ignoring invalid boolean ${JSON.stringify(found.raw)}`)
	}

	const number = (
		key: keyof typeof ENV,
		path: string[],
		{ positive = false, integer = false, min, max, clamp = false }: {
			positive?: boolean
			integer?: boolean
			min?: number
			max?: number
			/** When true, out-of-range finite values are clamped instead of rejected. */
			clamp?: boolean
		} = {},
	): void => {
		const found = read(key)
		if (!found) return
		const text = found.raw.trim()
		const value = text === '' ? Number.NaN : Number(text)
		const inRange = (v: number): boolean =>
			Number.isFinite(v) &&
			(!integer || Number.isInteger(v)) &&
			(positive ? v > 0 : v >= (min ?? 0)) &&
			(max === undefined || v <= max)

		if (Number.isFinite(value) && clamp && (min !== undefined || max !== undefined)) {
			const low = min ?? (positive ? Number.MIN_VALUE : 0)
			const clamped = Math.min(max ?? Number.POSITIVE_INFINITY, Math.max(low, value))
			if (inRange(clamped)) {
				set(path, clamped)
				return
			}
		}

		if (!inRange(value)) {
			warnings.push(`${found.name}: ignoring invalid number ${JSON.stringify(found.raw)}`)
			return
		}
		set(path, value)
	}

	const string = (key: keyof typeof ENV, path: string[], { allowEmpty = false } = {}): void => {
		const found = read(key)
		if (!found) return
		const value = found.raw.trim()
		if (value === '' && !allowEmpty) {
			warnings.push(`${found.name}: ignoring empty value`)
			return
		}
		set(path, value)
	}

	/**
	 * Secret value parser: accepts empty strings cleanly and NEVER echoes the raw
	 * value into warnings or any diagnostic output.
	 */
	const secret = (key: keyof typeof ENV, path: string[]): void => {
		const found = read(key)
		if (!found) return
		set(path, found.raw.trim())
	}

	string('preset', ['preset'])
	boolean('observeOnly', ['observeOnly'])
	boolean('auto', ['auto'])
	boolean('localFold', ['localFold'])
	string('sessionScope', ['sessionScope'])
	number('work', ['window', 'work'])
	number('heavy', ['window', 'heavy'])
	number('mid', ['window', 'mid'])
	number('light', ['window', 'light'])
	number('coreMemory', ['window', 'coreMemory'])
	boolean('recallEnabled', ['recall', 'enabled'])
	number('recallTopK', ['recall', 'topK'], { positive: true })
	boolean('ledgerEnabled', ['ledger', 'enabled'])
	string('ledgerPath', ['ledger', 'path'], { allowEmpty: true })
	number('storageMaxBytes', ['storage', 'maxBytes'])
	number('guardsMinPrefix', ['guards', 'minPrefixTokens'])
	number('guardsRetainTail', ['guards', 'retainTailTokens'])
	number('guardsStopLine', ['guards', 'stopLineTokens'])
	boolean('guardsProtectReasoning', ['guards', 'protectReasoningPrefix'])
	boolean('allowHeavySelfMerge', ['allowHeavySelfMerge'])
	boolean('offloadEnabled', ['offload', 'enabled'])
	number('offloadThreshold', ['offload', 'thresholdTokens'], { positive: true })
	boolean('embeddingEnabled', ['recall', 'embedding', 'enabled'])
	string('embeddingBaseURL', ['recall', 'embedding', 'baseURL'], { allowEmpty: true })
	string('embeddingModel', ['recall', 'embedding', 'model'], { allowEmpty: true })
	string('embeddingApiKeyEnv', ['recall', 'embedding', 'apiKeyEnv'], { allowEmpty: true })
	secret('embeddingApiKey', ['recall', 'embedding', 'apiKey'])
	number('embeddingDimensions', ['recall', 'embedding', 'dimensions'], { integer: true, min: 0 })
	number('embeddingTimeoutMs', ['recall', 'embedding', 'timeoutMs'], { positive: true })
	number('embeddingVectorWeight', ['recall', 'embedding', 'vectorWeight'], { min: 0, max: 1, clamp: true })
	number('embeddingRrfK', ['recall', 'embedding', 'rrfK'], { positive: true })
	boolean('debugEnabled', ['debug', 'enabled'])
	string('debugLevel', ['debug', 'level'])
	string('debugPath', ['debug', 'path'], { allowEmpty: true })
	boolean('debugIncludeContent', ['debug', 'includeContent'])
	number('debugMaxBytes', ['debug', 'maxBytes'], { integer: true, min: 0 })
	number('debugRotateKeep', ['debug', 'rotateKeep'], { integer: true, min: 0 })
	string('updateChannel', ['update', 'channel'])
	boolean('updateAutoCheck', ['update', 'autoCheck'])
	boolean('uiShowStatusPill', ['ui', 'showStatusPill'])
	string('uiSettingsMode', ['ui', 'settingsMode'])

	return { config, warnings }
}

/** Reconcile host compaction budget with the pyramid window cap. */
export function resolveBudget(plan: WindowPlan, config: Record<string, unknown> = {}): ResolvedBudget {
	const source = config ?? {}
	const cap = windowCap(plan)
	const maxTokens = finitePositive(source.maxTokens)
	const headroomTokens = finitePositive(source.headroomTokens)
	const thresholdRatio = finitePositive(source.thresholdRatio)
	return {
		maxTokens: maxTokens ?? cap,
		headroomTokens: headroomTokens ?? cap,
		thresholdRatio,
		explicit: {
			maxTokens: maxTokens !== undefined,
			headroomTokens: headroomTokens !== undefined,
			thresholdRatio: thresholdRatio !== undefined,
		},
	}
}

function resolvePresetName(
	explicit: Record<string, unknown>,
	envConfig: Record<string, unknown>,
): { name: PresetName; legacyObserve: boolean; warning: string | null } {
	const requested = explicit.preset !== undefined ? explicit.preset : envConfig.preset
	if (requested === undefined) return { name: DEFAULT_PRESET, legacyObserve: false, warning: null }
	if (typeof requested === 'string' && Object.hasOwn(PRESETS, requested)) {
		if (requested === 'observe') {
			// Legacy `preset: observe` is normalized to the default budget profile
			// plus observeOnly (explicit/env observeOnly still win in the merge).
			return { name: DEFAULT_PRESET, legacyObserve: true, warning: null }
		}
		return { name: requested as PresetName, legacyObserve: false, warning: null }
	}
	return {
		name: DEFAULT_PRESET,
		legacyObserve: false,
		warning: `unknown preset ${JSON.stringify(requested)}; falling back to ${JSON.stringify(DEFAULT_PRESET)}`,
	}
}

function resolveGuards(merged: Record<string, unknown>): GuardPolicy {
	const source = isPlainObject(merged.guards) ? merged.guards : {}
	return {
		minPrefixTokens: finiteNonNegative(source.minPrefixTokens) ?? GUARD_DEFAULTS.minPrefixTokens,
		retainTailTokens: finiteNonNegative(source.retainTailTokens) ?? GUARD_DEFAULTS.retainTailTokens,
		stopLineTokens: finiteNonNegative(source.stopLineTokens) ?? GUARD_DEFAULTS.stopLineTokens,
		protectReasoningPrefix:
			typeof source.protectReasoningPrefix === 'boolean'
				? source.protectReasoningPrefix
				: GUARD_DEFAULTS.protectReasoningPrefix,
	}
}

function resolveOffload(merged: Record<string, unknown>): ResolvedOffloadSettings {
	const source = isPlainObject(merged.offload) ? merged.offload : {}
	return {
		enabled: typeof source.enabled === 'boolean' ? source.enabled : OFFLOAD_DEFAULTS.enabled,
		thresholdTokens: finitePositive(source.thresholdTokens) ?? OFFLOAD_DEFAULTS.thresholdTokens,
		errorThresholdTokens: finitePositive(source.errorThresholdTokens) ?? OFFLOAD_DEFAULTS.errorThresholdTokens,
		hardCharLimit: finitePositive(source.hardCharLimit) ?? OFFLOAD_DEFAULTS.hardCharLimit,
	}
}

/**
 * Resolve the effective embedding API key from either an inline `apiKey` or
 * the variable named by `apiKeyEnv`. Precedence: `apiKey` > `apiKeyEnv` > `''`.
 * Never logs the raw secret.
 */
export function resolveEmbeddingApiKey(
	embedding: Pick<ResolvedEmbeddingSettings, 'apiKey' | 'apiKeyEnv'>,
	env: Record<string, string | undefined> = process.env,
): string {
	const inline = typeof embedding?.apiKey === 'string' ? embedding.apiKey.trim() : ''
	if (inline !== '') return inline
	const envName = typeof embedding?.apiKeyEnv === 'string' ? embedding.apiKeyEnv.trim() : ''
	if (envName === '') return ''
	const fromEnv = env?.[envName]
	return typeof fromEnv === 'string' ? fromEnv.trim() : ''
}

function resolveEmbedding(merged: Record<string, unknown>): ResolvedEmbeddingSettings {
	const recallSource = isPlainObject(merged.recall) ? merged.recall : {}
	const source = isPlainObject(recallSource.embedding) ? recallSource.embedding : {}
	const asString = (value: unknown, fallback: string): string =>
		typeof value === 'string' ? value.trim() : fallback
	return {
		enabled: typeof source.enabled === 'boolean' ? source.enabled : EMBEDDING_DEFAULTS.enabled,
		baseURL: asString(source.baseURL, EMBEDDING_DEFAULTS.baseURL),
		model: asString(source.model, EMBEDDING_DEFAULTS.model),
		apiKeyEnv: asString(source.apiKeyEnv, EMBEDDING_DEFAULTS.apiKeyEnv),
		apiKey: asString(source.apiKey, EMBEDDING_DEFAULTS.apiKey),
		dimensions: nonNegativeInteger(source.dimensions) ?? EMBEDDING_DEFAULTS.dimensions,
		timeoutMs: finitePositive(source.timeoutMs) ?? EMBEDDING_DEFAULTS.timeoutMs,
		vectorWeight:
			finiteUnitInterval(source.vectorWeight) ??
			(typeof source.vectorWeight === 'number' && Number.isFinite(source.vectorWeight)
				? Math.min(1, Math.max(0, source.vectorWeight))
				: EMBEDDING_DEFAULTS.vectorWeight),
		rrfK: finitePositive(source.rrfK) ?? EMBEDDING_DEFAULTS.rrfK,
	}
}

function resolveRecall(merged: Record<string, unknown>): ResolvedRecallSettings {
	const source = isPlainObject(merged.recall) ? merged.recall : {}
	return {
		enabled: typeof source.enabled === 'boolean' ? source.enabled : RECALL_DEFAULTS.enabled,
		topK: finitePositive(source.topK) ?? RECALL_DEFAULTS.topK,
		injectTopK: finitePositive(source.injectTopK) ?? RECALL_DEFAULTS.injectTopK,
		maxBlockTokens: finitePositive(source.maxBlockTokens) ?? RECALL_DEFAULTS.maxBlockTokens,
		salienceWeight: finiteNonNegative(source.salienceWeight),
		halfLifeSeqs: finitePositive(source.halfLifeSeqs),
		embedding: resolveEmbedding(merged),
	}
}

function resolveLedger(merged: Record<string, unknown>): ResolvedLedgerSettings {
	const ledgerSource = isPlainObject(merged.ledger) ? merged.ledger : {}
	const storageSource = isPlainObject(merged.storage) ? merged.storage : {}
	return {
		enabled: typeof ledgerSource.enabled === 'boolean' ? ledgerSource.enabled : LEDGER_DEFAULTS.enabled,
		path: typeof ledgerSource.path === 'string' ? ledgerSource.path : LEDGER_DEFAULTS.path,
		maxBytes:
			finiteNonNegative(ledgerSource.maxBytes) ??
			finiteNonNegative(storageSource.maxBytes) ??
			LEDGER_DEFAULTS.maxBytes,
		rotateKeep:
			finiteNonNegative(ledgerSource.rotateKeep) ??
			finiteNonNegative(storageSource.rotateKeep) ??
			LEDGER_DEFAULTS.rotateKeep,
	}
}

function resolveStorage(merged: Record<string, unknown>): ResolvedStorageSettings {
	const storageSource = isPlainObject(merged.storage) ? merged.storage : {}
	return {
		maxBytes: finiteNonNegative(storageSource.maxBytes) ?? LEDGER_DEFAULTS.maxBytes,
		rotateKeep: finiteNonNegative(storageSource.rotateKeep) ?? LEDGER_DEFAULTS.rotateKeep,
	}
}

const WINDOW_KEYS = ['coreMemory', 'heavy', 'mid', 'light', 'work'] as const

function hasWindowOverride(source: unknown): boolean {
	if (!isPlainObject(source)) return false
	const windowConfig = source.window
	if (!isPlainObject(windowConfig)) return false
	return WINDOW_KEYS.some((key) => finiteNonNegative(windowConfig[key]) !== undefined)
}

function normalizeDebugEvents(value: unknown, warnings: string[]): string[] {
	if (value === undefined) return [...DEFAULT_DEBUG_EVENTS]
	if (!Array.isArray(value)) {
		warnings.push(`invalid debug.events ${JSON.stringify(value)}; using the default event list`)
		return [...DEFAULT_DEBUG_EVENTS]
	}
	const normalized: string[] = []
	for (const entry of value) {
		if (typeof entry !== 'string') continue
		const raw = entry.trim().toLowerCase()
		if (raw === '') continue
		const mapped = raw === 'tool' ? 'tools' : raw === 'error' ? 'errors' : raw
		if (!DEBUG_EVENT_CATEGORIES.includes(mapped)) continue
		if (!normalized.includes(mapped)) normalized.push(mapped)
	}
	return normalized
}

function resolveDebug(merged: Record<string, unknown>, warnings: string[]): ResolvedDebugSettings {
	const source = isPlainObject(merged.debug) ? merged.debug : {}

	let level: DebugLevel = DEBUG_DEFAULTS.level
	if (typeof source.level === 'string') {
		const raw = source.level.trim().toLowerCase()
		if (raw === 'summary' || raw === 'verbose') level = raw
		else warnings.push(`invalid debug.level ${JSON.stringify(source.level)}; using "summary"`)
	} else if (source.level !== undefined) {
		warnings.push(`invalid debug.level ${JSON.stringify(source.level)}; using "summary"`)
	}

	let maxPreviewChars = DEBUG_DEFAULTS.maxPreviewChars
	if (source.maxPreviewChars !== undefined) {
		const value = nonNegativeInteger(source.maxPreviewChars)
		if (value === undefined) {
			warnings.push(
				`invalid debug.maxPreviewChars ${JSON.stringify(source.maxPreviewChars)}; using ${DEBUG_DEFAULTS.maxPreviewChars}`,
			)
		} else {
			maxPreviewChars = value
		}
	}

	let maxBytes = DEBUG_DEFAULTS.maxBytes
	if (source.maxBytes !== undefined) {
		const value = nonNegativeInteger(source.maxBytes)
		if (value === undefined) {
			warnings.push(`invalid debug.maxBytes ${JSON.stringify(source.maxBytes)}; using ${DEBUG_DEFAULTS.maxBytes}`)
		} else {
			maxBytes = value
		}
	}

	let rotateKeep = DEBUG_DEFAULTS.rotateKeep
	if (source.rotateKeep !== undefined) {
		const value = nonNegativeInteger(source.rotateKeep)
		if (value === undefined) {
			warnings.push(`invalid debug.rotateKeep ${JSON.stringify(source.rotateKeep)}; using ${DEBUG_DEFAULTS.rotateKeep}`)
		} else {
			rotateKeep = value
		}
	}

	return {
		enabled: typeof source.enabled === 'boolean' ? source.enabled : DEBUG_DEFAULTS.enabled,
		level,
		events: normalizeDebugEvents(source.events, warnings),
		includeContent:
			typeof source.includeContent === 'boolean' ? source.includeContent : DEBUG_DEFAULTS.includeContent,
		maxPreviewChars,
		path: typeof source.path === 'string' ? source.path.trim() : DEBUG_DEFAULTS.path,
		maxBytes,
		rotateKeep,
	}
}

function resolveUpdate(merged: Record<string, unknown>, warnings: string[]): ResolvedUpdateSettings {
	const source = isPlainObject(merged.update) ? merged.update : {}

	let channel: UpdateChannel = UPDATE_DEFAULTS.channel
	if (typeof source.channel === 'string') {
		const raw = source.channel.trim().toLowerCase()
		if (raw === 'latest' || raw === 'beta') channel = raw
		else warnings.push(`invalid update.channel ${JSON.stringify(source.channel)}; using "latest"`)
	} else if (source.channel !== undefined) {
		warnings.push(`invalid update.channel ${JSON.stringify(source.channel)}; using "latest"`)
	}

	return {
		channel,
		autoCheck: typeof source.autoCheck === 'boolean' ? source.autoCheck : UPDATE_DEFAULTS.autoCheck,
		registry: typeof source.registry === 'string' ? source.registry.trim() : UPDATE_DEFAULTS.registry,
	}
}

function resolveUi(merged: Record<string, unknown>, warnings: string[]): ResolvedUiSettings {
	const source = isPlainObject(merged.ui) ? merged.ui : {}

	let settingsMode: SettingsMode = UI_DEFAULTS.settingsMode
	if (typeof source.settingsMode === 'string') {
		const raw = source.settingsMode.trim().toLowerCase()
		if (raw === 'simple' || raw === 'advanced') settingsMode = raw
		else warnings.push(`invalid ui.settingsMode ${JSON.stringify(source.settingsMode)}; using "simple"`)
	} else if (source.settingsMode !== undefined) {
		warnings.push(`invalid ui.settingsMode ${JSON.stringify(source.settingsMode)}; using "simple"`)
	}

	return {
		showStatusPill:
			typeof source.showStatusPill === 'boolean' ? source.showStatusPill : UI_DEFAULTS.showStatusPill,
		settingsMode,
	}
}

/** Resolve the complete settings object from explicit config and environment. */
export function resolveSettings(
	config: Record<string, unknown> = {},
	env: Record<string, string | undefined> = process.env,
	options: ResolveSettingsOptions = {},
): ResolvedSettings {
	const explicit = isPlainObject(config) ? config : {}
	const parsed = parseEnv(env ?? {})
	const warnings = [...parsed.warnings]

	const presetResolution = resolvePresetName(explicit, parsed.config)
	if (presetResolution.warning !== null) warnings.push(presetResolution.warning)
	const preset = presetResolution.name

	const presetBase = cloneValue(PRESETS[preset]) as Record<string, unknown>
	const presetLayer = presetResolution.legacyObserve ? { ...presetBase, observeOnly: true } : presetBase
	const merged = deepMerge(deepMerge(presetLayer, parsed.config), explicit)

	const plan = resolvePlan(merged)
	const guards = resolveGuards(merged)
	const modelWindow =
		options?.modelWindow ??
		(isPlainObject(merged.modelWindow) ? (merged.modelWindow as unknown as ModelWindowInfo) : null)
	const effectiveWindow = resolveEffectiveWindow({
		plan,
		guards,
		preset,
		modelWindow,
	})
	const effectivePlan = effectiveWindow.plan
	const effectiveGuards = effectiveWindow.guards
	const explicitGuards = isPlainObject(explicit.guards) ? explicit.guards : {}
	const envGuards = isPlainObject(parsed.config.guards) ? parsed.config.guards : {}
	if (
		(explicitGuards.retainTailTokens === 0 || envGuards.retainTailTokens === 0) &&
		guards.retainTailTokens === 0
	) {
		effectiveGuards.retainTailTokens = 0
	}
	const offload = resolveOffload(merged)
	const recall = resolveRecall(merged)
	const ledger = resolveLedger(merged)
	const storage = resolveStorage(merged)
	const debug = resolveDebug(merged, warnings)
	const update = resolveUpdate(merged, warnings)
	const ui = resolveUi(merged, warnings)

	let sessionScope: SessionScope = 'all'
	if (merged.sessionScope === 'all' || merged.sessionScope === 'subagent') sessionScope = merged.sessionScope
	else if (merged.sessionScope !== undefined && merged.sessionScope !== null) {
		warnings.push(`invalid sessionScope ${JSON.stringify(merged.sessionScope)}; using "all"`)
	}

	const observeOnly = typeof merged.observeOnly === 'boolean' ? merged.observeOnly : false
	const disabledWorkspaces = Array.isArray(merged.disabledWorkspaces)
		? merged.disabledWorkspaces.filter((entry): entry is string => typeof entry === 'string')
		: []
	const budget = resolveBudget(effectivePlan, merged)
	const windowOverridden = hasWindowOverride(explicit) || hasWindowOverride(parsed.config)
	const cap = windowCap(effectivePlan)
	if (effectiveGuards.stopLineTokens > 0 && effectiveGuards.stopLineTokens < cap) {
		// stopLineTokens === 0 means "auto" and intentionally emits no warning.
		warnings.push(
			`guards.stopLineTokens (${effectiveGuards.stopLineTokens}) is below the window cap (${cap}); ` +
				'emergency compaction may pre-empt normal pyramid planning',
		)
	}

	return {
		preset,
		observeOnly,
		plan: {
			...effectivePlan,
			guards: { ...effectiveGuards },
			offload: { enabled: offload.enabled, thresholdTokens: offload.thresholdTokens },
		},
		guards: effectiveGuards,
		offload,
		recall,
		ledger,
		storage,
		debug,
		update,
		ui,
		sessionScope,
		disabledWorkspaces,
		budget,
		budgetReconciled: budget.maxTokens === budget.headroomTokens,
		windowOverridden,
		effectiveWindow,
		warnings,
	}
}
