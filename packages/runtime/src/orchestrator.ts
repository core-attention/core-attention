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

import {
	SessionWindow,
	buildOffloadPreview,
	estimateTokens,
	evaluateTransitionGuards,
	extractFactAnchors,
	extractiveFold,
	isEmergency,
	isOffloadText,
	normalizeUsage,
	planNextTransition,
	recallSignature,
	renderRecallBlock,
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
	GuardPolicy,
	HarnessHostPort,
	NormalizedUsage,
	OffloadPolicy,
	ResolvedSettings,
	RetrieverFactory,
	SessionLogPort,
	SpanCommitResult,
	Tier,
	WindowSnapshot,
} from '@core-attention/core'
import { CoreMemoryStore } from './core-memory.js'
import { Ledger } from './ledger.js'
import { LogIndex, NON_INDEXED_TOOLS, readHistory as readHistoryFromLog, renderHits } from './log-index.js'
import { protocolText } from './prompt-protocol.js'

/**
 * Core Attention's own recall/status tools must never be offloaded at ingress:
 * offloading `read_history` or `search_history` output before the model reads it
 * creates an infinite recovery loop.
 */
export const OFFLOAD_EXEMPT_TOOLS = new Set<string>([
	'read_history',
	'search_history',
	'window_status',
	'update_core_memory',
])

function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error)
}

function accountedTokens(nodes: readonly ClassifiedNode[]): number {
	let total = 0
	for (const node of nodes) total += node.tokens
	return total
}

export interface OrchestratorOptions {
	settings?: ResolvedSettings
	config?: Record<string, unknown>
	env?: Record<string, string | undefined>
	retrieverFactory?: RetrieverFactory
}

export interface LocalFoldOutput {
	text: string
	tokens: number
	logFraction: number
}

export class AttentionOrchestrator {
	readonly settings: ResolvedSettings
	readonly guards: GuardPolicy
	readonly offload: OffloadPolicy
	readonly logIndex: LogIndex
	readonly coreMemory: CoreMemoryStore
	readonly ledger: Ledger

	private readonly _windows = new Map<string, SessionWindow>()
	private readonly _recallSignatures = new Map<string, { signature: string }>()
	private readonly _recallTriggers = new Map<string, { userSeq: number; transitionCount: number }>()
	private readonly _usageState = new Map<string, { scannedTo: number; records: NormalizedUsage[] }>()

	constructor(options: OrchestratorOptions = {}) {
		this.settings = options.settings ?? resolveSettings(options.config ?? {}, options.env ?? process.env)
		this.guards = this.settings.guards
		this.offload = resolveOffloadPolicy(this.settings.offload)
		this.logIndex = new LogIndex({
			salienceWeight: this.settings.recall.salienceWeight,
			halfLifeSeqs: this.settings.recall.halfLifeSeqs,
			retrieverFactory: options.retrieverFactory,
		})
		this.coreMemory = new CoreMemoryStore({ maxTokens: this.settings.plan.coreMemory })
		this.ledger = new Ledger({ ...this.settings.ledger })
	}

	/** Per-session convergence state, created on demand. */
	windowFor(sessionId: string): SessionWindow {
		const id = String(sessionId)
		let win = this._windows.get(id)
		if (win === undefined) {
			win = new SessionWindow(this.settings.plan)
			this._windows.set(id, win)
		}
		return win
	}

	/** Observe one pre-step window state without mutating the surface. */
	observeStep(host: HarnessHostPort): void {
		try {
			this.syncUsage(host.log)
			const surface = host.classifySurface()
			this.ledger.window(
				surface,
				this.settings.plan,
				{ sessionId: host.sessionId, turn: 'pre-step' },
				this.windowFor(host.sessionId).snapshot(),
			)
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
		this.logIndex.forget(id)
		this.coreMemory.forget(id)
	}

	/** Read-only window snapshot for `window_status`. */
	windowSnapshot(host: HarnessHostPort): WindowSnapshot {
		this.syncUsage(host.log)
		const surface = host.classifySurface()
		const plan = this.settings.plan
		const accounted = accountedTokens(surface)
		const win = this.windowFor(host.sessionId)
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
			cap: windowCap(plan),
			overBudget: accounted > windowCap(plan),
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
			cache,
		}
	}

	/**
	 * Try folding a span locally with zero LLM tokens when it is mostly
	 * machine-generated and shrinks past `localShrinkRatio`.
	 */
	tryLocalFold(text: string, shadowedTokens: number, tier: Tier): LocalFoldOutput | null {
		if (!this.settings.plan.localFold || !text) return null
		const folded = extractiveFold(text, this.settings.plan.lightLocalCapTokens)
		if (folded.logFraction < this.settings.plan.lightLogFraction) return null
		if (!folded.text.trim()) return null
		const budget = Math.max(1, Math.floor(shadowedTokens * this.settings.plan.localShrinkRatio))
		if (folded.tokens > budget) return null
		return {
			text: tagTier(tier, folded.text),
			tokens: folded.tokens,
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

	/** Render the always-on CONTEXT PROTOCOL system prompt section. */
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

	/**
	 * Run the complete pressure-compaction pipeline for one host step.
	 * Idempotent on unchanged input.
	 */
	async handlePressure(host: HarnessHostPort, signal?: AbortSignal): Promise<SpanCommitResult | null> {
		const plan = this.settings.plan
		if (!plan.auto) return null

		if (this.settings.sessionScope === 'subagent' && host.origin !== 'subagent') return null

		const cwd = String(host.cwd ?? '')
		for (const prefix of this.settings.disabledWorkspaces) {
			if (cwd === prefix || cwd.startsWith(prefix.endsWith('/') ? prefix : `${prefix}/`)) return null
		}

		const win = this.windowFor(host.sessionId)
		const sessionId = host.sessionId
		const cap = windowCap(plan)
		const observeOnly = this.settings.observeOnly

		this.syncUsage(host.log)

		if (!observeOnly) {
			if (this.settings.recall.enabled) await this._injectRecallBlock(host)
			if (typeof host.pruneToolResults === 'function') {
				try {
					host.pruneToolResults()
				} catch (error) {
					host.warn?.('tool-result pruning failed', error)
				}
			}
		}

		win.noteStep()

		if (this.offload.enabled) {
			try {
				await this._scanOffloads(host, signal, { observe: observeOnly })
			} catch (error) {
				host.warn?.('offload scan failed', error)
				this.ledger.decision({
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

		let surface: ClassifiedNode[]
		let accounted: number
		try {
			surface = host.classifySurface()
			accounted = accountedTokens(surface)
		} catch (error) {
			host.warn?.('classification failed', error)
			this.ledger.decision({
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

		const emergency = isEmergency(accounted, this.guards)
		const verdict = win.shouldCompact(accounted, plan, { emergency })
		if (!verdict.allowed) {
			win.stats.declined = (win.stats.declined ?? 0) + 1
			win.stats[`declined_${verdict.reason}`] = (win.stats[`declined_${verdict.reason}`] ?? 0) + 1
			this.ledger.decision({
				action: 'decline',
				reason: verdict.reason,
				sessionId,
				step: win.step,
				accountedTokens: accounted,
				cap,
				preset: this.settings.preset,
				observeOnly,
			})
			return null
		}

		const before = (seq: number) => host.isBalancedBefore(seq)
		const after = (seq: number) => host.isBalancedAfter(seq)
		const remainingThisTurn = Math.max(0, plan.maxTransitionsPerTurn - win.transitionsThisTurn)
		const bound = Math.min(plan.maxTransitionsPerCall, remainingThisTurn)

		let last: SpanCommitResult | null = null
		for (let i = 0; i < bound; i += 1) {
			if (signal?.aborted) break
			const beforeTokens = accounted
			const transition = planNextTransition(surface, plan, before, after)
			if (!transition) {
				win.stats.declined += 1
				this.ledger.decision({
					action: 'decline',
					reason: 'no-transition',
					sessionId,
					step: win.step,
					accountedTokens: accounted,
					cap,
					preset: this.settings.preset,
					observeOnly,
				})
				break
			}

			const guard = evaluateTransitionGuards({
				nodes: surface,
				transition,
				accountedTokens: accounted,
				policy: this.guards,
			})
			if (!guard.allowed) {
				win.stats.declined = (win.stats.declined ?? 0) + 1
				win.stats[`declined_${guard.reason}`] = (win.stats[`declined_${guard.reason}`] ?? 0) + 1
				this.ledger.decision({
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
					prefixTokens: guard.prefixTokens,
					retainedTailTokens: guard.retainedTailTokens,
				})
				break
			}

			if (observeOnly) {
				this.ledger.decision({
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
					},
					signal,
				)
			} catch (error) {
				host.warn?.(`${transition.op} to ${transition.to} failed`, error)
				win.noteFailedAttempt(accounted)
				win.stats.declined += 1
				win.stats['declined_failed-attempt'] = (win.stats['declined_failed-attempt'] ?? 0) + 1
				this.ledger.decision({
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
				})
				break
			}

			try {
				surface = host.classifySurface()
				accounted = accountedTokens(surface)
			} catch (error) {
				host.warn?.('classification failed', error)
				this.ledger.decision({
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
			this.ledger.transition({ ...transition, sessionId }, result)
			this.ledger.decision({
				action: 'commit',
				reason: transition.op === 'demote' ? 'demoted' : 'merged',
				sessionId,
				step: win.step,
				op: transition.op,
				to: transition.to,
				span: [transition.start, transition.end],
				fromTokens: transition.fromTok,
				accountedTokens: accounted,
				cap,
			})
			last = result
			if (win.saturated) break
		}

		return last
	}

	private async _injectRecallBlock(host: HarnessHostPort): Promise<void> {
		try {
			const latest = this._latestUserQuery(host.log)
			if (!latest) return
			const win = this.windowFor(host.sessionId)
			const transitionCount = (win.stats.demotions ?? 0) + (win.stats.merges ?? 0) + (win.stats.offloads ?? 0)
			const prev = this._recallTriggers.get(host.sessionId)
			if (prev && prev.userSeq === latest.seq && prev.transitionCount === transitionCount) return
			this._recallTriggers.set(host.sessionId, { userSeq: latest.seq, transitionCount })
			await this.logIndex.ensureAsync(host.log)
			const hits = await this.logIndex.searchAsync(host.log, latest.text, this.settings.recall.injectTopK)
			const signature = recallSignature(hits)
			if (!shouldWriteRecallBlock({ signature, current: this._recallSignatures.get(host.sessionId) })) return
			const text = renderRecallBlock(hits, this.settings.recall.maxBlockTokens, estimateTokens)
			if (!text) return
			host.injectRecallBlock(text)
			this._recallSignatures.set(host.sessionId, { signature })
		} catch (error) {
			host.warn?.('recall injection failed', error)
		}
	}

	private _latestUserQuery(log: SessionLogPort): { seq: number; text: string } | null {
		for (let seq = log.length - 1; seq >= 0; seq -= 1) {
			const event = log.eventAt(seq)
			if (event?.kind === 'user/message' && event.text) return { seq, text: event.text }
		}
		return null
	}

	private async _scanOffloads(
		host: HarnessHostPort,
		signal: AbortSignal | undefined,
		{ observe }: { observe: boolean },
	): Promise<void> {
		const win = this.windowFor(host.sessionId)
		const sessionId = host.sessionId
		const cap = windowCap(this.settings.plan)
		const surface = host.classifySurface()
		let accounted = accountedTokens(surface)
		const candidates = surface.filter((node) => node.kind === 'work' && node.type === 'tool/result')
		let offloads = 0

		for (const node of candidates) {
			if (offloads >= 4) break
			if (signal?.aborted) break
			const seq = node.seq
			const event = host.log.eventAt(seq)
			if (!event || !event.text) continue
			if (event.name && OFFLOAD_EXEMPT_TOOLS.has(event.name)) continue
			const decision = shouldOffload({
				tokens: node.tokens,
				text: event.text,
				isError: event.isError === true,
				policy: this.offload,
			})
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
				this.ledger.decision({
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
				continue
			}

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
				this.ledger.decision({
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
				continue
			}

			win.stats.offloads = (win.stats.offloads ?? 0) + 1
			const updated = host.classifySurface()
			accounted = accountedTokens(updated)
			this.ledger.decision({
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
		}
	}
}
