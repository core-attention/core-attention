/**
 * Read-only inspection of Core Attention JSONL session ledgers.
 *
 * Parsing is tolerant by design: blank lines are ignored and malformed JSON
 * lines are counted rather than thrown, so a truncated trailing line (e.g. a
 * crashed writer) never prevents inspecting the rest of the ledger.
 *
 * @module @core-attention/cli/inspect
 */

import { readFileSync } from 'node:fs'
import { summarizeMetrics } from '@core-attention/core'
import type { SummarizedMetrics, Tier } from '@core-attention/core'

/** One decoded JSON object from a JSONL ledger. */
export type LedgerRecord = Record<string, unknown>

/** Decoded contents of one JSONL file. */
export interface ParsedLedger {
	/** Successfully parsed JSON object records, in file order. */
	records: LedgerRecord[]
	/** Number of non-empty lines that were not valid JSON objects. */
	malformedLines: number
}

/** Window accounting aggregated from `kind === 'window'` records. */
export interface WindowInspection {
	/** Number of `window` records observed. */
	samples: number
	/** Cap reported by the most recent `window` record (or `0` when absent). */
	cap: number
	/** Largest `total` across all `window` records. */
	peakTotal: number
	/** `total` of the most recent `window` record. */
	finalTotal: number
	/** Largest `work` across all `window` records. */
	peakWork: number
	/** `work` of the most recent `window` record. */
	finalWork: number
	/** Count of `window` records whose `total` exceeded `cap` (or `overBudget === true`). */
	overBudgetSteps: number
	/** Tier token totals from the most recent `window` record, defaulting to zeros. */
	finalTiers: Record<Tier, number>
}

/** Pyramid transition counters aggregated from `kind === 'transition'` records. */
export interface TransitionInspection {
	/** `transition` records with `op === 'demote'`. */
	demote: number
	/** `transition` records with `op === 'merge'`. */
	merge: number
	/** `decision` records committed with `op === 'offload'`. */
	offload: number
	/** Sum of numeric `shadowedTokens` on transition records. */
	shadowedTokens: number
}

/** Decision audit counters aggregated from `kind === 'decision'` records. */
export interface DecisionInspection {
	/** Decisions with `action === 'commit'`. */
	commits: number
	/** Decisions with `action === 'decline'`. */
	declines: number
	/** Decisions with `action === 'observe'`. */
	observes: number
	/** Decisions with `action === 'failed'`. */
	failures: number
	/** Map of `reason -> count` across all decision records. */
	byReason: Record<string, number>
}

/** Normalized cache/cost metrics aggregated from `kind === 'usage'` records. */
export type CacheInspection = SummarizedMetrics

/** Everything inspectable about one session (or the whole ledger). */
export interface SessionInspection {
	/** Number of records attributed to this session/aggregate. */
	recordCount: number
	/** Map of `record.kind -> count`. */
	kinds: Record<string, number>
	/** Window accounting summary. */
	window: WindowInspection
	/** Transition summary. */
	transitions: TransitionInspection
	/** Decision summary. */
	decisions: DecisionInspection
	/** Normalized usage/cache summary. */
	cache: CacheInspection
}

/** One inspected session in a report. */
export interface SessionLedgerInspection extends SessionInspection {
	/** Session identifier (`'unknown'` when the record omitted `sessionId`). */
	sessionId: string
}

/** Complete inspection report returned by {@link summarizeLedger}. */
export interface LedgerInspectionReport extends SessionInspection {
	/** Aggregate across every included record. */
	sessions: SessionLedgerInspection[]
	/** Session filter applied, when any. */
	sessionId?: string
}

/** Options for {@link summarizeLedger}. */
export interface SummarizeLedgerOptions {
	/** Restrict the report and aggregate to one session identifier. */
	sessionId?: string
}

const UNKNOWN_SESSION = 'unknown'
const DEFAULT_TIERS: Record<Tier, number> = { LIGHT: 0, MID: 0, HEAVY: 0 }

function isRecord(value: unknown): value is LedgerRecord {
	return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function finiteNonNegative(value: unknown): number | undefined {
	return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined
}

function stringValue(value: unknown): string | undefined {
	return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined
}

function tierTokens(value: unknown): Record<Tier, number> {
	const source = isRecord(value) ? value : {}
	return {
		LIGHT: finiteNonNegative(source.LIGHT) ?? 0,
		MID: finiteNonNegative(source.MID) ?? 0,
		HEAVY: finiteNonNegative(source.HEAVY) ?? 0,
	}
}

function sessionIdOf(record: LedgerRecord): string {
	return stringValue(record.sessionId) ?? UNKNOWN_SESSION
}

function kindOf(record: LedgerRecord): string {
	return stringValue(record.kind) ?? UNKNOWN_SESSION
}

function emptySessionInspection(): SessionInspection {
	return {
		recordCount: 0,
		kinds: {},
		window: {
			samples: 0,
			cap: 0,
			peakTotal: 0,
			finalTotal: 0,
			peakWork: 0,
			finalWork: 0,
			overBudgetSteps: 0,
			finalTiers: { ...DEFAULT_TIERS },
		},
		transitions: { demote: 0, merge: 0, offload: 0, shadowedTokens: 0 },
		decisions: { commits: 0, declines: 0, observes: 0, failures: 0, byReason: {} },
		cache: summarizeMetrics([]),
	}
}

class InspectionAccumulator {
	readonly inspection: SessionInspection = emptySessionInspection()
	private readonly _usageRecords: LedgerRecord[] = []

	add(record: LedgerRecord): void {
		const kind = kindOf(record)
		this.inspection.recordCount += 1
		this.inspection.kinds[kind] = (this.inspection.kinds[kind] ?? 0) + 1

		switch (kind) {
			case 'window':
				this._addWindow(record)
				break
			case 'transition':
				this._addTransition(record)
				break
			case 'decision':
				this._addDecision(record)
				break
			case 'usage':
				this._usageRecords.push(record)
				break
			default:
				break
		}
	}

	finish(): SessionInspection {
		this.inspection.cache = summarizeMetrics(this._usageRecords)
		return this.inspection
	}

	private _addWindow(record: LedgerRecord): void {
		const window = this.inspection.window
		window.samples += 1
		const cap = finiteNonNegative(record.cap)
		if (cap !== undefined) window.cap = cap
		const total = finiteNonNegative(record.total) ?? 0
		const work = finiteNonNegative(record.work) ?? 0
		if (total > window.peakTotal) window.peakTotal = total
		if (work > window.peakWork) window.peakWork = work
		window.finalTotal = total
		window.finalWork = work
		window.finalTiers = tierTokens(record.tierTokens)
		const overBudget =
			record.overBudget === true || (window.cap > 0 && total > window.cap)
		if (overBudget) window.overBudgetSteps += 1
	}

	private _addTransition(record: LedgerRecord): void {
		const transitions = this.inspection.transitions
		const op = stringValue(record.op)
		if (op === 'demote') transitions.demote += 1
		else if (op === 'merge') transitions.merge += 1
		transitions.shadowedTokens += finiteNonNegative(record.shadowedTokens) ?? 0
	}

	private _addDecision(record: LedgerRecord): void {
		const decisions = this.inspection.decisions
		const action = stringValue(record.action)
		if (action === 'commit') decisions.commits += 1
		else if (action === 'decline') decisions.declines += 1
		else if (action === 'observe') decisions.observes += 1
		else if (action === 'failed') decisions.failures += 1
		if (action === 'commit' && stringValue(record.op) === 'offload') {
			this.inspection.transitions.offload += 1
		}
		const reason = stringValue(record.reason) ?? UNKNOWN_SESSION
		decisions.byReason[reason] = (decisions.byReason[reason] ?? 0) + 1
	}
}

/**
 * Read and parse a JSONL ledger, tolerating blank lines and malformed lines.
 *
 * @throws If the file cannot be read.
 */
export function parseLedgerFile(filePath: string): ParsedLedger {
	const text = readFileSync(filePath, 'utf8')
	const records: LedgerRecord[] = []
	let malformedLines = 0

	for (const rawLine of text.split(/\r?\n/)) {
		const line = rawLine.trim()
		if (line.length === 0) continue
		try {
			const parsed: unknown = JSON.parse(line)
			if (isRecord(parsed)) records.push(parsed)
			else malformedLines += 1
		} catch {
			malformedLines += 1
		}
	}

	return { records, malformedLines }
}

/**
 * Group ledger records by `sessionId` and aggregate window, transition,
 * decision, and usage/cache metrics per session and in total.
 */
export function summarizeLedger(
	records: readonly LedgerRecord[],
	options: SummarizeLedgerOptions = {},
): LedgerInspectionReport {
	const filter = options.sessionId
	const accumulators = new Map<string, InspectionAccumulator>()
	const aggregate = new InspectionAccumulator()

	for (const record of records) {
		if (!isRecord(record)) continue
		const sessionId = sessionIdOf(record)
		if (filter !== undefined && sessionId !== filter) continue
		let accumulator = accumulators.get(sessionId)
		if (accumulator === undefined) {
			accumulator = new InspectionAccumulator()
			accumulators.set(sessionId, accumulator)
		}
		accumulator.add(record)
		aggregate.add(record)
	}

	const sessions: SessionLedgerInspection[] = []
	for (const [sessionId, accumulator] of accumulators) {
		sessions.push({ sessionId, ...accumulator.finish() })
	}
	sessions.sort((a, b) => a.sessionId.localeCompare(b.sessionId))

	const report: LedgerInspectionReport = {
		...aggregate.finish(),
		sessions,
	}
	if (filter !== undefined) report.sessionId = filter
	return report
}

// ------------------------------------------------------------------ formatting

function formatInteger(value: number): string {
	return Math.round(value).toLocaleString('en-US')
}

function formatRate(value: number): string {
	return `${(value * 100).toFixed(1)}%`
}

function formatReasonCounts(byReason: Record<string, number>): string {
	const entries = Object.entries(byReason).sort(([a], [b]) => a.localeCompare(b))
	if (entries.length === 0) return '(none)'
	return entries.map(([reason, count]) => `${reason}=${count}`).join(', ')
}

function renderSection(title: string, section: SessionInspection): string[] {
	const { window, transitions, decisions, cache, kinds } = section
	const kindSummary = Object.entries(kinds)
		.sort(([a], [b]) => a.localeCompare(b))
		.map(([kind, count]) => `${kind}=${count}`)
		.join(', ')
	const lines: string[] = []
	lines.push(title)
	lines.push(`  records       ${formatInteger(section.recordCount)}${kindSummary ? ` (${kindSummary})` : ''}`)
	lines.push(
		`  window        samples=${window.samples} cap=${formatInteger(window.cap)} ` +
			`peakTotal=${formatInteger(window.peakTotal)} finalTotal=${formatInteger(window.finalTotal)} ` +
			`peakWork=${formatInteger(window.peakWork)} finalWork=${formatInteger(window.finalWork)} ` +
			`overBudgetSteps=${window.overBudgetSteps}`,
	)
	lines.push(
		`  final tiers   HEAVY=${formatInteger(window.finalTiers.HEAVY)} ` +
			`MID=${formatInteger(window.finalTiers.MID)} LIGHT=${formatInteger(window.finalTiers.LIGHT)}`,
	)
	lines.push(
		`  transitions   demote=${transitions.demote} merge=${transitions.merge} ` +
			`offload=${transitions.offload} shadowedTokens=${formatInteger(transitions.shadowedTokens)}`,
	)
	lines.push(
		`  decisions     commits=${decisions.commits} declines=${decisions.declines} ` +
			`observes=${decisions.observes} failures=${decisions.failures}`,
	)
	lines.push(`  reasons       ${formatReasonCounts(decisions.byReason)}`)
	lines.push(
		`  cache         requests=${cache.requests} input=${formatInteger(cache.inputTokens)} ` +
			`output=${formatInteger(cache.outputTokens)} cacheRead=${formatInteger(cache.cacheReadTokens)} ` +
			`cacheWrite=${formatInteger(cache.cacheWriteTokens)} uncached=${formatInteger(cache.uncachedInputTokens)} ` +
			`hitRate=${formatRate(cache.cacheHitRate)}`,
	)
	return lines
}

/** Render an inspection report as readable terminal sections. */
export function formatInspectionReport(report: LedgerInspectionReport): string {
	const lines: string[] = []
	if (report.sessions.length === 0) {
		lines.push('No matching ledger records.')
		return lines.join('\n')
	}

	for (const session of report.sessions) {
		if (lines.length > 0) lines.push('')
		lines.push(...renderSection(`Session ${session.sessionId}`, session))
	}

	if (report.sessions.length > 1) {
		lines.push('')
		lines.push(...renderSection('Aggregate (all sessions)', report))
	}

	return lines.join('\n')
}
