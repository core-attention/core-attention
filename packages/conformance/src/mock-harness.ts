/**
 * In-memory `HarnessHostPort` simulator for verifying Core Attention invariants
 * independently of any real harness runtime.
 *
 * @module @core-attention/conformance/mock-harness
 */

import { estimateTokens, isOffloadText, tagTier, tierOfText } from '@core-attention/core'
import type {
	CanonicalEvent,
	ClassifiedNode,
	HarnessHostPort,
	ModelWindowInfo,
	SessionLogPort,
	SpanCommitRequest,
	SpanCommitResult,
} from '@core-attention/core'

export interface MockSurfaceEntry {
	seq: number
	tokens: number
	kind: 'system' | 'tier' | 'work'
	tier: 'LIGHT' | 'MID' | 'HEAVY' | null
	type: string
	text: string
}

export class MockHarnessHost implements HarnessHostPort {
	readonly sessionId: string
	origin?: string
	cwd?: string
	readonly events: CanonicalEvent[] = []
	surface: MockSurfaceEntry[] = []
	readonly injectedRecalls: string[] = []
	readonly commits: SpanCommitRequest[] = []
	readonly warnings: string[] = []
	failNextCommit: Error | null = null
	summaryShrinkRatio = 0.25
	modelWindowInfo: ModelWindowInfo | null = null
	modelWindowError: Error | null = null
	shouldRejectModelWindow = false

	constructor(options: { sessionId?: string; origin?: string; cwd?: string; modelWindow?: ModelWindowInfo | null } = {}) {
		this.sessionId = options.sessionId ?? 'mock-session-1'
		this.origin = options.origin ?? 'subagent'
		this.cwd = options.cwd ?? '/workspace/app'
		this.modelWindowInfo = options.modelWindow ?? null
	}

	modelWindow(): ModelWindowInfo | null {
		if (this.shouldRejectModelWindow) {
			throw this.modelWindowError ?? new Error('model window unavailable')
		}
		return this.modelWindowInfo
	}

	get log(): SessionLogPort {
		return {
			id: this.sessionId,
			length: this.events.length,
			eventAt: (seq: number) => this.events[seq] ?? null,
		}
	}

	appendWork(
		kind: CanonicalEvent['kind'],
		text: string,
		tokens: number,
		extra: Partial<Pick<CanonicalEvent, 'name' | 'arguments' | 'isError' | 'callId'>> = {},
	): number {
		const seq = this.events.length
		this.events.push({ seq, kind, text, ...extra })
		if (kind !== 'tool/call') {
			this.surface.push({
				seq,
				tokens,
				kind: kind === 'system/message' ? 'system' : 'work',
				tier: null,
				type: kind,
				text,
			})
		}
		return seq
	}

	classifySurface(): ClassifiedNode[] {
		return this.surface.map((n) => ({
			seq: n.seq,
			tokens: n.tokens,
			kind: n.kind,
			tier: n.tier,
			type: n.type,
		}))
	}

	isBalancedBefore(_seq: number): boolean {
		return true
	}

	isBalancedAfter(_seq: number): boolean {
		return true
	}

	injectRecallBlock(text: string): void {
		this.injectedRecalls.push(text)
	}

	async commitSpan(request: SpanCommitRequest): Promise<SpanCommitResult> {
		this.commits.push(request)
		if (this.failNextCommit) {
			const err = this.failNextCommit
			this.failNextCommit = null
			throw err
		}

		if (request.kind === 'offload') {
			const idx = this.surface.findIndex((n) => n.seq === request.seq)
			if (idx === -1) throw new Error(`seq ${request.seq} not found`)
			const previewTokens = Math.max(1, estimateTokens(request.previewText))
			const newSeq = this.events.length
			this.events.push({ seq: newSeq, kind: 'user/message', text: request.previewText })
			this.surface.splice(idx, 1, {
				seq: newSeq,
				tokens: previewTokens,
				kind: isOffloadText(request.previewText) ? 'work' : 'tier',
				tier: null,
				type: 'offload',
				text: request.previewText,
			})
			return { shadowedTokenCount: request.shadowedTokens }
		}

		const startIdx = this.surface.findIndex((n) => n.seq === request.start)
		const endIdx = this.surface.findIndex((n) => n.seq === request.end)
		if (startIdx === -1 || endIdx === -1 || startIdx > endIdx) {
			throw new Error(`invalid span [${request.start}, ${request.end}]`)
		}
		const newSeq = this.events.length
		const semantic = request.semantic
		const semanticLabel = semantic
			? semantic.kind === 'chapter'
				? `[CHAPTER ${semantic.title}]`
				: `[SECTION ${semantic.title}]`
			: ''
		const body = semanticLabel
			? `${semanticLabel}\nsummary of ${request.start}..${request.end}`
			: `summary of ${request.start}..${request.end}`
		const summaryText = tagTier(request.tier, body)
		const summaryTokens = Math.max(50, Math.floor(request.shadowedTokens * this.summaryShrinkRatio))
		this.events.push({ seq: newSeq, kind: 'user/message', text: summaryText })
		this.surface.splice(startIdx, endIdx - startIdx + 1, {
			seq: newSeq,
			tokens: summaryTokens,
			kind: 'tier',
			tier: tierOfText(summaryText) ?? request.tier,
			type: 'user/message',
			text: summaryText,
		})
		return { shadowedTokenCount: request.shadowedTokens }
	}

	warn(message: string): void {
		this.warnings.push(message)
	}
}
