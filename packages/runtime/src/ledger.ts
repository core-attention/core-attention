/**
 * Per-turn accounting and decision audit ledger.
 *
 * @module @core-attention/runtime/ledger
 */

import { account, normalizeUsage, summarizeMetrics } from '@core-attention/core'
import type {
	ClassifiedNode,
	DecisionEvent,
	SessionWindowSnapshot,
	SpanCommitResult,
	SummarizedMetrics,
	Transition,
	WindowPlan,
} from '@core-attention/core'
import { JsonlStore } from './storage.js'

const MEMORY_LIMIT = 2000

function normalizeLabel(value: unknown): string {
	if (typeof value === 'string' && value.length > 0) return value
	if (value === undefined || value === null || value === '') return 'unknown'
	return String(value)
}

export interface LedgerOptions {
	path?: string
	enabled?: boolean
	maxBytes?: number
	rotateKeep?: number
}

export interface LedgerRecord {
	ts: number
	kind: string
	[key: string]: unknown
}

export interface LedgerSummary {
	records: number
	transitions: number
	demotions: number
	merges: number
	metrics: SummarizedMetrics
}

export class Ledger {
	path: string
	enabled: boolean
	maxBytes: number
	rotateKeep: number
	records: LedgerRecord[] = []
	transitions = 0
	demotions = 0
	merges = 0
	private _store: JsonlStore

	constructor(options: LedgerOptions = {}) {
		this.path = typeof options.path === 'string' ? options.path : ''
		this.enabled = options.enabled ?? true
		this.maxBytes = options.maxBytes ?? 0
		this.rotateKeep = options.rotateKeep ?? 3
		this._store = new JsonlStore({
			path: this.path,
			maxBytes: this.maxBytes,
			rotateKeep: this.rotateKeep,
		})
	}

	/** Rebuild the underlying JSONL store (e.g. after settings hot-reload), keeping memory stats. */
	reconfigure(options: LedgerOptions = {}): void {
		this.path = typeof options.path === 'string' ? options.path : this.path
		this.enabled = options.enabled ?? this.enabled
		this.maxBytes = options.maxBytes ?? this.maxBytes
		this.rotateKeep = options.rotateKeep ?? this.rotateKeep
		try {
			this._store.close()
		} catch {
			// best-effort lifecycle cleanup
		}
		this._store = new JsonlStore({
			path: this.path,
			maxBytes: this.maxBytes,
			rotateKeep: this.rotateKeep,
		})
	}

	/** Close the underlying store and release resources. */
	close(): void {
		try {
			this._store.close()
		} catch {
			// best-effort lifecycle cleanup
		}
	}

	write(record: Record<string, unknown> & { kind: string }): void {
		if (!this.enabled) return
		const stamped: LedgerRecord = { ts: Date.now(), ...record }
		this.records.push(stamped)
		if (this.records.length > MEMORY_LIMIT) this.records.splice(0, this.records.length - MEMORY_LIMIT)
		if (!this._store.enabled) return
		try {
			this._store.append(stamped)
		} catch {
			// A ledger write failure must never break a model turn.
			this.path = ''
			this._store = new JsonlStore()
		}
	}

	decision(event: DecisionEvent = {}): void {
		const source = event && typeof event === 'object' ? event : {}
		this.write({
			...source,
			kind: 'decision',
			action: normalizeLabel(source.action),
			reason: normalizeLabel(source.reason),
		})
	}

	transition(transition: Transition & { sessionId?: string }, result?: SpanCommitResult | null): void {
		if (!this.enabled) return
		this.transitions += 1
		if (transition.op === 'demote') this.demotions += 1
		else this.merges += 1
		this.write({
			kind: 'transition',
			sessionId: transition.sessionId ?? null,
			op: transition.op,
			to: transition.to,
			span: [transition.start, transition.end],
			fromTokens: transition.fromTok,
			fromCount: transition.fromCount,
			shadowedTokens: result?.shadowedTokenCount ?? null,
			...(transition.semantic ? { semantic: transition.semantic } : {}),
		})
	}

	usage(usage: unknown, extra: Record<string, unknown> = {}): void {
		this.write({ kind: 'usage', ...normalizeUsage(usage), ...extra })
	}

	window(
		surface: readonly ClassifiedNode[],
		plan: WindowPlan,
		extra: Record<string, unknown> = {},
		convergence: SessionWindowSnapshot | null = null,
	): void {
		const stats = account(surface, plan)
		this.write({
			kind: 'window',
			total: stats.total,
			work: stats.work,
			cap: stats.cap,
			overBudget: stats.overBudget,
			convergence,
			tierTokens: stats.tierTokens,
			tierCounts: stats.tierCounts,
			...extra,
		})
	}

	summary(): LedgerSummary {
		return {
			records: this.records.length,
			transitions: this.transitions,
			demotions: this.demotions,
			merges: this.merges,
			metrics: summarizeMetrics(this.records),
		}
	}
}
