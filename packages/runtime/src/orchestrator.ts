/**
 * Harness-agnostic attention budget orchestrator.
 *
 * Owns the complete 14-step pressure compaction pipeline, ingress tool-output
 * offloading, Channel-1 recall injection, per-session convergence state, core
 * memory, and decision audit ledger. Every harness adapter translates its native
 * lifecycle hooks and session log into {@link HarnessHostPort} and delegates here.
 *
 * @module @core-attention/runtime/orchestrator
 */

import { createHash } from 'node:crypto'
import {
	PRESETS,
	SessionWindow,
	account,
	buildOffloadPreview,
	estimateTokens,
	evaluateTransitionGuards,
	extractFactAnchors,
	extractiveFold,
	isEmergency,
	isOffloadText,
	isRecallBlockText,
	normalizeUsage,
	planNextTransition,
	planOverBudgetDemote,
	planSemanticTransition,
	PLAN_TOOL,
	recallSignature,
	renderRecallBlock,
	resolveEffectiveWindow,
	resolveOffloadPolicy,
	resolveSettings,
	shouldOffload,
	shouldWriteRecallBlock,
	summarizeMetrics,
	tagTier,
	tierOfText,
	truncateForWindow,
	windowCap,
} from '@core-attention/core'
import type {
	ClassifiedNode,
	DecisionEvent,
	EffectiveWindowResolution,
	GuardPolicy,
	HarnessHostPort,
	NormalizedUsage,
	OffloadPolicy,
	PresetName,
	ResolvedSettings,
	RetrieverFactory,
	SemanticUnit,
	SessionLogPort,
	SpanCommitResult,
	Tier,
	Transition,
	WindowPlan,
	WindowSnapshot,
} from '@core-attention/core'
import { CoreMemoryStore } from './core-memory.js'
import { DebugLog } from './debug-log.js'
import type { DebugLevel } from './debug-log.js'
import { Ledger } from './ledger.js'
import { LogIndex, NON_INDEXED_TOOLS, readHistory as readHistoryFromLog, renderHits } from './log-index.js'
import { PlanStore } from './plan-store.js'
import type { PlanEvalOptions, PlanEvalResult, PlanState } from './plan-store.js'
import { protocolText } from './prompt-protocol.js'

/**
 * Core Attention's own recall/status tools must never be offloaded at ingress:
 * offloading `read_history` or `search_history` output before the model reads it
 * creates an infinite recovery loop.
 */
/** Maximum number of tool results offloaded in a single pressure scan. */
export const MAX_OFFLOADS_PER_SCAN = 8

/** Consecutive non-emergency guard/commit rejections before pausing compaction for the turn. */
export const TURN_REJECTION_LIMIT = 2
/** Steps within the same turn after which a paused turn auto-resumes compaction. */
export const TURN_REJECTION_COOLDOWN_STEPS = 5
/** Accounted-token growth after which a paused turn auto-resumes compaction (even within the step window). */
export const TURN_REJECTION_COOLDOWN_GROWTH_TOKENS = 16_384

export const OFFLOAD_EXEMPT_TOOLS = new Set<string>([
	'read_history',
	'search_history',
	'window_status',
	'update_core_memory',
	PLAN_TOOL,
])

function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error)
}

function accountedTokens(nodes: readonly ClassifiedNode[]): number {
	let total = 0
	for (const node of nodes) total += node.tokens
	return total
}

function semanticUnitsFor(planState: PlanState): SemanticUnit[] {
	return planState.boundaries.map((boundary) => ({
		kind: boundary.kind === 'chapter' ? 'chapter' : 'section',
		chapterIndex: boundary.chapterIndex,
		...(boundary.subtaskIndex !== undefined ? { subtaskIndex: boundary.subtaskIndex } : {}),
		title: boundary.title,
		...(boundary.outcome !== undefined && boundary.outcome !== '' ? { outcome: boundary.outcome } : {}),
		startSeq: boundary.startSeq,
		endSeq: boundary.endSeq,
	}))
}

export interface OrchestratorOptions {
	settings?: ResolvedSettings
	config?: Record<string, unknown>
	env?: Record<string, string | undefined>
	retrieverFactory?: RetrieverFactory
	/** Human-readable retriever mode recorded in debug recall events (e.g. `hybrid(bge-m3)`). */
	retrieverMode?: string
	debugLog?: DebugLog
}

export interface OrchestratorReconfigureOptions {
	retrieverFactory?: RetrieverFactory
	retrieverMode?: string
}

export interface ReconfigureResult {
	/** Field paths that could not be applied without a full plugin reload. */
	requiresReload: string[]
}

export interface LocalFoldOutput {
	text: string
	tokens: number
	logFraction: number
}

const WINDOW_KEYS = ['coreMemory', 'heavy', 'mid', 'light', 'work'] as const

function finiteNonNegative(value: unknown): number | undefined {
	return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined
}

/** Overlay a budget preset window profile on top of the base plan. */
function applyPresetWindow(base: WindowPlan, preset: PresetName): WindowPlan {
	const spec = PRESETS[preset]
	const windowSpec =
		spec && typeof spec === 'object' ? (spec as { window?: unknown }).window : undefined
	if (windowSpec === null || typeof windowSpec !== 'object' || Array.isArray(windowSpec)) return base
	const next: WindowPlan = { ...base }
	for (const key of WINDOW_KEYS) {
		const value = finiteNonNegative((windowSpec as Record<string, unknown>)[key])
		if (value !== undefined) next[key] = value
	}
	return next
}

function sameEmbedding(
	a: ResolvedSettings['recall']['embedding'],
	b: ResolvedSettings['recall']['embedding'],
): boolean {
	return (
		a.enabled === b.enabled &&
		a.baseURL === b.baseURL &&
		a.model === b.model &&
		a.apiKeyEnv === b.apiKeyEnv &&
		a.apiKey === b.apiKey &&
		a.dimensions === b.dimensions &&
		a.timeoutMs === b.timeoutMs &&
		a.vectorWeight === b.vectorWeight &&
		a.rrfK === b.rrfK
	)
}

function sameLedger(a: ResolvedSettings['ledger'], b: ResolvedSettings['ledger']): boolean {
	return (
		a.enabled === b.enabled &&
		a.path === b.path &&
		a.maxBytes === b.maxBytes &&
		a.rotateKeep === b.rotateKeep
	)
}

function safeHash(text: string): string {
	try {
		return createHash('sha256').update(text).digest('hex').slice(0, 16)
	} catch {
		return ''
	}
}

function normalizeDecisionField(value: unknown): unknown {
	if (typeof value === 'string' && value.length > 0) return value
	if (value === undefined || value === null || value === '') return 'unknown'
	return String(value)
}

const DECISION_SUMMARY_KEYS = [
	'action',
	'reason',
	'op',
	'to',
	'span',
	'fromTokens',
	'accountedTokens',
	'cap',
	'step',
	'preset',
	'observeOnly',
	'detail',
] as const

const DECISION_VERBOSE_KEYS = [
	'prefixTokens',
	'retainedTailTokens',
	'fromCount',
	'tier',
	'gate',
	'allowed',
	'phase',
	'candidates',
] as const

interface TurnRejectionState {
	/** Number of consecutive non-emergency guard/commit rejections in this turn. */
	count: number
	/** Step at which the pause tripped, or null while not paused. */
	pausedAtStep: number | null
	/** Accounted tokens at the moment the pause tripped, or null while not paused. */
	pausedAtTokens: number | null
}

export class AttentionOrchestrator {
	settings: ResolvedSettings
	guards: GuardPolicy
	offload: OffloadPolicy
	readonly logIndex: LogIndex
	readonly coreMemory: CoreMemoryStore
	readonly planStore: PlanStore
	ledger: Ledger
	readonly debug: DebugLog
	private _retrieverMode: string

	private readonly _windows = new Map<string, SessionWindow>()
	private readonly _recallSignatures = new Map<string, { signature: string }>()
	private readonly _recallTriggers = new Map<string, { userSeq: number; transitionCount: number }>()
	private readonly _usageState = new Map<string, { scannedTo: number; records: NormalizedUsage[] }>()
	private readonly _frozenSessions = new Set<string>()
	private readonly _presetOverrides = new Map<string, PresetName>()
	private readonly _turnRejections = new Map<string, TurnRejectionState>()

	constructor(options: OrchestratorOptions = {}) {
		this.settings = options.settings ?? resolveSettings(options.config ?? {}, options.env ?? process.env)
		this.guards = this.settings.guards
		this.offload = resolveOffloadPolicy(this.settings.offload)
		this._retrieverMode = options.retrieverMode ?? (options.retrieverFactory ? 'custom' : 'bm25')
		this.logIndex = new LogIndex({
			salienceWeight: this.settings.recall.salienceWeight,
			halfLifeSeqs: this.settings.recall.halfLifeSeqs,
			retrieverFactory: options.retrieverFactory,
		})
		this.coreMemory = new CoreMemoryStore({ maxTokens: this.settings.plan.coreMemory })
		this.planStore = new PlanStore()
		this.ledger = new Ledger({ ...this.settings.ledger })
		this.debug =
			options.debugLog ??
			new DebugLog({
				getSettings: () => this.settings.debug,
			})
	}

	get retrieverMode(): string {
		return this._retrieverMode
	}

	private _debug(
		kind: string,
		payload: Record<string, unknown>,
		opts: { level?: DebugLevel; sessionId?: string } = {},
	): void {
		try {
			this.debug.record(kind, payload, opts)
		} catch {
			// Debug logging must never interfere with compaction/recall.
		}
	}

	private _debugEnabled(): boolean {
		try {
			return this.debug.enabled()
		} catch {
			return false
		}
	}

	private _debugVerbose(): boolean {
		try {
			return this.debug.verbose()
		} catch {
			return false
		}
	}

	private _previewField(text: string, key = 'contentPreview'): Record<string, unknown> {
		try {
			if (!this.debug.enabled()) return {}
			const preview = this.debug.preview(text)
			return preview === undefined ? {} : { [key]: preview }
		} catch {
			return {}
		}
	}

	/**
	 * Effective settings for one session, applying a temporary preset override
	 * (window plan only; legacy `observe` also forces observeOnly).
	 */
	effectiveSettingsFor(sessionId: string): ResolvedSettings {
		const id = String(sessionId)
		const override = this._presetOverrides.get(id)
		if (override === undefined) return this.settings
		const plan: ResolvedSettings['plan'] = {
			...applyPresetWindow(this.settings.plan, override),
			guards: { ...this.settings.guards },
			offload: {
				enabled: this.settings.offload.enabled,
				thresholdTokens: this.settings.offload.thresholdTokens,
			},
		}
		return {
			...this.settings,
			preset: override,
			observeOnly: override === 'observe' ? true : this.settings.observeOnly,
			plan,
		}
	}

	/** Effective window plan for one session (preset override applied). */
	planFor(sessionId: string): WindowPlan {
		return this.effectiveSettingsFor(sessionId).plan
	}

	/**
	 * Resolve the effective window plan, guards, preset metadata and stop line,
	 * applying model-window clamping from `host.modelWindow()` when available.
	 * Fail-open: a throwing or absent `modelWindow()` is treated as unknown.
	 */
	effectiveWindowFor(host: HarnessHostPort): EffectiveWindowResolution {
		const effective = this.effectiveSettingsFor(host.sessionId)
		let modelWindow = null
		try {
			if (typeof host.modelWindow === 'function') {
				modelWindow = host.modelWindow() ?? null
			}
		} catch {
			modelWindow = null
		}
		return resolveEffectiveWindow({
			plan: effective.plan,
			guards: effective.guards,
			preset: effective.preset,
			modelWindow,
		})
	}

	/** Freeze/unfreeze regular pressure compaction for one session. */
	setSessionFrozen(sessionId: string, frozen: boolean): void {
		const id = String(sessionId)
		if (id === '') return
		const next = frozen === true
		const changed = next ? !this._frozenSessions.has(id) : this._frozenSessions.has(id)
		if (next) this._frozenSessions.add(id)
		else this._frozenSessions.delete(id)
		if (changed) this._debug('session', { event: next ? 'frozen' : 'unfrozen' }, { sessionId: id })
	}

	isSessionFrozen(sessionId: string): boolean {
		return this._frozenSessions.has(String(sessionId))
	}

	/** Set or clear a temporary per-session preset override. */
	setSessionPreset(sessionId: string, preset: PresetName | null): void {
		const id = String(sessionId)
		if (id === '') throw new RangeError('sessionId is required')
		if (preset === null) {
			const had = this._presetOverrides.delete(id)
			const win = this._windows.get(id)
			if (win !== undefined) win.plan = this.planFor(id)
			if (had) this._debug('session', { event: 'preset-cleared' }, { sessionId: id })
			return
		}
		if (typeof preset !== 'string' || !Object.hasOwn(PRESETS, preset)) {
			throw new RangeError(`unknown preset ${JSON.stringify(preset)}`)
		}
		this._presetOverrides.set(id, preset)
		const win = this._windows.get(id)
		if (win !== undefined) win.plan = this.planFor(id)
		this._debug('session', { event: 'preset-set', preset }, { sessionId: id })
	}

	getSessionPreset(sessionId: string): PresetName | null {
		return this._presetOverrides.get(String(sessionId)) ?? null
	}

	effectivePresetFor(sessionId: string): PresetName {
		return this._presetOverrides.get(String(sessionId)) ?? this.settings.preset
	}

	/** Replace the per-session retriever factory (e.g. after embedding config changes). */
	setRetrieverFactory(factory?: RetrieverFactory, mode?: string): void {
		this.logIndex.reconfigure({ retrieverFactory: factory })
		if (typeof mode === 'string') {
			this._retrieverMode = mode
		} else {
			this._retrieverMode = factory ? 'custom' : 'bm25'
		}
	}

	/**
	 * Apply new resolved settings without rebuilding per-session state.
	 * Returns field paths that could not be hot-applied.
	 */
	reconfigure(
		settings: ResolvedSettings,
		options: OrchestratorReconfigureOptions | RetrieverFactory = {},
	): ReconfigureResult {
		const normalized: OrchestratorReconfigureOptions =
			typeof options === 'function' ? { retrieverFactory: options } : options ?? {}
		const previous = this.settings
		this.settings = settings
		this.guards = settings.guards
		this.offload = resolveOffloadPolicy(settings.offload)
		const requiresReload: string[] = []

		const embeddingChanged = !sameEmbedding(previous.recall.embedding, settings.recall.embedding)
		const hasRetrieverFactory = Object.prototype.hasOwnProperty.call(normalized, 'retrieverFactory')
		this.logIndex.reconfigure({
			salienceWeight: settings.recall.salienceWeight,
			halfLifeSeqs: settings.recall.halfLifeSeqs,
			...(hasRetrieverFactory ? { retrieverFactory: normalized.retrieverFactory } : {}),
		})
		if (embeddingChanged && !hasRetrieverFactory) requiresReload.push('recall.embedding')
		if (typeof normalized.retrieverMode === 'string') this._retrieverMode = normalized.retrieverMode

		if (settings.plan.coreMemory !== previous.plan.coreMemory) {
			this.coreMemory.setMaxTokens(settings.plan.coreMemory)
		}
		if (!sameLedger(previous.ledger, settings.ledger)) {
			this.ledger.reconfigure({ ...settings.ledger })
		}
		for (const [id, win] of this._windows) {
			win.plan = this.planFor(id)
		}
		return { requiresReload }
	}

	/** Per-session convergence state, created on demand. */
	windowFor(sessionId: string): SessionWindow {
		const id = String(sessionId)
		let win = this._windows.get(id)
		if (win === undefined) {
			win = new SessionWindow(this.planFor(id))
			this._windows.set(id, win)
		}
		return win
	}

	/** Observe one pre-step window state without mutating the surface. */
	observeStep(host: HarnessHostPort): void {
		try {
			this.syncUsage(host.log)
			const surface = host.classifySurface()
			const effective = this.effectiveSettingsFor(host.sessionId)
			const win = this.windowFor(host.sessionId)
			win.plan = effective.plan
			this.ledger.window(
				surface,
				effective.plan,
				{ sessionId: host.sessionId, turn: 'pre-step' },
				win.snapshot(),
			)
			if (this._debugEnabled()) {
				const stats = account(surface, effective.plan)
				this._debug(
					'window',
					{
						turn: 'pre-step',
						total: stats.total,
						work: stats.work,
						cap: stats.cap,
						overBudget: stats.overBudget,
						tierTokens: stats.tierTokens,
						tierCounts: stats.tierCounts,
						step: win.step,
						saturated: win.saturated,
					},
					{ sessionId: host.sessionId },
				)
				if (this._debugVerbose()) {
					this._debug(
						'window',
						{
							turn: 'pre-step',
							step: win.step,
							nodes: surface.map((node) => ({
								seq: node.seq,
								kind: node.kind,
								tier: node.tier ?? null,
								type: node.type ?? null,
								tokens: node.tokens,
							})),
						},
						{ level: 'verbose', sessionId: host.sessionId },
					)
				}
			}
			if (!effective.observeOnly && effective.recall.enabled) {
				try {
					this.logIndex.warm(host.log)
				} catch {
					// Background pre-indexing must never fail the step.
				}
			}
		} catch (error) {
			host.warn?.('window accounting failed', error)
		}
	}

	/**
	 * Incrementally harvest provider-reported token usage (including `cacheReadTokens`)
	 * from newly appended session log events into the ledger and per-session cache summary.
	 */
	syncUsage(log: SessionLogPort): number {
		const id = String(log.id)
		let state = this._usageState.get(id)
		if (state === undefined) {
			state = { scannedTo: 0, records: [] }
			this._usageState.set(id, state)
		}
		const total = Number(log.length)
		let added = 0
		for (let seq = state.scannedTo; seq < total; seq += 1) {
			const event = log.eventAt(seq)
			if (!event || event.usage == null) continue
			const normalized = normalizeUsage(event.usage)
			if (
				normalized.inputTokens === 0 &&
				normalized.outputTokens === 0 &&
				normalized.cacheReadTokens === 0 &&
				normalized.cacheWriteTokens === 0
			) {
				continue
			}
			state.records.push(normalized)
			this.ledger.usage(event.usage, {
				sessionId: id,
				seq,
				source: event.kind,
			})
			added += 1
		}
		state.scannedTo = total
		return added
	}

	/**
	 * Extract verbatim fact anchors from raw session log events in `[startSeq, endSeq]`
	 * so tier merges (`MID -> HEAVY`) stay grounded in original identifiers, numbers,
	 * paths, and constraints rather than summarizing summaries blindly.
	 */
	buildMergeFactAnchors(log: SessionLogPort, startSeq: number, endSeq: number, maxTokens = 512): string {
		const total = Number(log.length)
		const upper = Math.min(endSeq, total - 1)
		const texts: string[] = []
		for (let seq = Math.max(0, startSeq); seq <= upper; seq += 1) {
			const event = log.eventAt(seq)
			if (!event || !event.text) continue
			if (event.name && NON_INDEXED_TOOLS.has(event.name)) continue
			if (isOffloadText(event.text) || tierOfText(event.text) !== null) continue
			texts.push(event.text)
		}
		return extractFactAnchors(texts, maxTokens)
	}

	/** Reset per-turn transition budget and saturation flag at turn idle boundary. */
	onTurnIdle(sessionId: string): void {
		if (!sessionId) return
		this.windowFor(sessionId).resetTurn()
		this._turnRejections.delete(String(sessionId))
	}

	/** Record that the host fulfilled a transition using local extractive folding. */
	recordLocalFold(sessionId: string): void {
		this.windowFor(sessionId).stats.localFolds += 1
	}

	/** Record that the host fulfilled a transition using an LLM summarization call. */
	recordLlmFold(sessionId: string): void {
		this.windowFor(sessionId).stats.llmFolds += 1
	}

	/** Drop all per-session state when a session is disposed. */
	forgetSession(sessionId: string): void {
		const id = String(sessionId)
		this._windows.delete(id)
		this._recallSignatures.delete(id)
		this._recallTriggers.delete(id)
		this._usageState.delete(id)
		this._frozenSessions.delete(id)
		this._presetOverrides.delete(id)
		this._turnRejections.delete(id)
		this.logIndex.forget(id)
		this.coreMemory.forget(id)
		this.planStore.forget(id)
	}

	/** Read-only window snapshot for `window_status`. */
	windowSnapshot(host: HarnessHostPort): WindowSnapshot {
		this.syncUsage(host.log)
		const surface = host.classifySurface()
		const resolved = this.effectiveWindowFor(host)
		const plan = resolved.plan
		const accounted = accountedTokens(surface)
		const win = this.windowFor(host.sessionId)
		win.plan = plan
		const stats = win.snapshot().stats
		const tiers: Record<string, { tokens: number; count: number }> = {}
		for (const node of surface) {
			const key = node.kind === 'tier' && node.tier ? node.tier : node.kind
			const slot = (tiers[key] ??= { tokens: 0, count: 0 })
			slot.tokens += node.tokens
			slot.count += 1
		}
		const usageRecords = this._usageState.get(String(host.sessionId))?.records ?? []
		const cache = summarizeMetrics(usageRecords)
		return {
			total: accounted,
			cap: resolved.effectiveCap,
			overBudget: accounted > resolved.effectiveCap,
			tiers,
			transitions: {
				demotions: stats.demotions ?? 0,
				merges: stats.merges ?? 0,
				localFolds: stats.localFolds ?? 0,
				llmFolds: stats.llmFolds ?? 0,
				offloads: stats.offloads ?? 0,
			},
			declined: Object.fromEntries(Object.entries(stats).filter(([key]) => key.startsWith('declined'))),
			saturated: win.saturated,
			effectivePreset: resolved.effectivePreset,
			clampedFrom: resolved.clamped ? resolved.clampedFrom : null,
			modelContextWindow: resolved.modelContextWindow,
			cache,
		}
	}

	/**
	 * Try folding a span locally with zero LLM tokens when it is mostly
	 * machine-generated and shrinks past `localShrinkRatio`.
	 */
	tryLocalFold(
		text: string,
		shadowedTokens: number,
		tier: Tier,
		anchorLabel = '',
		sessionId?: string,
	): LocalFoldOutput | null {
		const plan = sessionId ? this.planFor(sessionId) : this.settings.plan
		if (!plan.localFold || !text) return null
		const estimated = estimateTokens(text)
		const baseline = Math.max(
			Number.isFinite(shadowedTokens) && shadowedTokens > 0 ? shadowedTokens : 0,
			estimated,
		)
		const budget = Math.max(1, Math.floor(baseline * plan.localShrinkRatio))
		const cap = Math.max(1, Math.min(plan.lightLocalCapTokens, budget))
		const folded = extractiveFold(text, cap)
		if (folded.logFraction < plan.lightLogFraction) return null
		if (!folded.text.trim()) return null
		if (folded.tokens > budget) return null
		const body = anchorLabel ? `${anchorLabel}\n${folded.text}` : folded.text
		const tagged = tagTier(tier, body)
		return {
			text: tagged,
			tokens: estimateTokens(tagged),
			logFraction: folded.logFraction,
		}
	}

	/** Canonical `search_history` execution over {@link SessionLogPort}. */
	searchHistory(log: SessionLogPort, query: string, topK = this.settings.recall.topK): { text: string; hits: number } {
		const trimmed = String(query ?? '').trim()
		if (!trimmed) throw new Error('search_history requires a non-empty query')
		const hits = this.logIndex.search(log, trimmed, topK)
		return { text: renderHits(trimmed, hits), hits: hits.length }
	}

	/**
	 * Await-aware counterpart to {@link searchHistory}, supporting asynchronous
	 * retrievers (e.g. embedding-backed hybrid search).
	 */
	async searchHistoryAsync(
		log: SessionLogPort,
		query: string,
		topK = this.settings.recall.topK,
	): Promise<{ text: string; hits: number }> {
		const trimmed = String(query ?? '').trim()
		if (!trimmed) throw new Error('search_history requires a non-empty query')
		const hits = await this.logIndex.searchAsync(log, trimmed, topK)
		return { text: renderHits(trimmed, hits), hits: hits.length }
	}

	/** Canonical `read_history` execution over {@link SessionLogPort}. */
	readHistory(
		log: SessionLogPort,
		options: { seq: number; count?: number; maxTokens?: number },
	): { text: string; seqs: number[] } {
		return readHistoryFromLog(log, options)
	}

	/** Canonical `update_core_memory` execution over {@link SessionLogPort}. */
	updateCoreMemory(log: SessionLogPort, content: string): { updated: boolean; tokens: number } {
		const text = String(content ?? '')
		this.coreMemory.set(log, text)
		return {
			updated: true,
			tokens: estimateTokens(truncateForWindow(text, this.coreMemory.maxTokens)),
		}
	}

	/**
	 * Evaluate an incremental `update_task_plan` operation against the session
	 * log and return the compact `[TASK PLAN FOCUS]` tail block (or the
	 * `[TASK PLAN HISTORY]` directory for `op="history"`).
	 *
	 * The in-flight call already appended to the log by the host is skipped so
	 * the operation is applied exactly once (anti-double-advance).
	 */
	updateTaskPlan(
		input: unknown,
		log?: SessionLogPort | null,
		options?: PlanEvalOptions,
	): PlanEvalResult {
		return this.planStore.evaluateOperation(log, input, options)
	}

	/**
	 * Render the always-on CONTEXT PROTOCOL system prompt section.
	 *
	 * Passes ONLY core memory to {@link protocolText}: the mutable Task Plan is
	 * never injected here, so `update_task_plan` calls leave the System Prompt
	 * byte-for-byte identical (0% KV prefix invalidation).
	 */
	renderProtocol(log?: SessionLogPort | null): string {
		let core = ''
		if (log) {
			try {
				core = this.coreMemory.get(log)
			} catch {
				core = ''
			}
		}
		return protocolText(core)
	}

	private _recordDecision(event: DecisionEvent = {}): void {
		const source = event && typeof event === 'object' ? event : {}
		this.ledger.decision(source)
		if (!this._debugEnabled()) return
		const sessionId = typeof source.sessionId === 'string' && source.sessionId !== '' ? source.sessionId : undefined
		const summary: Record<string, unknown> = {
			action: normalizeDecisionField(source.action),
			reason: normalizeDecisionField(source.reason),
		}
		for (const key of DECISION_SUMMARY_KEYS) {
			if (key === 'action' || key === 'reason') continue
			const value = (source as Record<string, unknown>)[key]
			if (value !== undefined) summary[key] = value
		}
		const verbose: Record<string, unknown> = {
			action: summary.action,
			reason: summary.reason,
		}
		for (const key of DECISION_VERBOSE_KEYS) {
			const value = (source as Record<string, unknown>)[key]
			if (value !== undefined) verbose[key] = value
		}
		const opts = sessionId === undefined ? {} : { sessionId }
		this._debug('decision', summary, opts)
		this._debug('decision', verbose, { ...opts, level: 'verbose' })
	}

	/**
	 * Run the complete pressure-compaction pipeline for one host step.
	 * Idempotent on unchanged input.
	 */
	async handlePressure(host: HarnessHostPort, signal?: AbortSignal): Promise<SpanCommitResult | null> {
		const sessionId = host.sessionId
		if (this.isSessionFrozen(sessionId)) return null

		const effective = this.effectiveSettingsFor(sessionId)
		const plan = effective.plan
		if (!plan.auto) return null

		const resolved = this.effectiveWindowFor(host)
		const effectivePlan = resolved.plan
		const guards = resolved.guards
		const effectivePreset = resolved.effectivePreset
		const auditWindow =
			resolved.clamped && resolved.clampedFrom !== null
				? { preset: effectivePreset, clampedFrom: resolved.clampedFrom }
				: { preset: effectivePreset }

		if (effective.sessionScope === 'subagent' && host.origin !== 'subagent') return null

		const cwd = String(host.cwd ?? '')
		for (const prefix of effective.disabledWorkspaces) {
			if (cwd === prefix || cwd.startsWith(prefix.endsWith('/') ? prefix : `${prefix}/`)) return null
		}

		const win = this.windowFor(sessionId)
		win.plan = effectivePlan
		const cap = resolved.effectiveCap
		const observeOnly = effective.observeOnly

		this.syncUsage(host.log)
		win.noteStep()

		if (!observeOnly && effective.recall.enabled) await this._injectRecallBlock(host)

		// Core Attention offload runs BEFORE the host's backup pruner so oversized
		// tool results get compact previews instead of host-pruned blobs.
		if (this.offload.enabled) {
			try {
				await this._scanOffloads(host, signal, { observe: observeOnly, plan: effectivePlan })
			} catch (error) {
				host.warn?.('offload scan failed', error)
				this._recordDecision({
					action: 'failed',
					reason: 'classify-error',
					detail: errorMessage(error),
					sessionId,
					step: win.step,
					accountedTokens: null,
					cap,
					observeOnly,
				})
				return null
			}
		}

		if (!observeOnly && typeof host.pruneToolResults === 'function') {
			try {
				host.pruneToolResults()
			} catch (error) {
				host.warn?.('tool-result pruning failed', error)
			}
		}

		let surface: ClassifiedNode[]
		let accounted: number
		try {
			surface = host.classifySurface()
			accounted = accountedTokens(surface)
		} catch (error) {
			host.warn?.('classification failed', error)
			this._recordDecision({
				action: 'failed',
				reason: 'classify-error',
				detail: errorMessage(error),
				sessionId,
				step: win.step,
				accountedTokens: null,
				cap,
				observeOnly,
			})
			return null
		}

		if (this._debugEnabled()) {
			const stats = account(surface, effectivePlan)
			this._debug(
				'window',
				{
					turn: 'pressure',
					total: stats.total,
					work: stats.work,
					cap: stats.cap,
					overBudget: stats.overBudget,
					tierTokens: stats.tierTokens,
					tierCounts: stats.tierCounts,
					step: win.step,
					saturated: win.saturated,
				},
				{ sessionId },
			)
			if (this._debugVerbose()) {
				this._debug(
					'window',
					{
						turn: 'pressure',
						step: win.step,
						nodes: surface.map((node) => ({
							seq: node.seq,
							kind: node.kind,
							tier: node.tier ?? null,
							type: node.type ?? null,
							tokens: node.tokens,
						})),
					},
					{ level: 'verbose', sessionId },
				)
			}
		}

		const emergency = isEmergency(accounted, guards)
		const verdict = win.shouldCompact(accounted, effectivePlan, { emergency })
		if (!verdict.allowed) {
			win.stats.declined = (win.stats.declined ?? 0) + 1
			win.stats[`declined_${verdict.reason}`] = (win.stats[`declined_${verdict.reason}`] ?? 0) + 1
			this._recordDecision({
				action: 'decline',
				reason: verdict.reason,
				sessionId,
				step: win.step,
				accountedTokens: accounted,
				cap,
				...auditWindow,
				observeOnly,
			})
			return null
		}

		if (!emergency) {
			const rejection = this._turnRejections.get(sessionId)
			if (rejection !== undefined && rejection.count >= TURN_REJECTION_LIMIT) {
				// Single-turn cooldown recovery: in long agent loops a transient burst of
				// guard/commit rejections would otherwise freeze compaction for hundreds of
				// steps until onTurnIdle(). Resume once enough steps or token growth passed.
				const pausedAtStep = rejection.pausedAtStep ?? 0
				const pausedAtTokens = rejection.pausedAtTokens ?? accounted
				const stepsElapsed = win.step - pausedAtStep
				const tokensGrown = accounted - pausedAtTokens
				if (
					stepsElapsed >= TURN_REJECTION_COOLDOWN_STEPS ||
					tokensGrown >= TURN_REJECTION_COOLDOWN_GROWTH_TOKENS
				) {
					this._turnRejections.delete(sessionId)
					this._debug(
						'decision',
						{ phase: 'turn-rejection-resumed', stepsElapsed, tokensGrown },
						{ level: 'verbose', sessionId },
					)
				} else {
					win.stats.declined = (win.stats.declined ?? 0) + 1
					win.stats['declined_turn-rejection-paused'] = (win.stats['declined_turn-rejection-paused'] ?? 0) + 1
					this._recordDecision({
						action: 'decline',
						reason: 'turn-rejection-paused',
						sessionId,
						step: win.step,
						accountedTokens: accounted,
						cap,
						...auditWindow,
						observeOnly,
					})
					return null
				}
			}
		}

		const before = (seq: number) => host.isBalancedBefore(seq)
		const after = (seq: number) => host.isBalancedAfter(seq)
		const remainingThisTurn = Math.max(0, plan.maxTransitionsPerTurn - win.transitionsThisTurn)
		const bound = Math.min(plan.maxTransitionsPerCall, remainingThisTurn)

		let planState: PlanState | null = null
		let planUnits: SemanticUnit[] = []
		try {
			planState = this.planStore.get(host.log)
			if (planState) planUnits = semanticUnitsFor(planState)
		} catch (error) {
			planState = null
			planUnits = []
			this._debug('error', { scope: 'plan', message: errorMessage(error) }, { sessionId })
		}
		const planDetail = planState
			? ` plan(boundaries=${planUnits.length} active=${planState.activeStartSeq ?? 'none'})`
			: ''

		const activeMaxEndSeq = (): number | undefined => {
			if (planState === null || planState.activeStartSeq === null) return undefined
			if (emergency || accounted > cap) return undefined
			return planState.activeStartSeq - 1
		}

		const selectTransition = (
			skipSemantic = false,
		): {
			transition: Transition | null
			selection: 'semantic' | 'legacy' | 'over-budget-demote' | null
			overBudgetFallback: boolean
		} => {
			if (!skipSemantic && planState !== null && planUnits.length > 0) {
				try {
					const semantic = planSemanticTransition(
						surface,
						effectivePlan,
						planUnits,
						before,
						after,
						planState.activeStartSeq,
					)
					if (semantic) return { transition: semantic, selection: 'semantic', overBudgetFallback: false }
				} catch (error) {
					this._debug('error', { scope: 'plan-semantic', message: errorMessage(error) }, { sessionId })
				}
			}
			const maxEndSeq = activeMaxEndSeq()
			const legacy =
				maxEndSeq !== undefined
					? planNextTransition(surface, effectivePlan, before, after, maxEndSeq)
					: planNextTransition(surface, effectivePlan, before, after)
			if (legacy) return { transition: legacy, selection: 'legacy', overBudgetFallback: false }
			if (accounted > cap) {
				const fallback = planOverBudgetDemote(surface, effectivePlan, before, after)
				if (fallback) {
					return { transition: fallback, selection: 'over-budget-demote', overBudgetFallback: true }
				}
			}
			return { transition: null, selection: null, overBudgetFallback: false }
		}

		let last: SpanCommitResult | null = null
		for (let i = 0; i < bound; i += 1) {
			if (signal?.aborted) break
			const beforeTokens = accounted
			const initial = selectTransition()
			let transition = initial.transition
			let selection = initial.selection
			let overBudgetFallback = initial.overBudgetFallback
			if (!transition) {
				const stats = account(surface, effectivePlan)
				win.stats.declined += 1
				this._recordDecision({
					action: 'decline',
					reason: 'no-transition',
					sessionId,
					step: win.step,
					accountedTokens: accounted,
					cap,
					...auditWindow,
					observeOnly,
					detail:
						`overBudget=${accounted > cap} work=${stats.work}/${effectivePlan.work} ` +
						`tiers(LIGHT=${stats.tierCounts.LIGHT} MID=${stats.tierCounts.MID} HEAVY=${stats.tierCounts.HEAVY}) ` +
						`total=${stats.total}/${stats.cap}${planDetail}`,
				})
				break
			}
			if (overBudgetFallback) {
				this._debug(
					'decision',
					{
						phase: 'over-budget-demote',
						reason: 'over-budget-fallback',
						op: transition.op,
						to: transition.to,
						span: [transition.start, transition.end],
						fromTokens: transition.fromTok,
						fromCount: transition.fromCount,
						accountedTokens: accounted,
						cap,
					},
					{ level: 'verbose', sessionId },
				)
			}

			this._debug(
				'decision',
				{
					phase: 'candidate',
					op: transition.op,
					to: transition.to,
					span: [transition.start, transition.end],
					fromTokens: transition.fromTok,
					fromCount: transition.fromCount,
					accountedTokens: accounted,
					cap,
					...(selection ? { selection } : {}),
					...(transition.semantic ? { semantic: transition.semantic } : {}),
					...(overBudgetFallback ? { fallback: 'over-budget-demote' } : {}),
				},
				{ level: 'verbose', sessionId },
			)

			let guard = evaluateTransitionGuards({
				nodes: surface,
				transition,
				accountedTokens: accounted,
				policy: guards,
			})
			this._debug(
				'decision',
				{
					phase: 'guard',
					allowed: guard.allowed,
					reason: guard.reason,
					prefixTokens: guard.prefixTokens,
					retainedTailTokens: guard.retainedTailTokens,
					op: transition.op,
					to: transition.to,
					span: [transition.start, transition.end],
				},
				{ level: 'verbose', sessionId },
			)
			if (!guard.allowed && selection === 'semantic') {
				// Fail-open: a rejected semantic candidate falls back to the legacy path.
				this._debug(
					'decision',
					{
						phase: 'semantic-fallback',
						reason: guard.reason,
						op: transition.op,
						to: transition.to,
						span: [transition.start, transition.end],
					},
					{ level: 'verbose', sessionId },
				)
				const fallback = selectTransition(true)
				if (fallback.transition) {
					transition = fallback.transition
					selection = fallback.selection
					overBudgetFallback = fallback.overBudgetFallback
					guard = evaluateTransitionGuards({
						nodes: surface,
						transition,
						accountedTokens: accounted,
						policy: guards,
					})
					this._debug(
						'decision',
						{
							phase: 'guard',
							allowed: guard.allowed,
							reason: guard.reason,
							prefixTokens: guard.prefixTokens,
							retainedTailTokens: guard.retainedTailTokens,
							op: transition.op,
							to: transition.to,
							span: [transition.start, transition.end],
							fallback: 'semantic',
							...(selection ? { selection } : {}),
						},
						{ level: 'verbose', sessionId },
					)
				}
			}
			if (!guard.allowed) {
				win.stats.declined = (win.stats.declined ?? 0) + 1
				win.stats[`declined_${guard.reason}`] = (win.stats[`declined_${guard.reason}`] ?? 0) + 1
				if (!emergency) this._noteTurnRejection(sessionId, win.step, accounted)
				this._recordDecision({
					action: 'decline',
					reason: guard.reason,
					sessionId,
					step: win.step,
					op: transition.op,
					to: transition.to,
					span: [transition.start, transition.end],
					fromTokens: transition.fromTok,
					accountedTokens: accounted,
					cap,
					...auditWindow,
					prefixTokens: guard.prefixTokens,
					retainedTailTokens: guard.retainedTailTokens,
				})
				break
			}

			if (observeOnly) {
				this._recordDecision({
					action: 'observe',
					reason: `would-${transition.op}`,
					sessionId,
					step: win.step,
					op: transition.op,
					to: transition.to,
					span: [transition.start, transition.end],
					fromTokens: transition.fromTok,
					accountedTokens: accounted,
					cap,
					...(transition.semantic ? { semantic: transition.semantic } : {}),
				})
				return null
			}

			if (transition.op === 'demote') win.stats.demotions += 1
			else win.stats.merges += 1

			let result: SpanCommitResult
			try {
				result = await host.commitSpan(
					{
						kind: 'transition',
						op: transition.op,
						start: transition.start,
						end: transition.end,
						tier: transition.to,
						shadowedTokens: transition.fromTok,
						...(transition.semantic ? { semantic: transition.semantic } : {}),
					},
					signal,
				)
			} catch (error) {
				host.warn?.(`${transition.op} to ${transition.to} failed`, error)
				win.noteFailedAttempt(accounted)
				win.stats.declined += 1
				win.stats['declined_failed-attempt'] = (win.stats['declined_failed-attempt'] ?? 0) + 1
				if (!emergency) this._noteTurnRejection(sessionId, win.step, accounted)
				this._recordDecision({
					action: 'failed',
					reason: 'compact-error',
					detail: errorMessage(error),
					sessionId,
					step: win.step,
					op: transition.op,
					to: transition.to,
					span: [transition.start, transition.end],
					fromTokens: transition.fromTok,
					accountedTokens: accounted,
					cap,
					...auditWindow,
				})
				break
			}

			try {
				surface = host.classifySurface()
				accounted = accountedTokens(surface)
			} catch (error) {
				host.warn?.('classification failed', error)
				this._recordDecision({
					action: 'failed',
					reason: 'classify-error',
					detail: errorMessage(error),
					sessionId,
					step: win.step,
					accountedTokens: null,
					cap,
					observeOnly,
				})
				return null
			}

			win.recordTransition({ beforeTokens, afterTokens: accounted })
			this._turnRejections.delete(sessionId)
			this.ledger.transition({ ...transition, sessionId }, result)
			this._debug(
				'transition',
				{
					op: transition.op,
					to: transition.to,
					span: [transition.start, transition.end],
					fromTokens: transition.fromTok,
					fromCount: transition.fromCount,
					shadowedTokens: result?.shadowedTokenCount ?? null,
					beforeTokens,
					afterTokens: accounted,
					saturated: win.saturated,
					...(selection ? { selection } : {}),
					...(transition.semantic ? { semantic: transition.semantic } : {}),
				},
				{ sessionId },
			)
			this._recordDecision({
				action: 'commit',
				reason: overBudgetFallback
					? 'over-budget-demote'
					: transition.semantic
						? 'semantic-demote'
						: transition.op === 'demote'
							? 'demoted'
							: 'merged',
				sessionId,
				step: win.step,
				op: transition.op,
				to: transition.to,
				span: [transition.start, transition.end],
				fromTokens: transition.fromTok,
				accountedTokens: accounted,
				cap,
				...auditWindow,
				...(selection ? { selection } : {}),
				...(transition.semantic ? { semantic: transition.semantic } : {}),
				...(overBudgetFallback ? { detail: 'over-budget-fallback' } : {}),
			})
			last = result
			if (win.saturated) break
		}

		return last
	}

	private _noteTurnRejection(sessionId: string, step = 0, accountedTokens = 0): void {
		const previous = this._turnRejections.get(sessionId)
		const count = (previous?.count ?? 0) + 1
		if (count >= TURN_REJECTION_LIMIT) {
			this._turnRejections.set(sessionId, {
				count,
				pausedAtStep: previous?.pausedAtStep ?? step,
				pausedAtTokens: previous?.pausedAtTokens ?? accountedTokens,
			})
			return
		}
		this._turnRejections.set(sessionId, { count, pausedAtStep: null, pausedAtTokens: null })
	}

	private async _injectRecallBlock(host: HarnessHostPort): Promise<void> {
		try {
			const latest = this._latestUserQuery(host.log)
			if (!latest) return
			const win = this.windowFor(host.sessionId)
			// Only re-evaluate Channel-1 recall on a new user message or an actual
			// pyramid compaction (demote/merge). Routine ingress tool offloads do not
			// compact prior work out of the window and must not re-inject recall blocks
			// on every tool step.
			const transitionCount = (win.stats.demotions ?? 0) + (win.stats.merges ?? 0)
			const prev = this._recallTriggers.get(host.sessionId)
			if (prev && prev.userSeq === latest.seq && prev.transitionCount === transitionCount) return
			this._recallTriggers.set(host.sessionId, { userSeq: latest.seq, transitionCount })
			await this.logIndex.ensureAsync(host.log)
			const injectTopK = this.settings.recall.injectTopK
			const surfaceSeqs = new Set(host.classifySurface().map((node) => node.seq))
			const rawHits = await this.logIndex.searchAsync(
				host.log,
				latest.text,
				Math.max(injectTopK * 4, injectTopK),
			)
			const eligibleHits = rawHits.filter((hit) => !surfaceSeqs.has(hit.doc.seq))
			const hits = eligibleHits.slice(0, injectTopK)
			const signature = recallSignature(hits)
			const shouldWrite = shouldWriteRecallBlock({
				signature,
				current: this._recallSignatures.get(host.sessionId),
			})
			const text = shouldWrite
				? renderRecallBlock(hits, this.settings.recall.maxBlockTokens, estimateTokens)
				: ''
			const injected = shouldWrite && text.length > 0
			if (injected) {
				host.injectRecallBlock(text)
				this._recallSignatures.set(host.sessionId, { signature })
			}
			if (this._debugEnabled()) {
				const recallRecord: Record<string, unknown> = {
					queryChars: latest.text.length,
					queryHash: safeHash(latest.text),
					topK: injectTopK,
					hits: hits.length,
					surfaceFiltered: rawHits.length - eligibleHits.length,
					injected,
					injectionChars: text.length,
					signature,
					retriever: this._retrieverMode,
					...this._previewField(latest.text, 'queryPreview'),
				}
				this._debug('recall', recallRecord, { sessionId: host.sessionId })
				if (this._debugVerbose()) {
					this._debug(
						'recall',
						{
							hits: hits.map((hit) => ({
								seq: hit.doc.seq,
								score: hit.score,
								type: hit.doc.type,
								name: hit.doc.name ?? null,
								...this._previewField(hit.doc.text, 'contentPreview'),
							})),
							signature,
							injected,
						},
						{ level: 'verbose', sessionId: host.sessionId },
					)
				}
			}
		} catch (error) {
			host.warn?.('recall injection failed', error)
			this._debug(
				'error',
				{
					scope: 'recall',
					message: errorMessage(error),
				},
				{ sessionId: host.sessionId },
			)
		}
	}

	private _latestUserQuery(log: SessionLogPort): { seq: number; text: string } | null {
		for (let seq = log.length - 1; seq >= 0; seq -= 1) {
			const event = log.eventAt(seq)
			if (event?.kind !== 'user/message' || !event.text) continue
			if (event.injected === true || isRecallBlockText(event.text)) continue
			return { seq, text: event.text }
		}
		return null
	}

	private async _scanOffloads(
		host: HarnessHostPort,
		signal: AbortSignal | undefined,
		{ observe, plan }: { observe: boolean; plan?: WindowPlan },
	): Promise<void> {
		const win = this.windowFor(host.sessionId)
		const sessionId = host.sessionId
		const effectivePlan = plan ?? this.planFor(sessionId)
		const cap = windowCap(effectivePlan)
		const surface = host.classifySurface()
		let accounted = accountedTokens(surface)
		const candidates = surface.filter((node) => node.kind === 'work' && node.type === 'tool/result')
		let offloads = 0

		for (const node of candidates) {
			if (offloads >= MAX_OFFLOADS_PER_SCAN) break
			if (signal?.aborted) break
			const seq = node.seq
			const event = host.log.eventAt(seq)
			if (!event || !event.text) continue
			if (event.name && OFFLOAD_EXEMPT_TOOLS.has(event.name)) continue
			if (isOffloadText(event.text)) continue
			const decision = shouldOffload({
				tokens: node.tokens,
				text: event.text,
				isError: event.isError === true,
				policy: this.offload,
			})
			this._debug(
				'offload',
				{
					phase: 'evaluate',
					seq,
					tokens: node.tokens,
					reason: decision.reason,
					offload: decision.offload,
				},
				{ level: 'verbose', sessionId },
			)
			if (!decision.offload) continue
			const preview = buildOffloadPreview({
				seq,
				name: event.name,
				text: event.text,
				tokens: node.tokens,
				policy: this.offload,
				estimateTokens,
			})
			if (preview === null || preview.previewTokens >= node.tokens) continue
			offloads += 1

			if (observe) {
				this._recordDecision({
					action: 'observe',
					reason: `would-offload-${decision.reason}`,
					op: 'offload',
					span: [seq, seq],
					fromTokens: node.tokens,
					accountedTokens: accounted,
					cap,
					sessionId,
					step: win.step,
				})
				this._debug(
					'offload',
					{
						phase: 'observe',
						seq,
						tokens: node.tokens,
						previewChars: preview.text.length,
						reason: decision.reason,
						accountedTokens: accounted,
						cap,
						...this._previewField(event.text),
					},
					{ sessionId },
				)
				continue
			}

			this._debug(
				'offload',
				{
					phase: 'attempt',
					seq,
					tokens: node.tokens,
					previewChars: preview.text.length,
					reason: decision.reason,
				},
				{ sessionId },
			)

			try {
				await host.commitSpan(
					{
						kind: 'offload',
						seq,
						previewText: preview.text,
						shadowedTokens: node.tokens,
						reason: decision.reason,
					},
					signal,
				)
			} catch (error) {
				host.warn?.('offload commit failed', error)
				this._recordDecision({
					action: 'failed',
					reason: 'offload-error',
					detail: errorMessage(error),
					op: 'offload',
					span: [seq, seq],
					fromTokens: node.tokens,
					accountedTokens: accounted,
					cap,
					sessionId,
					step: win.step,
				})
				this._debug(
					'offload',
					{
						phase: 'failed',
						seq,
						tokens: node.tokens,
						previewChars: preview.text.length,
						reason: decision.reason,
						detail: errorMessage(error),
					},
					{ sessionId },
				)
				continue
			}

			win.stats.offloads = (win.stats.offloads ?? 0) + 1
			const updated = host.classifySurface()
			accounted = accountedTokens(updated)
			this._recordDecision({
				action: 'commit',
				reason: `offload-${decision.reason}`,
				op: 'offload',
				span: [seq, seq],
				fromTokens: node.tokens,
				to: null,
				accountedTokens: accounted,
				cap,
				sessionId,
				step: win.step,
			})
			this._debug(
				'offload',
				{
					phase: 'commit',
					seq,
					tokens: node.tokens,
					previewChars: preview.text.length,
					savedTokens: preview.savedTokens,
					reason: decision.reason,
					accountedTokens: accounted,
					cap,
					...this._previewField(event.text),
				},
				{ sessionId },
			)
		}
	}
}
