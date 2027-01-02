/**
 * Thin DeepSeek Harness compaction backend delegating all window policy,
 * convergence, offload, recall, and audit logic to `AttentionOrchestrator`.
 *
 * Also owns session tracking (for status/control routes), the opt-in DebugLog
 * sink, hot config reload, and the low-frequency update checker.
 *
 * @module @core-attention/dsh/engine
 */

import { resolveEmbeddingApiKey, resolveSettings, tagTier } from '@core-attention/core'
import type { ModelWindowInfo, ResolvedSettings, SemanticAnchor, SpanCommitRequest, Tier, WindowSnapshot } from '@core-attention/core'
import { AttentionOrchestrator, DebugLog } from '@core-attention/runtime'
import type { CompactionResult, CompactionTrigger } from '@deepseek-ai/dsh-compaction'
import BasicCompactionEngine from '@deepseek-ai/dsh-compaction-basic'
import type { DshContext, SummarizationInput, SummaryResult } from '@deepseek-ai/dsh-compaction-basic'
import { createUserMessage, freezeMessage } from '@deepseek-ai/dsh-llm'
import type { Message } from '@deepseek-ai/dsh-llm'
import { configSchema } from './config-schema.js'
import { requiresReloadFields, unwrapConfig } from './config-utils.js'
import { createDshHostPort, DshSessionLogPort, messageText } from './dsh-port.js'
import type { DshSession } from './dsh-port.js'
import { buildRetrieverFactory } from './dsh-retriever.js'
import type { ResolvedRetrieverFactory } from './dsh-retriever.js'
import type { ToolDebugEvent } from './dsh-tools.js'
import { registerHostRoutes } from './routes.js'
import type { HostRouteDeps, RouteHostContext } from './routes.js'
import { buildSemanticGroundingText, prefixSemanticLabel, semanticLabel } from './semantic-summary.js'
import { summarizeSettings } from './settings-summary.js'
import { readPackageVersion, UpdateChecker } from './update-checker.js'

const BASIC_KEYS = [
	'thresholdRatio',
	'headroomTokens',
	'retainRatio',
	'retainTokens',
	'summarizationProvider',
	'summarizationModel',
	'maxTokens',
	'compactionRetries',
	'maxOverflowRetries',
	'modelPolicies',
	'auto',
	'quoteTokens',
	'quoteRatio',
] as const

const MAX_TRACKED_SESSIONS = 256
/** Safe upper bounds for implicit (unset) DSH BasicCompactionEngine budgets
 * so 128K/64K models never trip `contextWindow - headroomTokens <= 0`. */
const IMPLICIT_HEADROOM_CAP = 32768
const IMPLICIT_MAX_TOKENS_CAP = 16384

function positiveFinite(value: unknown): number | undefined {
	return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined
}

function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error)
}

function semanticSummaryBlocks(
	blocks: SummaryResult['summary'],
	semantic: SemanticAnchor | undefined,
): SummaryResult['summary'] {
	if (!semantic) return blocks
	const label = semanticLabel(semantic)
	if (!label) return blocks
	let applied = false
	const out = blocks.map((block) => {
		if (!applied && block && block.type === 'text' && typeof block.text === 'string') {
			applied = true
			return { ...block, text: prefixSemanticLabel(block.text, semantic) }
		}
		return block
	})
	if (!applied) return [{ type: 'text', text: label }, ...blocks]
	return out
}

function embeddingSignature(embedding: ResolvedSettings['recall']['embedding']): string {
	return JSON.stringify([
		embedding.enabled,
		embedding.baseURL,
		embedding.model,
		embedding.apiKeyEnv,
		embedding.apiKey,
		embedding.dimensions,
		embedding.timeoutMs,
		embedding.vectorWeight,
		embedding.rrfK,
	])
}

export default class CoreAttentionDshEngine extends BasicCompactionEngine {
	static override inject = [
		...new Set([...(Array.isArray(BasicCompactionEngine.inject) ? BasicCompactionEngine.inject : []), 'llm', 'tokenMeter', 'sessions']),
	]
	static override Config = configSchema()

	readonly orchestrator: AttentionOrchestrator
	retrieverMode: string
	private readonly _pending = new Map<string, SpanCommitRequest>()
	private readonly _env: Record<string, string | undefined>
	private _rawConfig: Record<string, unknown>
	private _resolvedRawConfig: Record<string, unknown>
	private readonly _baselineRawConfig: Record<string, unknown>
	private readonly _baselineSettings: ResolvedSettings
	private _settings: ResolvedSettings
	private _requiresReload: string[] = []
	private readonly _debugLog: DebugLog
	private readonly _updateChecker: UpdateChecker
	private readonly _sessions = new Map<string, { session: DshSession; lastSeen: number }>()
	private readonly _modelWindows = new Map<string, ModelWindowInfo>()

	constructor(ctx: DshContext, config: Record<string, unknown> = {}, env: Record<string, string | undefined> = process.env) {
		const rawConfig = (config ?? {}) as Record<string, unknown>
		const resolvedConfig = unwrapConfig(rawConfig)
		const settings = resolveSettings(resolvedConfig, env)
		const basic: Record<string, unknown> = {}
		for (const key of BASIC_KEYS) {
			if (resolvedConfig[key] !== undefined) basic[key] = resolvedConfig[key]
		}
		// Cap implicit budgets safely so DSH BasicCompactionEngine never throws
		// TargetPressureConfigError (`contextWindow - headroomTokens <= 0`) on
		// smaller local models under the default ultra preset. Explicit user
		// values pass through verbatim.
		basic.maxTokens = settings.budget.explicit.maxTokens
			? settings.budget.maxTokens
			: Math.min(settings.budget.maxTokens, IMPLICIT_MAX_TOKENS_CAP)
		basic.headroomTokens = settings.budget.explicit.headroomTokens
			? settings.budget.headroomTokens
			: Math.min(settings.budget.headroomTokens, IMPLICIT_HEADROOM_CAP)
		if (settings.budget.explicit.thresholdRatio) basic.thresholdRatio = settings.budget.thresholdRatio
		basic.auto = settings.plan.auto
		// DSH's BasicCompactionEngine defaults to ~32K tokens of <recent-messages>
		// quotes stapled onto every checkpoint. Core Attention's LOD pyramid already
		// keeps the active work tail verbatim outside the compacted span, so that
		// default bloats checkpoints and embeds offload markers inside tier summaries.
		// Disable quoting unless the user explicitly configured quoteTokens/quoteRatio.
		if (resolvedConfig.quoteTokens === undefined && resolvedConfig.quoteRatio === undefined) {
			basic.quoteTokens = 0
		}

		super(ctx, basic)

		this._rawConfig = rawConfig
		this._resolvedRawConfig = resolvedConfig
		this._baselineRawConfig = resolvedConfig
		this._env = env
		this._settings = settings
		this._baselineSettings = settings

		this._debugLog = new DebugLog({
			getSettings: () => this.getSettings().debug,
			warn: (message, error) => this._warn(message, error),
			getSecrets: () => {
				try {
					const current = this.getSettings()
					return [current.recall.embedding.apiKey, resolveEmbeddingApiKey(current.recall.embedding, env)]
				} catch {
					return []
				}
			},
			env,
		})

		const { retrieverFactory, mode } = buildRetrieverFactory(
			settings,
			env,
			(msg) => this._warn(msg),
			(event) => this._debugLog.record('embedding', event as unknown as Record<string, unknown>),
		)
		this.retrieverMode = mode
		this.orchestrator = new AttentionOrchestrator({
			settings,
			retrieverFactory,
			retrieverMode: mode,
			debugLog: this._debugLog,
		})
		this._updateChecker = new UpdateChecker({
			currentVersion: readPackageVersion(),
			getConfig: () => this.getSettings().update,
			warn: (message, error) => this._warn(message, error),
		})

		this._debugLog.record('config', {
			source: 'startup',
			settings: summarizeSettings(settings, env),
			warnings: settings.warnings,
		})
		for (const warning of settings.warnings) this._warn(`config: ${warning}`)
		this._updateChecker.syncAutoCheck()

		try {
			ctx.effect?.(
				() => () => {
					this._updateChecker.dispose()
					this._debugLog.close()
				},
				'core-attention: resources',
			)
		} catch {
			// Hosts without effect scope cannot register disposal; timers are unref'd.
		}

		ctx.on('agent/pre-step', ({ agent }: { agent: { session: DshSession } }, next: () => unknown) => {
			if (agent?.session) {
				this._trackSession(agent.session)
				this.orchestrator.observeStep(this._hostFor(agent.session))
			}
			return next()
		})

		ctx.on('agent/status', ({ agent, status }: { agent?: { session?: DshSession }; status: string }) => {
			if (!agent?.session) return
			this._trackSession(agent.session)
			if (status !== 'idle') return
			const sessionId = String(agent.session.id)
			try {
				this.orchestrator.onTurnIdle(sessionId)
				this._debugLog.record('session', { event: 'idle' }, { sessionId })
			} catch (error) {
				this._warn('turn reset failed', error)
			}
		})

		ctx.on('session/disposed', (session: DshSession) => this._forgetSession(session))
		this._listen(ctx, 'loader/volatile-update', () => {
			this.refreshConfig()
		})
		this._listen(ctx, 'settings/document-updated', () => {
			this.refreshConfig()
		})
		this._registerHostRoutes(ctx)
	}

	getSettings(): ResolvedSettings {
		return this.orchestrator?.settings ?? this._settings
	}

	getEnv(): Record<string, string | undefined> {
		return this._env
	}

	getRequiresReload(): string[] {
		return [...this._requiresReload]
	}

	getSession(sessionId: string): DshSession | undefined {
		return this._sessions.get(String(sessionId))?.session
	}

	listSessions(): string[] {
		return [...this._sessions.keys()]
	}

	/** Whether regular pressure compaction is frozen for this session. */
	isSessionFrozen(sessionId: string): boolean {
		return this.orchestrator.isSessionFrozen(sessionId)
	}

	/** Freeze/unfreeze regular pressure compaction for one session (in-memory only). */
	setSessionFrozen(sessionId: string, frozen: boolean): void {
		this.orchestrator.setSessionFrozen(sessionId, frozen)
	}

	/** Temporary per-session preset override, if any. */
	getSessionPresetOverride(sessionId: string): string | null {
		return this.orchestrator.getSessionPreset(sessionId)
	}

	/** Set or clear a temporary per-session preset override. */
	setSessionPresetOverride(
		sessionId: string,
		preset: 'tight' | 'fusion' | 'long' | 'ultra' | 'observe' | null,
	): void {
		this.orchestrator.setSessionPreset(sessionId, preset)
	}

	/**
	 * Re-parse config (from a fresh config object or the live volatile config
	 * refs) and hot-apply it through `orchestrator.reconfigure`. Fail-open: on
	 * any error the previous settings stay active and a warning is recorded.
	 */
	refreshConfig(nextConfig?: Record<string, unknown>): { changed: boolean; requiresReload: string[] } {
		try {
			const candidateRaw = nextConfig !== undefined ? nextConfig : this._rawConfig
			const resolvedConfig = unwrapConfig(candidateRaw)
			const nextSettings = resolveSettings(resolvedConfig, this._env)
			const previous = this.getSettings()
			const previousRaw = this._resolvedRawConfig
			const sameResolved = JSON.stringify(previous) === JSON.stringify(nextSettings)
			const sameRaw = JSON.stringify(previousRaw) === JSON.stringify(resolvedConfig)
			if (sameResolved && sameRaw) {
				if (nextConfig !== undefined) this._rawConfig = nextConfig
				return { changed: false, requiresReload: [...this._requiresReload] }
			}

			const embeddingChanged =
				embeddingSignature(previous.recall.embedding) !== embeddingSignature(nextSettings.recall.embedding)
			let built: ResolvedRetrieverFactory | undefined
			if (embeddingChanged) {
				built = buildRetrieverFactory(
					nextSettings,
					this._env,
					(msg) => this._warn(msg),
					(event) => this._debugLog.record('embedding', event as unknown as Record<string, unknown>),
				)
			}
			const reconfig = this.orchestrator.reconfigure(nextSettings, {
				...(embeddingChanged
					? { retrieverFactory: built?.retrieverFactory, retrieverMode: built?.mode }
					: {}),
			})
			this._rawConfig = candidateRaw
			this._settings = nextSettings
			this._resolvedRawConfig = resolvedConfig
			if (built !== undefined) this.retrieverMode = built.mode
			// Compare against the settings captured at plugin load: constructor-captured
			// keys need a full reload for as long as they differ from that baseline.
			const requiresReload = [
				...new Set([
					...reconfig.requiresReload,
					...requiresReloadFields(
						this._baselineSettings,
						nextSettings,
						this._baselineRawConfig,
						resolvedConfig,
					),
				]),
			]
			this._requiresReload = requiresReload
			this._debugLog.record('config', {
				source: 'reload',
				settings: summarizeSettings(nextSettings, this._env),
				warnings: nextSettings.warnings,
				requiresReload,
			})
			for (const warning of nextSettings.warnings) {
				if (!previous.warnings.includes(warning)) this._warn(`config: ${warning}`)
			}
			try {
				this._updateChecker?.syncAutoCheck()
			} catch {
				// fail-open on scheduling errors
			}
			return { changed: true, requiresReload }
		} catch (error) {
			this._warn('config reload failed; keeping previous settings', error)
			return { changed: false, requiresReload: [...this._requiresReload] }
		}
	}

	/** Record a tool execution summary without arguments or output content. */
	protected _recordToolEvent(event: ToolDebugEvent): void {
		const { sessionId, ...payload } = event
		this._debugLog.record('tool', payload, sessionId !== undefined ? { sessionId } : {})
	}

	private _listen(ctx: DshContext, event: string, listener: (...args: any[]) => unknown): void {
		try {
			ctx.on(event, listener)
		} catch {
			// Host version may not expose this event.
		}
	}

	private _trackSession(session: DshSession | null | undefined): void {
		if (!session || session.id === undefined || session.id === null) return
		const id = String(session.id)
		if (id === '') return
		const now = Date.now()
		const existing = this._sessions.get(id)
		if (existing !== undefined) {
			existing.session = session
			existing.lastSeen = now
			return
		}
		this._sessions.set(id, { session, lastSeen: now })
		if (this._sessions.size > MAX_TRACKED_SESSIONS) {
			let oldestKey: string | undefined
			let oldestSeen = Number.POSITIVE_INFINITY
			for (const [key, entry] of this._sessions) {
				if (entry.lastSeen < oldestSeen) {
					oldestSeen = entry.lastSeen
					oldestKey = key
				}
			}
			if (oldestKey !== undefined) {
				this._sessions.delete(oldestKey)
				this._modelWindows.delete(oldestKey)
				// Bound per-session orchestrator state along with the session map.
				try {
					this.orchestrator.forgetSession(oldestKey)
				} catch {
					// Evicting an overflow session must never throw.
				}
			}
		}
		this._debugLog.record('session', { event: 'discovered' }, { sessionId: id })
	}

	private _registerHostRoutes(ctx: DshContext): void {
		const deps: HostRouteDeps = {
			version: readPackageVersion(),
			orchestrator: this.orchestrator,
			getSettings: () => this.getSettings(),
			getEnv: () => this._env,
			getWarnings: () => this.getSettings().warnings,
			getRequiresReload: () => this.getRequiresReload(),
			getSession: (sessionId) => this.getSession(sessionId),
			snapshotSession: (session) => this.windowSnapshot(session),
			refreshConfig: () => this.refreshConfig(),
			updateChecker: this._updateChecker,
			warn: (message, error) => this._warn(message, error),
		}
		registerHostRoutes(ctx as unknown as RouteHostContext, deps)
	}

	windowSnapshot(session: DshSession): WindowSnapshot {
		this._trackSession(session)
		return this.orchestrator.windowSnapshot(this._hostFor(session))
	}

	override async compactIfNeeded(
		agent: { session: DshSession },
		trigger: CompactionTrigger,
		signal?: AbortSignal,
	): Promise<CompactionResult | null> {
		if (trigger === 'context-overflow') return super.compactIfNeeded(agent, trigger, signal)
		if (agent?.session) {
			this._trackSession(agent.session)
			await this._refreshModelWindow(agent.session, agent, signal)
		}
		const host = this._hostFor(agent.session, agent)
		const committed = await this.orchestrator.handlePressure(host, signal)
		return (committed?.raw as CompactionResult | undefined) ?? null
	}

	override async summarize(
		input: SummarizationInput,
		agent: { session?: DshSession },
		signal?: AbortSignal,
	): Promise<SummaryResult> {
		if (agent?.session) this._trackSession(agent.session)
		const sessionId = String(agent?.session?.id ?? '')
		const pending = this._pending.get(sessionId)

		if (pending?.kind === 'offload') {
			const text = pending.previewText
			return {
				summary: [{ type: 'text', text }],
				rawOutput: [{ type: 'text', text }],
				provider: 'core-attention-local',
				model: 'offload-preview',
				localFold: true,
			}
		}

		const tier: Tier = pending?.kind === 'transition' ? pending.tier : 'MID'
		const semantic = pending?.kind === 'transition' ? pending.semantic : undefined
		const shadowedTokens = pending?.shadowedTokens ?? 0

		const spanText = (input.messages ?? []).map(messageText).filter(Boolean).join('\n')
		const local = this.orchestrator.tryLocalFold(spanText, shadowedTokens, tier, semanticLabel(semantic), sessionId)
		if (local) {
			if (agent?.session) this.orchestrator.recordLocalFold(sessionId)
			return {
				summary: [{ type: 'text', text: local.text }],
				rawOutput: [{ type: 'text', text: local.text }],
				provider: 'core-attention-local',
				model: 'extractive-fold',
				localFold: true,
			}
		}

		const groundingMessages: Message[] = []
		if (semantic) {
			groundingMessages.push(
				createUserMessage({
					content: [{ type: 'text', text: buildSemanticGroundingText(semantic) }],
					source: { kind: 'user' },
				}) as Message,
			)
		}
		if (pending?.kind === 'transition' && pending.op === 'merge' && agent?.session) {
			const anchors = this.orchestrator.buildMergeFactAnchors(
				new DshSessionLogPort(agent.session),
				pending.start,
				pending.end,
			)
			if (anchors) {
				// DSH 0.4 compaction-basic's recentMessages() reads message.source.kind
				// and expects a proper identified user message; build one through the
				// host helper so both the source and id invariants hold.
				groundingMessages.push(
					createUserMessage({
						content: [
							{
								type: 'text',
								text:
									'[VERBATIM FACT ANCHORS FROM RAW SESSION LOG — preserve these exact identifiers, paths, error codes, thresholds, and constraints when merging summaries]\n' +
									anchors,
							},
						],
						source: { kind: 'user' },
					}) as Message,
				)
			}
		}
		const effectiveInput =
			groundingMessages.length > 0
				? { ...input, messages: [...(input.messages ?? []), ...groundingMessages] }
				: input

		const result = await super.summarize(effectiveInput, agent, signal)
		if (agent?.session) this.orchestrator.recordLlmFold(sessionId)
		const summaryBlocks = semanticSummaryBlocks(result.summary, semantic)
		return {
			...result,
			summary: [{ type: 'text', text: tagTier(tier, '') }, ...summaryBlocks],
		}
	}

	protected _forgetSession(session: DshSession | null | undefined): void {
		if (!session) return
		const id = String(session.id)
		this._sessions.delete(id)
		this._pending.delete(id)
		this._modelWindows.delete(id)
		this._debugLog.record('session', { event: 'disposed' }, { sessionId: id })
		this.orchestrator.forgetSession(id)
	}

	protected _warn(message: string, error?: unknown): void {
		const suffix = error === undefined ? '' : `: ${errorMessage(error)}`
		this.ctx?.logger?.warn?.(`core-attention: ${message}${suffix}`)
		try {
			const stack = error instanceof Error && typeof error.stack === 'string' ? error.stack.slice(0, 2000) : undefined
			this._debugLog?.record('error', {
				scope: 'warn',
				message: String(message).slice(0, 500),
				...(stack !== undefined ? { stack } : {}),
			})
		} catch {
			// Warnings must never escape.
		}
	}

	private _hostFor(session: DshSession, agent?: unknown) {
		this._trackSession(session)
		const pruner = this.ctx.get?.('toolResultPruner') as { pruneSession?: (s: DshSession) => void } | undefined
		const sessionId = String(session.id)
		return createDshHostPort({
			session,
			measure: (s) => this.ctx.tokenMeter.measure(s),
			pruneSession: pruner?.pruneSession ? (s) => pruner.pruneSession!(s) : undefined,
			commitSpan: async (request, signal) => {
				if (request.kind === 'offload') {
					return this._commitToolOffload(session, request.seq, request.previewText, request.shadowedTokens)
				}
				if (!agent) throw new Error('commitSpan requires an active agent')
				this._pending.set(sessionId, request)
				try {
					const raw = await this.compactRegion(request.start, request.end, agent, signal)
					return { shadowedTokenCount: raw?.shadowedTokenCount ?? null, raw }
				} finally {
					this._pending.delete(sessionId)
				}
			},
			warn: (msg, err) => this._warn(msg, err),
			modelWindow: () => this._modelWindowFor(session, agent),
		})
	}

	/**
	 * Resolve active model context-window metadata, fail-open at every step.
	 * Prefers the synchronous DSH 0.4 `session.requestContext()` hook, then the
	 * asynchronous cache populated in `compactIfNeeded` via `ctx.llm`.
	 */
	private _modelWindowFor(session: DshSession | undefined, _agent?: unknown): ModelWindowInfo | null {
		if (!session) return null
		try {
			const rc = (session as unknown as { requestContext?: () => unknown }).requestContext
			if (typeof rc === 'function') {
				const context = rc.call(session)
				const contextWindow = positiveFinite((context as { contextWindow?: unknown } | null | undefined)?.contextWindow)
				const maxTokens = positiveFinite((context as { maxTokens?: unknown } | null | undefined)?.maxTokens)
				if (contextWindow !== undefined) {
					return maxTokens !== undefined ? { contextWindow, maxTokens } : { contextWindow }
				}
			}
		} catch {
			// Fail-open to the async cache below.
		}
		try {
			return this._modelWindows.get(String(session.id)) ?? null
		} catch {
			return null
		}
	}

	/**
	 * Populate the per-session model-window cache from `ctx.llm.resolveModelInfo`
	 * when `session.requestContext()` is unavailable (DSH 0.3 or first turn).
	 * Fail-open: any error or missing data leaves the previous cache untouched.
	 */
	private async _refreshModelWindow(
		session: DshSession | undefined,
		agent?: unknown,
		signal?: AbortSignal,
	): Promise<void> {
		if (!session) return
		const raw = session as unknown as { requestContext?: unknown }
		if (typeof raw.requestContext === 'function') return
		const info = (agent as { modelInfo?: { provider?: unknown; model?: unknown; id?: unknown } } | undefined)?.modelInfo
		const provider = typeof info?.provider === 'string' ? info.provider.trim() : ''
		const model = typeof info?.model === 'string' ? info.model.trim() : typeof info?.id === 'string' ? info.id.trim() : ''
		if (provider === '' || model === '') return
		try {
			const llm = (this.ctx as unknown as { llm?: { resolveModelInfo?: (p: string, m: string, s?: AbortSignal) => unknown } }).llm
			if (typeof llm?.resolveModelInfo !== 'function') return
			const resolved = await llm.resolveModelInfo(provider, model, signal)
			const contextWindow = positiveFinite((resolved as { contextWindow?: unknown } | null | undefined)?.contextWindow)
			if (contextWindow === undefined) return
			const maxTokens = positiveFinite((resolved as { maxTokens?: unknown } | null | undefined)?.maxTokens)
			const entry: ModelWindowInfo = maxTokens !== undefined ? { contextWindow, maxTokens } : { contextWindow }
			this._modelWindows.set(String(session.id), entry)
		} catch {
			// Fail-open: missing metadata simply disables model-window clamping.
		}
	}

	/**
	 * Replace one oversized `tool/result` surface node in place while preserving
	 * its `tool/result` role and `callId` pairing (same durable contract used by
	 * `@deepseek-ai/dsh-compaction-tool-result-pruner`). Using `compactRegion`
	 * for a single `tool/result` would split the step's tool-call/result pair.
	 */
	private _commitToolOffload(
		session: DshSession,
		seq: number,
		previewText: string,
		shadowedTokens: number,
	): { shadowedTokenCount: number; raw?: unknown } {
		const event = session.eventAt(seq)
		if (!event || event.type !== 'tool/result') {
			throw new Error(`offload target seq ${seq} is not a tool/result event`)
		}
		const original = session.deriveEventMessage(event)
		if (!original) {
			throw new Error(`offload target seq ${seq} has no derivable message`)
		}
		const message = freezeMessage({
			...original,
			content: [{ type: 'text', text: previewText }],
		})
		const measured =
			typeof this.ctx.tokenMeter.estimateMessage === 'function'
				? this.ctx.tokenMeter.estimateMessage(original)
				: shadowedTokens
		session.append('compaction/prune', {
			shadowedRange: { start: seq, end: seq },
			shadowedSeqs: [seq],
			shadowedTokenCount: measured,
		})
		const replacement = session.append(
			'tool/result',
			{
				...event.data,
				message,
			},
			{
				surfaceOp: { op: 'replace', startSeq: seq, endSeq: seq },
				sourceEventSeqs: [seq],
			},
		)
		return { shadowedTokenCount: measured, raw: replacement }
	}
}
