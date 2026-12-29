/**
 * Thin DeepSeek Harness compaction backend delegating all window policy,
 * convergence, offload, recall, and audit logic to `AttentionOrchestrator`.
 *
 * @module @core-attention/dsh/engine
 */

import { resolveSettings, tagTier } from '@core-attention/core'
import type { SpanCommitRequest, Tier, WindowSnapshot } from '@core-attention/core'
import { AttentionOrchestrator } from '@core-attention/runtime'
import type { CompactionResult, CompactionTrigger } from '@deepseek-ai/dsh-compaction'
import BasicCompactionEngine from '@deepseek-ai/dsh-compaction-basic'
import type { DshContext, SummarizationInput, SummaryResult } from '@deepseek-ai/dsh-compaction-basic'
import { freezeMessage } from '@deepseek-ai/dsh-llm'
import { configSchema } from './config-schema.js'
import { createDshHostPort, DshSessionLogPort, messageText } from './dsh-port.js'
import type { DshSession } from './dsh-port.js'
import { buildRetrieverFactory } from './dsh-retriever.js'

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
] as const

function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error)
}

export default class CoreAttentionDshEngine extends BasicCompactionEngine {
	static override inject = [
		...new Set([...(Array.isArray(BasicCompactionEngine.inject) ? BasicCompactionEngine.inject : []), 'llm', 'tokenMeter', 'sessions']),
	]
	static override Config = configSchema()

	readonly orchestrator: AttentionOrchestrator
	readonly retrieverMode: string
	private readonly _pending = new Map<string, SpanCommitRequest>()

	constructor(ctx: DshContext, config: Record<string, unknown> = {}, env: Record<string, string | undefined> = process.env) {
		const settings = resolveSettings(config, env)
		const explicitConfig = config ?? {}
		const basic: Record<string, unknown> = {}
		for (const key of BASIC_KEYS) {
			if (explicitConfig[key] !== undefined) basic[key] = explicitConfig[key]
		}
		basic.maxTokens = settings.budget.maxTokens
		basic.headroomTokens = settings.budget.headroomTokens
		if (settings.budget.explicit.thresholdRatio) basic.thresholdRatio = settings.budget.thresholdRatio
		basic.auto = settings.plan.auto

		super(ctx, basic)

		const { retrieverFactory, mode } = buildRetrieverFactory(settings, env, (msg) => this._warn(msg))
		this.retrieverMode = mode
		this.orchestrator = new AttentionOrchestrator({ settings, retrieverFactory })
		for (const warning of settings.warnings) this._warn(`config: ${warning}`)

		ctx.on('agent/pre-step', ({ agent }: { agent: { session: DshSession } }, next: () => unknown) => {
			if (agent?.session) {
				this.orchestrator.observeStep(this._hostFor(agent.session))
			}
			return next()
		})

		ctx.on('agent/status', ({ agent, status }: { agent?: { session?: DshSession }; status: string }) => {
			if (status !== 'idle' || !agent?.session) return
			try {
				this.orchestrator.onTurnIdle(String(agent.session.id))
			} catch (error) {
				this._warn('turn reset failed', error)
			}
		})
	}

	windowSnapshot(session: DshSession): WindowSnapshot {
		return this.orchestrator.windowSnapshot(this._hostFor(session))
	}

	override async compactIfNeeded(
		agent: { session: DshSession },
		trigger: CompactionTrigger,
		signal?: AbortSignal,
	): Promise<CompactionResult | null> {
		if (trigger === 'context-overflow') return super.compactIfNeeded(agent, trigger, signal)
		const host = this._hostFor(agent.session, agent)
		const committed = await this.orchestrator.handlePressure(host, signal)
		return (committed?.raw as CompactionResult | undefined) ?? null
	}

	override async summarize(
		input: SummarizationInput,
		agent: { session?: DshSession },
		signal?: AbortSignal,
	): Promise<SummaryResult> {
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
		const shadowedTokens = pending?.shadowedTokens ?? 0

		const spanText = (input.messages ?? []).map(messageText).filter(Boolean).join('\n')
		const local = this.orchestrator.tryLocalFold(spanText, shadowedTokens, tier)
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

		let effectiveInput = input
		if (pending?.kind === 'transition' && pending.op === 'merge' && agent?.session) {
			const anchors = this.orchestrator.buildMergeFactAnchors(
				new DshSessionLogPort(agent.session),
				pending.start,
				pending.end,
			)
			if (anchors) {
				const groundingMessage = {
					role: 'user',
					content: [
						{
							type: 'text',
							text:
								'[VERBATIM FACT ANCHORS FROM RAW SESSION LOG — preserve these exact identifiers, paths, error codes, thresholds, and constraints when merging summaries]\n' +
								anchors,
						},
					],
				}
				effectiveInput = {
					...input,
					messages: [...(input.messages ?? []), groundingMessage],
				}
			}
		}

		const result = await super.summarize(effectiveInput, agent, signal)
		if (agent?.session) this.orchestrator.recordLlmFold(sessionId)
		return {
			...result,
			summary: [{ type: 'text', text: tagTier(tier, '') }, ...result.summary],
		}
	}

	protected _forgetSession(session: DshSession | null | undefined): void {
		if (!session) return
		const id = String(session.id)
		this._pending.delete(id)
		this.orchestrator.forgetSession(id)
	}

	protected _warn(message: string, error?: unknown): void {
		const suffix = error === undefined ? '' : `: ${errorMessage(error)}`
		this.ctx?.logger?.warn?.(`core-attention: ${message}${suffix}`)
	}

	private _hostFor(session: DshSession, agent?: unknown) {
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
		})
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
