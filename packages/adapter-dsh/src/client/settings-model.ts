/**
 * Pure settings model for the Core Attention DSH settings page.
 *
 * Owns:
 * - editable draft shape and normalization from DSH configForms values / Host summaries
 * - preset profiles, custom-window detection, and preset application
 * - embedding templates and probe payloads
 * - validation rules (field path -> i18n key)
 * - atomic `SettingsPathOpView` generation (diff draft vs authoritative baseline)
 *
 * No DOM, no React, no host imports: shared by the UI and node:test.
 *
 * @module @core-attention/dsh/client/settings-model
 */

export type SettingsMode = 'simple' | 'advanced'
export type BudgetPresetName = 'tight' | 'fusion' | 'long' | 'ultra'
export type SessionScope = 'all' | 'subagent'
export type DebugLevel = 'summary' | 'verbose'
export type UpdateChannel = 'latest' | 'beta'
export type EmbeddingTemplateId = 'omlx' | 'ollama' | 'openai'

export interface WindowBudget {
	coreMemory: number
	heavy: number
	mid: number
	light: number
	work: number
}

export const WINDOW_KEYS: readonly (keyof WindowBudget)[] = Object.freeze([
	'coreMemory',
	'heavy',
	'mid',
	'light',
	'work',
])

export const PRESET_ORDER: readonly BudgetPresetName[] = Object.freeze(['tight', 'fusion', 'long', 'ultra'])
export const DEFAULT_PRESET: BudgetPresetName = 'ultra'

export interface PresetProfile {
	readonly name: BudgetPresetName
	readonly window: Readonly<WindowBudget>
	readonly total: number
}

function presetProfile(name: BudgetPresetName, window: WindowBudget): PresetProfile {
	return Object.freeze({
		name,
		window: Object.freeze({ ...window }),
		total: window.coreMemory + window.heavy + window.mid + window.light + window.work,
	})
}

/** Complete window budget profiles (mirrors `@core-attention/core` PRESETS). */
export const PRESET_PROFILES: Readonly<Record<BudgetPresetName, PresetProfile>> = Object.freeze({
	tight: presetProfile('tight', { coreMemory: 2048, heavy: 4096, mid: 6144, light: 0, work: 32768 }),
	fusion: presetProfile('fusion', { coreMemory: 4096, heavy: 8192, mid: 12288, light: 0, work: 65536 }),
	long: presetProfile('long', { coreMemory: 8192, heavy: 16384, mid: 16384, light: 16384, work: 106496 }),
	ultra: presetProfile('ultra', { coreMemory: 8192, heavy: 24576, mid: 24576, light: 24576, work: 163840 }),
})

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

/** Event categories rendered as chips (order matches the prototype). */
export const DEBUG_EVENT_CATEGORIES: readonly string[] = DEFAULT_DEBUG_EVENTS

export interface EmbeddingTemplate {
	readonly id: EmbeddingTemplateId
	readonly baseURL: string
	readonly model: string
	readonly apiKeyEnv: string
	readonly dimensions: number
	readonly labelKey: string
}

export const EMBEDDING_TEMPLATES: Readonly<Record<EmbeddingTemplateId, EmbeddingTemplate>> = Object.freeze({
	omlx: Object.freeze({
		id: 'omlx',
		baseURL: 'http://127.0.0.1:8000/v1',
		model: 'Qwen3-Embedding-0.6B-MLX-4bit-DWQ',
		apiKeyEnv: '',
		dimensions: 1024,
		labelKey: 'embedding.template.omlx',
	}),
	ollama: Object.freeze({
		id: 'ollama',
		baseURL: 'http://127.0.0.1:11434/v1',
		model: 'bge-m3',
		apiKeyEnv: '',
		dimensions: 1024,
		labelKey: 'embedding.template.ollama',
	}),
	openai: Object.freeze({
		id: 'openai',
		baseURL: 'https://api.openai.com/v1',
		model: 'text-embedding-3-small',
		apiKeyEnv: 'OPENAI_API_KEY',
		dimensions: 1024,
		labelKey: 'embedding.template.openai',
	}),
})

export const EMBEDDING_TEMPLATE_ORDER: readonly EmbeddingTemplateId[] = Object.freeze(['omlx', 'ollama', 'openai'])

export interface GuardsDraft {
	minPrefixTokens: number
	retainTailTokens: number
	stopLineTokens: number
	protectReasoningPrefix: boolean
}

export interface OffloadDraft {
	enabled: boolean
	thresholdTokens: number
	errorThresholdTokens: number
	hardCharLimit: number
}

export interface EmbeddingDraft {
	enabled: boolean
	baseURL: string
	model: string
	apiKeyEnv: string
	/** New inline key entry only; never read from / written to snapshots (write-only). */
	apiKey: string
	dimensions: number
	timeoutMs: number
	vectorWeight: number
	rrfK: number
}

export interface RecallDraft {
	enabled: boolean
	topK: number
	injectTopK: number
	maxBlockTokens: number
	salienceWeight: number | null
	halfLifeSeqs: number | null
	embedding: EmbeddingDraft
}

export interface LedgerDraft {
	enabled: boolean
	path: string
	maxBytes: number
	rotateKeep: number
}

export interface StorageDraft {
	maxBytes: number
	rotateKeep: number
}

export interface DebugDraft {
	enabled: boolean
	level: DebugLevel
	events: string[]
	includeContent: boolean
	maxPreviewChars: number
	path: string
	maxBytes: number
	rotateKeep: number
}

export interface UpdateDraft {
	channel: UpdateChannel
	autoCheck: boolean
	registry: string
}

export interface UiDraft {
	showStatusPill: boolean
}

/** Complete editable configuration draft (normalized, secret-free except pending apiKey input). */
export interface SettingsDraft {
	preset: BudgetPresetName
	window: WindowBudget
	observeOnly: boolean
	auto: boolean
	localFold: boolean
	sessionScope: SessionScope
	disabledWorkspaces: string[]
	triggerRatio: number
	maxTransitionsPerCall: number
	maxTransitionsPerTurn: number
	growthFloorTokens: number
	minStepsBetweenTransitions: number
	minShrinkRatio: number
	minViableShadowTokens: number
	mergeFloorTokens: number
	allowHeavySelfMerge: boolean
	lightLogFraction: number
	lightLocalCapTokens: number
	localShrinkRatio: number
	guards: GuardsDraft
	offload: OffloadDraft
	recall: RecallDraft
	ledger: LedgerDraft
	storage: StorageDraft
	debug: DebugDraft
	update: UpdateDraft
	ui: UiDraft
}

export type SettingsPathOp =
	| { op: 'set'; path: string[]; value: unknown }
	| { op: 'unset'; path: string[] }

export type FieldErrors = Record<string, string>

export interface NormalizedSettings {
	draft: SettingsDraft
	settingsMode: SettingsMode
	/** Raw preset value as stored (may be legacy `observe`). */
	rawPreset: string | null
}

export function cloneWindow(window: WindowBudget): WindowBudget {
	return {
		coreMemory: window.coreMemory,
		heavy: window.heavy,
		mid: window.mid,
		light: window.light,
		work: window.work,
	}
}

export function createDefaultDraft(): SettingsDraft {
	return {
		preset: DEFAULT_PRESET,
		window: cloneWindow(PRESET_PROFILES[DEFAULT_PRESET].window),
		observeOnly: false,
		auto: true,
		localFold: true,
		sessionScope: 'all',
		disabledWorkspaces: [],
		triggerRatio: 1,
		maxTransitionsPerCall: 4,
		maxTransitionsPerTurn: 6,
		growthFloorTokens: 8192,
		minStepsBetweenTransitions: 2,
		minShrinkRatio: 0.1,
		minViableShadowTokens: 700,
		mergeFloorTokens: 12000,
		allowHeavySelfMerge: false,
		lightLogFraction: 0.5,
		lightLocalCapTokens: 8192,
		localShrinkRatio: 0.85,
		guards: {
			minPrefixTokens: 0,
			retainTailTokens: 8192,
			stopLineTokens: 0,
			protectReasoningPrefix: true,
		},
		offload: {
			enabled: true,
			thresholdTokens: 4096,
			errorThresholdTokens: 3072,
			hardCharLimit: 200000,
		},
		recall: {
			enabled: true,
			topK: 8,
			injectTopK: 3,
			maxBlockTokens: 1024,
			salienceWeight: null,
			halfLifeSeqs: null,
			embedding: {
				enabled: false,
				baseURL: '',
				model: '',
				apiKeyEnv: '',
				apiKey: '',
				dimensions: 0,
				timeoutMs: 5000,
				vectorWeight: 0.6,
				rrfK: 60,
			},
		},
		ledger: {
			enabled: true,
			path: '',
			maxBytes: 0,
			rotateKeep: 0,
		},
		storage: {
			maxBytes: 16777216,
			rotateKeep: 3,
		},
		debug: {
			enabled: false,
			level: 'summary',
			events: [...DEFAULT_DEBUG_EVENTS],
			includeContent: false,
			maxPreviewChars: 200,
			path: '',
			maxBytes: 8388608,
			rotateKeep: 2,
		},
		update: {
			channel: 'latest',
			autoCheck: true,
			registry: '',
		},
		ui: {
			showStatusPill: true,
		},
	}
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function finiteNumber(value: unknown): number | undefined {
	return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function finiteNonNegative(value: unknown): number | undefined {
	const num = finiteNumber(value)
	return num !== undefined && num >= 0 ? num : undefined
}

function booleanOr(value: unknown, fallback: boolean): boolean {
	return typeof value === 'boolean' ? value : fallback
}

function stringOr(value: unknown, fallback: string): string {
	return typeof value === 'string' ? value.trim() : fallback
}

function nonNegativeOr(value: unknown, fallback: number): number {
	return finiteNonNegative(value) ?? fallback
}

function positiveOr(value: unknown, fallback: number): number {
	const num = finiteNumber(value)
	return num !== undefined && num > 0 ? num : fallback
}

function nullableNonNegative(value: unknown): number | null {
	return finiteNonNegative(value) ?? null
}

function nullablePositive(value: unknown): number | null {
	const num = finiteNumber(value)
	return num !== undefined && num > 0 ? num : null
}

export function isBudgetPreset(value: unknown): value is BudgetPresetName {
	return typeof value === 'string' && (PRESET_ORDER as readonly string[]).includes(value)
}

export function normalizeSettingsMode(value: unknown): SettingsMode {
	return typeof value === 'string' && value.trim().toLowerCase() === 'advanced' ? 'advanced' : 'simple'
}

function normalizeWorkspaces(value: unknown): string[] {
	if (!Array.isArray(value)) return []
	const out: string[] = []
	for (const entry of value) {
		if (typeof entry !== 'string') continue
		const trimmed = entry.trim()
		if (trimmed === '' || out.includes(trimmed)) continue
		out.push(trimmed)
	}
	return out
}

function normalizeEvents(value: unknown): string[] {
	if (!Array.isArray(value)) return [...DEFAULT_DEBUG_EVENTS]
	const out: string[] = []
	for (const entry of value) {
		if (typeof entry !== 'string') continue
		const raw = entry.trim().toLowerCase()
		const mapped = raw === 'tool' ? 'tools' : raw === 'error' ? 'errors' : raw
		if (mapped === '' || out.includes(mapped)) continue
		out.push(mapped)
	}
	return out
}

function recordOr(value: unknown): Record<string, unknown> {
	return isPlainRecord(value) ? value : {}
}

/**
 * Normalize an authoritative configForms section value into a complete draft.
 * Missing fields fall back to the DSH bundle patch defaults / core defaults;
 * `window` falls back to the selected preset profile and explicit values
 * overlay it (mirroring Host precedence).
 */
export function normalizeSettings(value: unknown): NormalizedSettings {
	const raw = recordOr(value)
	const rawPreset = typeof raw.preset === 'string' ? raw.preset.trim() : null
	let preset: BudgetPresetName = DEFAULT_PRESET
	let legacyObserve = false
	if (rawPreset === 'observe') {
		preset = DEFAULT_PRESET
		legacyObserve = true
	} else if (isBudgetPreset(rawPreset)) {
		preset = rawPreset
	}
	const observeOnly = typeof raw.observeOnly === 'boolean' ? raw.observeOnly : legacyObserve

	const windowRaw = recordOr(raw.window)
	const window = cloneWindow(PRESET_PROFILES[preset].window)
	for (const key of WINDOW_KEYS) {
		const explicit = finiteNonNegative(windowRaw[key])
		if (explicit !== undefined) window[key] = explicit
	}

	const guardsRaw = recordOr(raw.guards)
	const offloadRaw = recordOr(raw.offload)
	const recallRaw = recordOr(raw.recall)
	const embeddingRaw = recordOr(recallRaw.embedding)
	const ledgerRaw = recordOr(raw.ledger)
	const storageRaw = recordOr(raw.storage)
	const debugRaw = recordOr(raw.debug)
	const updateRaw = recordOr(raw.update)
	const uiRaw = recordOr(raw.ui)

	const sessionScope: SessionScope = raw.sessionScope === 'subagent' ? 'subagent' : 'all'
	const debugLevel: DebugLevel =
		typeof debugRaw.level === 'string' && debugRaw.level.trim().toLowerCase() === 'verbose' ? 'verbose' : 'summary'
	const updateChannel: UpdateChannel =
		typeof updateRaw.channel === 'string' && updateRaw.channel.trim().toLowerCase() === 'beta' ? 'beta' : 'latest'

	const draft: SettingsDraft = {
		preset,
		window,
		observeOnly,
		auto: booleanOr(raw.auto, true),
		localFold: booleanOr(raw.localFold, true),
		sessionScope,
		disabledWorkspaces: normalizeWorkspaces(raw.disabledWorkspaces),
		triggerRatio: positiveOr(raw.triggerRatio, 1),
		maxTransitionsPerCall: nonNegativeOr(raw.maxTransitionsPerCall, 4),
		maxTransitionsPerTurn: nonNegativeOr(raw.maxTransitionsPerTurn, 6),
		growthFloorTokens: nonNegativeOr(raw.growthFloorTokens, 8192),
		minStepsBetweenTransitions: nonNegativeOr(raw.minStepsBetweenTransitions, 2),
		minShrinkRatio: nonNegativeOr(raw.minShrinkRatio, 0.1),
		minViableShadowTokens: nonNegativeOr(raw.minViableShadowTokens, 700),
		mergeFloorTokens: nonNegativeOr(raw.mergeFloorTokens, 12000),
		allowHeavySelfMerge: booleanOr(raw.allowHeavySelfMerge, false),
		lightLogFraction: nonNegativeOr(raw.lightLogFraction, 0.5),
		lightLocalCapTokens: nonNegativeOr(raw.lightLocalCapTokens, 8192),
		localShrinkRatio: nonNegativeOr(raw.localShrinkRatio, 0.85),
		guards: {
			minPrefixTokens: nonNegativeOr(guardsRaw.minPrefixTokens, 0),
			retainTailTokens: nonNegativeOr(guardsRaw.retainTailTokens, 8192),
			stopLineTokens: nonNegativeOr(guardsRaw.stopLineTokens, 0),
			protectReasoningPrefix: booleanOr(guardsRaw.protectReasoningPrefix, true),
		},
		offload: {
			enabled: booleanOr(offloadRaw.enabled, true),
			thresholdTokens: positiveOr(offloadRaw.thresholdTokens, 4096),
			errorThresholdTokens: positiveOr(offloadRaw.errorThresholdTokens, 3072),
			hardCharLimit: positiveOr(offloadRaw.hardCharLimit, 200000),
		},
		recall: {
			enabled: booleanOr(recallRaw.enabled, true),
			topK: positiveOr(recallRaw.topK, 8),
			injectTopK: positiveOr(recallRaw.injectTopK, 3),
			maxBlockTokens: positiveOr(recallRaw.maxBlockTokens, 1024),
			salienceWeight: nullableNonNegative(recallRaw.salienceWeight),
			halfLifeSeqs: nullablePositive(recallRaw.halfLifeSeqs),
			embedding: {
				enabled: booleanOr(embeddingRaw.enabled, false),
				baseURL: stringOr(embeddingRaw.baseURL, ''),
				model: stringOr(embeddingRaw.model, ''),
				apiKeyEnv: stringOr(embeddingRaw.apiKeyEnv, ''),
				// Secrets are write-only: never mirror a persisted/masked value into the draft input.
				apiKey: '',
				dimensions: nonNegativeOr(embeddingRaw.dimensions, 0),
				timeoutMs: positiveOr(embeddingRaw.timeoutMs, 5000),
				vectorWeight: nonNegativeOr(embeddingRaw.vectorWeight, 0.6),
				rrfK: positiveOr(embeddingRaw.rrfK, 60),
			},
		},
		ledger: {
			enabled: booleanOr(ledgerRaw.enabled, true),
			path: stringOr(ledgerRaw.path, ''),
			maxBytes: nonNegativeOr(ledgerRaw.maxBytes, 0),
			rotateKeep: nonNegativeOr(ledgerRaw.rotateKeep, 0),
		},
		storage: {
			maxBytes: nonNegativeOr(storageRaw.maxBytes, 16777216),
			rotateKeep: nonNegativeOr(storageRaw.rotateKeep, 3),
		},
		debug: {
			enabled: booleanOr(debugRaw.enabled, false),
			level: debugLevel,
			events: normalizeEvents(debugRaw.events),
			includeContent: booleanOr(debugRaw.includeContent, false),
			maxPreviewChars: nonNegativeOr(debugRaw.maxPreviewChars, 200),
			path: stringOr(debugRaw.path, ''),
			maxBytes: nonNegativeOr(debugRaw.maxBytes, 8388608),
			rotateKeep: nonNegativeOr(debugRaw.rotateKeep, 2),
		},
		update: {
			channel: updateChannel,
			autoCheck: booleanOr(updateRaw.autoCheck, true),
			registry: stringOr(updateRaw.registry, ''),
		},
		ui: {
			showStatusPill: booleanOr(uiRaw.showStatusPill, true),
		},
	}

	return {
		draft,
		settingsMode: normalizeSettingsMode(uiRaw.settingsMode),
		rawPreset,
	}
}

/**
 * Build a read-only draft from the `/status` effective settings summary when
 * configForms is unavailable. Summary lacks a few local-fold/storage fields;
 * defaults fill them.
 */
export function draftFromStatusSummary(summary: unknown): SettingsDraft {
	const source = recordOr(summary)
	const convergence = recordOr(source.convergence)
	const raw: Record<string, unknown> = {
		preset: source.preset,
		observeOnly: source.observeOnly,
		window: source.window,
		auto: source.auto,
		localFold: source.localFold,
		...convergence,
		sessionScope: source.sessionScope,
		disabledWorkspaces: source.disabledWorkspaces,
		guards: source.guards,
		offload: source.offload,
		recall: source.recall,
		ledger: source.ledger,
		storage: source.storage,
		debug: source.debug,
		update: source.update,
		ui: source.ui,
	}
	return normalizeSettings(raw).draft
}

export function modeFromStatusSummary(summary: unknown): SettingsMode {
	const source = recordOr(summary)
	const ui = recordOr(source.ui)
	return normalizeSettingsMode(ui.settingsMode)
}

export function statusWindowCap(summary: unknown): number | null {
	const source = recordOr(summary)
	const budget = recordOr(source.budget)
	const explicit = finiteNonNegative(budget.maxTokens)
	if (explicit !== undefined) return explicit
	const draft = draftFromStatusSummary(summary)
	return windowTotal(draft.window)
}

export function windowTotal(window: WindowBudget): number {
	return window.coreMemory + window.heavy + window.mid + window.light + window.work
}

export function windowEquals(a: WindowBudget, b: WindowBudget): boolean {
	return WINDOW_KEYS.every((key) => Number(a[key]) === Number(b[key]))
}

export function windowEqualsPreset(window: WindowBudget, preset: BudgetPresetName): boolean {
	return windowEquals(window, PRESET_PROFILES[preset].window)
}

export function matchingPreset(window: WindowBudget): BudgetPresetName | null {
	for (const name of PRESET_ORDER) {
		if (windowEqualsPreset(window, name)) return name
	}
	return null
}

/** Whether the raw user layer pins any window field (Host marks `windowOverridden`). */
export function hasExplicitWindowOverride(userLayer: unknown): boolean {
	const user = recordOr(userLayer)
	const window = recordOr(user.window)
	return WINDOW_KEYS.some((key) => finiteNonNegative(window[key]) !== undefined)
}

function hasExplicitWindowKey(userLayer: unknown, key: keyof WindowBudget): boolean {
	const user = recordOr(userLayer)
	const window = recordOr(user.window)
	return finiteNonNegative(window[key]) !== undefined
}

/** Is the draft window custom relative to its selected preset (or an unresolved user override)? */
export function isWindowCustom(
	draft: SettingsDraft,
	userLayer: unknown,
	windowResetRequested = false,
): boolean {
	if (!windowEqualsPreset(draft.window, draft.preset)) return true
	return hasExplicitWindowOverride(userLayer) && !windowResetRequested
}

/** Selected card: only when the window matches the draft's preset profile. */
export function isPresetSelected(draft: SettingsDraft, preset: BudgetPresetName): boolean {
	return draft.preset === preset && windowEqualsPreset(draft.window, preset)
}

/** Apply a preset profile to the draft (window values sync immediately). */
export function applyPreset(draft: SettingsDraft, preset: BudgetPresetName): SettingsDraft {
	const profile = PRESET_PROFILES[preset]
	// Clear a stale stopLineTokens that sits below the new preset cap (e.g. legacy
	// v0.3.0 default 131072 when upgrading to long 164K or ultra 245K) back to 0 (auto).
	const guards =
		draft.guards.stopLineTokens > 0 && draft.guards.stopLineTokens < profile.total
			? { ...draft.guards, stopLineTokens: 0 }
			: draft.guards
	return {
		...draft,
		preset,
		window: cloneWindow(profile.window),
		guards,
	}
}

/** Restore the draft window to the currently selected preset's values. */
export function restorePresetWindow(draft: SettingsDraft): SettingsDraft {
	return {
		...draft,
		window: cloneWindow(PRESET_PROFILES[draft.preset].window),
	}
}

export function applyEmbeddingTemplate(draft: SettingsDraft, templateId: EmbeddingTemplateId): SettingsDraft {
	const template = EMBEDDING_TEMPLATES[templateId]
	if (!template) return draft
	return {
		...draft,
		recall: {
			...draft.recall,
			embedding: {
				...draft.recall.embedding,
				baseURL: template.baseURL,
				model: template.model,
				apiKeyEnv: template.apiKeyEnv,
				dimensions: template.dimensions,
			},
		},
	}
}

export function toggleDebugEvent(events: readonly string[], event: string): string[] {
	if (events.includes(event)) return events.filter((entry) => entry !== event)
	return [...events, event]
}

export function toggleWorkspace(workspaces: readonly string[], path: string): string[] {
	if (workspaces.includes(path)) return workspaces.filter((entry) => entry !== path)
	return [...workspaces, path]
}

/** Add pasted/typed workspace paths, trimming, deduping, and dropping empties. */
export function addWorkspacePaths(workspaces: readonly string[], input: string): string[] {
	const candidates = input
		.split(/[\n,]+/)
		.map((entry) => entry.trim())
		.filter((entry) => entry !== '')
	const out = [...workspaces]
	for (const candidate of candidates) {
		if (!out.includes(candidate)) out.push(candidate)
	}
	return out
}

export function isAbsoluteWorkspacePath(path: string): boolean {
	const trimmed = path.trim()
	if (trimmed === '') return false
	if (trimmed.startsWith('/')) return true
	return /^[A-Za-z]:[\\/]/.test(trimmed) || trimmed.startsWith('\\\\')
}

export function isHttpUrl(value: string): boolean {
	const trimmed = value.trim()
	if (trimmed === '') return false
	try {
		const parsed = new URL(trimmed)
		return (parsed.protocol === 'http:' || parsed.protocol === 'https:') && parsed.hostname !== ''
	} catch {
		return false
	}
}

function isFiniteInteger(value: unknown): value is number {
	return typeof value === 'number' && Number.isFinite(value) && Number.isInteger(value)
}

function isFiniteNumber(value: unknown): value is number {
	return typeof value === 'number' && Number.isFinite(value)
}

function isRatio(value: unknown): boolean {
	return isFiniteNumber(value) && value >= 0 && value <= 1
}

/** Field error paths in visual/DOM order. */
export const FIELD_ORDER: readonly string[] = Object.freeze([
	'window.coreMemory',
	'window.heavy',
	'window.mid',
	'window.light',
	'window.work',
	'window',
	'disabledWorkspaces',
	'offload.thresholdTokens',
	'offload.errorThresholdTokens',
	'offload.hardCharLimit',
	'triggerRatio',
	'growthFloorTokens',
	'minStepsBetweenTransitions',
	'maxTransitionsPerCall',
	'maxTransitionsPerTurn',
	'minShrinkRatio',
	'minViableShadowTokens',
	'mergeFloorTokens',
	'lightLogFraction',
	'lightLocalCapTokens',
	'localShrinkRatio',
	'guards.minPrefixTokens',
	'guards.retainTailTokens',
	'guards.stopLineTokens',
	'update.registry',
	'recall.topK',
	'recall.injectTopK',
	'recall.maxBlockTokens',
	'recall.embedding.baseURL',
	'recall.embedding.dimensions',
	'recall.embedding.timeoutMs',
	'recall.embedding.vectorWeight',
	'recall.embedding.rrfK',
	'recall.salienceWeight',
	'recall.halfLifeSeqs',
	'ledger.path',
	'ledger.maxBytes',
	'ledger.rotateKeep',
	'storage.maxBytes',
	'storage.rotateKeep',
	'debug.maxPreviewChars',
	'debug.path',
	'debug.maxBytes',
	'debug.rotateKeep',
])

const INTEGER_FIELDS: readonly string[] = Object.freeze([
	'growthFloorTokens',
	'minStepsBetweenTransitions',
	'maxTransitionsPerCall',
	'maxTransitionsPerTurn',
	'minViableShadowTokens',
	'mergeFloorTokens',
	'lightLocalCapTokens',
	'guards.minPrefixTokens',
	'guards.retainTailTokens',
	'guards.stopLineTokens',
	'recall.topK',
	'recall.injectTopK',
	'recall.maxBlockTokens',
	'recall.embedding.dimensions',
	'ledger.maxBytes',
	'ledger.rotateKeep',
	'storage.maxBytes',
	'storage.rotateKeep',
	'debug.maxPreviewChars',
	'debug.maxBytes',
	'debug.rotateKeep',
])

const POSITIVE_FIELDS: readonly string[] = Object.freeze([
	'triggerRatio',
	'offload.thresholdTokens',
	'offload.errorThresholdTokens',
	'offload.hardCharLimit',
	'recall.topK',
	'recall.injectTopK',
	'recall.maxBlockTokens',
	'recall.embedding.timeoutMs',
	'recall.embedding.rrfK',
])

const RATIO_FIELDS: readonly string[] = Object.freeze([
	'minShrinkRatio',
	'lightLogFraction',
	'localShrinkRatio',
	'recall.embedding.vectorWeight',
])

function readPath(draft: SettingsDraft, path: string): unknown {
	const parts = path.split('.')
	let current: unknown = draft
	for (const part of parts) {
		if (current === null || typeof current !== 'object') return undefined
		current = (current as Record<string, unknown>)[part]
	}
	return current
}

const INTEGER_FIELD_SET = new Set(INTEGER_FIELDS)
const POSITIVE_FIELD_SET = new Set(POSITIVE_FIELDS)
const RATIO_FIELD_SET = new Set(RATIO_FIELDS)

/** Validate a draft; returns field path -> i18n key. Empty object means valid. */
export function validateDraft(draft: SettingsDraft): FieldErrors {
	const errors: FieldErrors = {}

	for (const key of WINDOW_KEYS) {
		const path = `window.${key}`
		const value = draft.window[key]
		if (!isFiniteInteger(value) || value < 0) errors[path] = 'validation.nonNegativeInteger'
	}
	if (windowTotal(draft.window) <= 0) errors.window = 'validation.windowTotal'

	for (const path of FIELD_ORDER) {
		if (errors[path] !== undefined) continue
		if (path.startsWith('window')) continue
		const value = readPath(draft, path)
		if (path === 'disabledWorkspaces') {
			const list = draft.disabledWorkspaces
			if (!Array.isArray(list) || list.some((entry) => !isAbsoluteWorkspacePath(entry))) {
				errors[path] = 'validation.absolutePath'
			}
			continue
		}
		if (path === 'ledger.path' || path === 'debug.path') continue
		if (path === 'recall.salienceWeight') {
			if (value !== null && (!isFiniteNumber(value) || value < 0)) errors[path] = 'validation.nonNegative'
			continue
		}
		if (path === 'recall.halfLifeSeqs') {
			if (value !== null && (!isFiniteNumber(value) || value <= 0)) errors[path] = 'validation.positive'
			continue
		}
		if (path === 'recall.embedding.baseURL') {
			if (draft.recall.embedding.baseURL.trim() !== '' && !isHttpUrl(draft.recall.embedding.baseURL)) {
				errors[path] = 'validation.url'
			}
			continue
		}
		if (path === 'update.registry') {
			if (draft.update.registry.trim() !== '' && !isHttpUrl(draft.update.registry)) {
				errors[path] = 'validation.url'
			}
			continue
		}
		if (path === 'debug.maxPreviewChars') {
			if (!isFiniteInteger(value) || value < 0 || value > 2000) {
				errors[path] = 'validation.previewChars'
			}
			continue
		}
		if (RATIO_FIELD_SET.has(path)) {
			if (!isRatio(value)) errors[path] = 'validation.ratio'
			continue
		}
		if (POSITIVE_FIELD_SET.has(path)) {
			if (!isFiniteNumber(value) || value <= 0) errors[path] = 'validation.positive'
			else if (INTEGER_FIELD_SET.has(path) && !isFiniteInteger(value)) errors[path] = 'validation.positiveInteger'
			continue
		}
		if (INTEGER_FIELD_SET.has(path)) {
			if (!isFiniteInteger(value) || value < 0) errors[path] = 'validation.nonNegativeInteger'
			continue
		}
		if (path === 'offload.enabled' || path === 'recall.enabled' || path === 'ledger.enabled' || path === 'debug.enabled') {
			continue
		}
	}
	return errors
}

export function firstErrorPath(errors: FieldErrors): string | null {
	for (const path of FIELD_ORDER) {
		if (errors[path] !== undefined) return path
	}
	const remaining = Object.keys(errors)
	return remaining.length > 0 ? remaining[0]! : null
}

export function fieldDomId(path: string): string {
	return `ca-field-${path.replace(/[^A-Za-z0-9_-]+/g, '-')}`
}

export interface ValidateEmbeddingForTestResult {
	field: 'recall.embedding.baseURL' | 'recall.embedding.model'
	errorKey: string
}

/** Validate draft embedding values before calling `/embedding/test`. */
export function validateEmbeddingForTest(draft: SettingsDraft): ValidateEmbeddingForTestResult | null {
	const embedding = draft.recall.embedding
	if (!isHttpUrl(embedding.baseURL)) {
		return { field: 'recall.embedding.baseURL', errorKey: 'embedding.test.missingUrl' }
	}
	if (embedding.model.trim() === '') {
		return { field: 'recall.embedding.model', errorKey: 'embedding.test.missingModel' }
	}
	return null
}

export interface EmbeddingTestDraft {
	baseURL: string
	model: string
	apiKeyEnv: string
	dimensions: number
	timeoutMs: number
	apiKey?: string
}

/**
 * Build the `/embedding/test` body from draft values. The inline apiKey is
 * included only when the user typed a new one; otherwise the Host falls back
 * to the saved key / apiKeyEnv.
 */
export function embeddingTestPayload(draft: SettingsDraft): EmbeddingTestDraft {
	const embedding = draft.recall.embedding
	const payload: EmbeddingTestDraft = {
		baseURL: embedding.baseURL.trim(),
		model: embedding.model.trim(),
		apiKeyEnv: embedding.apiKeyEnv.trim(),
		dimensions: embedding.dimensions,
		timeoutMs: embedding.timeoutMs,
	}
	const apiKey = embedding.apiKey.trim()
	if (apiKey !== '') payload.apiKey = apiKey
	return payload
}

export function draftsEqual(a: SettingsDraft, b: SettingsDraft): boolean {
	return JSON.stringify(a) === JSON.stringify(b)
}

interface LeafDescriptor {
	path: string
	get: (draft: SettingsDraft) => unknown
	trim?: boolean
	nullable?: boolean
}

const LEAF_FIELDS: readonly LeafDescriptor[] = Object.freeze([
	{ path: 'auto', get: (d) => d.auto },
	{ path: 'localFold', get: (d) => d.localFold },
	{ path: 'observeOnly', get: (d) => d.observeOnly },
	{ path: 'sessionScope', get: (d) => d.sessionScope },
	{ path: 'disabledWorkspaces', get: (d) => d.disabledWorkspaces },
	{ path: 'triggerRatio', get: (d) => d.triggerRatio },
	{ path: 'maxTransitionsPerCall', get: (d) => d.maxTransitionsPerCall },
	{ path: 'maxTransitionsPerTurn', get: (d) => d.maxTransitionsPerTurn },
	{ path: 'growthFloorTokens', get: (d) => d.growthFloorTokens },
	{ path: 'minStepsBetweenTransitions', get: (d) => d.minStepsBetweenTransitions },
	{ path: 'minShrinkRatio', get: (d) => d.minShrinkRatio },
	{ path: 'minViableShadowTokens', get: (d) => d.minViableShadowTokens },
	{ path: 'mergeFloorTokens', get: (d) => d.mergeFloorTokens },
	{ path: 'allowHeavySelfMerge', get: (d) => d.allowHeavySelfMerge },
	{ path: 'lightLogFraction', get: (d) => d.lightLogFraction },
	{ path: 'lightLocalCapTokens', get: (d) => d.lightLocalCapTokens },
	{ path: 'localShrinkRatio', get: (d) => d.localShrinkRatio },
	{ path: 'guards.minPrefixTokens', get: (d) => d.guards.minPrefixTokens },
	{ path: 'guards.retainTailTokens', get: (d) => d.guards.retainTailTokens },
	{ path: 'guards.stopLineTokens', get: (d) => d.guards.stopLineTokens },
	{ path: 'guards.protectReasoningPrefix', get: (d) => d.guards.protectReasoningPrefix },
	{ path: 'offload.enabled', get: (d) => d.offload.enabled },
	{ path: 'offload.thresholdTokens', get: (d) => d.offload.thresholdTokens },
	{ path: 'offload.errorThresholdTokens', get: (d) => d.offload.errorThresholdTokens },
	{ path: 'offload.hardCharLimit', get: (d) => d.offload.hardCharLimit },
	{ path: 'recall.enabled', get: (d) => d.recall.enabled },
	{ path: 'recall.topK', get: (d) => d.recall.topK },
	{ path: 'recall.injectTopK', get: (d) => d.recall.injectTopK },
	{ path: 'recall.maxBlockTokens', get: (d) => d.recall.maxBlockTokens },
	{ path: 'recall.salienceWeight', get: (d) => d.recall.salienceWeight, nullable: true },
	{ path: 'recall.halfLifeSeqs', get: (d) => d.recall.halfLifeSeqs, nullable: true },
	{ path: 'recall.embedding.enabled', get: (d) => d.recall.embedding.enabled },
	{ path: 'recall.embedding.baseURL', get: (d) => d.recall.embedding.baseURL, trim: true },
	{ path: 'recall.embedding.model', get: (d) => d.recall.embedding.model, trim: true },
	{ path: 'recall.embedding.apiKeyEnv', get: (d) => d.recall.embedding.apiKeyEnv, trim: true },
	{ path: 'recall.embedding.dimensions', get: (d) => d.recall.embedding.dimensions },
	{ path: 'recall.embedding.timeoutMs', get: (d) => d.recall.embedding.timeoutMs },
	{ path: 'recall.embedding.vectorWeight', get: (d) => d.recall.embedding.vectorWeight },
	{ path: 'recall.embedding.rrfK', get: (d) => d.recall.embedding.rrfK },
	{ path: 'ledger.enabled', get: (d) => d.ledger.enabled },
	{ path: 'ledger.path', get: (d) => d.ledger.path, trim: true },
	{ path: 'ledger.maxBytes', get: (d) => d.ledger.maxBytes },
	{ path: 'ledger.rotateKeep', get: (d) => d.ledger.rotateKeep },
	{ path: 'storage.maxBytes', get: (d) => d.storage.maxBytes },
	{ path: 'storage.rotateKeep', get: (d) => d.storage.rotateKeep },
	{ path: 'debug.enabled', get: (d) => d.debug.enabled },
	{ path: 'debug.level', get: (d) => d.debug.level },
	{ path: 'debug.events', get: (d) => d.debug.events },
	{ path: 'debug.includeContent', get: (d) => d.debug.includeContent },
	{ path: 'debug.maxPreviewChars', get: (d) => d.debug.maxPreviewChars },
	{ path: 'debug.path', get: (d) => d.debug.path, trim: true },
	{ path: 'debug.maxBytes', get: (d) => d.debug.maxBytes },
	{ path: 'debug.rotateKeep', get: (d) => d.debug.rotateKeep },
	{ path: 'update.channel', get: (d) => d.update.channel },
	{ path: 'update.autoCheck', get: (d) => d.update.autoCheck },
	{ path: 'update.registry', get: (d) => d.update.registry, trim: true },
	{ path: 'ui.showStatusPill', get: (d) => d.ui.showStatusPill },
])

function valueForOp(value: unknown, trim?: boolean): unknown {
	if (trim && typeof value === 'string') return value.trim()
	if (Array.isArray(value)) return [...value]
	if (value !== null && typeof value === 'object') return { ...(value as Record<string, unknown>) }
	return value
}

function valuesEqual(a: unknown, b: unknown): boolean {
	if (Array.isArray(a) && Array.isArray(b)) {
		return a.length === b.length && a.every((entry, index) => valuesEqual(entry, b[index]))
	}
	if (a !== null && b !== null && typeof a === 'object' && typeof b === 'object') {
		return JSON.stringify(a) === JSON.stringify(b)
	}
	return a === b
}

export interface BuildOpsInput {
	baseline: SettingsDraft
	draft: SettingsDraft
	/** Authoritative raw section value (detects legacy `preset: observe`). */
	rawValue?: unknown
	/** Raw `form.state.user` layer (detects explicit window overrides to clear). */
	userLayer?: unknown
	windowResetRequested?: boolean
}

/**
 * Diff the draft against the authoritative baseline into atomic
 * `SettingsPathOpView` operations.
 *
 * Preset rules:
 * - switching preset sets `preset` and clears any window overrides that the
 *   new profile owns (`unset`), unless the user also edited that window field
 *   to a custom value (then `set` wins);
 * - manual window edits emit `set window.<layer>`;
 * - "restore preset values" clears explicit window overrides with `unset`.
 */
export function buildSettingsOps(input: BuildOpsInput): SettingsPathOp[] {
	const { baseline, draft } = input
	const userLayer = input.userLayer
	const windowReset = input.windowResetRequested === true
	const presetChanged = draft.preset !== baseline.preset
	const ops: SettingsPathOp[] = []

	if (presetChanged) ops.push({ op: 'set', path: ['preset'], value: draft.preset })

	const profile = PRESET_PROFILES[draft.preset].window
	for (const key of WINDOW_KEYS) {
		const draftValue = draft.window[key]
		const baselineValue = baseline.window[key]
		if (presetChanged || windowReset) {
			if (draftValue !== profile[key]) {
				ops.push({ op: 'set', path: ['window', key], value: draftValue })
			} else if (hasExplicitWindowKey(userLayer, key)) {
				ops.push({ op: 'unset', path: ['window', key] })
			}
		} else if (draftValue !== baselineValue) {
			// Editing a window field back to the preset value clears the explicit
			// override instead of persisting a redundant "custom window" pin.
			if (draftValue === profile[key] && hasExplicitWindowKey(userLayer, key)) {
				ops.push({ op: 'unset', path: ['window', key] })
			} else {
				ops.push({ op: 'set', path: ['window', key], value: draftValue })
			}
		}
	}

	for (const field of LEAF_FIELDS) {
		const before = field.get(baseline)
		const after = field.get(draft)
		if (valuesEqual(before, after)) continue
		if (field.nullable === true && after === null) {
			ops.push({ op: 'unset', path: field.path.split('.') })
			continue
		}
		ops.push({ op: 'set', path: field.path.split('.'), value: valueForOp(after, field.trim) })
	}

	// Inline secret: write-only. Only emit `set` when the user typed a new key;
	// never clear a persisted key by omitting the input.
	const newApiKey = draft.recall.embedding.apiKey.trim()
	if (newApiKey !== '') {
		ops.push({ op: 'set', path: ['recall', 'embedding', 'apiKey'], value: newApiKey })
	}

	// Normalize legacy `preset: observe` (and unknown preset names) to a
	// concrete profile whenever saving. The legacy observe mapping implies
	// `observeOnly: true`; persist that explicitly so canonicalizing the preset
	// does not silently drop observe-only mode.
	const rawPreset =
		input.rawValue !== null && typeof input.rawValue === 'object'
			? (input.rawValue as Record<string, unknown>).preset
			: undefined
	if (typeof rawPreset === 'string' && rawPreset !== '' && !isBudgetPreset(rawPreset) && ops.length > 0) {
		const hasPresetSet = ops.some((op) => op.op === 'set' && op.path.length === 1 && op.path[0] === 'preset')
		if (!hasPresetSet) ops.unshift({ op: 'set', path: ['preset'], value: draft.preset })
		if (rawPreset === 'observe' && draft.observeOnly) {
			const hasObserveSet = ops.some(
				(op) => op.op === 'set' && op.path.length === 1 && op.path[0] === 'observeOnly',
			)
			if (!hasObserveSet) ops.push({ op: 'set', path: ['observeOnly'], value: true })
		}
	}

	return ops
}

/** Single op persisting the settings page complexity preference. */
export function modeSettingsOp(mode: SettingsMode): SettingsPathOp {
	return { op: 'set', path: ['ui', 'settingsMode'], value: mode }
}

/** Fields whose changes need a full plugin reload; used by tests and i18n. */
export const RELOAD_FIELD_HINTS: Readonly<Record<string, string>> = Object.freeze({
	'recall.enabled': 'save.reloadReason.recallEnabled',
})

/** Fields that only render in advanced mode (draft values are always kept). */
export function isAdvancedField(path: string): boolean {
	if (path === 'window' || path.startsWith('window.')) return true
	if (
		path === 'sessionScope' ||
		path === 'disabledWorkspaces' ||
		path === 'triggerRatio' ||
		path === 'maxTransitionsPerCall' ||
		path === 'maxTransitionsPerTurn' ||
		path === 'growthFloorTokens' ||
		path === 'minStepsBetweenTransitions' ||
		path === 'minShrinkRatio' ||
		path === 'minViableShadowTokens' ||
		path === 'mergeFloorTokens' ||
		path === 'allowHeavySelfMerge' ||
		path === 'lightLogFraction' ||
		path === 'lightLocalCapTokens' ||
		path === 'localShrinkRatio'
	) {
		return true
	}
	if (path.startsWith('guards.') || path.startsWith('offload.')) return true
	if (path === 'recall.topK' || path === 'recall.injectTopK' || path === 'recall.maxBlockTokens') return true
	if (path === 'recall.salienceWeight' || path === 'recall.halfLifeSeqs') return true
	if (
		path === 'recall.embedding.dimensions' ||
		path === 'recall.embedding.timeoutMs' ||
		path === 'recall.embedding.vectorWeight' ||
		path === 'recall.embedding.rrfK'
	) {
		return true
	}
	if (
		path === 'ledger.path' ||
		path === 'ledger.maxBytes' ||
		path === 'ledger.rotateKeep' ||
		path.startsWith('storage.')
	) {
		return true
	}
	if (
		path === 'debug.events' ||
		path === 'debug.includeContent' ||
		path === 'debug.maxPreviewChars' ||
		path === 'debug.path' ||
		path === 'debug.maxBytes' ||
		path === 'debug.rotateKeep'
	) {
		return true
	}
	if (path === 'update.registry') return true
	return false
}

export type SettingsTabKey = 'basic' | 'recall' | 'audit'

export function tabForField(path: string): SettingsTabKey {
	if (path.startsWith('recall.')) return 'recall'
	if (path.startsWith('ledger.') || path.startsWith('storage.') || path.startsWith('debug.')) return 'audit'
	return 'basic'
}
