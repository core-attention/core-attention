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

export type PresetName = 'fusion' | 'observe' | 'tight'
export type SessionScope = 'subagent' | 'all'

export const DEFAULT_PRESET: PresetName = 'fusion'

export const PRESETS: Readonly<Record<PresetName, Record<string, unknown>>> = Object.freeze({
	fusion: Object.freeze({}),
	observe: Object.freeze({ observeOnly: true }),
	tight: Object.freeze({ window: Object.freeze({ work: 32768 }) }),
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
})

export interface ResolvedOffloadSettings {
	enabled: boolean
	thresholdTokens: number
	errorThresholdTokens: number
	hardCharLimit: number
}

export interface ResolvedRecallSettings {
	enabled: boolean
	topK: number
	injectTopK: number
	maxBlockTokens: number
	salienceWeight: number | undefined
	halfLifeSeqs: number | undefined
}

export interface ResolvedLedgerSettings {
	enabled: boolean
	path: string
	maxBytes: number
	rotateKeep: number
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
	sessionScope: SessionScope
	disabledWorkspaces: string[]
	budget: ResolvedBudget
	budgetReconciled: boolean
	warnings: string[]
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

const LEDGER_DEFAULTS: Readonly<ResolvedLedgerSettings> = Object.freeze({
	enabled: true,
	path: '',
	maxBytes: 0,
	rotateKeep: 3,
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

	const number = (key: keyof typeof ENV, path: string[], { positive = false } = {}): void => {
		const found = read(key)
		if (!found) return
		const text = found.raw.trim()
		const value = text === '' ? Number.NaN : Number(text)
		if (!Number.isFinite(value) || (positive ? value <= 0 : value < 0)) {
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
): { name: PresetName; warning: string | null } {
	const requested = explicit.preset !== undefined ? explicit.preset : envConfig.preset
	if (requested === undefined) return { name: DEFAULT_PRESET, warning: null }
	if (typeof requested === 'string' && Object.hasOwn(PRESETS, requested)) {
		return { name: requested as PresetName, warning: null }
	}
	return {
		name: DEFAULT_PRESET,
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

function resolveRecall(merged: Record<string, unknown>): ResolvedRecallSettings {
	const source = isPlainObject(merged.recall) ? merged.recall : {}
	return {
		enabled: typeof source.enabled === 'boolean' ? source.enabled : RECALL_DEFAULTS.enabled,
		topK: finitePositive(source.topK) ?? RECALL_DEFAULTS.topK,
		injectTopK: finitePositive(source.injectTopK) ?? RECALL_DEFAULTS.injectTopK,
		maxBlockTokens: finitePositive(source.maxBlockTokens) ?? RECALL_DEFAULTS.maxBlockTokens,
		salienceWeight: finiteNonNegative(source.salienceWeight),
		halfLifeSeqs: finitePositive(source.halfLifeSeqs),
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

/** Resolve the complete settings object from explicit config and environment. */
export function resolveSettings(
	config: Record<string, unknown> = {},
	env: Record<string, string | undefined> = process.env,
): ResolvedSettings {
	const explicit = isPlainObject(config) ? config : {}
	const parsed = parseEnv(env ?? {})
	const warnings = [...parsed.warnings]

	const presetResolution = resolvePresetName(explicit, parsed.config)
	if (presetResolution.warning !== null) warnings.push(presetResolution.warning)
	const preset = presetResolution.name

	const merged = deepMerge(deepMerge(cloneValue(PRESETS[preset]) as Record<string, unknown>, parsed.config), explicit)

	const plan = resolvePlan(merged)
	const guards = resolveGuards(merged)
	const offload = resolveOffload(merged)
	const recall = resolveRecall(merged)
	const ledger = resolveLedger(merged)

	let sessionScope: SessionScope = 'subagent'
	if (merged.sessionScope === 'all' || merged.sessionScope === 'subagent') sessionScope = merged.sessionScope
	else if (merged.sessionScope !== undefined && merged.sessionScope !== null) {
		warnings.push(`invalid sessionScope ${JSON.stringify(merged.sessionScope)}; using "subagent"`)
	}

	const observeOnly = typeof merged.observeOnly === 'boolean' ? merged.observeOnly : false
	const disabledWorkspaces = Array.isArray(merged.disabledWorkspaces)
		? merged.disabledWorkspaces.filter((entry): entry is string => typeof entry === 'string')
		: []
	const budget = resolveBudget(plan, merged)

	return {
		preset,
		observeOnly,
		plan: {
			...plan,
			guards: { ...guards },
			offload: { enabled: offload.enabled, thresholdTokens: offload.thresholdTokens },
		},
		guards,
		offload,
		recall,
		ledger,
		sessionScope,
		disabledWorkspaces,
		budget,
		budgetReconciled: budget.maxTokens === budget.headroomTokens,
		warnings,
	}
}
